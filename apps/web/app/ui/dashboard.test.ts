import type { Level } from '@kento-review/protocol'
import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { CAMILLE, cookieOf, cookiesOf, fakeAuth, OCTOCAT, ORG, SESSION_COOKIE } from '../auth/test-helpers.ts'
import type { PullRequestNow, ReadPullRequest } from '../dashboard/github.ts'
import type { DashboardScreen, DashboardStore, FailureBanner, RetryOutcome } from '../dashboard/store.ts'
import { disabledWebhook } from '../github/test-helpers.ts'
import { precisionOf } from '../findings/precision.ts'
import type { FindingsScreenStore } from '../findings/screen.ts'
import { EMPTY_REPORT, fakeFindingsScreenStore } from '../findings/test-helpers.ts'
import { createAppRouter } from '../router.ts'
import { capState, dashboardHref, failureText, jobsText, precisionHref, precisionKey, readPrecisionWindow, setupSteps, stallText, weekMeanDuration } from './dashboard.tsx'
import { runnerState } from './runners.tsx'

const COOKIE = SESSION_COOKIE
const NOW = new Date('2026-10-29T10:00:00Z')
const JOB_ID = '11111111-1111-4111-8111-111111111111'
const REPO_ID = '22222222-2222-4222-8222-222222222222'

function week(): DashboardScreen['days'] {
  return Array.from({ length: 7 }, (_, i) => ({
    day: `2026-10-${23 + i}`,
    published: { lite: i, balanced: i === 6 ? 2 : 0, heavy: 0 },
    failed: i === 6 ? 1 : 0,
    meanDurationMs: i === 0 ? null : 95_000,
  }))
}

function banner(overrides: Partial<FailureBanner> = {}): FailureBanner {
  return {
    id: JOB_ID,
    repoId: REPO_ID,
    repo: 'sakuga-software/orchard',
    prNumber: 128,
    kind: 'review',
    level: 'lite',
    attempts: 3,
    reason: 'lease expired 2 times',
    runnerName: 'shared-01',
    finishedAt: NOW,
    previous: { score: 3, publishedAt: new Date('2026-10-29T08:00:00Z') },
    retry: null,
    estimates: { lite: 0.004, balanced: 0.12, heavy: null },
    ...overrides,
  }
}

/** The runners of the default screen. */
function runnersOf(): DashboardScreen['runners'] {
  return [{ id: 'run1', name: 'runner-1', orgId: ORG.id, lastSeenAt: new Date(NOW.getTime() - 5_000), running: 1, busy: true }]
}

/** The counts that the store reads in SQL, from the runners of a screen. */
function countRunners(runners: DashboardScreen['runners']): DashboardScreen['runnerCounts'] {
  let counts = { online: 0, late: 0, offline: 0, ready: 0 }
  for (let runner of runners) {
    let state = runnerState({ revokedAt: null, lastSeenAt: runner.lastSeenAt }, NOW)
    if (state !== 'revoked') counts[state]++
    if (state === 'online' && !runner.busy) counts.ready++
  }
  return counts
}

function screen(overrides: Partial<DashboardScreen> = {}): DashboardScreen {
  return {
    now: NOW,
    banner: banner(),
    failures: [banner()],
    period: '7d',
    days: week(),
    jobs: { ended: 40, runners: 2, keys: 1 },
    recent: [
      {
        id: 'r1',
        repoId: REPO_ID,
        repo: 'sakuga-software/orchard',
        prNumber: 127,
        level: 'balanced',
        verdict: 'REQUEST_CHANGES',
        score: 2,
        findings: 4,
        costUsd: 0.1234,
        durationMs: 125_000,
        createdAt: new Date(NOW.getTime() - 60_000),
        publishedAt: NOW,
      },
    ],
    costs: {
      dayUsd: 4.5,
      monthUsd: 31.2,
      dayByProvider: [{ providerId: null, label: 'Service key', usd: 4.5 }],
      monthByProvider: [{ providerId: null, label: 'Service key', usd: 31.2 }],
      monthUnknown: 2,
    },
    caps: { dailyCapUsd: 5, monthlyCapUsd: null, alertPct: 80 },
    queue: {
      running: [
        {
          id: 'j1',
          repo: 'sakuga-software/orchard',
          prNumber: 130,
          kind: 'review',
          level: 'heavy',
          attempts: 2,
          createdAt: NOW,
          startedAt: new Date(NOW.getTime() - 90_000),
          leaseExpiresAt: new Date(NOW.getTime() + 60_000),
          notBefore: null,
          runnerName: 'runner-1',
          runnerSeenAt: new Date(NOW.getTime() - 5_000),
        },
      ],
      queued: [],
      runningCount: 1,
      queuedCount: 0,
    },
    runners: runnersOf(),
    stall: null,
    workflowRepos: ['sakuga-software/dojo'],
    setup: { published: true, suspended: false, enabledRepos: 2, providers: 1, serviceRunners: 1, pendingRegistrations: 0 },
    ...overrides,
    runnerCounts: overrides.runnerCounts ?? countRunners(overrides.runners ?? runnersOf()),
  }
}

const HEAD = 'a'.repeat(40)

function setup(
  view: DashboardScreen = screen(),
  outcome: RetryOutcome = { kind: 'queued', jobId: 'new' },
  github: PullRequestNow | Error | null = { open: true, headSha: HEAD },
  serviceKey = false,
  findings: FindingsScreenStore | null = null,
  charts?: boolean,
) {
  let auth = fakeAuth({ orgs: [ORG] })
  auth.setRole(ORG, OCTOCAT, 'admin')
  auth.setRole(ORG, CAMILLE, 'member')
  let retries: string[] = []
  let dismissals: string[] = []
  let reads: string[] = []
  let periods: string[] = []
  let pages: number[] = []
  let store: DashboardStore = {
    async screen(orgId, period) {
      reads.push(orgId)
      periods.push(period ?? 'none')
      // The store reads one day for today (test/db/dashboard.test.ts checks it on Postgres).
      return period ? { ...view, period, days: period === 'today' ? view.days.slice(-1) : view.days } : view
    },
    async reviews(_orgId, page) {
      pages.push(page)
      return { reviews: view.recent, window: { page: 2, pages: 3, offset: 50 }, matching: 120 }
    },
    async queueCard() {
      return { now: view.now, queue: view.queue, runners: view.runners, runnerCounts: view.runnerCounts }
    },
    async retryTarget(_orgId, jobId) {
      return jobId === JOB_ID ? { installationId: 42, githubRepoId: 7, fullName: 'sakuga-software/orchard', prNumber: 128, headSha: HEAD } : null
    },
    async retry(orgId, jobId, level: Level, githubHead) {
      retries.push(`${orgId} ${jobId} ${level} ${githubHead}`)
      if (githubHead !== null && githubHead !== HEAD) return { kind: 'stale' }
      return outcome
    },
    async dismissFailure(orgId, jobId, login) {
      dismissals.push(`${orgId} ${jobId} ${login}`)
      return jobId === JOB_ID
    },
  }
  let asked: string[] = []
  let readPullRequest: ReadPullRequest | null =
    github === null
      ? null
      : async (target) => {
          asked.push(`${target.installationId} ${target.githubRepoId} ${target.fullName}#${target.prNumber}`)
          if (github instanceof Error) throw github
          return github
        }
  let router = createAppRouter({
    checkDatabase: async () => ({ status: 'ok', latencyMs: 1, migrations: 1 }),
    version: '1.2.3',
    commit: null,
    webhook: disabledWebhook,
    auth: auth.deps,
    dashboard: { store, githubUrl: 'https://github.com', readPullRequest, serviceKey, charts },
    findings: findings ? { store: findings, githubUrl: 'https://github.com' } : null,
  })

  function request(path: string, init: { cookie?: string | null; form?: Record<string, string> } = {}) {
    let headers = new Headers()
    if (init.cookie) headers.set('Cookie', init.cookie)
    return router.fetch(
      new Request(new URL(path, 'http://localhost'), {
        method: init.form ? 'POST' : 'GET',
        headers,
        body: init.form ? new URLSearchParams(init.form) : undefined,
      }),
    )
  }

  async function signIn(profile = OCTOCAT) {
    auth.as(profile)
    let start = await request('/login/github')
    let state = new URL(start.headers.get('Location')!).searchParams.get('state')!
    let callback = await request(`/auth/github/callback?code=good&state=${state}`, { cookie: cookiesOf(start) })
    let cookie = cookieOf(callback, COOKIE)!
    let html = await (await request('/', { cookie })).text()
    let csrf = /name="_csrf" value="([0-9a-f]+)"/.exec(html)?.[1] ?? ''
    return { cookie, csrf, html }
  }

  return { request, signIn, retries, dismissals, reads, asked, periods, pages }
}

describe('the words of the dashboard', () => {
  it('says why a job failed and what to do, in plain words (app/ui/reasons.test.ts has the whole table)', () => {
    assert.deepEqual(failureText({ reason: 'lease expired 2 times', runnerName: 'shared-01' }), {
      text: 'the runner stopped answering during the job twice, last shared-01',
      action: 'Check on the Runners screen that a runner is online, then retry.',
      raw: null,
    })
    let refused = failureText({ reason: 'the provider "Anthropic" refused its key (401): unauthorized', runnerName: null })
    assert.equal(refused.text, 'the provider "Anthropic" refused its key, code 401')
    assert.equal(refused.raw, 'the provider "Anthropic" refused its key (401): unauthorized')
    assert.equal(failureText({ reason: 'clone failed', runnerName: 'x' }).text, 'the runner could not clone the repo')
    assert.equal(failureText({ reason: null, runnerName: null }).text, 'no reason recorded')
  })

  it('places a spend against its limit and the alert threshold', () => {
    assert.equal(capState(10, null, 80), 'none')
    assert.equal(capState(3.99, 5, 80), 'ok')
    assert.equal(capState(4, 5, 80), 'alert')
    assert.equal(capState(5, 5, 80), 'reached')
  })
})

/** A new org: the App is installed, and nothing else is there. */
function fresh(overrides: Partial<DashboardScreen> = {}): DashboardScreen {
  return screen({
    banner: null,
    failures: [],
    recent: [],
    workflowRepos: [],
    runners: [],
    queue: { running: [], queued: [], runningCount: 0, queuedCount: 0 },
    setup: { published: false, suspended: false, enabledRepos: 0, providers: 0, serviceRunners: 1, pendingRegistrations: 0 },
    ...overrides,
  })
}

describe('the list "Getting started" (REV-26)', () => {
  const OPTIONS = { serviceKey: false, installationUrl: 'https://github.com/organizations/sakuga-software/settings/installations/42' }
  const states = (view: DashboardScreen, options = OPTIONS) => setupSteps(view, options)?.map((step) => `${step.key}:${step.state}`)

  it('has five steps from the state of a new org: only the App is done', () => {
    assert.deepEqual(states(fresh()), ['app:done', 'provider:todo', 'runner:todo', 'repo:todo', 'review:todo'])
  })

  it('counts the key of the service as a provider while the service has a trusted runner', () => {
    assert.deepEqual(states(fresh(), { ...OPTIONS, serviceKey: true })?.[1], 'provider:done')
    let step = setupSteps(fresh(), { ...OPTIONS, serviceKey: true })![1]!
    assert.match(step.text, /The runners of the service review with the key of the service\. A runner of your organization needs its own OpenRouter key\./)
  })

  it('does not count the key of the service when the service has no trusted runner: a runner of the org never gets it (REV-130)', () => {
    let view = fresh({ setup: { published: false, suspended: false, enabledRepos: 0, providers: 0, serviceRunners: 0, pendingRegistrations: 0 } })
    let step = setupSteps(view, { ...OPTIONS, serviceKey: true })![1]!
    assert.equal(step.state, 'todo')
    assert.equal(
      step.text,
      'No provider. The key of the service goes only to a runner of the service, and there is none. A runner of your organization needs its own OpenRouter key, or add a provider.',
    )
    assert.doesNotMatch(step.text, /A trusted runner gets the key of the service/)
  })

  it('marks each step from what the org has, and the first review as waiting while a job is in the queue', () => {
    let view = fresh({
      setup: { published: false, suspended: false, enabledRepos: 1, providers: 2, serviceRunners: 1, pendingRegistrations: 0 },
      runners: [{ id: 'r', name: 'runner-1', orgId: ORG.id, lastSeenAt: new Date(NOW.getTime() - 5_000), running: 0, busy: false }],
      queue: { running: [], queued: [], runningCount: 0, queuedCount: 1 },
    })
    assert.deepEqual(states(view), ['app:done', 'provider:done', 'runner:done', 'repo:done', 'review:wait'])
  })

  it('says that a runner is on its way when it is registered but silent, or when a token waits for it', () => {
    let silent = fresh({ runners: [{ id: 'r', name: 'old', orgId: ORG.id, lastSeenAt: new Date(NOW.getTime() - 3_600_000), running: 0, busy: false }] })
    assert.equal(states(silent)?.[2], 'runner:wait')
    let token = fresh({ setup: { published: false, suspended: false, enabledRepos: 0, providers: 0, serviceRunners: 1, pendingRegistrations: 1 } })
    assert.equal(states(token)?.[2], 'runner:wait')
  })

  it('says that a suspended installation is to be done again', () => {
    let view = fresh({ setup: { published: false, suspended: true, enabledRepos: 0, providers: 0, serviceRunners: 1, pendingRegistrations: 0 } })
    assert.equal(states(view)?.[0], 'app:todo')
  })

  it('is gone once a review of the org is published', () => {
    assert.equal(setupSteps(screen(), OPTIONS), null)
  })

  it('leads a new admin to each step in one click', async () => {
    let { signIn } = setup(fresh())
    let { html } = await signIn(OCTOCAT)
    assert.match(html, /<h2 id="setup-title" class="section-title">Getting started<\/h2>/)
    assert.match(html, /1 of 5 steps/)
    assert.match(html, /href="https:\/\/github.com\/organizations\/sakuga-software\/settings\/installations\/\d+"[^>]*>Choose the repos on GitHub/)
    assert.match(html, /href="\/settings#new-provider"[^>]*>Add a provider/)
    assert.match(html, /href="\/runners"[^>]*>Create a runner/)
    assert.match(html, /href="\/repos"[^>]*>Enable a repo/)
    assert.match(html, /Open a pull request/)
    assert.doesNotMatch(html, /Ask an admin/)
  })

  it('shows a member the same list to read, with "Ask an admin" and no link to a step to do', async () => {
    let { signIn } = setup(fresh())
    let { html } = await signIn(CAMILLE)
    assert.match(html, /Getting started/)
    assert.equal(html.match(/Ask an admin of the organization\./g)?.length, 3)
    assert.doesNotMatch(html, /href="\/runners"[^>]*>Create a runner/)
    assert.doesNotMatch(html, /href="\/repos"[^>]*>Enable a repo/)
    assert.doesNotMatch(html, /href="\/settings#new-provider"/)
  })

  it('is not on the dashboard of an org with a published review', async () => {
    let { signIn } = setup()
    let { html } = await signIn(OCTOCAT)
    assert.doesNotMatch(html, /Mise en route/)
  })
})

describe('"To do" and the band of numbers (REV-91)', () => {
  it('weighs the mean time of each day by its published reviews', () => {
    let day = (n: number, mean: number | null) => ({ day: '2026-10-29', published: { lite: n, balanced: 0, heavy: 0 }, failed: 0, meanDurationMs: mean })
    assert.equal(weekMeanDuration([day(1, 60_000), day(3, 120_000)]), 105_000)
    assert.equal(weekMeanDuration([day(0, null), day(2, 30_000)]), 30_000)
    assert.equal(weekMeanDuration([day(0, null)]), null)
  })

  it('lists the cost over its alert, the silent runner and review.yml, each with its way out, and counts them', async () => {
    let { signIn } = setup(
      screen({
        banner: null,
        runners: [{ id: 'run9', name: 'runner-laptop', orgId: ORG.id, lastSeenAt: new Date(NOW.getTime() - 47 * 60_000), running: 0, busy: false }],
      }),
    )
    let { html } = await signIn(OCTOCAT)
    let todo = html.slice(html.indexOf('id="todo-title"'), html.indexOf('</ul>', html.indexOf('id="todo-title"')))
    assert.match(todo, /To do <span class="count">3<\/span>/)
    assert.match(todo, /The daily alert threshold is reached/)
    assert.match(todo, /\$4\.50 of \$5\.00 · 90%/)
    assert.match(todo, /href="\/settings#cap"[^>]*>Change the cap/)
    assert.match(todo, /<code>runner-laptop<\/code> has given no signal for 47 min/)
    assert.match(todo, /It has no job/)
    assert.match(todo, /still on\s*<code>review.yml<\/code>/)
    // A member reads where the limit is, and cannot change it.
    let member = (await signIn(CAMILLE)).html
    assert.match(member, /href="\/settings#cap"[^>]*>See the cap/)
  })

  it('counts the silent runners that the bounded list leaves out, with no empty names (REV-91)', async () => {
    let { signIn } = setup(screen({ banner: null, workflowRepos: [], runners: [], runnerCounts: { online: 0, late: 1, offline: 4, ready: 0 } }))
    let { html } = await signIn(OCTOCAT)
    let todo = html.slice(html.indexOf('id="todo-title"'), html.indexOf('</section>', html.indexOf('id="todo-runners"')))
    assert.match(todo, /<h3 id="todo-runners" class="todo-title">5 runners give no signal<\/h3>/)
    assert.match(todo, /<p class="hint">A runner is online again at its next signal\.<\/p>/)
    // Each row is a region named by its title, inside an item of the list.
    assert.match(html, /<li><section aria-labelledby="todo-runners" class="todo">/)
    let one = (await setup(screen({ banner: null, workflowRepos: [], runners: [], runnerCounts: { online: 0, late: 1, offline: 0, ready: 0 } })).signIn(OCTOCAT)).html
    assert.match(one, /1 runner gives no signal/)
  })

  it('says a limit of 0 is reached with no share and no bar, never "NaN%" (REV-91)', async () => {
    let { signIn } = setup(screen({ banner: null, workflowRepos: [], caps: { dailyCapUsd: 0, monthlyCapUsd: null, alertPct: 80 } }))
    let { html } = await signIn(OCTOCAT)
    let todo = html.slice(html.indexOf('id="todo-title"'), html.indexOf('</ul>', html.indexOf('id="todo-title"')))
    assert.match(todo, /The daily cap is reached/)
    assert.match(todo, /\$4\.50 of \$0\.00<\/span>/)
    assert.doesNotMatch(todo, /NaN|Infinity/)
    assert.doesNotMatch(todo, /dash-gauge/)
  })

  it('says in the band that the limit of the month is reached, 0 included (REV-91)', async () => {
    for (let monthlyCapUsd of [0, 20]) {
      let { signIn } = setup(screen({ caps: { dailyCapUsd: null, monthlyCapUsd, alertPct: 80 } }))
      let { html } = await signIn(OCTOCAT)
      let kpis = html.slice(html.indexOf('class="dash-kpis'), html.indexOf('</section>', html.indexOf('class="dash-kpis')))
      assert.match(kpis, new RegExp(`cap reached · of \\$${monthlyCapUsd}\\.00`))
      assert.doesNotMatch(kpis, /alert at 80/)
    }
    let { signIn } = setup(screen({ caps: { dailyCapUsd: null, monthlyCapUsd: 150, alertPct: 80 } }))
    assert.match((await signIn(OCTOCAT)).html, /of \$150\.00 · alert at 80%/)
  })

  it('shows no "To do" when nothing is to do (KNT-193)', async () => {
    let { signIn } = setup(
      screen({ banner: null, workflowRepos: [], runners: [], caps: { dailyCapUsd: null, monthlyCapUsd: null, alertPct: 80 } }),
    )
    let { html } = await signIn(OCTOCAT)
    assert.doesNotMatch(html, /id="todo-title"/)
    assert.doesNotMatch(html, /class="dash-todo"/)
    assert.doesNotMatch(html, /Nothing to do/)
    // The rest of the dashboard stays.
    assert.match(html, /aria-label="At a glance"/)
  })

  it('makes "No cap" a link to the caps of the settings for an admin, and plain text for a member (KNT-190)', async () => {
    let noCap = screen({ caps: { dailyCapUsd: null, monthlyCapUsd: null, alertPct: 80 } })
    let admin = (await setup(noCap).signIn(OCTOCAT)).html
    let link = /<a href="\/settings#cap">No cap<span class="visually-hidden">: set a cap in the settings<\/span><\/a>/g
    // The meter of the day and the one of the month.
    assert.equal(admin.match(link)?.length, 2)
    let kpis = admin.slice(admin.indexOf('aria-label="At a glance"'), admin.indexOf('</section>', admin.indexOf('aria-label="At a glance"')))
    assert.match(kpis, /<a href="\/settings#cap">no cap<span class="visually-hidden">: set a cap in the settings<\/span><\/a>/)

    let member = (await setup(noCap).signIn(CAMILLE)).html
    assert.doesNotMatch(member, /<a href="\/settings#cap">(No|no) cap/)
    assert.match(member, /<span class="status status-stale">No cap<\/span>/)
    assert.match(member, /<span class="kpi-sub\s*">no cap<\/span>/)
    // The hint of a member leads to the same section of the settings; an admin has the links instead.
    assert.match(member, /An admin sets it in <a href="\/settings#cap">Settings<\/a>\./)
    assert.doesNotMatch(admin, /An admin sets it in/)

    // A cap that is set: no link on its state.
    let capped = (await setup(screen({ caps: { dailyCapUsd: 5, monthlyCapUsd: 100, alertPct: 80 } })).signIn(OCTOCAT)).html
    assert.doesNotMatch(capped, /(No|no) cap/)
  })
})

describe('the dashboard', () => {
  it('shows the failure, the week, the last reviews, the cost, the queue and the runners to an admin', async () => {
    let { signIn, reads } = setup()
    let { html } = await signIn(OCTOCAT)
    assert.deepEqual([...new Set(reads)], [ORG.id])
    assert.match(html, /The lite review of <span class="mono">sakuga-software\/orchard#128<\/span> failed/)
    assert.match(html, /the runner stopped answering during the job twice, last shared-01/)
    assert.match(html, /The previous review \(3\/5, published on/)
    assert.match(html, /href="https:\/\/github.com\/sakuga-software\/orchard\/pull\/128"/)
    assert.match(html, /action="\/jobs\/11111111-1111-4111-8111-111111111111\/retry"/)
    assert.match(html, /Run again at balanced/)
    assert.match(html, /unknown cost/)
    assert.match(html, /Published reviews · 7 days/)
    assert.match(html, /Changes requested/)
    // KNT-187: the score of a review drawn with its marks, in the band of a low score, and its number.
    assert.match(
      html,
      /<td data-label="Score" class="num mono"><span class="score score-low score-n2"><span aria-hidden="true" class="score-marks">(?:<span><\/span>){5}<\/span><span class="score-value">2\/5<\/span><\/span><\/td>/,
    )
    assert.match(html, /Alert threshold reached/)
    assert.match(html, /2 reviews or resolutions of the month with no known/)
    assert.match(html, /On <span class="mono">runner-1<\/span>/)
    assert.match(html, /attempt 2/)
    // REV-43: the queue says "held until" with a hint, never the "bail" of the runner protocol.
    assert.match(html, /<span title="Without a signal of the runner before this hour, the job goes back to the queue.">\s*held until <time/)
    assert.doesNotMatch(html, /\bbail\b/)
    assert.match(html, /href="\/runners"/)
    // REV-91: the last reviews link the screen of each pull request, and "Tous les findings".
    assert.match(html, /href="\/repos\/22222222-2222-4222-8222-222222222222\/pulls\/\d+"/)
    assert.match(html, /<a href="\/findings">All findings<\/a>/)
    assert.match(html, /No closed finding over 30 days\. The share of the findings that a push fixes shows here from 10/)
    assert.doesNotMatch(html.replace(/ d="[^"]*"/g, ''), /\bM[0-9]\b/, 'no milestone of the team on screen, the paths of the icons aside (REV-43)')
    assert.doesNotMatch(html, / — /, 'no em dash between two parts of a sentence (REV-43)')
    assert.match(html, /still on\s*<code>review.yml<\/code>/)
    // KNT-179: its link opens the filter of the repos that still hold review.yml.
    assert.match(html, /<a href="\/repos\?filter=switching" class="button">\s*See the repos/)
    assert.match(html, /src="\/assets\/dashboard.js\?v=1.2.3"/)
  })

  it('draws no precision bar without closed findings, never NaN (REV-91)', async () => {
    let { store } = fakeFindingsScreenStore({ report: { ...EMPTY_REPORT, org: { fixed: 0, dismissed: 0, closed: 0, rate: 0.5 } } })
    let { signIn } = setup(screen(), undefined, undefined, false, store)
    let { html } = await signIn()
    let kpis = html.slice(html.indexOf('class="dash-kpis'), html.indexOf('</section>', html.indexOf('class="dash-kpis')))
    assert.doesNotMatch(kpis, /NaN|Infinity/)
    assert.match(kpis, /Precision · 30 d<\/span><span class="kpi-value kpi-pending">—<\/span>/)
  })

  it('shows the precision of the org and of its repositories, or "n = 9 of 10" under 10 closed findings (REV-18)', async () => {
    let { store } = fakeFindingsScreenStore({
      report: {
        ...EMPTY_REPORT,
        org: precisionOf(41, 9),
        repos: [
          { id: '33333333-3333-4333-8333-333333333333', fullName: 'sakuga-software/orchard', ...precisionOf(37, 4) },
          { id: '44444444-4444-4444-8444-444444444444', fullName: 'sakuga-software/fruitback', ...precisionOf(4, 5) },
          // A name with no owner stays whole.
          { id: '55555555-5555-4555-8555-555555555555', fullName: 'loner', ...precisionOf(1, 0) },
        ],
        repoCount: 3,
      },
    })
    let { signIn } = setup(screen(), undefined, undefined, false, store)
    let { html } = await signIn()
    assert.match(html, /<span title="41 fixed · 9 dismissed" class="precision-value precision-large">82%/)
    assert.match(html, /href="\/findings\?status=closed&amp;repo=33333333-3333-4333-8333-333333333333"[^>]*>orchard<\/a><span class="precision-figures"><span title="37 fixed · 4 dismissed" class="precision-value">90%/)
    assert.match(html, />fruitback<\/a><span class="precision-figures"><span [^>]*class="precision-value precision-pending">n = 9 of 10/)
    assert.match(html, /title="loner" class="precision-name">loner<\/a>/)
    assert.doesNotMatch(html, /No closed finding over 30 days/)
  })

  it('puts "Updated at · Refresh" in the page header at the right of the title, out of the part that the refresh replaces (KNT-141)', async () => {
    for (let user of [OCTOCAT, CAMILLE]) {
      let { signIn } = setup()
      let { html } = await signIn(user)
      let header = html.slice(html.indexOf('<div class="page-header">'), html.indexOf('id="dashboard-live"'))
      // KNT-97: the period of the numbers comes first in the same block, then "Updated".
      assert.match(header, /<h1 class="page-title">Dashboard<\/h1><\/div><div class="page-meta"><div class="dash-meta"><nav aria-label="Period of the numbers" class="segmented-links dash-periods">/)
      assert.match(header, /<p class="dash-updated"><span data-updated="[^"]+">Updated at /)
      assert.match(header, /<a href="\/">Refresh<\/a><\/p><\/div><\/div>/)
      assert.equal(html.match(/data-updated=/g)?.length, 1, 'one stamp on the page')
    }
  })

  it('shows the same dashboard to a member, without the retry buttons', async () => {
    let { signIn } = setup()
    let { html } = await signIn(CAMILLE)
    assert.match(html, /Read only/)
    assert.match(html, /the runner stopped answering during the job twice/)
    assert.doesNotMatch(html, /\/retry"/)
    assert.doesNotMatch(html, /Run again at/)
    assert.doesNotMatch(html, /\/dismiss"/)
  })

  it('says that a retry is under way, with no button, until its review is published', async () => {
    let { signIn } = setup(screen({ banner: banner({ retry: { id: 'j9', level: 'balanced', state: 'queued' } }) }))
    let { html } = await signIn(OCTOCAT)
    assert.match(html, /Retry at balanced queued/)
    assert.doesNotMatch(html, /Run again at/)
  })

  it('lists the runners that work first, the offline ones after, with the counts of all and a link to the rest (REV-37)', async () => {
    let { signIn } = setup(
      screen({
        runners: [
          { id: 'run1', name: 'runner-1', orgId: ORG.id, lastSeenAt: new Date(NOW.getTime() - 5_000), running: 1, busy: true },
          { id: 'run2', name: 'runner-0', orgId: ORG.id, lastSeenAt: new Date(NOW.getTime() - 3 * 86_400_000), running: 0, busy: false },
        ],
        runnerCounts: { online: 1, late: 0, offline: 23, ready: 0 },
      }),
    )
    let { html } = await signIn(OCTOCAT)
    let section = html.slice(html.indexOf('id="dash-runners-title"'))
    assert.match(section, /<p class="runner-counts">1 online · 23 offline<\/p>/)
    assert.match(section, /<span class="status status-offline">Offline for 3 d<\/span>/)
    assert.ok(section.indexOf('runner-1') < section.indexOf('runner-0'), 'the store order stays: the online runner first')
    assert.match(section, /<a href="\/runners">and 22 more<span class="visually-hidden"> on the Runners screen<\/span><\/a>/)
  })

  it('says how many runners are ready beside "Runners", and which runner of the service is busy elsewhere (KNT-189)', async () => {
    let { signIn } = setup(
      screen({
        runners: [
          { id: 'run1', name: 'runner-1', orgId: ORG.id, lastSeenAt: new Date(NOW.getTime() - 5_000), running: 1, busy: true },
          { id: 'run2', name: 'runner-2', orgId: ORG.id, lastSeenAt: new Date(NOW.getTime() - 5_000), running: 0, busy: false },
          { id: 'run3', name: 'shared-02', orgId: null, lastSeenAt: new Date(NOW.getTime() - 5_000), running: 0, busy: true },
        ],
      }),
    )
    let { html } = await signIn(OCTOCAT)
    let section = html.slice(html.indexOf('aria-labelledby="queue-title"'))
    assert.match(section, /data-ready="1"[^>]*class="runner-ready">1 ready \/ 3 online<\/span>/)
    // "3 online" alone would repeat the count beside the title.
    assert.doesNotMatch(section, /class="runner-counts"/)
    assert.match(section, /shared-02.*?Busy with a job of another organization/s)
    // The live state of the browser: hidden in the HTML of the server.
    assert.match(section, /<span[^>]*class="live-state"[^>]*hidden[^>]*>|<span[^>]*hidden[^>]*class="live-state"/)
    assert.match(section, /data-live-queue/)
  })

  it('says that jobs wait with no runner online, since when, and what to do (REV-52)', async () => {
    let since = new Date(NOW.getTime() - 14 * 60_000)
    let lastSeen = new Date(NOW.getTime() - 2 * 3_600_000)
    let { signIn } = setup(screen({ runners: [], runnerCounts: { online: 0, late: 0, offline: 1, ready: 0 }, stall: { count: 2, since, lastRunnerSeenAt: lastSeen, serviceKeyJobs: 0, serviceRunnersOnline: 0 } }))
    let { html } = await signIn(OCTOCAT)
    let section = html.slice(html.indexOf('id="todo-stall"'), html.indexOf('</li>', html.indexOf('id="todo-stall"')))
    assert.match(section, /2 jobs have waited in the queue for more than 10 min \(the oldest for 14 min\)/)
    assert.match(section, /No runner online for 2 h/)
    assert.match(section, /Start a runner, see the Runners screen/)
    assert.match(section, /<a href="\/runners" class="button">See the runners<\/a>/)
    assert.ok(html.indexOf('id="todo-stall"') < html.indexOf('id="todo-failure-'), 'the queue comes before the failure')
    assert.ok(html.indexOf('id="todo-stall"') < html.indexOf('id="dash-runners-title"'))
    // REV-91: each row of "To do" has its own id, once on the page, and names its region with it.
    let ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]!)
    assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], 'no id twice on the page')
    assert.match(html, /aria-labelledby="todo-stall"/)
    assert.match(html, /aria-labelledby="todo-failure-11111111-1111-4111-8111-111111111111"/)
    assert.match(html, /<h3 id="todo-failure-11111111-1111-4111-8111-111111111111" class="todo-title">/)

    assert.deepEqual(stallText({ count: 1, since, lastRunnerSeenAt: null, serviceKeyJobs: 0, serviceRunnersOnline: 0 }, 0, NOW).cause, 'No runner ever called Kentō.')
    let busy = stallText({ count: 1, since, lastRunnerSeenAt: NOW, serviceKeyJobs: 0, serviceRunnersOnline: 0 }, 2, NOW)
    assert.match(busy.title, /^1 job has waited in the queue/)
    assert.match(busy.cause, /^2 runners are online, but none takes these jobs/)
  })

  it('says that jobs with no provider wait for a runner with an OpenRouter key (REV-130)', async () => {
    let since = new Date(NOW.getTime() - 14 * 60_000)
    let all = stallText({ count: 2, since, lastRunnerSeenAt: NOW, serviceKeyJobs: 2, serviceRunnersOnline: 0 }, 1, NOW)
    assert.equal(
      all.cause,
      'These jobs have no provider: they wait for a runner with an OpenRouter key. The key of the service goes only to a runner of the service, never to a runner of your organization.',
    )
    assert.equal(all.action, 'Give your runner its own OpenRouter key (PROVIDER_KIND=openrouter and PROVIDER_API_KEY), or add a provider in Settings.')
    assert.match(stallText({ count: 3, since, lastRunnerSeenAt: NOW, serviceKeyJobs: 1, serviceRunnersOnline: 0 }, 1, NOW).cause, /^1 of these jobs has no provider: it waits for a runner with an OpenRouter key\./)
    // A trusted runner of the service is online: the jobs wait for it to be free, and no key is missing.
    let busy = stallText({ count: 2, since, lastRunnerSeenAt: NOW, serviceKeyJobs: 2, serviceRunnersOnline: 1 }, 2, NOW)
    assert.match(busy.cause, /^2 runners are online, but none takes these jobs/)
    assert.doesNotMatch(`${busy.cause} ${busy.action}`, /OpenRouter key/)
    // With no runner online, the cause stays the missing runner.
    assert.match(stallText({ count: 2, since, lastRunnerSeenAt: null, serviceKeyJobs: 2, serviceRunnersOnline: 0 }, 0, NOW).cause, /^No runner ever called Kentō/)

    let { signIn } = setup(screen({ runnerCounts: { online: 1, late: 0, offline: 0, ready: 0 }, stall: { count: 2, since, lastRunnerSeenAt: NOW, serviceKeyJobs: 2, serviceRunnersOnline: 0 } }))
    let { html } = await signIn(OCTOCAT)
    let section = html.slice(html.indexOf('id="todo-stall"'), html.indexOf('</li>', html.indexOf('id="todo-stall"')))
    assert.match(section, /These jobs have no provider: they wait for a runner with an OpenRouter key\./)
    assert.match(section, /Give your runner its own OpenRouter key \(PROVIDER_KIND=openrouter and PROVIDER_API_KEY\), or add a provider in Settings\./)
  })

  it('has no banner of the queue while no job waits for too long', async () => {
    let { signIn } = setup()
    let { html } = await signIn(OCTOCAT)
    assert.doesNotMatch(html, /todo-stall/)
  })

  it('has empty states', async () => {
    let { signIn } = setup(
      screen({
        banner: null,
        failures: [],
        recent: [],
        workflowRepos: [],
        runners: [],
        caps: { dailyCapUsd: null, monthlyCapUsd: null, alertPct: 80 },
        costs: { dayUsd: 0, monthUsd: 0, dayByProvider: [], monthByProvider: [], monthUnknown: 0 },
        queue: { running: [], queued: [], runningCount: 0, queuedCount: 0 },
      }),
    )
    let { html } = await signIn(OCTOCAT)
    assert.doesNotMatch(html, /<\/span> failed/)
    assert.match(html, /No review yet/)
    assert.match(html, /No failure to handle over 7 days/)
    // An admin: "No cap" leads to the caps (KNT-190); the hint for a member is in the test of KNT-190.
    assert.match(html, /No cap<span class="visually-hidden">: set a cap in the settings<\/span>/)
    assert.doesNotMatch(html, /The organization has no cap/)
    assert.match(html, /No runner/)
    assert.doesNotMatch(html, /review.yml/)
  })

  it('lets an admin retry a failed job, with a CSRF token, and says what happened', async () => {
    let { signIn, request, retries } = setup()
    let { cookie, csrf } = await signIn(OCTOCAT)
    let response = await request(`/jobs/${JOB_ID}/retry`, { cookie, form: { _csrf: csrf, level: 'balanced' } })
    assert.equal(response.status, 303)
    assert.equal(response.headers.get('Location'), '/?notice=retried')
    assert.deepEqual(retries, [`${ORG.id} ${JOB_ID} balanced ${HEAD}`])
    let html = await (await request('/?notice=retried', { cookie })).text()
    assert.match(html, /Review started again/)
  })

  it('refuses a retry from a member, without a CSRF token, or with an unknown level', async () => {
    let { signIn, request, retries } = setup()
    let member = await signIn(CAMILLE)
    assert.equal((await request(`/jobs/${JOB_ID}/retry`, { cookie: member.cookie, form: { _csrf: member.csrf, level: 'lite' } })).status, 403)
    let admin = await signIn(OCTOCAT)
    assert.notEqual((await request(`/jobs/${JOB_ID}/retry`, { cookie: admin.cookie, form: { level: 'lite' } })).status, 303)
    assert.equal((await request(`/jobs/${JOB_ID}/retry`, { cookie: admin.cookie, form: { _csrf: admin.csrf, level: 'ultra' } })).status, 400)
    assert.deepEqual(retries, [])
  })

  it('sends a bad id to "missing" without asking the store', async () => {
    let { signIn, request, retries } = setup()
    let { cookie, csrf } = await signIn(OCTOCAT)
    let response = await request('/jobs/not-a-uuid/retry', { cookie, form: { _csrf: csrf, level: 'lite' } })
    assert.equal(response.headers.get('Location'), '/?notice=missing')
    assert.deepEqual(retries, [])
  })

  it('asks GitHub for the head of the pull request before a retry', async () => {
    let { signIn, request, retries, asked } = setup(screen(), { kind: 'queued', jobId: 'new' }, { open: true, headSha: 'b'.repeat(40) })
    let { cookie, csrf } = await signIn(OCTOCAT)
    let response = await request(`/jobs/${JOB_ID}/retry`, { cookie, form: { _csrf: csrf, level: 'lite' } })
    assert.deepEqual(asked, ['42 7 sakuga-software/orchard#128'])
    assert.deepEqual(retries, [`${ORG.id} ${JOB_ID} lite ${'b'.repeat(40)}`])
    assert.equal(response.headers.get('Location'), '/?notice=stale')
  })

  it('queues nothing for a pull request closed on GitHub, or when GitHub does not answer', async () => {
    for (let [github, notice] of [
      [{ open: false, headSha: HEAD }, 'closed'],
      [new Error('502'), 'github_failed'],
    ] as const) {
      let { signIn, request, retries } = setup(screen(), { kind: 'queued', jobId: 'new' }, github)
      let { cookie, csrf } = await signIn(OCTOCAT)
      let response = await request(`/jobs/${JOB_ID}/retry`, { cookie, form: { _csrf: csrf, level: 'lite' } })
      assert.equal(response.headers.get('Location'), `/?notice=${notice}`)
      assert.deepEqual(retries, [])
    }
  })

  it('without the GitHub App, lets the jobs of the database decide', async () => {
    let { signIn, request, retries } = setup(screen(), { kind: 'queued', jobId: 'new' }, null)
    let { cookie, csrf } = await signIn(OCTOCAT)
    let response = await request(`/jobs/${JOB_ID}/retry`, { cookie, form: { _csrf: csrf, level: 'heavy' } })
    assert.equal(response.headers.get('Location'), '/?notice=retried')
    assert.deepEqual(retries, [`${ORG.id} ${JOB_ID} heavy null`])
  })

  it('logs a retry at level info, with the review level in its own field', async () => {
    let { signIn, request } = setup(screen(), { kind: 'queued', jobId: 'new' }, null)
    let { cookie, csrf } = await signIn(OCTOCAT)
    let out = ''
    let write = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: string) => {
      out += chunk
      return true
    }) as typeof process.stdout.write
    try {
      await request(`/jobs/${JOB_ID}/retry`, { cookie, form: { _csrf: csrf, level: 'heavy' } })
    } finally {
      process.stdout.write = write
    }
    let line = out
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .find((l) => l.event === 'dashboard.retry')
    assert.equal(line?.level, 'info')
    assert.equal(line?.reviewLevel, 'heavy')
  })

  it('gives an admin "Hide" on the banner and on each failure of the list (REV-59)', async () => {
    let { signIn } = setup()
    let { html } = await signIn(OCTOCAT)
    assert.match(html, new RegExp(`action="/jobs/${JOB_ID}/dismiss"`))
    assert.match(html, /aria-label="Hide the failure of sakuga-software\/orchard#128"/)
  })

  it('lets an admin hide a failure, with a CSRF token, and says that the week still counts it (REV-59)', async () => {
    let { signIn, request, dismissals } = setup()
    let { cookie, csrf } = await signIn(OCTOCAT)
    let response = await request(`/jobs/${JOB_ID}/dismiss`, { cookie, form: { _csrf: csrf } })
    assert.equal(response.status, 303)
    assert.equal(response.headers.get('Location'), '/?notice=dismissed')
    assert.deepEqual(dismissals, [`${ORG.id} ${JOB_ID} ${OCTOCAT.login}`])
    let html = await (await request('/?notice=dismissed', { cookie })).text()
    assert.match(html, /Failure hidden\. It still counts in "Failures · 7 d"/)
  })

  it('refuses "Hide" from a member or without a CSRF token, and says when nothing was hidden (REV-59)', async () => {
    let { signIn, request, dismissals } = setup()
    let member = await signIn(CAMILLE)
    assert.equal((await request(`/jobs/${JOB_ID}/dismiss`, { cookie: member.cookie, form: { _csrf: member.csrf } })).status, 403)
    let admin = await signIn(OCTOCAT)
    assert.notEqual((await request(`/jobs/${JOB_ID}/dismiss`, { cookie: admin.cookie, form: {} })).status, 303)
    assert.deepEqual(dismissals, [])
    let bad = await request('/jobs/not-a-uuid/dismiss', { cookie: admin.cookie, form: { _csrf: admin.csrf } })
    assert.equal(bad.headers.get('Location'), '/?notice=dismiss_missing')
    assert.deepEqual(dismissals, [])
    let other = await request(`/jobs/${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}/dismiss`, { cookie: admin.cookie, form: { _csrf: admin.csrf } })
    assert.equal(other.headers.get('Location'), '/?notice=dismiss_missing')
  })

  it('maps each outcome of a retry to its notice', async () => {
    for (let [kind, notice] of [
      ['already', 'already'],
      ['stale', 'stale'],
      ['not_found', 'missing'],
      ['capped', 'capped'],
    ] as const) {
      let { signIn, request } = setup(screen(), kind === 'already' ? { kind, jobId: 'x' } : kind === 'capped' ? { kind, period: 'day' } : { kind })
      let { cookie, csrf } = await signIn(OCTOCAT)
      let response = await request(`/jobs/${JOB_ID}/retry`, { cookie, form: { _csrf: csrf, level: 'lite' } })
      assert.equal(response.headers.get('Location'), `/?notice=${notice}`)
    }
  })
})

describe('the precision of the dashboard by window (KNT-191)', () => {
  /** A Findings store that records the window of each read. */
  function windowed() {
    let windows: (number | undefined)[] = []
    let report = {
      ...EMPTY_REPORT,
      org: precisionOf(41, 9),
      repos: [
        { ...precisionOf(30, 5), id: 'r1', fullName: 'sakuga-software/orchard' },
        { ...precisionOf(3, 2), id: 'r2', fullName: 'sakuga-software/dojo' },
      ],
      repoCount: 3,
    }
    let store: FindingsScreenStore = {
      ...fakeFindingsScreenStore().store,
      async precision(_orgId, days) {
        windows.push(days)
        return report
      },
    }
    return { store, windows, report }
  }

  it('reads 30 days by default and 7 days from ?precision=7, and sends any other value back to the URL without it', async () => {
    let findings = windowed()
    let { signIn, request } = setup(screen(), undefined, undefined, false, findings.store)
    let { cookie, html } = await signIn(OCTOCAT)
    assert.deepEqual(findings.windows, [30])
    assert.match(html, /Precision · 30 d/)

    let seven = await (await request('/?precision=7', { cookie })).text()
    assert.deepEqual(findings.windows, [30, 7])
    assert.match(seven, /Precision · 7 d/)
    assert.match(seven, /over 7 days, whole org/)
    assert.match(seven, /<a href="\/\?precision=7#precision-title" aria-current="page">7 days<\/a>/)
    assert.match(seven, /<a href="\/#precision-title">30 days<\/a>/)

    for (let [asked, location] of [
      ['30', '/'],
      ['14', '/'],
      ['14&notice=retried', '/?notice=retried'],
    ] as const) {
      let response = await request(`/?precision=${asked}`, { cookie })
      assert.equal(response.status, 303, asked)
      assert.equal(response.headers.get('Location'), location)
    }
    assert.deepEqual(findings.windows, [30, 7])
  })

  it('renders the list that the chart reads, with a hidden chart box and the key of its numbers', async () => {
    let findings = windowed()
    let { html } = await setup(screen(), undefined, undefined, false, findings.store).signIn(OCTOCAT)
    let block = html.slice(html.indexOf('id="precision-block"') - 80)
    assert.match(block, new RegExp(`data-keep="${precisionKey(findings.report, 30)}"`))
    // The attributes in any order (Kentō #34df04).
    assert.match(block, /<div(?=[^>]*\sdata-kind="bars")(?=[^>]*\shidden[\s>])(?=[^>]*\sclass="chart-box")[^>]*>/)
    assert.match(block, /<ul[^>]*id="precision-list"[^>]*>/)
    // A share with enough closed findings has its value; one under the minimum has none (no bar).
    // The attributes in any order (Kentō #13de56).
    assert.match(block, /<li(?=[^>]*\sdata-label="orchard")(?=[^>]*\sdata-value="85\.7")[^>]*>/)
    assert.match(block, /<li(?=[^>]*\sdata-label="dojo")(?=[^>]*\sdata-value="")[^>]*>/)
    assert.match(block, /and 1 more repo with fewer closed findings/)
  })

  it('shows the list alone when the asset server cannot serve the charts (Fable P2-2 of #65)', async () => {
    let findings = windowed()
    let { html } = await setup(screen(), undefined, undefined, false, findings.store, false).signIn(OCTOCAT)
    assert.doesNotMatch(html, /chart-box|importmap/)
    assert.match(html, /<ul[^>]*id="precision-list"/)
    assert.match(html, /orchard/)
  })

  it('reads 7 days by default, today or 30 days from ?period=, keeps it in its links, and drops a default or unknown value (KNT-97)', async () => {
    let { signIn, request, periods } = setup()
    let { cookie, html } = await signIn(OCTOCAT)
    assert.deepEqual(periods, ['7d'])
    assert.match(html, /Published reviews · 7 d/)
    assert.match(html, /Failures · 7 d/)
    assert.match(html, /<a href="\/" aria-current="page">7 d<\/a>/)
    // What the failures of the period are counted out of.
    assert.match(html, /<span class="kpi-sub">of 40 jobs · 2 runners, 1 key<\/span>/)

    let month = await (await request('/?period=30d&precision=7', { cookie })).text()
    assert.deepEqual(periods, ['7d', '30d'])
    assert.match(month, /Published reviews · 30 d/)
    assert.match(month, /Failures · 30 d/)
    assert.match(month, /Published reviews · 30 days, day by day/)
    assert.match(month, /<a href="\/\?period=30d&amp;precision=7" aria-current="page">30 d<\/a>/)
    assert.match(month, /<a href="\/\?period=today&amp;precision=7">Today<\/a>/)
    // The window of the precision keeps the period, and "Refresh" keeps both.
    assert.match(month, /<a href="\/\?period=30d#precision-title">30 days<\/a>/)
    assert.match(month, /<a href="\/\?period=30d&amp;precision=7">Refresh<\/a>/)

    // Today has one day: no chart of days, and no "N today" beside the mean.
    let today = await (await request('/?period=today', { cookie })).text()
    assert.match(today, /Published reviews · today/)
    assert.doesNotMatch(today, /class="kpi-bars"/)
    assert.doesNotMatch(today, /<span class="kpi-sub">\d+ today/)

    for (let [asked, location] of [
      ['7d', '/'],
      ['week', '/'],
      ['7d&precision=7', '/?precision=7'],
      ['bogus&notice=retried', '/?notice=retried'],
    ] as const) {
      let response = await request(`/?period=${asked}`, { cookie })
      assert.equal(response.status, 303, asked)
      assert.equal(response.headers.get('Location'), location)
    }
    assert.deepEqual(periods, ['7d', '30d', 'today'])
  })

  it('writes the link of a period and what the failures are counted out of (KNT-97)', () => {
    assert.equal(dashboardHref({}), '/')
    assert.equal(dashboardHref({ period: '7d', precision: 30 }), '/')
    assert.equal(dashboardHref({ period: 'today' }), '/?period=today')
    assert.equal(dashboardHref({ period: '30d', precision: 7 }, '#x'), '/?period=30d&precision=7#x')
    assert.equal(precisionHref(7, 'today'), '/?period=today&precision=7#precision-title')
    assert.equal(jobsText({ ended: 0, runners: 0, keys: 0 }), 'no job ended')
    assert.equal(jobsText({ ended: 1, runners: 1, keys: 1 }), 'of 1 job · 1 runner, 1 key')
    assert.equal(jobsText({ ended: 92, runners: 3, keys: 2 }), 'of 92 jobs · 3 runners, 2 keys')
    // Jobs that no runner claimed (a failure before the claim): no "0 runners".
    assert.equal(jobsText({ ended: 2, runners: 0, keys: 1 }), 'of 2 jobs · 1 key')
  })

  it('links "All reviews" under the last reviews, and lists them by pages for a member (KNT-97)', async () => {
    let { signIn, request, pages } = setup()
    let { cookie, html } = await signIn(CAMILLE)
    assert.match(html, /<p class="dash-more"><a href="\/reviews">All reviews<\/a><\/p>/)
    let response = await request('/reviews?page=2', { cookie })
    assert.equal(response.status, 200)
    let list = await response.text()
    assert.deepEqual(pages, [2])
    assert.match(list, /<h1 class="page-title">All reviews<\/h1>/)
    assert.match(list, /<caption class="visually-hidden">All reviews, the most recent first<\/caption>/)
    assert.match(list, /orchard #127/)
    assert.match(list, /51 to 51 of 120 reviews/)
    assert.match(list, /<a href="\/reviews"[^>]*rel="prev"|<a[^>]*href="\/reviews"[^>]*rel="prev"/)
    // A page that is not a number reads as the first one.
    await request('/reviews?page=abc', { cookie })
    assert.deepEqual(pages, [2, 1])
    // Signed out: the sign-in, as every screen.
    assert.equal((await request('/reviews', {})).status, 303)
  })

  it('reads a window, makes its link, and changes its key when a number changes', () => {
    assert.equal(readPrecisionWindow(null), 30)
    assert.equal(readPrecisionWindow('7'), 7)
    assert.equal(readPrecisionWindow('07'), 30)
    assert.equal(precisionHref(30), '/#precision-title')
    assert.equal(precisionHref(7), '/?precision=7#precision-title')
    let report = { ...EMPTY_REPORT, org: precisionOf(41, 9), repos: [{ ...precisionOf(30, 5), id: 'r1', fullName: 'a/b' }] }
    let key = precisionKey(report, 30)
    assert.equal(precisionKey(report, 30), key)
    assert.notEqual(precisionKey(report, 7), key)
    assert.notEqual(precisionKey({ ...report, repos: [{ ...precisionOf(31, 5), id: 'r1', fullName: 'a/b' }] }, 30), key)
  })
})
