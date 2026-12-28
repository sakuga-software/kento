// KNT-219. Each writer of a `dismissed` event keeps the kind of the reject, and the precision report
// counts the dismissals by kind. The reasons are invented.
import * as assert from 'remix/assert'
import { after, before, describe, it } from 'remix/test'

import { createDatabase, type Database } from '../../app/db/client.ts'
import { runMigrations } from '../../app/db/migrate.ts'
import { createFindingsLedger } from '../../app/findings/ledger.ts'
import { precisionReport } from '../../app/findings/precision.ts'
import { dismissByReaction, REACTION_REASON } from '../../app/findings/reactions.ts'
import { setFindingStatus } from '../../app/findings/store.ts'
import { createTestDatabase, insertOrg } from './helpers.ts'

const HEAD = '1'.repeat(40)

describe('the kind of a reject', () => {
  let test: Awaited<ReturnType<typeof createTestDatabase>>
  let database: Database
  let orgId: string
  let ids: string[] = []
  let repoId: string

  before(async () => {
    test = await createTestDatabase()
    await runMigrations(test.url)
    database = createDatabase(test.url)
    let sql = database.sql
    orgId = await insertOrg(sql, 'sakuga-software', 4343, 11)
    let [repo] = await sql<{ id: string }[]>`
      insert into repos (org_id, installation_id, github_repo_id, full_name, enabled)
      values (${orgId}, (select id from installations where org_id = ${orgId} order by created_at limit 1), 7101, 'sakuga-software/orchard', true)
      returning id`
    repoId = repo!.id
    for (let n = 0; n < 5; n++) {
      let [row] = await sql<{ id: string }[]>`
        insert into findings (repo_id, pr_number, fingerprint, key, path, line, title, severity, category, confidence, status,
          first_seen_sha, last_seen_sha)
        values (${repo!.id}, 12, ${`f${n}`}, ${`k${n}`}, 'a.ts', ${n + 1}, ${`t${n}`}, 'major', 'bug', 80, 'open', ${HEAD}, ${HEAD})
        returning id`
      ids.push(row!.id)
    }
  })

  after(async () => {
    await database?.close()
    await test?.drop()
  })

  let kindsOf = async (id: string) =>
    (await database.sql<{ type: string; kind: string | null }[]>`
      select type, reject_kind as kind from finding_events where finding_id = ${id} order by created_at, id`).map((e) => [e.type, e.kind])

  it('keeps the kind of a reject by the command or the screen, and none on the other events', async () => {
    await setFindingStatus(database.sql, { orgId, findingId: ids[0]!, status: 'dismissed', reason: 'Intended: the error stays visible', actor: 'octocat', source: 'command' })
    await setFindingStatus(database.sql, { orgId, findingId: ids[1]!, status: 'dismissed', reason: 'wrong: the schema validates it', actor: 'octocat' })
    await setFindingStatus(database.sql, { orgId, findingId: ids[2]!, status: 'wontfix', reason: 'Accepted risk', actor: 'octocat' })
    assert.deepEqual(await kindsOf(ids[0]!), [['dismissed', 'intended']])
    assert.deepEqual(await kindsOf(ids[1]!), [['dismissed', 'wrong']])
    assert.deepEqual(await kindsOf(ids[2]!), [['wontfix', null]])
  })

  it('keeps unknown for a 👎, which gives no reason', async () => {
    assert.equal(await dismissByReaction(database.sql, ids[3]!, 'octocat', null), true)
    assert.deepEqual(await kindsOf(ids[3]!), [['dismissed', 'unknown']])
  })

  it('keeps the kind of a dismissal that a review writes for a 👎 seen before it', async () => {
    let [job] = await database.sql<{ id: string }[]>`
      insert into jobs (repo_id, level, pr_number, head_sha, base_ref) values (${repoId}, 'lite', 12, ${HEAD}, 'main') returning id`
    let [review] = await database.sql<{ id: string }[]>`
      insert into reviews (job_id, repo_id, pr_number, head_sha, score, model, result)
      values (${job!.id}, ${repoId}, 12, ${HEAD}, 4, 'm', ${JSON.stringify({ level: 'lite', findings: [] })}::jsonb) returning id`
    let ledger = createFindingsLedger(database.sql, { repoId, prNumber: 12, reviewId: review!.id, head: HEAD })
    let stored = (await ledger.load()).find((f) => f.id === ids[4])!
    let { id, ...values } = stored
    await ledger.save([{ id, values: { ...values, status: 'dismissed', statusReason: REACTION_REASON }, events: [{ type: 'dismissed', actor: 'octocat', reason: REACTION_REASON }] }])
    assert.deepEqual(await kindsOf(ids[4]!), [['dismissed', 'unknown']])
  })

  it('counts the dismissals by kind, in the order of the kinds, and leaves the precision as it was', async () => {
    let report = await precisionReport(database.sql, orgId)
    assert.deepEqual(report.kinds, [
      { kind: 'wrong', count: 1 },
      { kind: 'intended', count: 1 },
      { kind: 'unknown', count: 2 },
    ])
    assert.equal(report.org.dismissed, 4)
  })
})
