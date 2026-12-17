import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { linesBroughtByMerges } from '../src/delta.ts';
import { toConsider } from '../src/findings.ts';
import { reviewPullRequest, type Answer, type Finding } from '../src/index.ts';

// A pull request stacked on another branch merges main. Its base is the branch below it, so the
// merge base stays at that branch, and the diff holds the lines of main too. People dismissed the
// findings on these lines as out of scope: a full review now puts them in « To consider ».

const PATH = 'src/orders.ts';
const ADDED = 'src/invoices.ts';
let repo = '';
/** The tip of the branch below the pull request: the base of the stack. */
let stackBase = '';
let mainTip = '';
/** The pull request after it merged main, and changed one more line. */
let head = '';
/** The pull request after it merged a side branch of its own author. */
let sideHead = '';
/** A branch cut from the tip of the stack base, whose first commit merges an older branch of the author. */
let freshHead = '';
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const LINES = Array.from({ length: 40 }, (_, i) => `export const line${i + 1} = ${i + 1};`);
const write = (path: string, changes: Record<number, string>) =>
  writeFileSync(join(repo, path), LINES.map((l, i) => changes[i + 1] ?? l).join('\n') + '\n');

/** The line that the pull request wrote. */
const OWN_LINE = 5;
/** The line that main changed, and that the merge brought. */
const MERGED_LINE = 20;
/** A line that main changed, and that the pull request changed again after the merge. */
const REWRITTEN_LINE = 30;
/** A line that main changed, 3 lines from a line that the pull request changed. */
const MERGED_NEAR_LINE = 27;
/** The line that the side branch of the author changed. */
const SIDE_LINE = 12;

before(() => {
  repo = mkdtempSync(join(tmpdir(), 'engine-merged-base-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  mkdirSync(join(repo, 'src'), { recursive: true });
  write(PATH, {});
  git('add', '.');
  git('commit', '-q', '-m', 'feat: orders');
  git('checkout', '-q', '-b', 'stack-base');
  write(PATH, { 38: 'export const line38 = "base";' });
  git('commit', '-q', '-am', 'feat: the base of the stack');
  stackBase = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'pr');
  write(PATH, { [OWN_LINE]: 'export const line5 = "pr";', 38: 'export const line38 = "base";' });
  git('commit', '-q', '-am', 'feat: the pull request');
  const beforeMerge = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  write(PATH, { [MERGED_LINE]: 'export const line20 = "main";', [MERGED_NEAR_LINE]: 'export const line27 = "main";', [REWRITTEN_LINE]: 'export const line30 = "main";' });
  write(ADDED, {});
  git('add', '.');
  git('commit', '-q', '-m', 'feat: main moves on');
  mainTip = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'pr');
  git('merge', '-q', '--no-edit', 'main');
  write(PATH, {
    [OWN_LINE]: 'export const line5 = "pr";',
    [MERGED_LINE]: 'export const line20 = "main";',
    [MERGED_NEAR_LINE]: 'export const line27 = "main";',
    [REWRITTEN_LINE]: 'export const line30 = "pr";',
    38: 'export const line38 = "base";',
  });
  git('commit', '-q', '-am', 'fix: line 30');
  head = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'side', beforeMerge);
  write(PATH, { [OWN_LINE]: 'export const line5 = "pr";', [SIDE_LINE]: 'export const line12 = "side";', 38: 'export const line38 = "base";' });
  git('commit', '-q', '-am', 'feat: a side branch of the author');
  git('checkout', '-q', '-b', 'pr-side', beforeMerge);
  write(PATH, { [OWN_LINE]: 'export const line5 = "pr";', 38: 'export const line38 = "base";', 39: 'export const line39 = "pr";' });
  git('commit', '-q', '-am', 'feat: more of the pull request');
  git('merge', '-q', '--no-edit', 'side');
  sideHead = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'older', 'main~1');
  write(PATH, { [SIDE_LINE]: 'export const line12 = "older";' });
  git('commit', '-q', '-am', 'feat: older work of the author');
  git('checkout', '-q', '-b', 'fresh', stackBase);
  git('merge', '-q', '--no-edit', 'older');
  freshHead = git('rev-parse', 'HEAD');
});

after(() => rmSync(repo, { recursive: true, force: true }));

const finding = (line: number, title: string, over: Partial<Finding> = {}): Finding => ({
  path: PATH,
  start_line: line,
  line,
  severity: 'major',
  category: 'bug',
  confidence: 90,
  title,
  scenario: 'An order is lost.',
  fix: 'Keep the order.',
  suggestion: '',
  ...over,
});

const answer = (findings: Finding[]): Answer => ({
  confidence_score: 3,
  risk: 'r',
  summary: 's',
  diagram: '',
  findings,
  not_reviewed: [],
  deeper_review: { recommended: false, reason: '' },
});

function fakeModel(findings: Finding[]) {
  return (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    return new Response(
      JSON.stringify({ model: body.model, provider: 'Fake', choices: [{ message: { content: JSON.stringify(answer(findings)) } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 } }),
    );
  }) as typeof globalThis.fetch;
}

const review = (findings: Finding[], over: { base?: string; head?: string } = {}) =>
  reviewPullRequest({ repoDir: repo, base: over.base ?? stackBase, head: over.head ?? head, level: 'balanced', apiKey: 'k', fetch: fakeModel(findings), log: () => {} });

test('a finding on a line that a merge of main brought into a stacked pull request is to consider, and does not block', async () => {
  const merged = finding(MERGED_LINE, 'The order total skips the discount');
  const result = await review([merged]);
  const [f] = result.findings;
  assert.equal(f?.seen, true);
  assert.ok(toConsider(f!));
  assert.equal(f?.blocking, false);
  assert.notEqual(result.verdict, 'REQUEST_CHANGES');
  assert.equal(result.score, 3, 'the score of the model stays: no blocking finding caps it at 2');
});

test('a finding on a line that the pull request wrote stays and blocks', async () => {
  const own = finding(OWN_LINE, 'The order id is a string');
  const result = await review([own]);
  assert.equal(result.findings[0]?.seen, undefined);
  assert.equal(result.findings[0]?.blocking, true);
  assert.equal(result.verdict, 'REQUEST_CHANGES');
  assert.equal(result.score, 2);
});

test('a file that main added through the merge is not the code of the pull request', async () => {
  const result = await review([finding(10, 'The invoice number can repeat', { path: ADDED })]);
  assert.equal(result.findings[0]?.seen, true);
});

test('a merged line that the pull request changed again after the merge is its own line', async () => {
  const rewritten = finding(REWRITTEN_LINE, 'The order date has no zone');
  const result = await review([rewritten]);
  assert.equal(result.findings[0]?.seen, undefined);
  assert.equal(result.findings[0]?.blocking, true);
});

test('a merged line within 5 lines of a line that the pull request changed stays', async () => {
  const result = await review([finding(MERGED_NEAR_LINE, 'The order count overflows')]);
  assert.equal(result.findings[0]?.seen, undefined);
  assert.equal(result.findings[0]?.blocking, true);
});

test('a critical finding on a merged line keeps blocking', async () => {
  const result = await review([finding(MERGED_LINE, 'The order total is sent to a third party', { severity: 'critical' })]);
  assert.equal(result.findings[0]?.blocking, true);
  assert.equal(result.verdict, 'REQUEST_CHANGES');
});

test('a merge of a side branch of the author brings lines of the pull request: they stay', async () => {
  const side = finding(SIDE_LINE, 'The order status is not checked');
  const result = await review([side], { head: sideHead });
  assert.equal(result.findings[0]?.seen, undefined);
  assert.equal(result.findings[0]?.blocking, true);
  assert.deepEqual(linesBroughtByMerges(repo, stackBase, sideHead), new Map());
});

test('a branch cut from the base tip that merges an older branch: the merge brings the whole pull request, and its lines stay', async () => {
  assert.deepEqual(linesBroughtByMerges(repo, stackBase, freshHead), new Map());
  const result = await review([finding(SIDE_LINE, 'The order status is not checked')], { head: freshHead });
  assert.equal(result.findings[0]?.seen, undefined);
  assert.equal(result.findings[0]?.blocking, true);
});

test('a pull request on main: the merge base moves with the merge, and no line counts as brought', () => {
  assert.deepEqual(linesBroughtByMerges(repo, git('merge-base', mainTip, head), head), new Map());
  const brought = linesBroughtByMerges(repo, stackBase, head)!;
  assert.deepEqual([...brought.get(PATH)!].sort((a, b) => a - b), [MERGED_LINE, MERGED_NEAR_LINE]);
  assert.equal(brought.get(ADDED)?.size, LINES.length);
});
