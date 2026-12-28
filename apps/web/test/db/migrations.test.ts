import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'

import * as assert from 'remix/assert'
import { after, before, describe, it } from 'remix/test'

import { createDatabase, type Database } from '../../app/db/client.ts'
import { createDatabaseCheck } from '../../app/db/health.ts'
import { migrationsFolder, runMigrations } from '../../app/db/migrate.ts'
import { disabledWebhook } from '../../app/github/test-helpers.ts'
import { createAppRouter } from '../../app/router.ts'
import { createTestDatabase, insertOrg } from './helpers.ts'

async function counts(database: Database) {
  let [row] = await database.sql<{ orgs: number; repos: number; jobs: number; reviews: number; applied: number }[]>`
    select
      (select count(*)::int from orgs) as orgs,
      (select count(*)::int from repos) as repos,
      (select count(*)::int from jobs) as jobs,
      (select count(*)::int from reviews) as reviews,
      (select count(*)::int from drizzle.__drizzle_migrations) as applied
  `
  return row
}

async function seed(database: Database) {
  let [org] = await database.sql<{ id: string }[]>`
    with org as (insert into orgs (name, slug) values ('sakuga-software', lower('sakuga-software')) returning id)
    insert into installations (org_id, github_installation_id, github_account_id, account_login) select id, 1001, 2001, 'sakuga-software' from org returning org_id as id`
  let [repo] = await database.sql<{ id: string }[]>`
    insert into repos (org_id, installation_id, github_repo_id, full_name, enabled)
    values (${org!.id}, (select id from installations where org_id = ${org!.id} order by created_at limit 1), 3001, 'sakuga-software/sakuga-review', true) returning id`
  let [job] = await database.sql<{ id: string }[]>`
    insert into jobs (repo_id, level, pr_number, head_sha, github_delivery_id)
    values (${repo!.id}, 'lite', 24, 'abc1234', 'delivery-1') returning id`
  await database.sql`
    insert into reviews (job_id, repo_id, pr_number, head_sha, score, model, cost_usd, result)
    values (${job!.id}, ${repo!.id}, 24, 'abc1234', 4, 'claude-haiku-5-5', 0.0123, ${JSON.stringify({ findings: [] })}::jsonb)`
}

describe('migrations', () => {
  let test: Awaited<ReturnType<typeof createTestDatabase>>
  let database: Database

  before(async () => {
    test = await createTestDatabase()
    database = createDatabase(test.url, { max: 2 })
  })

  after(async () => {
    await database?.close()
    await test?.drop()
  })

  it('creates the tables of M2 and of the sign-in on an empty database', async () => {
    await runMigrations(test.url)
    let tables = await database.sql<{ table_name: string }[]>`
      select table_name from information_schema.tables
      where table_schema = 'public' order by table_name`
    assert.deepEqual(
      tables.map((t) => t.table_name),
      ['accounts', 'assignment_rules', 'feedback', 'feedback_requests', 'finding_events', 'findings', 'github_asks', 'installations', 'invitations', 'jobs', 'memberships', 'org_audit', 'orgs', 'providers', 'pull_authors', 'pull_closures', 'queue_notices', 'repos', 'rescores', 'resolutions', 'reviews', 'rules', 'runner_registrations', 'runners', 'sessions', 'user_prefs', 'users', 'verifications', 'webhook_deliveries'],
    )
  })

  it('creates the index of the Repos list on the published reviews (REV-53)', async () => {
    let [row] = await database.sql<{ indexdef: string }[]>`
      select indexdef from pg_indexes where schemaname = 'public' and indexname = 'reviews_repo_published_idx'`
    assert.equal(
      row?.indexdef,
      'CREATE INDEX reviews_repo_published_idx ON public.reviews USING btree (repo_id, published_at DESC, id DESC) WHERE (github_review_id IS NOT NULL)',
    )
  })

  it('indexes the jobs by runner and end, and has no index by runner alone (REV-54, REV-65)', async () => {
    let rows = await database.sql<{ indexname: string; indexdef: string }[]>`
      select indexname, indexdef from pg_indexes
      where schemaname = 'public' and tablename = 'jobs' and indexname like 'jobs_runner%' order by indexname`
    assert.deepEqual([...rows], [
      {
        indexname: 'jobs_runner_finished_idx',
        indexdef: 'CREATE INDEX jobs_runner_finished_idx ON public.jobs USING btree (runner_id, finished_at)',
      },
    ])
  })

  it('applied a second time, changes nothing and keeps every row', async () => {
    await seed(database)
    let before = await counts(database)
    assert.deepEqual(before, { orgs: 1, repos: 1, jobs: 1, reviews: 1, applied: 36 })

    await runMigrations(test.url)

    assert.deepEqual(await counts(database), before)
  })

  it('a new migration at the next deploy keeps every row', async () => {
    // The folder of the next release: the migrations of this one, plus one that adds a column.
    let next = await mkdtemp(path.join(tmpdir(), 'kento-migrations-'))
    try {
      await cp(migrationsFolder, next, { recursive: true })
      let journalPath = path.join(next, 'meta', '_journal.json')
      let journal = JSON.parse(await readFile(journalPath, 'utf8'))
      let last = journal.entries.at(-1)
      journal.entries.push({
        idx: last.idx + 1,
        version: last.version,
        when: last.when + 1000,
        tag: '9999_test_next_release',
        breakpoints: true,
      })
      await writeFile(journalPath, JSON.stringify(journal))
      await writeFile(
        path.join(next, '9999_test_next_release.sql'),
        `ALTER TABLE "repos" ADD COLUMN "note" text DEFAULT 'kept' NOT NULL;`,
      )

      await runMigrations(test.url, next)
      await runMigrations(test.url, next)

      assert.deepEqual(await counts(database), { orgs: 1, repos: 1, jobs: 1, reviews: 1, applied: 37 })
      let [repo] = await database.sql<{ full_name: string; note: string }[]>`select full_name, note from repos`
      assert.deepEqual({ ...repo }, { full_name: 'sakuga-software/sakuga-review', note: 'kept' })
    } finally {
      await rm(next, { recursive: true, force: true })
    }
  })

  it('two instances that migrate together apply each migration once', async () => {
    let other = await createTestDatabase()
    let a = createDatabase(other.url, { max: 1 })
    try {
      await Promise.all([runMigrations(other.url), runMigrations(other.url)])
      let [row] = await a.sql<{ applied: number }[]>`select count(*)::int as applied from drizzle.__drizzle_migrations`
      assert.equal(row!.applied, 36)
    } finally {
      await a.close()
      await other.drop()
    }
  })

  it('0010 keeps a level other than lite as the choice of the repository, and trusts sakuga-agent[bot] (REV-13)', async () => {
    let other = await createTestDatabase()
    let earlier = await mkdtemp(path.join(tmpdir(), 'kento-migrations-'))
    let check = createDatabase(other.url, { max: 1 })
    try {
      // The release before REV-13: every migration up to 0009.
      await cp(migrationsFolder, earlier, { recursive: true })
      let journalPath = path.join(earlier, 'meta', '_journal.json')
      let journal = JSON.parse(await readFile(journalPath, 'utf8'))
      journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0010')
      await writeFile(journalPath, JSON.stringify(journal))
      await runMigrations(other.url, earlier)
      let [org] = await check.sql<{ id: string }[]>`
        insert into orgs (github_installation_id, github_account_id, login) values (1001, 2001, 'sakuga-software') returning id`
      await check.sql`
        insert into repos (org_id, github_repo_id, full_name, default_level, config) values
          (${org!.id}, 1, 'sakuga-software/heavy', 'heavy', '{"trigger":"ready"}'),
          (${org!.id}, 2, 'sakuga-software/lite', 'lite', '{}')`

      await runMigrations(other.url)
      let repos = await check.sql<{ full_name: string; config: unknown }[]>`select full_name, config from repos order by full_name`
      assert.deepEqual(
        repos.map((r) => [r.full_name, r.config]),
        [
          ['sakuga-software/heavy', { trigger: 'ready', level: 'heavy' }],
          ['sakuga-software/lite', {}],
        ],
      )
      let [settings] = await check.sql<{ trusted_bots: string[]; daily_cap_usd: string | null; cap_alert_pct: number }[]>`
        select trusted_bots, daily_cap_usd, cap_alert_pct from orgs`
      assert.deepEqual({ ...settings }, { trusted_bots: ['sakuga-agent[bot]'], daily_cap_usd: null, cap_alert_pct: 80 })
    } finally {
      await check.close()
      await rm(earlier, { recursive: true, force: true })
      await other.drop()
    }
  })

  it('0029 gives each org its installation, and each repository the installation of its org (KNT-150)', async () => {
    let other = await createTestDatabase()
    let earlier = await mkdtemp(path.join(tmpdir(), 'kento-migrations-'))
    let check = createDatabase(other.url, { max: 1 })
    try {
      // The release before KNT-150: every migration up to 0028, with the data of a running service.
      await cp(migrationsFolder, earlier, { recursive: true })
      let journalPath = path.join(earlier, 'meta', '_journal.json')
      let journal = JSON.parse(await readFile(journalPath, 'utf8'))
      journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0029')
      await writeFile(journalPath, JSON.stringify(journal))
      await runMigrations(other.url, earlier)
      let sql = check.sql
      // Acme installed the App, uninstalled it, and installed it again: two orgs with the same login.
      let orgs = await sql<{ id: string; login: string }[]>`
        insert into orgs (github_installation_id, github_account_id, login, suspended_at, created_at, daily_cap_usd, trusted_bots) values
          (101, 201, 'Acme', now() - interval '20 days', now() - interval '30 days', 5, '{renovate[bot]}'),
          (102, 201, 'acme', null, now() - interval '10 days', null, '{sakuga-agent[bot]}'),
          (103, 203, 'globex', now() - interval '1 day', now() - interval '5 days', null, '{}'),
          (104, 204, 'Initech', null, now(), null, '{}')
        returning id, login`
      let [first, second, globex, initech] = orgs.map((o) => o.id)
      await sql`
        insert into repos (org_id, github_repo_id, full_name, enabled) values
          (${first!}, 1, 'acme/old', false), (${second!}, 2, 'acme/api', true), (${second!}, 3, 'acme/web', true),
          (${globex!}, 4, 'globex/app', true)`
      let [user] = await sql<{ id: string }[]>`insert into users (github_id, login) values (7, 'octocat') returning id`
      await sql`insert into memberships (user_id, org_id, role) values (${user!.id}, ${second!}, 'admin'), (${user!.id}, ${globex!}, 'member')`
      await sql`insert into sessions (id_hash, user_id, data, expires_at) values ('hash', ${user!.id}, '[{},{}]', now() + interval '1 day')`
      await sql`insert into runners (org_id, name, token_hash) values (${second!}, 'runner-1', 'token-hash-1')`
      await sql`insert into rules (org_id, title, body) values (${second!}, 'No secret in the logs', 'No token.')`

      await runMigrations(other.url)

      let installations = await sql<{ orgId: string; githubInstallationId: string; githubAccountId: string; accountLogin: string; suspended: boolean }[]>`
        select org_id as "orgId", github_installation_id::text as "githubInstallationId", github_account_id::text as "githubAccountId",
          account_login as "accountLogin", suspended_at is not null as suspended
        from installations order by github_installation_id`
      assert.deepEqual(
        installations.map((i) => ({ ...i })),
        [
          { orgId: first!, githubInstallationId: '101', githubAccountId: '201', accountLogin: 'Acme', suspended: true },
          { orgId: second!, githubInstallationId: '102', githubAccountId: '201', accountLogin: 'acme', suspended: false },
          { orgId: globex!, githubInstallationId: '103', githubAccountId: '203', accountLogin: 'globex', suspended: true },
          { orgId: initech!, githubInstallationId: '104', githubAccountId: '204', accountLogin: 'Initech', suspended: false },
        ],
      )
      // Every org keeps its id and its settings. Of the two Acme, the live one takes the clean slug and
      // the suspended one its installation id as a suffix.
      let after = await sql<{ id: string; name: string; slug: string; dailyCapUsd: string | null; trustedBots: string[] }[]>`
        select id, name, slug, daily_cap_usd as "dailyCapUsd", trusted_bots as "trustedBots" from orgs order by created_at`
      assert.deepEqual(
        after.map((o) => ({ ...o })),
        [
          { id: first!, name: 'Acme', slug: 'acme-101', dailyCapUsd: '5.00', trustedBots: ['renovate[bot]'] },
          { id: second!, name: 'acme', slug: 'acme', dailyCapUsd: null, trustedBots: ['sakuga-agent[bot]'] },
          { id: globex!, name: 'globex', slug: 'globex', dailyCapUsd: null, trustedBots: [] },
          { id: initech!, name: 'Initech', slug: 'initech', dailyCapUsd: null, trustedBots: [] },
        ],
      )
      let repos = await sql<{ fullName: string; orgId: string; githubInstallationId: string }[]>`
        select repos.full_name as "fullName", repos.org_id as "orgId", installations.github_installation_id::text as "githubInstallationId"
        from repos join installations on installations.id = repos.installation_id order by repos.github_repo_id`
      assert.deepEqual(
        repos.map((r) => ({ ...r })),
        [
          { fullName: 'acme/old', orgId: first!, githubInstallationId: '101' },
          { fullName: 'acme/api', orgId: second!, githubInstallationId: '102' },
          { fullName: 'acme/web', orgId: second!, githubInstallationId: '102' },
          { fullName: 'globex/app', orgId: globex!, githubInstallationId: '103' },
        ],
      )
      // The rest of the data of the orgs stays as it was: members, runners, rules. (0030 ends the sessions.)
      let [kept] = await sql<{ memberships: number; runners: number; rules: number }[]>`
        select (select count(*)::int from memberships) as memberships,
          (select count(*)::int from runners where org_id = ${second!}) as runners, (select count(*)::int from rules where org_id = ${second!}) as rules`
      assert.deepEqual({ ...kept }, { memberships: 2, runners: 1, rules: 1 })
      let columns = await sql<{ column_name: string }[]>`
        select column_name from information_schema.columns where table_schema = 'public' and table_name = 'orgs'
          and column_name in ('github_installation_id', 'github_account_id', 'login', 'suspended_at')`
      assert.deepEqual([...columns], [], 'the installation columns left orgs')
      // An installation that still has repositories cannot be deleted: their history stays.
      await assert.rejects(sql`delete from installations where github_installation_id = 102`, /repos_installation_org_fk/)
      // A repository cannot take the installation of another org.
      let [globexInstallation] = await sql<{ id: string }[]>`select id from installations where org_id = ${globex!}`
      await assert.rejects(
        sql`insert into repos (org_id, installation_id, github_repo_id, full_name) values (${second!}, ${globexInstallation!.id}, 9, 'acme/x')`,
        /repos_installation_org_fk/,
      )
    } finally {
      await check.close()
      await rm(earlier, { recursive: true, force: true })
      await other.drop()
    }
  })

  it('0030 gives each user its e-mail for Better Auth and its GitHub account, keeps the members, and ends the sessions (KNT-150)', async () => {
    let other = await createTestDatabase()
    let earlier = await mkdtemp(path.join(tmpdir(), 'kento-migrations-'))
    let check = createDatabase(other.url, { max: 1 })
    try {
      // The release before Better Auth: every migration up to 0029.
      await cp(migrationsFolder, earlier, { recursive: true })
      let journalPath = path.join(earlier, 'meta', '_journal.json')
      let journal = JSON.parse(await readFile(journalPath, 'utf8'))
      journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0030')
      await writeFile(journalPath, JSON.stringify(journal))
      await runMigrations(other.url, earlier)
      let sql = check.sql
      let org = await insertOrg(sql, 'acme', 11)
      let users = await sql<{ id: string }[]>`
        insert into users (github_id, login, name) values (7, 'octocat', 'Octocat'), (8, 'camille', null) returning id`
      await sql`insert into memberships (user_id, org_id, role) values (${users[0]!.id}, ${org}, 'admin'), (${users[1]!.id}, ${org}, 'member')`
      await sql`insert into sessions (id_hash, user_id, data, expires_at) values ('hash', ${users[0]!.id}, '[{},{}]', now() + interval '1 day')`

      await runMigrations(other.url)

      let after = await sql<{ id: string; login: string; email: string; emailVerified: boolean }[]>`
        select id, login, email, email_verified as "emailVerified" from users order by github_id`
      assert.deepEqual(after.map((u) => ({ ...u })), [
        { id: users[0]!.id, login: 'octocat', email: '7@users.github.invalid', emailVerified: false },
        { id: users[1]!.id, login: 'camille', email: '8@users.github.invalid', emailVerified: false },
      ])
      let accounts = await sql<{ userId: string; providerId: string; accountId: string }[]>`
        select user_id as "userId", provider_id as "providerId", account_id as "accountId" from accounts order by account_id`
      assert.deepEqual(accounts.map((a) => ({ ...a })), [
        { userId: users[0]!.id, providerId: 'github', accountId: '7' },
        { userId: users[1]!.id, providerId: 'github', accountId: '8' },
      ])
      let memberships = await sql`select role from memberships order by role`
      assert.deepEqual(memberships.map((m) => m.role), ['member', 'owner'], 'the rights stay (0031 makes the admin an owner)')
      assert.equal((await sql`select 1 from sessions`).length, 0, 'each person signs in again once')
    } finally {
      await check.close()
      await rm(earlier, { recursive: true, force: true })
      await other.drop()
    }
  })

  it('0031 makes each admin an owner and every membership of today one from GitHub (KNT-150)', async () => {
    let other = await createTestDatabase()
    let earlier = await mkdtemp(path.join(tmpdir(), 'kento-migrations-'))
    let check = createDatabase(other.url, { max: 1 })
    try {
      // The release before the roles: every migration up to 0030.
      await cp(migrationsFolder, earlier, { recursive: true })
      let journalPath = path.join(earlier, 'meta', '_journal.json')
      let journal = JSON.parse(await readFile(journalPath, 'utf8'))
      journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0031')
      await writeFile(journalPath, JSON.stringify(journal))
      await runMigrations(other.url, earlier)
      let sql = check.sql
      let acme = await insertOrg(sql, 'acme', 11)
      let globex = await insertOrg(sql, 'globex', 12)
      let users = await sql<{ id: string }[]>`
        insert into users (github_id, login, email) values (7, 'octocat', '7@users.github.invalid'), (8, 'camille', '8@users.github.invalid') returning id`
      await sql`insert into memberships (user_id, org_id, role) values
        (${users[0]!.id}, ${acme}, 'admin'), (${users[1]!.id}, ${acme}, 'member'), (${users[1]!.id}, ${globex}, 'admin')`

      await runMigrations(other.url)

      let rows = await sql<{ login: string; org: string; role: string; source: string; id: string | null }[]>`
        select users.login, orgs.name as org, memberships.role, memberships.source, memberships.id
        from memberships join users on users.id = memberships.user_id join orgs on orgs.id = memberships.org_id
        order by users.login, orgs.name`
      assert.deepEqual(rows.map(({ id, ...r }) => ({ ...r, hasId: id !== null })), [
        { login: 'camille', org: 'acme', role: 'member', source: 'github', hasId: true },
        { login: 'camille', org: 'globex', role: 'owner', source: 'github', hasId: true },
        { login: 'octocat', org: 'acme', role: 'owner', source: 'github', hasId: true },
      ])
      await assert.rejects(sql`insert into memberships (user_id, org_id, role) values (${users[0]!.id}, ${globex}, 'superadmin')`, /memberships_role/)
      await assert.rejects(sql`insert into memberships (user_id, org_id, role) values (${users[0]!.id}, ${acme}, 'member')`, /memberships_user_org_idx/)
      let [type] = await sql`select count(*)::int as n from pg_type where typname = 'org_role'`
      assert.equal(type!.n, 0)
    } finally {
      await check.close()
      await rm(earlier, { recursive: true, force: true })
      await other.drop()
    }
  })

  it('0032 adds the invitations and keeps every row of the release before (KNT-150)', async () => {
    let other = await createTestDatabase()
    let earlier = await mkdtemp(path.join(tmpdir(), 'kento-migrations-'))
    let check = createDatabase(other.url, { max: 1 })
    try {
      // The release before the invitations: every migration up to 0031.
      await cp(migrationsFolder, earlier, { recursive: true })
      let journalPath = path.join(earlier, 'meta', '_journal.json')
      let journal = JSON.parse(await readFile(journalPath, 'utf8'))
      journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0032')
      await writeFile(journalPath, JSON.stringify(journal))
      await runMigrations(other.url, earlier)
      let sql = check.sql
      let acme = await insertOrg(sql, 'acme', 11)
      let [user] = await sql<{ id: string }[]>`insert into users (github_id, login, email) values (7, 'octocat', '7@users.github.invalid') returning id`
      await sql`insert into memberships (user_id, org_id, role) values (${user!.id}, ${acme}, 'owner')`
      let before = await sql`select count(*)::int as n from memberships`

      await runMigrations(other.url)

      assert.deepEqual(await sql`select count(*)::int as n from memberships`, before)
      let invite = (githubId: number, status = 'pending') =>
        sql`insert into invitations (org_id, github_id, github_login, role, status, inviter_id, expires_at)
            values (${acme}, ${githubId}, 'guest', 'member', ${status}, ${user!.id}, now() + interval '7 days')`
      await invite(42)
      // One pending invitation per account and org; an answered one does not count.
      await assert.rejects(invite(42), /invitations_pending_idx/)
      await invite(42, 'declined')
      await assert.rejects(sql`insert into invitations (org_id, github_id, github_login, role, expires_at) values (${acme}, 43, 'x', 'owner', now())`, /invitations_role/)
      await assert.rejects(sql`insert into invitations (org_id, github_id, github_login, role, status, expires_at) values (${acme}, 43, 'x', 'member', 'lost', now())`, /invitations_status/)
      // The inviter goes: the invitation stays, without its inviter. The org goes: its invitations go.
      await sql`delete from users where id = ${user!.id}`
      assert.deepEqual((await sql`select inviter_id from invitations`).map((r) => r.inviter_id), [null, null])
      // The audit of the org stays when the org goes, with its name.
      await sql`insert into org_audit (org_id, org_name, actor_login, action) values (${acme}, 'acme', 'octocat', 'invite')`
      await sql`delete from installations where org_id = ${acme}`
      await sql`delete from orgs where id = ${acme}`
      assert.equal((await sql`select count(*)::int as n from invitations`)[0]!.n, 0)
      assert.deepEqual((await sql`select org_id, org_name from org_audit`).map((r) => ({ ...r })), [{ org_id: null, org_name: 'acme' }])
    } finally {
      await check.close()
      await rm(earlier, { recursive: true, force: true })
      await other.drop()
    }
  })

  it('0033 adds the counts of the questions to GitHub and keeps every row of the release before (KNT-173)', async () => {
    let other = await createTestDatabase()
    let earlier = await mkdtemp(path.join(tmpdir(), 'kento-migrations-'))
    let check = createDatabase(other.url, { max: 1 })
    try {
      // The release before: every migration up to 0032.
      await cp(migrationsFolder, earlier, { recursive: true })
      let journalPath = path.join(earlier, 'meta', '_journal.json')
      let journal = JSON.parse(await readFile(journalPath, 'utf8'))
      journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0033')
      await writeFile(journalPath, JSON.stringify(journal))
      await runMigrations(other.url, earlier)
      let sql = check.sql
      let acme = await insertOrg(sql, 'acme', 11)
      let [user] = await sql<{ id: string }[]>`insert into users (github_id, login, email) values (7, 'octocat', '7@users.github.invalid') returning id`
      await sql`insert into memberships (user_id, org_id, role, source) values (${user!.id}, ${acme}, 'owner', 'github')`
      let before = await sql`select count(*)::int as n from memberships`

      await runMigrations(other.url)

      assert.deepEqual(await sql`select count(*)::int as n from memberships`, before)
      let ask = (scope: string, action: string) =>
        sql`insert into github_asks (user_id, scope, action, window_start, count) values (${user!.id}, ${scope}, ${action}, now(), 1)`
      await ask(acme, 'reclaim')
      await ask('moves', 'move')
      // One row per person, scope and kind of question.
      await assert.rejects(ask('moves', 'move'), /github_asks_user_id_scope_action_pk/)
      // The counts go with their person. Those of an org go with the move that deletes it
      // (organizations/store.ts, tested in organizations.test.ts): the table has no key to the org.
      await sql`delete from users where id = ${user!.id}`
      assert.equal((await sql`select count(*)::int as n from github_asks`)[0]!.n, 0)
    } finally {
      await check.close()
      await rm(earlier, { recursive: true, force: true })
      await other.drop()
    }
  })

  it('0034 adds the kind `rescore` and keeps every row of the release before (KNT-212)', async () => {
    let other = await createTestDatabase()
    let earlier = await mkdtemp(path.join(tmpdir(), 'kento-migrations-'))
    let check = createDatabase(other.url, { max: 1 })
    try {
      // The release before: every migration up to 0033.
      await cp(migrationsFolder, earlier, { recursive: true })
      let journalPath = path.join(earlier, 'meta', '_journal.json')
      let journal = JSON.parse(await readFile(journalPath, 'utf8'))
      journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0034')
      await writeFile(journalPath, JSON.stringify(journal))
      await runMigrations(other.url, earlier)
      await seed(check)

      await runMigrations(other.url)

      assert.deepEqual(await counts(check), { orgs: 1, repos: 1, jobs: 1, reviews: 1, applied: 36 })
      let sql = check.sql
      let [review] = await sql<{ id: string; repoId: string; rawScore: number | null; rescoredFrom: number | null }[]>`
        select id, repo_id as "repoId", raw_score as "rawScore", rescored_from as "rescoredFrom" from reviews`
      assert.deepEqual({ rawScore: review!.rawScore, rescoredFrom: review!.rescoredFrom }, { rawScore: null, rescoredFrom: null })
      let [job] = await sql<{ id: string }[]>`
        insert into jobs (repo_id, kind, level, pr_number, head_sha, review_id) values (${review!.repoId}, 'rescore', 'lite', 24, 'abc1234', ${review!.id})
        returning id`
      await sql`
        insert into rescores (job_id, review_id, repo_id, pr_number, head_sha, model, from_score, score, result)
        values (${job!.id}, ${review!.id}, ${review!.repoId}, 24, 'abc1234', 'm', 2, 4, '{}'::jsonb)`
      await assert.rejects(
        sql`insert into rescores (job_id, review_id, repo_id, pr_number, head_sha, model, from_score, score, result)
          values (${job!.id}, ${review!.id}, ${review!.repoId}, 24, 'abc1234', 'm', 2, 6, '{}'::jsonb)`,
        /rescores_score_range|rescores_job_id_idx/,
      )
      // The removal of the review removes its rescore job and its result.
      await sql`delete from reviews where id = ${review!.id}`
      assert.deepEqual((await sql`select (select count(*)::int from jobs where kind = 'rescore') as jobs, (select count(*)::int from rescores) as rescores`).map((r) => ({ ...r })), [{ jobs: 0, rescores: 0 }])
    } finally {
      await check.close()
      await rm(earlier, { recursive: true, force: true })
      await other.drop()
    }
  })

  it('0035 adds an empty kind of a reject and keeps every event of the release before (KNT-219)', async () => {
    let other = await createTestDatabase()
    let earlier = await mkdtemp(path.join(tmpdir(), 'kento-migrations-'))
    let check = createDatabase(other.url, { max: 1 })
    try {
      // The release before: every migration up to 0034.
      await cp(migrationsFolder, earlier, { recursive: true })
      let journalPath = path.join(earlier, 'meta', '_journal.json')
      let journal = JSON.parse(await readFile(journalPath, 'utf8'))
      journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0035')
      await writeFile(journalPath, JSON.stringify(journal))
      await runMigrations(other.url, earlier)
      await seed(check)
      let sql = check.sql
      let [finding] = await sql<{ id: string }[]>`
        insert into findings (repo_id, pr_number, fingerprint, key, path, line, title, severity, category, confidence, status,
          status_reason, first_seen_sha, last_seen_sha)
        select id, 24, 'f-0035', 'k-0035', 'a.ts', 1, 't', 'minor', 'bug', 50, 'dismissed', 'Refuted: the schema validates it', 'abc1234', 'abc1234'
        from repos returning id`
      await sql`insert into finding_events (finding_id, type, actor, reason) values (${finding!.id}, 'dismissed', 'octocat', 'Refuted: the schema validates it')`

      await runMigrations(other.url)

      assert.deepEqual(await counts(check), { orgs: 1, repos: 1, jobs: 1, reviews: 1, applied: 36 })
      // An event of the release before keeps its reason. 0035 gives it no kind: a separate backfill SQL, run once by hand, sets it.
      let events = await sql<{ reason: string; rejectKind: string | null }[]>`
        select reason, reject_kind as "rejectKind" from finding_events where finding_id = ${finding!.id}`
      assert.deepEqual(events.map((e) => ({ ...e })), [{ reason: 'Refuted: the schema validates it', rejectKind: null }])
    } finally {
      await check.close()
      await rm(earlier, { recursive: true, force: true })
      await other.drop()
    }
  })

  it('a failed migration releases the lock for the next attempt', async () => {
    let other = await createTestDatabase()
    let broken = await mkdtemp(path.join(tmpdir(), 'kento-migrations-'))
    try {
      await cp(migrationsFolder, broken, { recursive: true })
      let first = (await readdir(broken)).find((name) => name.endsWith('.sql'))!
      await writeFile(path.join(broken, first), 'select * from table_that_does_not_exist;')

      await assert.rejects(runMigrations(other.url, broken), /table_that_does_not_exist/)

      // A lock left behind would make this call wait forever, and the test time out.
      await runMigrations(other.url)
      let check = createDatabase(other.url, { max: 1 })
      try {
        let [row] = await check.sql<{ applied: number }[]>`select count(*)::int as applied from drizzle.__drizzle_migrations`
        assert.equal(row!.applied, 36)
      } finally {
        await check.close()
      }
    } finally {
      await rm(broken, { recursive: true, force: true })
      await other.drop()
    }
  })
})

describe('GET /healthz against Postgres', () => {
  let test: Awaited<ReturnType<typeof createTestDatabase>>
  let database: Database

  before(async () => {
    test = await createTestDatabase()
    database = createDatabase(test.url, { max: 2 })
    await runMigrations(test.url)
  })

  after(async () => {
    await database?.close()
    await test?.drop()
  })

  it('returns 200 with the version and the number of applied migrations', async () => {
    let router = createAppRouter({
      checkDatabase: createDatabaseCheck(database.sql),
      version: '0.1.0',
      commit: null,
      webhook: disabledWebhook,
    })

    let response = await router.fetch(new URL('/healthz', 'http://localhost'))
    let body = await response.json()

    assert.equal(response.status, 200)
    assert.equal(body.status, 'ok')
    assert.equal(body.version, '0.1.0')
    assert.equal(body.database.status, 'ok')
    assert.equal(body.database.migrations, 36)
  })

  it('returns 503 when the database was never migrated', async () => {
    let empty = await createTestDatabase()
    let emptyDatabase = createDatabase(empty.url, { max: 1 })
    try {
      let router = createAppRouter({
        checkDatabase: createDatabaseCheck(emptyDatabase.sql),
        version: '0.1.0',
        commit: null,
        webhook: disabledWebhook,
      })
      let response = await router.fetch(new URL('/healthz', 'http://localhost'))
      let body = await response.json()
      assert.equal(response.status, 503)
      // 42P01: the table of the applied migrations does not exist.
      assert.equal(body.database.error, '42P01')
    } finally {
      await emptyDatabase.close()
      await empty.drop()
    }
  })
})
