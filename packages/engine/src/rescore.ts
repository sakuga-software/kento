// KNT-212. A `reject` scores the last review again: the pack of the rejected findings with their code,
// the answer schema, and the bounds of the new score. The runner and the service apply the same bounds.
import type { RescoreInput } from '../../protocol/src/index.ts';
import { scoreOf } from './findings.ts';
import { git } from './git.ts';
import { cut } from './threads.ts';

/** The lines of code on each side of the line of a rejected finding. */
export const RESCORE_CODE_RADIUS = 30;
// A minified or generated line can hold thousands of characters.
const MAX_CODE_LINE_CHARS = 400;
// The scenario and the fix of a finding: 20 findings stay a short message for a cheap model.
const MAX_TEXT_CHARS = 2000;
/** The highest score of a review whose score before the caps is not known: a runner of an earlier release. */
export const UNKNOWN_RAW_CEILING = 4;
/** The highest score while a blocking finding stays open, as `score()` of findings.ts. */
export const BLOCKING_CEILING = 2;

export const RESCORE_SCHEMA = {
  type: 'object',
  properties: {
    rejections: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          holds: { type: 'boolean' },
          why: { type: 'string' },
        },
        required: ['id', 'holds', 'why'],
        additionalProperties: false,
      },
    },
    score: { type: 'integer' },
    sentence: { type: 'string' },
  },
  required: ['rejections', 'score', 'sentence'],
  additionalProperties: false,
};

/** The answer of the model: for each rejection (the key of its finding), whether its cause holds. */
export type RescoreAnswer = { rejections: { id: string; holds: boolean; why: string }[]; score: number; sentence: string };

/**
 * The message that the model reads: the review, its findings still open, then each rejected finding
 * with its cause and the code around its line at the head.
 */
export function rescorePack(repo: string, head: string, input: RescoreInput): string {
  const { review, open, rejected } = input;
  const parts = [`# The review at the head ${head.slice(0, 9)}\n\nScore: ${review.score}/5\n\nRisk: ${review.risk}\n`];
  parts.push('\n# The findings still open\n\n');
  if (!open.length) parts.push('None.\n');
  for (const f of open) {
    parts.push(`- ${f.severity}, confidence ${f.confidence}, ${f.blocking ? 'blocking' : 'not blocking'}: ${f.title} (\`${f.path}:${f.line}\`)\n`);
  }
  parts.push('\n# The rejected findings\n');
  for (const f of rejected) {
    parts.push(`\n## Finding ${f.key}\n\n${f.severity}: ${f.title} (\`${f.path}:${f.line}\`)\n\n### Scenario\n\n${cut(f.scenario, MAX_TEXT_CHARS)}\n\n### Fix\n\n${cut(f.fix, MAX_TEXT_CHARS)}\n`);
    parts.push(`\n### The cause of the rejection\n\n${f.reason}\n`);
    parts.push(codeAround(repo, head, f.path, f.line));
  }
  return parts.join('');
}

function codeAround(repo: string, head: string, path: string, line: number): string {
  let lines: string[];
  try {
    lines = git(repo, 'show', `${head}:${path}`).split('\n');
  } catch {
    return '\n### The code now\n\nThe file does not exist at the head.\n';
  }
  const start = Math.max(1, line - RESCORE_CODE_RADIUS);
  const end = Math.min(lines.length, line + RESCORE_CODE_RADIUS);
  const code = lines.slice(start - 1, end).map((l, i) => `${start + i}| ${cut(l, MAX_CODE_LINE_CHARS)}`).join('\n');
  return `\n### The code now, lines ${start}-${end}\n\n\`\`\`\n${code}\n\`\`\`\n`;
}

/**
 * The bounds of the score that the model gives. The prompt states them too, but only this function
 * decides:
 *
 * - The new score is never lower than the score of the review.
 * - Without a rejection whose cause holds, the score does not change.
 * - A blocking finding still open keeps the score at BLOCKING_CEILING at most.
 * - The new score is never higher than the score of the review before its caps (`rawScore`), nor
 *   than `scoreCap`. An unknown `rawScore` gives UNKNOWN_RAW_CEILING.
 *
 * `held`: the keys of the rejected findings of the input whose cause holds, as the model said.
 */
export function boundedScore(input: Pick<RescoreInput, 'review' | 'open' | 'rejected'>, answer: Pick<RescoreAnswer, 'rejections' | 'score'>): { score: number; held: string[] } {
  const keys = new Set(input.rejected.map((f) => f.key));
  const held = [...new Set((answer.rejections ?? []).filter((r) => r?.holds === true && keys.has(r.id)).map((r) => r.id))];
  const before = input.review.score;
  if (!held.length) return { score: before, held };
  const ceilings = [input.review.rawScore ?? UNKNOWN_RAW_CEILING];
  if (input.review.scoreCap !== null) ceilings.push(input.review.scoreCap);
  if (input.open.some((f) => f.blocking)) ceilings.push(BLOCKING_CEILING);
  const said = scoreOf(Number(answer.score) || before);
  return { score: Math.max(before, Math.min(said, ...ceilings)), held };
}
