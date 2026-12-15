import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { Answer, Finding } from '../src/findings.ts';
import { reviewPullRequest } from '../src/index.ts';
import { dropRejected, findingFileChangedNear, rejectedSection } from '../src/rejected.ts';
import type { RejectedFinding } from '../../protocol/src/index.ts';

// A person rejected a finding, and the next review wrote the same cause again under another
// category, or on another file that names the same symbol. People dismissed these repeats too. A
// repeat goes when most words of its title are the rejected ones, under the guards of the rule.

const QUEUE = 'src/queue.ts';
const WORKER = 'src/worker.ts';
let repo = '';
/** The commit of the rejection. */
let rejectedAt = '';
/** A push that changes the line 50 of the worker only: far from a finding at its line 10. */
let far = '';
/** A push that changes the line 12 of the worker: near a finding at its line 10. */
let near = '';
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const LINES = Array.from({ length: 60 }, (_, i) => `const line${i + 1} = ${i + 1};`);
const write = (path: string, changes: Record<number, string> = {}) =>
  writeFileSync(join(repo, path), LINES.map((l, i) => changes[i + 1] ?? l).join('\n') + '\n');

before(() => {
  repo = mkdtempSync(join(tmpdir(), 'engine-rejected-repeats-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  mkdirSync(join(repo, 'src'), { recursive: true });
  write(QUEUE);
  write(WORKER);
  git('add', '.');
  git('commit', '-q', '-m', 'feat: the queue and the worker');
  rejectedAt = git('rev-parse', 'HEAD');
  write(WORKER, { 50: 'const line50 = 500;' });
  git('commit', '-q', '-am', 'fix: worker line 50');
  far = git('rev-parse', 'HEAD');
  write(WORKER, { 12: 'const line12 = 120;', 50: 'const line50 = 500;' });
  git('commit', '-q', '-am', 'fix: worker line 12');
  near = git('rev-parse', 'HEAD');
});

after(() => rmSync(repo, { recursive: true, force: true }));

const REJECTED_TITLE = 'The retry loop never stops after a failed delivery attempt';
const FLUSH_TITLE = '`flushQueue` drops the last batch on shutdown';

const rejection = (over: Partial<RejectedFinding> = {}): RejectedFinding => ({
  path: QUEUE,
  line: 20,
  title: REJECTED_TITLE,
  category: 'bug',
  severity: 'minor',
  status: 'dismissed',
  reason: 'the loop stops at the attempt limit',
  commit: rejectedAt,
  ...over,
});

const finding = (line: number, title: string, over: Partial<Finding> = {}): Finding => ({
  path: QUEUE,
  start_line: line,
  line,
  severity: 'minor',
  category: 'bug',
  confidence: 55,
  title,
  scenario: 'A delivery fails.',
  fix: 'Stop the loop.',
  suggestion: '',
  ...over,
});

const answer = (findings: Finding[]): Answer & { findings: Finding[] } => ({
  confidence_score: 4,
  risk: '',
  summary: '',
  diagram: '',
  findings,
  not_reviewed: [],
  deeper_review: { recommended: false, reason: '' },
});

function afterRejections(head: string, findings: Finding[], rejected: RejectedFinding[] = [rejection()]) {
  const { held } = rejectedSection(repo, head, rejected);
  const a = answer(findings);
  const dropped = dropRejected(a, held, (f) => f.line, (f, r) => findingFileChangedNear(repo, r.commit, head, f));
  return { kept: a.findings, dropped };
}

test('the rejected cause under another category, with most words of its title, goes', () => {
  const again = finding(30, 'Retry loop never stops after failed delivery', { category: 'data' });
  const { kept, dropped } = afterRejections(rejectedAt, [again]);
  assert.deepEqual(kept, []);
  assert.deepEqual(dropped.map((d) => d.why), ['unchanged']);
});

test('close keep: another category that shares only some words of the title stays', () => {
  const other = finding(30, 'The retry delay grows after each failed call', { category: 'data' });
  const { kept } = afterRejections(rejectedAt, [other]);
  assert.deepEqual(kept.map((f) => f.title), [other.title]);
});

test('close keep: another category beyond 40 lines of the rejection stays', () => {
  const other = finding(61, 'Retry loop never stops after failed delivery', { category: 'data' });
  assert.equal(afterRejections(rejectedAt, [other]).kept.length, 1);
});

test('close keep: a security finding never matches a rejection of another category, nor the reverse', () => {
  const security = finding(30, 'Retry loop never stops after failed delivery', { category: 'security' });
  assert.equal(afterRejections(rejectedAt, [security]).kept.length, 1);
  const bug = finding(30, 'Retry loop never stops after failed delivery', { category: 'data' });
  assert.equal(afterRejections(rejectedAt, [bug], [rejection({ category: 'security' })]).kept.length, 1);
});

test('close keep: a more severe finding of another category stays', () => {
  const worse = finding(30, 'Retry loop never stops after failed delivery', { category: 'data', severity: 'major' });
  assert.equal(afterRejections(rejectedAt, [worse]).kept.length, 1);
});

test('the rejected cause on another file that names the same symbol goes', () => {
  const again = finding(10, '`flushQueue` drops the last batch on worker shutdown', { path: WORKER });
  const { kept, dropped } = afterRejections(rejectedAt, [again], [rejection({ title: FLUSH_TITLE })]);
  assert.deepEqual(kept, []);
  assert.deepEqual(dropped.map((d) => d.why), ['unchanged']);
});

test('close keep: on another file, the same words without a shared symbol stay', () => {
  const words = finding(10, 'The queue drops the last batch on worker shutdown', { path: WORKER });
  const { kept } = afterRejections(rejectedAt, [words], [rejection({ title: 'The queue drops the last batch on shutdown' })]);
  assert.equal(kept.length, 1);
});

test('close keep: on another file, the same symbol with few shared words stays', () => {
  const other = finding(10, '`flushQueue` has no timeout', { path: WORKER });
  assert.equal(afterRejections(rejectedAt, [other], [rejection({ title: FLUSH_TITLE })]).kept.length, 1);
});

test('on another file, the change of the file of the finding decides: far from it, the finding goes', () => {
  const again = finding(10, '`flushQueue` drops the last batch on worker shutdown', { path: WORKER });
  const { kept, dropped } = afterRejections(far, [again], [rejection({ title: FLUSH_TITLE })]);
  assert.deepEqual(kept, []);
  assert.deepEqual(dropped.map((d) => d.why), ['elsewhere']);
});

test('close keep: on another file changed within 10 lines of the finding, it stays and cites the rejection', () => {
  const again = finding(10, '`flushQueue` drops the last batch on worker shutdown', { path: WORKER });
  const { kept, dropped } = afterRejections(near, [again], [rejection({ title: FLUSH_TITLE })]);
  assert.deepEqual(dropped, []);
  assert.match(kept[0]!.scenario, /Kentō set this defect aside before\./);
});

test('close keep: on another file, a rejection whose commit is gone keeps the finding', () => {
  const again = finding(10, '`flushQueue` drops the last batch on worker shutdown', { path: WORKER });
  const { kept } = afterRejections(far, [again], [rejection({ title: FLUSH_TITLE, commit: 'f'.repeat(40) })]);
  assert.equal(kept.length, 1);
});

test('without the check of the file of the finding, a match on another file stays', () => {
  const again = finding(10, '`flushQueue` drops the last batch on worker shutdown', { path: WORKER });
  const { held } = rejectedSection(repo, rejectedAt, [rejection({ title: FLUSH_TITLE })]);
  const a = answer([again]);
  assert.deepEqual(dropRejected(a, held, (f) => f.line), []);
  assert.equal(a.findings.length, 1);
});

test('a review drops the rejected cause that a finding on another file writes again', async () => {
  const again = finding(10, '`flushQueue` drops the last batch on worker shutdown', { path: WORKER });
  const fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const content = JSON.stringify(answer([again]));
    return new Response(JSON.stringify({ model: body.model, provider: 'Fake', choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 } }));
  }) as typeof globalThis.fetch;
  const logs: string[] = [];
  const result = await reviewPullRequest({
    repoDir: repo,
    base: rejectedAt,
    head: far,
    level: 'balanced',
    apiKey: 'k',
    fetch,
    log: (m: string) => logs.push(m),
    rejected: [rejection({ title: FLUSH_TITLE })],
  });
  assert.deepEqual(result.findings, []);
  assert.ok(logs.some((m) => m.startsWith('finding dropped, a person rejected it')));
});
