import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FEATURES,
  isLevel,
  isOneOf,
  isProviderKind,
  LEVELS,
  parseClaimRequest,
  parseHeartbeatRequest,
  parseJob,
  parseRegisterRequest,
  parseResultRequest,
  SHA as SHA_PATTERN,
  UUID,
  type Job,
  type ReviewPayload,
} from '../src/index.ts';

const SHA = 'a'.repeat(40);

const job = (): Job => ({
  id: '0b9c4a52-3f1e-4c55-9a43-2f1a3f0f6b11',
  attempt: 1,
  kind: 'review',
  level: 'lite',
  repo: { fullName: 'sakuga-software/sakuga-review', cloneUrl: 'https://github.com/sakuga-software/sakuga-review.git' },
  pullRequest: { number: 28, headSha: SHA, baseRef: 'main' },
  installationToken: { token: 'ghs_x', expiresAt: '2026-10-28T18:00:00Z' },
  leaseExpiresAt: '2026-10-28T17:02:00.123Z',
  provider: null,
});

const review = (): ReviewPayload => ({
  level: 'lite',
  base: SHA,
  head: 'b'.repeat(40),
  score: 4,
  verdict: 'COMMENT',
  model: 'anthropic/claude-haiku-5.5',
  provider: 'Anthropic',
  costUsd: 0.0123,
  promptTokens: 1000,
  completionTokens: 200,
  summary: 'Summary',
  risk: 'Low',
  diagram: null,
  deeperReview: null,
  findings: [
    {
      path: 'a.ts',
      start_line: 1,
      line: 2,
      severity: 'major',
      category: 'bug',
      confidence: 90,
      title: 't',
      scenario: 's',
      fix: 'f',
      suggestion: '',
      anchor: 2,
      blocking: true,
      suggestion_range: [1, 2],
    },
  ],
  notReviewed: [],
  skipped: [],
});

test('a valid job, register, claim and result pass', () => {
  assert.deepEqual(parseJob(job()), { ok: true, value: job() });
  assert.equal(parseRegisterRequest({ name: 'shared-01', labels: ['linux', 'x64'], version: '0.1.0' }).ok, true);
  assert.equal(parseClaimRequest({ hasProviderKey: false }).ok, true);
  assert.deepEqual(parseResultRequest({ outcome: 'done', attempt: 1, review: review() }), { ok: true, value: { outcome: 'done', attempt: 1, review: review() } });
  assert.equal(parseResultRequest({ outcome: 'failed', attempt: 2, reason: 'clone failed' }).ok, true);
  assert.deepEqual(parseHeartbeatRequest({ attempt: 2 }), { ok: true, value: { attempt: 2 } });
});

test('a result with a wrong score, an extra key or a missing key fails, with the path of each problem', () => {
  const bad = { outcome: 'done', attempt: 1, review: { ...review(), score: 6, extra: 1 } } as Record<string, unknown>;
  delete (bad.review as Record<string, unknown>).model;
  const checked = parseResultRequest(bad);
  assert.equal(checked.ok, false);
  assert.deepEqual(!checked.ok && checked.errors.sort(), ['$.review.extra: is not allowed', '$.review.model: is required', '$.review.score: must be from 1 to 5']);
});

test('a finding can carry a fingerprint of 16 hexadecimal characters, and nothing else in that key', () => {
  const withPrint = review();
  withPrint.findings[0].fingerprint = '0123456789abcdef';
  assert.equal(parseResultRequest({ outcome: 'done', attempt: 1, review: withPrint }).ok, true);
  withPrint.findings[0].fingerprint = '0123456789ABCDEF';
  assert.deepEqual(parseResultRequest({ outcome: 'done', attempt: 1, review: withPrint }), {
    ok: false,
    errors: ['$.review.findings[0].fingerprint: has a wrong format'],
  });
});

test('a result with an unknown outcome, a bad finding or too many findings fails', () => {
  assert.equal(parseResultRequest({ outcome: 'maybe' }).ok, false);
  assert.equal(parseResultRequest(null).ok, false);
  assert.equal(parseResultRequest([]).ok, false);
  const badFinding = review();
  (badFinding.findings[0] as Record<string, unknown>).severity = 'blocker';
  assert.deepEqual(parseResultRequest({ outcome: 'done', attempt: 1, review: badFinding }), {
    ok: false,
    errors: ['$.review.findings[0].severity: must be one of critical, major, minor'],
  });
  const many = review();
  many.findings = Array.from({ length: 101 }, () => review().findings[0]!);
  assert.equal(parseResultRequest({ outcome: 'done', attempt: 1, review: many }).ok, false);
  assert.equal(parseResultRequest({ outcome: 'failed', attempt: 1, reason: '' }).ok, false);
});

test('a heartbeat or a result without a valid attempt fails: the service fences each claim with it', () => {
  for (const attempt of [undefined, 0, -1, 1.5, '1', 1001]) {
    const value = attempt === undefined ? {} : { attempt };
    assert.equal(parseHeartbeatRequest(value).ok, false, String(attempt));
    assert.equal(parseResultRequest({ outcome: 'failed', reason: 'x', ...value }).ok, false, String(attempt));
    assert.equal(parseJob({ ...job(), attempt }).ok, false, String(attempt));
  }
});

test('a job with a clone URL that is not HTTPS, or a base that looks like an option, fails', () => {
  for (const cloneUrl of ['http://github.com/a/b.git', 'file:///etc', 'ext::sh -c x', 'https://user:pw@github.com/a/b.git']) {
    const j = job();
    j.repo.cloneUrl = cloneUrl;
    assert.equal(parseJob(j).ok, false, cloneUrl);
  }
  for (const baseRef of ['--upload-pack=x', 'a b', 'a:b', '']) {
    const j = job();
    j.pullRequest.baseRef = baseRef;
    assert.equal(parseJob(j).ok, false, baseRef);
  }
  const j = job();
  j.pullRequest.headSha = 'HEAD';
  assert.equal(parseJob(j).ok, false);
});

const resolveJob = (): Job => ({
  ...job(),
  kind: 'resolve',
  resolve: {
    threads: [
      {
        id: 'PRRT_kwDO',
        path: 'src/a.ts',
        line: 12,
        comments: [{ id: 1001, author: 'sakuga-review', isBot: true, body: 'The sum subtracts.', commit: SHA }],
      },
    ],
    open: 3,
    waiting: 1,
  },
});

test('a claim says which kinds of job the runner runs; a runner of an earlier release says nothing', () => {
  assert.deepEqual(parseClaimRequest({ hasProviderKey: true }), { ok: true, value: { hasProviderKey: true } });
  assert.deepEqual(parseClaimRequest({ hasProviderKey: true, kinds: ['review', 'resolve'] }), {
    ok: true,
    value: { hasProviderKey: true, kinds: ['review', 'resolve'] },
  });
  assert.equal(parseClaimRequest({ hasProviderKey: true, kinds: ['deploy'] }).ok, false);
});

test('a resolve job carries its threads; a review job carries none', () => {
  assert.deepEqual(parseJob(resolveJob()), { ok: true, value: resolveJob() });
  const threads = (resolveJob() as Extract<Job, { kind: 'resolve' }>).resolve;
  assert.equal(parseJob({ ...job(), resolve: threads }).ok, false);
  const { resolve: _, ...withoutThreads } = resolveJob() as any;
  assert.equal(parseJob(withoutThreads).ok, false);
  const tooMany = resolveJob() as any;
  tooMany.resolve.threads = Array.from({ length: 21 }, () => tooMany.resolve.threads[0]);
  assert.equal(parseJob(tooMany).ok, false);
});

test('a resolved result passes with its verdicts, and fails with an unknown verdict', () => {
  const resolved = {
    outcome: 'resolved',
    attempt: 1,
    resolve: {
      level: 'lite',
      head: SHA,
      model: 'anthropic/claude-haiku-5.5',
      provider: 'Anthropic',
      costUsd: 0.004,
      promptTokens: 900,
      completionTokens: 100,
      open: 3,
      waiting: 1,
      held: 1,
      threads: [{ id: 'PRRT_kwDO', verdict: 'fixed', reply: 'Fixed.', changed: true }],
    },
  };
  assert.deepEqual(parseResultRequest(resolved), { ok: true, value: resolved });
  assert.equal(parseResultRequest({ ...resolved, resolve: { ...resolved.resolve, model: null, held: 0, threads: [] } }).ok, true);
  assert.equal(parseResultRequest({ ...resolved, resolve: { ...resolved.resolve, threads: [{ id: 'x', verdict: 'maybe', reply: '', changed: null }] } }).ok, false);
});

// --- providers (REV-11) ------------------------------------------------------------------------

const PROVIDER = { id: '7f1d6c2e-9a4b-4c3d-8e2f-1a2b3c4d5e6f', kind: 'anthropic', apiKey: 'sk-ant-x', baseUrl: null, models: ['claude-opus-5-5'] };

test('a job with providers: each kind, the key of the service, a runner-held provider', () => {
  assert.ok(parseJob({ ...job(), providers: [PROVIDER] }).ok);
  assert.ok(parseJob({ ...job(), providers: [{ ...PROVIDER, id: 'service', kind: 'openrouter', models: ['anthropic/claude-haiku-5.5'] }] }).ok);
  assert.ok(parseJob({ ...job(), providers: [{ ...PROVIDER, kind: 'ollama', apiKey: null, baseUrl: 'http://gpu.lan:11434', models: ['qwen3:32b'] }] }).ok);
  assert.ok(parseJob({ ...job(), providers: [{ ...PROVIDER, kind: 'openai_compatible', baseUrl: 'https://llm.example.com/v1', models: [] }] }).ok);
});

test('a job: a provider with a wrong id, kind, URL or model is refused', () => {
  const refused = (provider: object) => assert.equal(parseJob({ ...job(), providers: [provider] }).ok, false, JSON.stringify(provider));
  refused({ ...PROVIDER, id: 'org-1' });
  refused({ ...PROVIDER, kind: 'bedrock' });
  refused({ ...PROVIDER, baseUrl: 'ftp://x' });
  refused({ ...PROVIDER, baseUrl: 'https://user:pass@x' });
  refused({ ...PROVIDER, models: ['--help'] });
  refused({ ...PROVIDER, models: ['a b'] });
  refused({ ...PROVIDER, extra: true });
  // The key of the first release is an OpenRouter key only: an earlier runner reads it as such.
  assert.equal(parseJob({ ...job(), provider: { kind: 'anthropic', apiKey: 'k' } }).ok, false);
});

test('a claim says its features and its own provider; an earlier claim has neither', () => {
  assert.ok(parseClaimRequest({ hasProviderKey: true, kinds: ['review'], features: ['providers'], ownProvider: 'ollama' }).ok);
  assert.ok(parseClaimRequest({ hasProviderKey: false, features: ['providers'], ownProvider: null }).ok);
  assert.ok(parseClaimRequest({ hasProviderKey: false }).ok);
  assert.equal(parseClaimRequest({ hasProviderKey: false, features: ['teleport'] }).ok, false);
  assert.equal(parseClaimRequest({ hasProviderKey: false, ownProvider: 'bedrock' }).ok, false);
});

test('a result: the status of a refused key, and where the cost comes from', () => {
  assert.ok(parseResultRequest({ outcome: 'failed', attempt: 1, reason: 'Anthropic answered 401', providerStatus: 401 }).ok);
  assert.ok(parseResultRequest({ outcome: 'failed', attempt: 1, reason: 'clone failed', providerStatus: null }).ok);
  assert.equal(parseResultRequest({ outcome: 'failed', attempt: 1, reason: 'x', providerStatus: 42 }).ok, false);
  assert.ok(parseResultRequest({ outcome: 'done', attempt: 1, review: { ...review(), costSource: 'unknown', costUsd: 0 } }).ok);
  assert.equal(parseResultRequest({ outcome: 'done', attempt: 1, review: { ...review(), costSource: 'guess' } }).ok, false);
});

test('a job carries the models of the config of its repository, or none (REV-12)', () => {
  assert.ok(parseClaimRequest({ hasProviderKey: true, features: ['providers', 'models'], ownProvider: null }).ok);
  const models = { provider: 'service', model: 'anthropic/claude-sonnet-5.5', fallback: 'z-ai/glm-5.3' };
  assert.deepEqual(parseJob({ ...job(), models }), { ok: true, value: { ...job(), models } });
  assert.ok(parseJob({ ...job(), models: { provider: '0b9c4a52-3f1e-4c55-9a43-2f1a3f0f6b11', model: 'claude-sonnet-5-5', fallback: null } }).ok);
  // A job without the key: what a runner without the feature gets.
  assert.deepEqual(parseJob(job()), { ok: true, value: job() });
  // A model is never an option of a command, nor holds a space; a provider is `service` or an id.
  assert.equal(parseJob({ ...job(), models: { ...models, model: '-x' } }).ok, false);
  assert.equal(parseJob({ ...job(), models: { ...models, fallback: 'a b' } }).ok, false);
  assert.equal(parseJob({ ...job(), models: { ...models, provider: 'openrouter' } }).ok, false);
  assert.equal(parseJob({ ...job(), models: { provider: 'service', model: 'x' } }).ok, false);
});

test('a review job carries the answered threads with the feature threads; a resolve job never (REV-71)', () => {
  assert.ok(parseClaimRequest({ hasProviderKey: true, features: ['providers', 'models', 'rules', 'threads'], ownProvider: null }).ok);
  const threads = (resolveJob() as Extract<Job, { kind: 'resolve' }>).resolve.threads;
  assert.deepEqual(parseJob({ ...job(), threads }), { ok: true, value: { ...job(), threads } });
  assert.ok(parseJob({ ...job(), threads: [] }).ok);
  assert.equal(parseJob({ ...resolveJob(), threads }).ok, false, 'a resolve job reads its threads in `resolve`');
  assert.equal(parseJob({ ...job(), threads: Array(21).fill(threads[0]) }).ok, false, 'at most MAX_RESOLVE_THREADS');
  assert.equal(parseJob({ ...job(), threads: [{ ...threads[0], comments: [{ ...threads[0]!.comments[0], body: 'x'.repeat(2101) }] }] }).ok, false, 'a comment comes cut');
});

// --- rules (REV-19) ---------------------------------------------------------------------------

const RULE = {
  id: '5d0e6c1a-8b7f-4e2d-9c3b-1f2a3b4c5d6e',
  scope: 'repo',
  title: 'Every drizzle migration has an index for each FK',
  text: 'Each foreign key that a migration adds has its index.',
  paths: ['**/migrations/**'],
  severityFloor: 'major',
};

test('a job carries the rules of its repository and of its org, with the feature rules (REV-19)', () => {
  assert.ok(parseClaimRequest({ hasProviderKey: true, features: ['providers', 'models', 'rules'], ownProvider: null }).ok);
  const rules = [RULE, { ...RULE, id: '6e1f7d2b-9c8a-4f3e-8d4c-2a3b4c5d6e7f', scope: 'org', paths: [], severityFloor: null }];
  assert.deepEqual(parseJob({ ...job(), rules }), { ok: true, value: { ...job(), rules } });
  assert.ok(parseJob({ ...job(), rules: [] }).ok);
  assert.equal(parseJob({ ...job(), rules: [{ ...RULE, id: 'R1' }] }).ok, false, 'the id of a rule is the uuid of the service');
  assert.equal(parseJob({ ...job(), rules: [{ ...RULE, scope: 'diff' }] }).ok, false);
  assert.equal(parseJob({ ...job(), rules: [{ ...RULE, severityFloor: 'info' }] }).ok, false);
  assert.equal(parseJob({ ...job(), rules: [{ ...RULE, title: '' }] }).ok, false);
  assert.equal(parseJob({ ...job(), rules: [{ ...RULE, text: 'x'.repeat(4001) }] }).ok, false);
  assert.equal(parseJob({ ...job(), rules: [{ ...RULE, paths: Array(21).fill('a/**') }] }).ok, false);
  assert.equal(parseJob({ ...job(), rules: Array(51).fill(RULE) }).ok, false);
});

test('a finding may cite a rule by its id; a finding of an earlier runner, with no rule_id, still passes (REV-19)', () => {
  // A runner already deployed sends findings without `rule_id`: the service still takes them.
  const earlier = review();
  assert.ok(!('rule_id' in earlier.findings[0]!));
  assert.deepEqual(parseResultRequest({ outcome: 'done', attempt: 1, review: earlier }), { ok: true, value: { outcome: 'done', attempt: 1, review: earlier } });
  const cited = review();
  cited.findings[0]!.rule_id = RULE.id;
  assert.ok(parseResultRequest({ outcome: 'done', attempt: 1, review: cited }).ok);
  for (const ruleId of ['R1', null, '', 42]) {
    const bad = { ...review(), findings: [{ ...review().findings[0]!, rule_id: ruleId }] };
    assert.equal(parseResultRequest({ outcome: 'done', attempt: 1, review: bad }).ok, false, String(ruleId));
  }
});

// --- Shared values (REV-46) ----------------------------------------------------------------

test('isOneOf accepts a string of the list only', () => {
  assert.equal(isOneOf(LEVELS, 'heavy'), true);
  assert.equal(isOneOf(LEVELS, 'Heavy'), false);
  assert.equal(isOneOf(LEVELS, 'toString'), false);
  assert.equal(isOneOf(LEVELS, undefined), false);
  assert.equal(isOneOf(LEVELS, ['lite']), false);
  assert.equal(isLevel('balanced'), true);
  assert.equal(isLevel(''), false);
  assert.equal(isProviderKind('ollama'), true);
  assert.equal(isProviderKind('OLLAMA'), false);
});

test('UUID and SHA take the lower-case forms only, as the checks of the messages', () => {
  assert.equal(UUID.test('0b9c4a52-3f1e-4c55-9a43-2f1a3f0f6b11'), true);
  assert.equal(UUID.test('0B9C4A52-3F1E-4C55-9A43-2F1A3F0F6B11'), false);
  assert.equal(UUID.test('0b9c4a52-3f1e-4c55-9a43-2f1a3f0f6b1'), false);
  assert.equal(SHA_PATTERN.test(SHA), true);
  assert.equal(SHA_PATTERN.test('a'.repeat(64)), true);
  assert.equal(SHA_PATTERN.test('a'.repeat(41)), false);
  assert.equal(SHA_PATTERN.test('A'.repeat(40)), false);
});

test('a provider id of a job is `service` or a uuid, and nothing around them', () => {
  const withProvider = (id: string) => parseJob({ ...job(), providers: [{ id, kind: 'anthropic', apiKey: null, baseUrl: null, models: [] }] }).ok;
  assert.equal(withProvider('service'), true);
  assert.equal(withProvider('0b9c4a52-3f1e-4c55-9a43-2f1a3f0f6b11'), true);
  assert.equal(withProvider('services'), false);
  assert.equal(withProvider('x0b9c4a52-3f1e-4c55-9a43-2f1a3f0f6b11'), false);
  assert.equal(withProvider('0B9C4A52-3F1E-4C55-9A43-2F1A3F0F6B11'), false);
});

test('a review job carries the rejected findings with the feature rejected (REV-95)', () => {
  const rejected = [{ path: 'src/a.ts', line: 7, title: 'The port is not validated', category: 'bug', severity: 'major', status: 'dismissed', reason: 'the schema validates it', commit: SHA }];
  assert.deepEqual(parseJob({ ...job(), rejected }), { ok: true, value: { ...job(), rejected } });
  assert.equal(parseJob({ ...job(), rejected: [{ ...rejected[0], reason: null, status: 'wontfix' }] }).ok, true);
  assert.equal(parseJob({ ...job(), rejected: [{ ...rejected[0], status: 'open' }] }).ok, false);
  assert.equal(parseJob({ ...job(), rejected: [{ ...rejected[0], category: 'style' }] }).ok, false);
  assert.equal(parseJob({ ...job(), rejected: [{ ...rejected[0], reason: 'x'.repeat(501) }] }).ok, false);
  assert.equal(parseJob({ ...job(), rejected: [{ ...rejected[0], commit: 'abc' }] }).ok, false);
  assert.equal(parseJob({ ...job(), rejected: Array.from({ length: 51 }, () => rejected[0]) }).ok, false);
  assert.ok(FEATURES.includes('rejected'));
  const { severity: _s, ...withoutSeverity } = rejected[0]!;
  assert.equal(parseJob({ ...job(), rejected: [withoutSeverity] }).ok, true, 'a service of REV-95 sends no severity');
  assert.equal(parseJob({ ...job(), rejected: [{ ...rejected[0], severity: 'huge' }] }).ok, false);
});

test('a review job carries the earlier findings with the feature earlier, and a finding may follow one by its key (REV-99)', () => {
  const findings = [{ key: 'abcdef012345', path: 'src/a.ts', line: 7, title: 'The port is not validated', severity: 'major', category: 'bug', status: 'fixed', reason: null, commit: SHA }];
  const earlier = { findings, last: { head: SHA, score: 4 } };
  assert.deepEqual(parseJob({ ...job(), earlier }), { ok: true, value: { ...job(), earlier } });
  for (const status of ['open', 'dismissed', 'wontfix', 'stale']) assert.equal(parseJob({ ...job(), earlier: { findings: [{ ...findings[0], status }], last: null } }).ok, true);
  assert.equal(parseJob({ ...job(), earlier: { findings: [{ ...findings[0], key: 'ABCDEF012345' }], last: null } }).ok, false);
  assert.equal(parseJob({ ...job(), earlier: { findings: [{ ...findings[0], status: 'gone' }], last: null } }).ok, false);
  assert.equal(parseJob({ ...job(), earlier: { findings, last: { head: SHA, score: 6 } } }).ok, false);
  assert.equal(parseJob({ ...job(), earlier: { findings: Array.from({ length: 101 }, () => findings[0]), last: null } }).ok, false);
  assert.ok(FEATURES.includes('earlier'));
  const f = review().findings[0]!;
  const done = (follows: string) => ({ outcome: 'done', attempt: 1, review: { ...review(), findings: [{ ...f, follows }] } });
  assert.equal(parseResultRequest(done('abcdef012345')).ok, true);
  assert.equal(parseResultRequest(done('E1')).ok, false);
});

test('a review job carries the last reviewed commit with the feature reviewed, and a finding may say that its code was read (REV-100)', () => {
  assert.equal(parseJob({ ...job(), reviewed: SHA }).ok, true);
  assert.equal(parseJob({ ...job(), reviewed: null }).ok, true);
  assert.equal(parseJob({ ...job(), reviewed: 'abc' }).ok, false);
  assert.ok(FEATURES.includes('reviewed'));
  const f = review().findings[0]!;
  assert.equal(parseResultRequest({ outcome: 'done', attempt: 1, review: { ...review(), findings: [{ ...f, seen: true }] } }).ok, true);
  assert.equal(parseResultRequest({ outcome: 'done', attempt: 1, review: { ...review(), findings: [{ ...f, seen: 'yes' }] } }).ok, false);
});

test('a finding may carry a patch, with the feature patch, and a finding without one stays valid (REV-104)', () => {
  assert.ok(FEATURES.includes('patch'));
  const f = review().findings[0]!;
  const done = (patch: unknown) => ({ outcome: 'done', attempt: 1, review: { ...review(), findings: [{ ...f, patch }] } });
  assert.equal(parseResultRequest(done('--- a/a.ts\n+++ b/a.ts\n@@ -2 +2 @@\n-a\n+b')).ok, true);
  assert.equal(parseResultRequest(done(42)).ok, false);
  assert.equal(parseResultRequest(done('x'.repeat(20_001))).ok, false);
  assert.equal(parseResultRequest({ outcome: 'done', attempt: 1, review: review() }).ok, true);
});

test('a review may carry the answered threads that the model called refuted, with the feature refuted (REV-96)', () => {
  assert.ok(FEATURES.includes('refuted'));
  const done = (refutedThreads: unknown) => ({ outcome: 'done', attempt: 1, review: { ...review(), refutedThreads } });
  assert.equal(parseResultRequest(done(['PRRT_kwDO71'])).ok, true);
  assert.equal(parseResultRequest(done([])).ok, true);
  assert.equal(parseResultRequest(done([''])).ok, false);
  assert.equal(parseResultRequest(done(['x'.repeat(101)])).ok, false);
  assert.equal(parseResultRequest(done(Array.from({ length: 21 }, (_, i) => `PRRT_${i}`))).ok, false);
  assert.equal(parseResultRequest(done('PRRT_kwDO71')).ok, false);
});

test('KNT-161. a job carries a fallback provider, and a review says that it answered', () => {
  assert.ok(parseClaimRequest({ hasProviderKey: true, features: ['providers', 'models', 'fallback-provider'], ownProvider: null }).ok);
  const id = '0b9c4a52-3f1e-4c55-9a43-2f1a3f0f6b11';
  const models = { provider: 'service', model: 'anthropic/claude-sonnet-5.5', fallback: null, fallbackProvider: { provider: id, model: 'claude-sonnet-5-5' } };
  assert.deepEqual(parseJob({ ...job(), models }), { ok: true, value: { ...job(), models } });
  assert.ok(parseJob({ ...job(), models: { ...models, fallbackProvider: null } }).ok);
  assert.equal(parseJob({ ...job(), models: { ...models, fallbackProvider: { provider: 'anthropic', model: 'm' } } }).ok, false);
  assert.equal(parseJob({ ...job(), models: { ...models, fallbackProvider: { provider: id } } }).ok, false);
  const fellBack = { from: id, resetAt: '2026-12-01T00:00:00Z' };
  assert.ok(parseResultRequest({ outcome: 'done', attempt: 1, review: { ...review(), fellBack } }).ok);
  assert.ok(parseResultRequest({ outcome: 'done', attempt: 1, review: { ...review(), fellBack: { from: 'service', resetAt: null } } }).ok);
  assert.equal(parseResultRequest({ outcome: 'done', attempt: 1, review: { ...review(), fellBack: { from: id, resetAt: 'tomorrow' } } }).ok, false);
});

test('a review may carry its questions, with the feature questions (KNT-153)', () => {
  assert.ok(FEATURES.includes('questions'));
  const done = (questions: unknown) => ({ outcome: 'done', attempt: 1, review: { ...review(), questions } });
  assert.equal(parseResultRequest(done([{ path: 'a.ts', question: 'Does every caller still get a 200?' }])).ok, true);
  assert.equal(parseResultRequest(done([])).ok, true);
  assert.equal(parseResultRequest({ outcome: 'done', attempt: 1, review: review() }).ok, true, 'no question: no key');
  assert.equal(parseResultRequest(done([{ path: 'a.ts' }])).ok, false);
  assert.equal(parseResultRequest(done([{ path: 'a.ts', question: 'x'.repeat(2001) }])).ok, false);
  assert.equal(parseResultRequest(done(Array.from({ length: 21 }, () => ({ path: '', question: 'Q?' })))).ok, false);
});

const rescoreJob = (): Job => ({
  ...job(),
  kind: 'rescore',
  rescore: {
    review: { score: 2, rawScore: 4, scoreCap: null, risk: 'One P1 on the sum.' },
    open: [{ path: 'src/b.ts', line: 3, severity: 'minor', confidence: 60, title: 'A name', blocking: false }],
    rejected: [{ key: '0123456789ab', path: 'src/a.ts', line: 12, severity: 'major', title: 'The sum subtracts', scenario: 's', fix: 'f', reason: 'The caller negates it.' }],
  },
});

test('KNT-212. a rescore job carries the review, its open findings and the rejected ones; a review may carry its raw score', () => {
  assert.ok(FEATURES.includes('raw-score'));
  assert.deepEqual(parseClaimRequest({ hasProviderKey: true, kinds: ['review', 'resolve', 'rescore'] }).ok, true);
  assert.deepEqual(parseJob(rescoreJob()), { ok: true, value: rescoreJob() });
  const bad = rescoreJob() as any;
  bad.rescore.review.rawScore = 6;
  assert.equal(parseJob(bad).ok, false);
  const tooMany = rescoreJob() as any;
  tooMany.rescore.rejected = Array.from({ length: 21 }, () => tooMany.rescore.rejected[0]);
  assert.equal(parseJob(tooMany).ok, false);

  assert.ok(parseResultRequest({ outcome: 'done', attempt: 1, review: { ...review(), rawScore: 4, scoreCap: 3 } }).ok);
  assert.ok(parseResultRequest({ outcome: 'done', attempt: 1, review: { ...review(), rawScore: 4, scoreCap: null } }).ok);
  assert.equal(parseResultRequest({ outcome: 'done', attempt: 1, review: { ...review(), rawScore: 0 } }).ok, false);
  // KNT-218. A critical change that the review did not verify.
  const humanReview = { areas: ['auth'], files: ['apps/gateway/session.ts'], missing: ['roles'] };
  assert.ok(parseResultRequest({ outcome: 'done', attempt: 1, review: { ...review(), humanReview } }).ok);
  assert.equal(parseResultRequest({ outcome: 'done', attempt: 1, review: { ...review(), humanReview: { ...humanReview, missing: ['owner'] } } }).ok, false);
  assert.equal(parseResultRequest({ outcome: 'done', attempt: 1, review: { ...review(), humanReview: null } }).ok, false, 'absent, never null');

  const rescored = {
    outcome: 'rescored',
    attempt: 1,
    rescore: {
      level: 'lite',
      head: SHA,
      model: 'anthropic/claude-haiku-5.5',
      provider: 'Anthropic',
      costUsd: 0.001,
      promptTokens: 900,
      completionTokens: 100,
      from: 2,
      score: 4,
      sentence: 'The caller negates the sum.',
      rejections: [{ key: '0123456789ab', holds: true, why: 'Line 40 negates it.' }],
    },
  };
  assert.deepEqual(parseResultRequest(rescored), { ok: true, value: rescored });
  assert.equal(parseResultRequest({ ...rescored, rescore: { ...rescored.rescore, score: 6 } }).ok, false);
  assert.equal(parseResultRequest({ ...rescored, rescore: { ...rescored.rescore, rejections: [{ key: 'x', holds: true, why: '' }] } }).ok, false);
});
