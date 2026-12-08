// KNT-212. What a `rescore` job reads, from the database: the review, its findings still open, and
// the findings that a person dismissed since its publication. The claim sends it to the runner, and
// the publisher reads it again to bound the score with what the database holds then.
import { BLOCKING_CONFIDENCE, findingKey } from '@kento-review/engine/findings'
import { FINDING_KEY_PATTERN, isOneOf, MAX_RESCORE_OPEN, MAX_RESCORE_REJECTED, SEVERITIES, type RescoreInput, type ReviewFinding } from '@kento-review/protocol'
import type postgres from 'postgres'

import { jsonOf } from '../db/rows.ts'
import type { StoredReview } from '../runner/store.ts'

type FindingRow = {
  key: string
  fingerprint: string
  path: string
  line: number
  severity: string
  confidence: number
  title: string
  reason: string | null
}

/** The review that a `rescore` job scores again, with what bounds its new score. */
export interface RescoredReview {
  id: string
  repoId: string
  prNumber: number
  headSha: string
  score: number
  rawScore: number | null
  githubReviewId: number | null
}

/**
 * The input of a `rescore` of the review `reviewId`, or null when the review is gone or no finding
 * was dismissed since its publication: there is nothing to score again.
 */
export async function readRescoreInput(sql: postgres.ISql, reviewId: string): Promise<{ review: RescoredReview; input: RescoreInput } | null> {
  let [row] = await sql<(Omit<RescoredReview, 'githubReviewId'> & { githubReviewId: string | number | null; result: unknown; since: Date | string })[]>`
    select id, repo_id as "repoId", pr_number as "prNumber", head_sha as "headSha", score, raw_score as "rawScore",
      github_review_id as "githubReviewId", result, coalesce(published_at, created_at) as since
    from reviews where id = ${reviewId}`
  if (!row) return null
  let stored = jsonOf<StoredReview>(row.result)
  let findings = stored.findings ?? []
  let byPrint = new Map(findings.flatMap((f) => (f.fingerprint ? [[f.fingerprint, f] as const] : [])))
  let byKey = new Map(findings.map((f) => [findingKey(f), f] as const))
  let ofReview = (r: FindingRow): ReviewFinding | undefined => byPrint.get(r.fingerprint) ?? byKey.get(r.key)

  let rejectedRows = await sql<FindingRow[]>`
    select f.key, f.fingerprint, f.path, f.line, f.severity, f.confidence, f.title, f.status_reason as reason
    from findings f
    where f.repo_id = ${row.repoId} and f.pr_number = ${row.prNumber} and f.status = 'dismissed'
      and exists (
        select 1 from finding_events e
        where e.finding_id = f.id and e.type = 'dismissed' and e.created_at >= ${new Date(row.since).toISOString()}::timestamptz)
    order by f.updated_at desc, f.id
    limit ${MAX_RESCORE_REJECTED}`
  let rejected = rejectedRows.flatMap((r) => {
    if (!FINDING_KEY_PATTERN.test(r.key) || !isOneOf(SEVERITIES, r.severity) || !r.path) return []
    let finding = ofReview(r)
    return [
      {
        key: r.key,
        path: r.path.slice(0, 1000),
        line: lineOf(r.line),
        severity: r.severity,
        title: r.title.slice(0, 1000),
        scenario: (finding?.scenario ?? '').slice(0, 20_000),
        fix: (finding?.fix ?? '').slice(0, 20_000),
        reason: (r.reason ?? '').slice(0, 500),
      },
    ]
  })
  if (!rejected.length) return null

  let openRows = await sql<FindingRow[]>`
    select key, fingerprint, path, line, severity, confidence, title, null as reason
    from findings
    where repo_id = ${row.repoId} and pr_number = ${row.prNumber} and status = 'open'
    order by severity, confidence desc, id
    limit ${MAX_RESCORE_OPEN}`
  let open = openRows.flatMap((r) => {
    if (!isOneOf(SEVERITIES, r.severity) || !r.path) return []
    let finding = ofReview(r)
    let confidence = Math.min(100, Math.max(0, Number(r.confidence) || 0))
    // A finding that the review does not hold counts as blocking when its severity and confidence
    // would block: the cap of 2 then stays, which is the safe side.
    let blocking = finding ? finding.blocking === true : r.severity !== 'minor' && confidence >= BLOCKING_CONFIDENCE
    return [{ path: r.path.slice(0, 1000), line: lineOf(r.line), severity: r.severity, confidence, title: r.title.slice(0, 1000), blocking }]
  })

  let rawScore = row.rawScore === null ? null : Number(row.rawScore)
  let scoreCap = typeof stored.scoreCap === 'number' ? stored.scoreCap : null
  let review: RescoredReview = {
    id: row.id,
    repoId: row.repoId,
    prNumber: row.prNumber,
    headSha: row.headSha,
    score: Number(row.score),
    rawScore,
    githubReviewId: row.githubReviewId === null ? null : Number(row.githubReviewId),
  }
  return { review, input: { review: { score: review.score, rawScore, scoreCap, risk: (stored.risk ?? '').slice(0, 5_000) }, open, rejected } }
}

function lineOf(value: unknown): number {
  let n = Number(value)
  return Number.isInteger(n) && n >= 0 ? Math.min(n, 10_000_000) : 0
}
