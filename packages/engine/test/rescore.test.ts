import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { RescoreInput } from '../../protocol/src/index.ts';
import { BLOCKING_CEILING, boundedScore, rescorePack, UNKNOWN_RAW_CEILING } from '../src/rescore.ts';

// KNT-212. A `reject` scores the last review again. The model judges the causes; the engine bounds
// the score that it gives.

const KEY = '0123456789ab';
const OTHER = 'ba9876543210';

function input(review: Partial<RescoreInput['review']> = {}, open: RescoreInput['open'] = []): RescoreInput {
  return {
    review: { score: 2, rawScore: 4, scoreCap: null, risk: 'One P1.', ...review },
    open,
    rejected: [
      { key: KEY, path: 'src/sum.ts', line: 3, severity: 'major', title: 'The sum subtracts', scenario: 'A caller gets a - b.', fix: 'Use +.', reason: 'The caller negates b.' },
      { key: OTHER, path: 'src/sum.ts', line: 5, severity: 'minor', title: 'A name', scenario: 's', fix: 'f', reason: 'It is fine.' },
    ],
  };
}

const blocking = { path: 'src/db.ts', line: 9, severity: 'major' as const, confidence: 90, title: 'A lost write', blocking: true };
const minor = { path: 'src/db.ts', line: 12, severity: 'minor' as const, confidence: 60, title: 'A name', blocking: false };
const holds = (id = KEY) => ({ id, holds: true, why: 'Line 40 negates b.' });

describe('boundedScore', () => {
  test('a rejection whose cause holds lifts the score to what the model gives', () => {
    assert.deepEqual(boundedScore(input(), { rejections: [holds()], score: 4 }), { score: 4, held: [KEY] });
  });

  test('never lowers the score', () => {
    assert.equal(boundedScore(input({ score: 3 }), { rejections: [holds()], score: 1 }).score, 3);
    assert.equal(boundedScore(input({ score: 3 }), { rejections: [holds()], score: 0 }).score, 3);
  });

  test('a cause that does not hold changes nothing', () => {
    assert.deepEqual(boundedScore(input(), { rejections: [{ id: KEY, holds: false, why: 'Line 3 still subtracts.' }], score: 5 }), { score: 2, held: [] });
    assert.deepEqual(boundedScore(input(), { rejections: [], score: 5 }), { score: 2, held: [] });
  });

  test('a rejection that names no rejected finding of the input does not count', () => {
    assert.deepEqual(boundedScore(input(), { rejections: [holds('ffffffffffff')], score: 5 }), { score: 2, held: [] });
  });

  test('a blocking finding still open keeps the cap of 2', () => {
    assert.equal(boundedScore(input({}, [blocking]), { rejections: [holds()], score: 5 }).score, BLOCKING_CEILING);
    assert.equal(boundedScore(input({}, [minor]), { rejections: [holds()], score: 4 }).score, 4);
  });

  test('never above the score of the review before its caps', () => {
    assert.equal(boundedScore(input({ rawScore: 3 }), { rejections: [holds()], score: 5 }).score, 3);
  });

  test('an unknown score before the caps gives a ceiling of 4', () => {
    assert.equal(boundedScore(input({ rawScore: null }), { rejections: [holds()], score: 5 }).score, UNKNOWN_RAW_CEILING);
  });

  test('the cap of a critical change still applies', () => {
    assert.equal(boundedScore(input({ rawScore: 5, scoreCap: 3 }), { rejections: [holds()], score: 5 }).score, 3);
  });

  test('a ceiling below the score of the review keeps the score of the review', () => {
    assert.equal(boundedScore(input({ score: 4, rawScore: 3 }), { rejections: [holds()], score: 5 }).score, 4);
  });

  test('a score out of range from the model counts as an integer from 1 to 5', () => {
    assert.equal(boundedScore(input({ rawScore: 5 }), { rejections: [holds()], score: 9 }).score, 5);
    assert.equal(boundedScore(input({ rawScore: 5 }), { rejections: [holds()], score: 3.6 }).score, 4);
  });
});

describe('rescorePack', () => {
  let repo = '';
  let head = '';
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();

  before(() => {
    repo = mkdtempSync(join(tmpdir(), 'engine-rescore-pack-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    writeFileSync(join(repo, 'big.ts'), Array.from({ length: 200 }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n') + '\n');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    head = git('rev-parse', 'HEAD');
  });
  after(() => rmSync(repo, { recursive: true, force: true }));

  test('holds each rejected finding with its cause and about 30 lines of code on each side', () => {
    let pack = rescorePack(repo, head, {
      review: { score: 2, rawScore: 4, scoreCap: null, risk: 'One P1.' },
      open: [minor],
      rejected: [
        { key: KEY, path: 'big.ts', line: 100, severity: 'major', title: 'v100 is wrong', scenario: 'A reader gets 100.', fix: 'Use 101.', reason: 'The spec says 100.' },
        { key: OTHER, path: 'gone.ts', line: 1, severity: 'minor', title: 'Gone', scenario: 's', fix: 'f', reason: 'r' },
      ],
    });
    assert.match(pack, /Score: 2\/5/);
    assert.match(pack, /minor, confidence 60, not blocking: A name \(`src\/db.ts:12`\)/);
    assert.match(pack, /## Finding 0123456789ab/);
    assert.match(pack, /The spec says 100\./);
    assert.match(pack, /lines 70-130/);
    assert.match(pack, /^70\| export const v70 = 70;$/m);
    assert.doesNotMatch(pack, /v69 = 69/);
    assert.doesNotMatch(pack, /v131 = 131/);
    assert.match(pack, /## Finding ba9876543210[\s\S]*The file does not exist at the head\./);
  });

  test('cuts a long scenario and a long fix: 20 findings stay a short message', () => {
    let long = 'x'.repeat(5000);
    let pack = rescorePack(repo, head, {
      review: { score: 2, rawScore: 4, scoreCap: null, risk: 'r' },
      open: [],
      rejected: [{ key: KEY, path: 'big.ts', line: 1, severity: 'major', title: 't', scenario: long, fix: long, reason: 'r' }],
    });
    assert.ok(pack.length < 6000, `the pack holds ${pack.length} characters`);
    assert.doesNotMatch(pack, /x{2001}/);
  });
});
