import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { findingKey, type Answer, type Finding, type Usage } from '../src/index.ts';
import { suggestionRange, verdict, type Anchors } from '../src/findings.ts';
import { descriptionBlock, fileCommentBody, humanReviewNote, icon, inlineBody, reviewBody, shortId, toCheck, variantReplyBody, withBlock, withBlockScore, type Icons } from '../src/render.ts';
import { LEVEL_COST_CENTS, levelCost } from '../src/levels.ts';

const finding: Finding = {
  path: 'src/auth.ts',
  start_line: 12,
  line: 12,
  severity: 'major',
  category: 'security',
  confidence: 90,
  title: 'The expired token passes',
  scenario: 'A token that expired one hour ago opens the session.',
  fix: 'Compare exp with Date.now().',
  suggestion: '',
};
const answer = {
  confidence_score: 2,
  summary: 'The PR changes the check of the token.',
  risk: 'An expired token passes.',
  findings: [finding],
  not_reviewed: [],
  diagram: '',
  deeper_review: { recommended: true, reason: 'the change touches the check of the tokens.' },
} as unknown as Answer;
const anchors = () => 12;
const usage: Usage = { model: 'anthropic/claude-haiku-5.5', cost: 0.0112, cost_source: 'table' };
const BASE = 'https://review.test/assets/pr/';
const images: Icons = { base: BASE };
const kento = { by: 'Kentō', handle: '@kento-review', icons: images };
const picture = (name: string, alt: string, height = 20) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="${BASE}${name}-dark.v2.svg"><img alt="${alt}" src="${BASE}${name}.v2.svg" height="${height}" align="top"></picture>`;

test('the body of a review by Kentō names its command and the cost of each level', () => {
  assert.equal(
    reviewBody(answer, anchors, 'lite', usage, kento),
    [
      '<!-- sakuga-review:summary -->',
      `**Confidence score: 2/5** · ${picture('blocking', 'Blocking')} 1 blocking issue · An expired token passes.`,
      '',
      `${picture('warning', 'To check')} **A deeper review is advised:** the change touches the check of the tokens.`,
      'Comment `@kento-review balanced` (10 to 20 cents) or `@kento-review heavy` (30 to 50 cents).',
      '',
      '<sub>Kentō · Level `lite` · `anthropic/claude-haiku-5.5` · $0.011 · The summary, the diagram and the list of findings are at the end of the PR description.</sub>',
    ].join('\n'),
  );
});

test('the body of a review by the Action keeps the command of the Action', () => {
  const body = reviewBody(answer, anchors, 'lite', usage);
  assert.match(body, /^Comment `@sakuga-review review balanced` \(10 to 20 cents\) or `@sakuga-review review heavy` \(30 to 50 cents\)\.$/m);
  assert.match(body, /^<sub>Level `lite`/m);
});

test('the block of the description by Kentō carries its name, and the markers that the next review reads', () => {
  const context = { count: 2, head: '1'.repeat(40), subject: 'fix(auth): check the expiry', commitUrl: `https://github.com/o/n/commit/${'1'.repeat(40)}`, level: 'lite' as const };
  const block = descriptionBlock(answer, [{ finding, url: 'https://github.com/o/n/pull/1#discussion_r1' }], [], 1, usage, anchors, { ...context, poster: kento });
  assert.match(block, /^<!-- sakuga-review:start -->\n/);
  assert.ok(block.includes(`\n<h2>Kentō · Confidence score: 2/5 ${picture('gauge-2', '2/5', 26)}</h2>\n`));
  assert.match(block, /^Comment `@kento-review balanced` \(10 to 20 cents\) or `@kento-review heavy` \(30 to 50 cents\)\.$/m);
  assert.match(block, /^1 finding of an earlier review does not show anymore\. Its thread can be resolved\.$/m);
  assert.match(block, /^<sub>Reviews \(2\) · Last reviewed commit: \[fix\(auth\): check the expiry\]\(https:\/\/github\.com\/o\/n\/commit\/1{40}\) · Kentō · Level `lite`/m);
  assert.match(block, /<!-- sakuga-review:count 2 -->\n<!-- sakuga-review:end -->$/);
  assert.doesNotMatch(block, /Sakuga Review|revue|🔍/);
  assert.match(descriptionBlock(answer, [], [], 0, usage, anchors, context), /^<h2>Sakuga Review · Confidence score: 2\/5<\/h2>$/m);
});

test('the block of Kentō ends with one line that lists its commands and links their page (REV-105)', () => {
  const docsUrl = 'https://review.sakuga.dev/docs/commands';
  const context = { count: 1, head: '1'.repeat(40), subject: 's', commitUrl: `https://github.com/o/n/commit/${'1'.repeat(40)}`, level: 'lite' as const, poster: kento, docsUrl };
  const line =
    '<sub>Kentō commands: `@kento-review [lite|balanced|heavy]` · `@kento-review resolve` · `@kento-review reject <kind>: <cause>` (in a thread) or `reject #<id> <kind>: <cause>` · `@kento-review feedback <opinion>` · [Kentō commands](https://review.sakuga.dev/docs/commands)</sub>';
  const first = descriptionBlock(answer, [{ finding, url: null }], [], 0, usage, anchors, context);
  assert.ok(first.endsWith(`${line}\n\n<!-- sakuga-review:count 1 -->\n<!-- sakuga-review:end -->`));
  // A later review writes its block in place of the earlier one: the line stays unique.
  const body = withBlock(withBlock('The text of the author.', first), descriptionBlock(answer, [], [], 1, usage, anchors, { ...context, count: 2 }));
  assert.equal(body.split(line).length - 1, 1);
  assert.ok(body.startsWith('The text of the author.\n\n<!-- sakuga-review:start -->'));
  // Without the page, or for the Action, the block lists no command.
  for (const other of [{ ...context, docsUrl: null }, { ...context, poster: undefined }]) {
    assert.doesNotMatch(descriptionBlock(answer, [], [], 0, usage, anchors, other), /Kentō commands/);
  }
});

test('a finding shows its short id in its comment and in the list of the description (REV-93)', () => {
  const id = `#${findingKey(finding).slice(0, 6)}`;
  assert.equal(shortId(finding), id);
  assert.match(id, /^#[0-9a-f]{6}$/);
  const body = inlineBody(finding, false);
  assert.equal(body.split('\n')[0]!.endsWith(`**The expired token passes** \`${id}\``), true);
  // The hidden key stays whole: the next review reads it back.
  assert.match(body, new RegExp(`<!-- sakuga-review:finding ${findingKey(finding)} -->`));
  const context = { count: 1, head: '1'.repeat(40), subject: 's', commitUrl: `https://github.com/o/n/commit/${'1'.repeat(40)}`, level: 'lite' as const };
  const withThread = descriptionBlock(answer, [{ finding, url: 'https://github.com/o/n/pull/1#discussion_r1' }], [], 0, usage, anchors, context);
  assert.match(withThread, new RegExp(`^1\\. .*\\*\\*The expired token passes\\*\\* \`${id}\` \`src/auth\\.ts:12\``, 'm'));
  const withoutThread = descriptionBlock(answer, [{ finding, url: null }], [], 0, usage, () => null, context);
  assert.match(withoutThread, new RegExp(`^1\\. .*\`${id}\``, 'm'));
});

test('a P0 or P1 that does not block has a mark next to its priority (REV-103)', () => {
  const first = (f: Finding) => inlineBody(f, false, null, images).split('\n')[0]!;
  assert.doesNotMatch(first(finding), /to check|to consider/);
  assert.ok(first({ ...finding, confidence: 69 }).startsWith(`${picture('p1', 'P1')} ${picture('security', 'security')} ${picture('to-check', 'to check')} **`));
  assert.ok(first({ ...finding, seen: true }).includes(`${picture('to-consider', 'to consider')} **`));
  assert.ok(first({ ...finding, seen: true, confidence: 50 }).includes(`${picture('to-consider', 'to consider')} **`));
  assert.doesNotMatch(first({ ...finding, severity: 'minor', confidence: 50 }), /to check/);
});

test('the comment on a file links the lines of its finding, then gives the comment of the finding (REV-103)', () => {
  const body = fileCommentBody({ ...finding, start_line: 10 }, 'https://github.com/o/n/blob/abc/src/auth.ts#L10-L12');
  assert.ok(body.startsWith('Outside the diff of the PR: [`src/auth.ts:10-12`](https://github.com/o/n/blob/abc/src/auth.ts#L10-L12)\n\n'));
  assert.ok(body.endsWith(inlineBody({ ...finding, start_line: 10 }, false)));
});

test('the comment of a finding names the `reject` command of the service that posts it (REV-127)', () => {
  const docs = 'https://kento.example.com/docs/commands';
  assert.match(inlineBody(finding, false, docs), /Reply `@kento-review reject <kind>: <cause>` in this thread/);
  assert.match(inlineBody(finding, false, docs, 'emoji', '@acme-review'), /Reply `@acme-review reject <kind>: <cause>` in this thread/);
  const onFile = fileCommentBody(finding, 'https://github.com/o/n/blob/abc/src/auth.ts#L12', docs, 'emoji', '@acme-review');
  assert.match(onFile, /Reply `@acme-review reject <kind>: <cause>`/);
  assert.doesNotMatch(onFile, /kento-review/);
});

test('the cost of a level reads as a range of cents', () => {
  assert.equal(levelCost('lite'), 'about 1 cent');
  assert.equal(levelCost('balanced'), '10 to 20 cents');
  assert.equal(levelCost('heavy'), '30 to 50 cents');
});

test('the prompt gives the model the same ratio of cost as LEVEL_COST_CENTS', () => {
  const prompt = readFileSync(join(import.meta.dirname, '..', 'prompts', 'review.md'), 'utf8');
  const lite = LEVEL_COST_CENTS.lite[0];
  const low = LEVEL_COST_CENTS.balanced[0] / lite;
  const high = LEVEL_COST_CENTS.heavy[1] / lite;
  assert.match(prompt.replace(/\s+/g, ' '), new RegExp(`for ${low} to ${high} times the cost of this review`));
});

const patch = '--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -12 +12 @@\n-  return true;\n+  return exp > Date.now();';

test('a thread shows the patch of a finding under its fix, and an applicable suggestion wins over it (REV-104)', () => {
  const withPatch = { ...finding, patch };
  assert.match(inlineBody(withPatch, false), /\*\*Fix:\*\* Compare exp with Date\.now\(\)\.\n\n```diff\n--- a\/src\/auth\.ts\n[\s\S]*\+  return exp > Date\.now\(\);\n```\n/);
  const both = inlineBody({ ...withPatch, suggestion: '  return exp > Date.now();' }, true);
  assert.match(both, /```suggestion\n  return exp > Date\.now\(\);\n```/);
  assert.doesNotMatch(both, /```diff/);
  assert.doesNotMatch(inlineBody({ ...finding, patch: Array.from({ length: 41 }, () => '+x').join('\n') }, false), /```diff/);
});

test('a finding without a thread shows its patch in the description, in a details block (REV-104)', () => {
  const context = { count: 1, head: '1'.repeat(40), subject: 's', commitUrl: `https://github.com/o/n/commit/${'1'.repeat(40)}`, level: 'lite' as const };
  const withPatch = { ...finding, patch };
  const block = descriptionBlock({ ...answer, findings: [withPatch] }, [{ finding: withPatch, url: null }], [], 0, usage, () => null, context);
  assert.match(
    block,
    /Compare exp with Date\.now\(\)\.\n\n {3}<details><summary>Fix<\/summary>\n\n {3}```diff\n {3}--- a\/src\/auth\.ts\n {3}\+\+\+ b\/src\/auth\.ts\n {3}@@ -12 \+12 @@\n {3}- {2}return true;\n {3}\+ {2}return exp > Date\.now\(\);\n {3}```\n {3}<\/details>\n/,
  );
  const threaded = descriptionBlock({ ...answer, findings: [withPatch] }, [{ finding: withPatch, url: 'https://github.com/o/n/pull/1#discussion_r1' }], [], 0, usage, anchors, context);
  assert.doesNotMatch(threaded, /```diff/);
});

test('a finding whose patch is not a diff shows no Fix block, in the description or in its thread (KNT-159)', () => {
  const context = { count: 1, head: '1'.repeat(40), subject: 's', commitUrl: `https://github.com/o/n/commit/${'1'.repeat(40)}`, level: 'lite' as const };
  const placeholder = { ...finding, patch: 'follows' };
  const block = descriptionBlock({ ...answer, findings: [placeholder] }, [{ finding: placeholder, url: null }], [], 0, usage, () => null, context);
  assert.match(block, /\*\*Fix:\*\* Compare exp with Date\.now\(\)\./, 'the fix text stays');
  assert.doesNotMatch(block, /<summary>Fix<\/summary>|```diff|follows/);
  assert.doesNotMatch(inlineBody(placeholder, false), /```diff|follows/);
});

test('a finding whose suggestion is a placeholder gets no suggestion block in its thread (KNT-159)', () => {
  const placeholder = { ...finding, suggestion: 'follows' };
  const range = suggestionRange(placeholder, new Map([['src/auth.ts', new Set([12])]]));
  assert.equal(range, null);
  assert.doesNotMatch(inlineBody(placeholder, range !== null), /```suggestion|follows/);
});

// REV-106. Every text that a review posts, for each priority and each mark.
function everyText(icons: Icons): string[] {
  const findings: Finding[] = [
    { ...finding, severity: 'critical' },
    finding,
    { ...finding, confidence: 60 },
    { ...finding, seen: true },
    { ...finding, severity: 'minor', category: 'bug' as const },
  ];
  const full = { ...answer, findings, not_reviewed: ['src/big.ts: more than 400 changed lines'] } as Answer;
  const poster = icons === 'emoji' ? undefined : { ...kento, icons };
  const context = { count: 1, head: '1'.repeat(40), subject: 's', commitUrl: `https://github.com/o/n/commit/${'1'.repeat(40)}`, level: 'lite' as const, poster };
  const links = findings.map((f, i) => ({ finding: f, url: i % 2 ? null : `https://github.com/o/n/pull/1#discussion_r${i}` }));
  return [
    reviewBody(full, anchors, 'lite', usage, poster, true),
    reviewBody({ ...full, findings: [{ ...finding, confidence: 60 }] }, anchors, 'lite', usage, poster),
    reviewBody({ ...full, findings: [{ ...finding, severity: 'minor' }] }, anchors, 'lite', usage, poster),
    descriptionBlock(full, links, ['dist/app.js: generated or binary file'], 1, usage, anchors, context),
    ...findings.flatMap((f) => [
      inlineBody(f, false, 'https://review.test/docs', icons),
      fileCommentBody(f, 'https://github.com/o/n/blob/abc/a.ts#L1', null, icons),
      variantReplyBody(f, '2'.repeat(40), 'fixed', icons),
    ]),
    ...(['resolved', 'to-resolve', 'stays-open'] as const).map((name) => icon(name, icons)),
  ];
}

const EMOJI = /\p{Extended_Pictographic}/u;

test('every image of a review has an alt, an absolute URL and a dark variant (REV-106)', () => {
  const all = everyText(images).join('\n');
  const pictures = all.match(/<picture>.*?<\/picture>/g) ?? [];
  assert.ok(pictures.length > 20);
  for (const p of pictures) {
    assert.match(
      p,
      /^<picture><source media="\(prefers-color-scheme: dark\)" srcset="https:\/\/review\.test\/assets\/pr\/[a-z0-9-]+-dark\.v2\.svg"><img alt="[^"]+" src="https:\/\/review\.test\/assets\/pr\/[a-z0-9-]+\.v2\.svg" height="(20|26)" align="top"><\/picture>$/,
    );
  }
  assert.equal(all.match(/<img /g)!.length, pictures.length, 'every image is in a picture');
  assert.doesNotMatch(all, /shields\.io/);
});

test('a review of the service shows no emoji, with images or with text only (REV-106)', () => {
  for (const icons of [images, 'text'] as const) {
    for (const text of everyText(icons)) assert.doesNotMatch(text, EMOJI, text);
  }
  const text = everyText('text').join('\n');
  assert.doesNotMatch(text, /<img|<picture/);
  assert.match(text, /^`P1` `security` `to check` \*\*/m);
  assert.match(text, /^<h2>Kentō · Confidence score: 2\/5<\/h2>$/m);
  assert.match(text, /<a href="https:\/\/github\.com\/o\/n\/pull\/1#discussion_r0">`Thread`<\/a>/);
});

test('the Action keeps its emojis, and shows no image (REV-106)', () => {
  const text = everyText('emoji').join('\n');
  assert.doesNotMatch(text, /<img|<picture|shields\.io/);
  assert.match(text, /⛔ 2 blocking issues/);
  assert.match(text, /<a href="[^"]+">▶<\/a>/);
});

test('the head of a review: blocking, else points to check, else nothing blocks (REV-106)', () => {
  const head = (findings: Finding[], raised = false, lines: Anchors = anchors) =>
    reviewBody({ ...answer, findings } as Answer, lines, 'lite', usage, kento, raised).split('\n')[1]!;
  const p1At60 = { ...finding, confidence: 60 };
  const p2 = { ...finding, severity: 'minor' as const, category: 'bug' as const };
  assert.ok(head([finding, p1At60, p2]).includes(`· ${picture('blocking', 'Blocking')} 1 blocking issue ·`));
  assert.ok(head([p1At60, p2]).includes(`· ${picture('warning', 'To check')} 1 issue to check ·`));
  assert.ok(head([p1At60, { ...p1At60, line: 40 }]).includes(' 2 issues to check ·'));
  // A P1 outside the diff gets a comment on its file, and does not block.
  assert.ok(head([finding], false, () => null).includes(' 1 issue to check ·'));
  assert.ok(head([p2]).includes(`· ${picture('ok', 'Nothing blocking')} Nothing blocking ·`));
  // A P1 to consider counts only when the review gives it a thread.
  assert.ok(head([{ ...finding, seen: true }, p2]).includes(' Nothing blocking ·'));
  assert.ok(head([{ ...finding, seen: true }, p2], true).includes(' 1 issue to check ·'));
  assert.equal(toCheck({ ...answer, findings: [finding, p1At60, p2] } as Answer, anchors, false), 1);
  // The warning is for a point to check: a review with P2 findings only, and no advice, has none.
  const quiet = reviewBody({ ...answer, findings: [p2], deeper_review: { recommended: false, reason: '' } } as Answer, anchors, 'lite', usage, kento);
  assert.doesNotMatch(quiet, /avertissement/);
  assert.equal(head([], false), `**Confidence score: 2/5** · ${picture('ok', 'Nothing blocking')} Nothing blocking · An expired token passes.`);
});

test('KNT-212. a rescore changes the score of the block of its head: the text and the gauge of the title only', () => {
  const head = '1'.repeat(40);
  const context = { count: 2, head, subject: 'fix(auth): check the expiry', commitUrl: `https://github.com/o/n/commit/${head}`, level: 'lite' as const, poster: kento };
  const block = descriptionBlock(answer, [{ finding, url: null }], [], 0, usage, anchors, context);
  const body = `The author's text with gauge-2 and 2/5.\n\n${block}`;
  const changed = withBlockScore(body, head, 4)!;
  assert.ok(changed.includes(`\n<h2>Kentō · Confidence score: 4/5 ${picture('gauge-4', '4/5', 26)}</h2>\n`));
  assert.ok(changed.startsWith("The author's text with gauge-2 and 2/5."));
  assert.equal(changed.replace(/<h2>.*<\/h2>/, ''), body.replace(/<h2>.*<\/h2>/, ''));
  assert.match(withBlockScore(withBlock('', descriptionBlock(answer, [], [], 0, usage, anchors, { ...context, poster: undefined })), head, 3)!, /^<h2>Sakuga Review · Confidence score: 3\/5<\/h2>$/m);
  assert.equal(withBlockScore(body, '2'.repeat(40), 4), null, 'the block of another head');
  assert.equal(withBlockScore('No block.', head, 4), null);
});

test('KNT-218. a critical change that the review did not verify: the score of the model, and a note that a person must review it', () => {
  const head = '1'.repeat(40);
  const context = { count: 1, head, subject: 'feat(api): check the access', commitUrl: `https://github.com/o/n/commit/${head}`, level: 'balanced' as const, poster: kento };
  const held = {
    ...answer,
    confidence_score: 4,
    findings: [],
    humanReview: { areas: ['auth', 'access'], files: ['src/auth/session.ts', 'src/auth/guard.ts', 'a.ts', 'b.ts', 'c.ts'], missing: ['roles'] },
  } as Answer;
  const note =
    '**A person must review this pull request, so Kentō does not approve it.** It changes authentication and access control ' +
    '(`src/auth/session.ts`, `src/auth/guard.ts`, `a.ts` and 2 more), and the review did not name the user role that it checked, or why no role applies.';
  const body = reviewBody(held, anchors, 'balanced', usage, kento);
  assert.match(body, /^\*\*Confidence score: 4\/5\*\* · [^\n]*Review by a person required · /m);
  assert.ok(body.includes(note), body);
  assert.doesNotMatch(body, /before the cap/);
  assert.equal(verdict(held, anchors, 'balanced'), 'COMMENT');
  const block = withBlock('', descriptionBlock(held, [], [], 0, usage, anchors, context));
  assert.ok(block.includes(`<h2>Kentō · Confidence score: 4/5 ${picture('gauge-4', '4/5', 26)}</h2>`));
  assert.ok(block.includes(note));
  // What the review did not name.
  const paths = humanReviewNote({ areas: ['ci'], files: ['.github/workflows/ci.yml'], missing: ['paths'] });
  assert.match(paths, /It changes CI \(`\.github\/workflows\/ci\.yml`\), and the review did not name the files, routes or endpoints that it checked\.$/);
  assert.match(paths, /so Sakuga Review does not approve it/);
  assert.match(humanReviewNote({ areas: ['ci'], files: ['x.yml'], missing: ['paths', 'roles'] }, kento), /did not name the files and the roles that it checked\.$/);
  // No note without the field.
  assert.doesNotMatch(reviewBody({ ...held, humanReview: null }, anchors, 'balanced', usage, kento), /A person must review|by a person/);
  // A risk with nothing more than the areas is empty: no separator.
  assert.match(reviewBody({ ...held, risk: '' }, anchors, 'balanced', usage, kento), /^\*\*Confidence score: 4\/5\*\* · [^\n]*Review by a person required\n/m);
  assert.doesNotMatch(withBlock('', descriptionBlock({ ...held, risk: '' }, [], [], 0, usage, anchors, context)), /<\/h2>\n\n\n/);
  // A rescore changes the score and keeps the note. A block of an earlier release loses its note of the cap.
  const lowered = withBlockScore(block, head, 2)!;
  assert.ok(lowered.includes(`Confidence score: 2/5 ${picture('gauge-2', '2/5', 26)}`));
  assert.ok(lowered.includes(note));
  const old = block.replace('Confidence score: 4/5 ', 'Confidence score: 3/5 (4/5 before the cap) ');
  assert.ok(withBlockScore(old, head, 3)!.includes(`<h2>Kentō · Confidence score: 3/5 ${picture('gauge-3', '3/5', 26)}</h2>`));
  assert.doesNotMatch(withBlockScore(old, head, 3)!, /before the cap/);
});
