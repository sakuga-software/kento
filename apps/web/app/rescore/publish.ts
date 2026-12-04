// KNT-212. The publication of a `rescore` job on GitHub. The score of the review goes up only within
// the bounds of the engine, read again from the database at this moment: the runner of an org does
// not decide the score alone. When the score changes, the label, the block of the description and the
// check show the new score, and one reply goes in the thread of a rejected finding. When it does not
// change, nothing is posted.
import { boundedScore } from '@kento-review/engine/rescore'
import { withBlockScore } from '@kento-review/engine/render'
import type { RescorePayload } from '@kento-review/protocol'
import type postgres from 'postgres'

import type { GitHub } from '../publish/github.ts'
import { checkName, setScoreLabel } from '../publish/publish.ts'
import { readRescoreInput } from './input.ts'

/** The hidden marker of the reply of a rescore. */
export const rescoreMarker = (rescoreId: string) => `<!-- kento:rescore ${rescoreId} -->`

/** The first line of the reply and of the check: `Score 2/5 → 4/5: <sentence>`. */
export function rescoreLine(from: number, to: number, sentence: string): string {
  let text = sentence.replace(/\s+/g, ' ').trim()
  return `Score ${from}/5 → ${to}/5${text ? `: ${text}` : '.'}`
}

/**
 * The new score of the review, or null when it does not change: the review is gone, no rejection
 * of the job holds any more (a finding open again), or the bounds keep the score. The bounds read the
 * score, the findings still open and the rejections of this moment.
 */
export async function rescoredScore(
  sql: postgres.ISql,
  reviewId: string,
  result: Pick<RescorePayload, 'score' | 'rejections'>,
): Promise<{ from: number; to: number; held: string[] } | null> {
  let read = await readRescoreInput(sql, reviewId)
  if (!read) return null
  let rejections = result.rejections.map((r) => ({ id: r.key, holds: r.holds, why: r.why }))
  let bounded = boundedScore(read.input, { rejections, score: result.score })
  if (bounded.score <= read.review.score) return null
  return { from: read.review.score, to: bounded.score, held: bounded.held }
}

export interface RescoreTarget {
  fullName: string
  pr: number
  head: string
  /** `https://github.com`, for the link of the check. */
  webUrl: string
  /** The first comment of the thread of the rejected finding that gets the reply, or null: the reply goes in the conversation. */
  threadCommentId: number | null
  rescoreId: string
}

/**
 * Shows the new score on GitHub: the label, the block of the description, the check, then one reply.
 * Each step that fails is given to `warn` and does not stop the next one: the score of the review is
 * already changed in the database. Returns the steps that failed.
 */
export async function publishRescore(
  github: GitHub,
  checks: GitHub | null,
  target: RescoreTarget,
  score: { from: number; to: number; sentence: string },
  warn: (event: string, fields: Record<string, unknown>) => void,
): Promise<string[]> {
  let repo = `/repos/${target.fullName}`
  let line = rescoreLine(score.from, score.to, score.sentence)
  let failed: string[] = []
  let step = async (name: string, run: () => Promise<unknown>) => {
    try {
      await run()
    } catch (error) {
      failed.push(name)
      warn('rescore.step_failed', { step: name, error: String(error).slice(0, 500) })
    }
  }
  await step('label', () => setScoreLabel(github, repo, target.pr, score.to))
  await step('description', async () => {
    let prPath = `${repo}/pulls/${target.pr}`
    let current: string = (await github.rest('GET', prPath))?.body ?? ''
    let body = withBlockScore(current, target.head, score.to)
    if (body === null) return warn('rescore.block_not_found', { head: target.head })
    await github.rest('PATCH', prPath, { body })
  })
  if (checks) {
    await step('check', () =>
      checks.rest('POST', `${repo}/check-runs`, {
        name: checkName(),
        head_sha: target.head,
        status: 'completed',
        conclusion: 'success',
        details_url: `${target.webUrl}/${target.fullName}/pull/${target.pr}`,
        output: { title: `Confidence score: ${score.to}/5`, summary: `${line}\n\nA person rejected a finding of the review, and Kentō scored the review again.` },
      }),
    )
  }
  let reply = `${line}\n\n${rescoreMarker(target.rescoreId)}`
  await step('reply', () =>
    target.threadCommentId !== null
      ? github.rest('POST', `${repo}/pulls/${target.pr}/comments/${target.threadCommentId}/replies`, { body: reply })
      : github.rest('POST', `${repo}/issues/${target.pr}/comments`, { body: reply }),
  )
  return failed
}
