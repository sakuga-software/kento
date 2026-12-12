import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { CAMILLE, STRANGER, cookieOf, cookiesOf, fakeAuth, OCTOCAT, ORG, OTHER_ORG, SESSION_COOKIE } from '../auth/test-helpers.ts'
import { disabledWebhook } from '../github/test-helpers.ts'
import type { AppStatus, ReadAppStatus } from '../org-settings/app-status.ts'
import type { OrgSettingsStore, OrgSettingsValues, OrgSettingsView } from '../org-settings/store.ts'
import { serviceOption, serviceProviders, type ProviderCatalog } from '../repo-config/providers.ts'
import { createAppRouter } from '../router.ts'

const COOKIE = SESSION_COOKIE
const NOW = new Date('2026-10-29T10:00:00Z')

function view(orgId: string, overrides: Partial<OrgSettingsView> = {}): OrgSettingsView {
  return {
    login: orgId === ORG.id ? 'sakuga-software' : 'orchard',
    githubInstallationId: orgId === ORG.id ? 1001 : 1002,
    suspendedAt: null,
    caps: { dailyCapUsd: null, monthlyCapUsd: null, alertPct: 80 },
    trustedBots: ['sakuga-agent[bot]'],
    config: {},
    version: 0,
    updatedBy: null,
    updatedAt: null,
    repos: { total: 4, enabled: 1 },
    costs: { dayUsd: 1.5, monthUsd: 12.25, dayByProvider: [{ providerId: null, label: 'Service key', usd: 1.5 }] },
    deliveries: {
      last: { deliveryId: 'd-2', event: 'pull_request', action: 'synchronize', status: 202, outcome: 'queued', reason: null, receivedAt: new Date(NOW.getTime() - 120_000) },
      lastPullRequest: { deliveryId: 'd-2', event: 'pull_request', action: 'synchronize', status: 202, outcome: 'queued', reason: null, receivedAt: new Date(NOW.getTime() - 120_000) },
      failures24h: 1,
      total24h: 9,
      lastFailure: { deliveryId: 'd-1', event: 'issue_comment', action: 'created', status: 500, outcome: 'failed', reason: 'database is down', receivedAt: new Date(NOW.getTime() - 3_600_000) },
    },
    ...overrides,
  }
}

const APP: AppStatus = {
  slug: 'kento-review',
  name: 'Kentō Review',
  htmlUrl: 'https://github.com/apps/kento-review',
  deliveriesUrl: 'https://github.com/organizations/sakuga-software/settings/apps/kento-review/advanced',
  webhook: { url: 'https://review.sakuga.dev/webhooks/github', sslVerified: true },
  installation: {
    permissions: { contents: 'read', pull_requests: 'write', issues: 'write', checks: 'write', members: 'read', metadata: 'read' },
    events: ['pull_request', 'issue_comment'],
    repositorySelection: 'all',
    suspendedAt: null,
    htmlUrl: 'https://github.com/organizations/sakuga-software/settings/installations/1001',
  },
}

/** The settings in memory, one row per org, with the same version rule as the real store. */
function fakeStore() {
  let rows: Record<string, OrgSettingsView> = { [ORG.id]: view(ORG.id), [OTHER_ORG.id]: view(OTHER_ORG.id) }
  let saves: { orgId: string; values: OrgSettingsValues }[] = []
  let store: OrgSettingsStore = {
    async read(orgId) {
      return rows[orgId] ? structuredClone(rows[orgId]) : null
    },
    async save(orgId, _userId, expectedVersion, change) {
      let row = rows[orgId]
      if (!row) return { kind: 'not_found' }
      if (row.version !== expectedVersion) return { kind: 'conflict', version: row.version, updatedBy: row.updatedBy, updatedAt: row.updatedAt }
      let next = change({ caps: { ...row.caps }, trustedBots: [...row.trustedBots], config: structuredClone(row.config) })
      Object.assign(row, next, { version: row.version + 1, updatedBy: 'octocat', updatedAt: NOW })
      saves.push({ orgId, values: next })
      return { kind: 'saved', version: row.version }
    },
    async trustedBotsFor() {
      return new Set()
    },
    async recordDelivery() {},
  }
  return { store, rows, saves }
}

function setup(app: Awaited<ReturnType<ReadAppStatus>> | null = { ok: true, status: APP }, providers: ProviderCatalog = serviceProviders) {
  let auth = fakeAuth({ orgs: [ORG, OTHER_ORG] })
  auth.setRole(ORG, OCTOCAT, 'admin')
  auth.setRole(ORG, CAMILLE, 'member')
  let fake = fakeStore()
  let router = createAppRouter({
    checkDatabase: async () => ({ status: 'ok', latencyMs: 1, migrations: 1 }),
    version: '1.2.3',
    commit: 'abcdef1234567',
    webhook: disabledWebhook,
    auth: { ...auth.deps, now: () => NOW.getTime() },
    orgSettings: {
      store: fake.store,
      providers,
      readAppStatus: app ? async () => app : null,
      webhookUrl: 'https://review.sakuga.dev/webhooks/github',
      webhookSecret: true,
    },
  })

  function request(path: string, init: { cookie?: string | null; form?: Record<string, string> } = {}) {
    let headers = new Headers()
    if (init.cookie) headers.set('Cookie', init.cookie)
    return router.fetch(
      new Request(new URL(path, 'http://localhost'), { method: init.form ? 'POST' : 'GET', headers, body: init.form ? new URLSearchParams(init.form) : undefined }),
    )
  }

  async function signIn(profile = OCTOCAT) {
    auth.as(profile)
    let start = await request('/login/github')
    let state = new URL(start.headers.get('Location')!).searchParams.get('state')!
    let callback = await request(`/auth/github/callback?code=good&state=${state}`, { cookie: cookiesOf(start) })
    let cookie = cookieOf(callback, COOKIE)!
    let html = await (await request('/settings', { cookie })).text()
    let csrf = /name="_csrf" value="([0-9a-f]+)"/.exec(html)?.[1] ?? ''
    return { cookie, csrf }
  }

  return { ...fake, auth, request, signIn }
}


/** REV-28. The fields that the page focuses at load: the `id` of each element with `autofocus`. */
function autofocused(html: string): string[] {
  return [...html.matchAll(/<(?:input|select|textarea)\b[^>]*\bautofocus\b[^>]*>/gi)].map((m) => /\bid="([^"]+)"/.exec(m[0])?.[1] ?? '?')
}

describe('the settings of the org (REV-13)', () => {
  it('shows an admin the cost, the forms, the trusted bots and the state of the App, whose details have their own screen (KNT-97)', async () => {
    let { request, signIn } = setup()
    let { cookie } = await signIn(OCTOCAT)
    let settings = await (await request('/settings', { cookie })).text()
    assert.match(settings, /Cost cap/)
    assert.match(settings, /\$1\.50/)
    assert.match(settings, /Service key/)
    assert.match(settings, /name="dailyCapUsd"/)
    assert.match(settings, /Default values/)
    assert.match(settings, /name="defaultLevel"/)
    assert.match(settings, /sakuga-agent\[bot\]/)
    assert.match(settings, /name="trustedBots"/)
    // KNT-97: the settings keep the state of the App and a link to its screen.
    assert.match(settings, /<section [^>]*id="app"[^>]*>.*GitHub App health.*Everything is in place.*href="\/settings\/app"/s)
    assert.doesNotMatch(settings, /id="app-installation"|Redeliver from the page of the App/)
    let response = await request('/settings/app', { cookie })
    assert.equal(response.status, 200)
    let html = await response.text()
    assert.match(html, /<title>GitHub App health · Kentō<\/title>/)
    assert.match(html, /href="\/settings#app">Back to the settings/)
    assert.match(html, /Everything is in place/)
    assert.match(html, /pull_request\.synchronize · 202 queued/)
    assert.match(html, /<strong>1<\/strong> of 9 deliveries/)
    assert.match(html, /Kentō did not process the delivery\. Redeliver it from the page of the App\./)
    assert.match(html, /<code class="mono">database is down<\/code>/)
    assert.match(html, /Redeliver from the page of the App/)
    assert.match(html, /settings\/apps\/kento-review\/advanced/)
    assert.match(html, /commit <span class="mono">abcdef123<\/span>/)
  })

  it('leads to each section from the top in one click, with one primary button per section at most (REV-29)', async () => {
    let { request, signIn } = setup()
    let { cookie } = await signIn(OCTOCAT)
    let html = await (await request('/settings', { cookie })).text()
    let nav = /<nav [^>]*aria-label="Sections of the settings"[^>]*>(.*?)<\/nav>/s.exec(html)?.[1] ?? ''
    // KNT-149: a sidebar. The sections first, each one with the parts that have an anchor under it.
    let sectionsOnly = nav.replace(/<ul class="settings-nav-sub">.*?<\/ul>/gs, '')
    let anchors = [...sectionsOnly.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]!)
    assert.deepEqual(anchors, ['cap', 'defaults', 'bots', 'app'])
    for (let id of anchors) assert.match(html, new RegExp(`<section [^>]*id="${id}"`), `the section #${id} is on the page`)
    let parts = [...nav.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]!).filter((id) => !anchors.includes(id))
    assert.deepEqual(parts, ['org-level', 'org-lite', 'org-balanced', 'org-heavy'])
    for (let id of parts) assert.match(html, new RegExp(`<(div|tr) [^>]*id="${id}"`), `the part #${id} is on the page`)
    // The button that folds the list under 900 px controls the list, folded until settings.js opens it.
    assert.match(nav, /<button [^>]*aria-expanded="false"[^>]*aria-controls="settings-nav-list"/)
    assert.match(nav, /<ul [^>]*id="settings-nav-list"/)
    // KNT-168: each section ends with a link back to the bar of a phone, to the nav.
    assert.match(html, /<nav [^>]*id="settings-nav"/)
    assert.deepEqual([...html.matchAll(/<a href="#settings-nav" data-settings-back="([^"]+)"/g)].map((m) => m[1]), ['cap', 'defaults', 'bots', 'app'])
    // Each section of the org: at most one primary button (the defaults have none, their rows are secondary).
    let sections = html.split('<section ').slice(1)
    assert.ok(sections.length >= 4)
    for (let section of sections) assert.ok((section.match(/button-primary/g) ?? []).length <= 1, section.slice(0, 120))
    assert.doesNotMatch(sections.find((s) => s.includes('id="defaults"'))!, /button-primary/)
  })

  it('has the four sections of its table of contents for a member, and without the state of the App (REV-29)', async () => {
    for (let [app, profile] of [[null, OCTOCAT], [null, CAMILLE], [undefined, CAMILLE]] as const) {
      let { request, signIn } = app === null ? setup(null) : setup()
      let { cookie } = await signIn(profile)
      let html = await (await request('/settings', { cookie })).text()
      for (let id of ['cap', 'defaults', 'bots', 'app']) {
        assert.match(html, new RegExp(`href="#${id}"`))
        assert.match(html, new RegExp(`<section [^>]*id="${id}"`), `#${id} for ${profile.login}, App ${app === null ? 'unknown' : 'known'}`)
      }
      // KNT-97: the parts of the App are on its own screen. "Permissions and events" only when GitHub answered.
      assert.doesNotMatch(html, /href="#app-|id="app-permissions"/)
      let known = app !== null
      let screen = await (await request('/settings/app', { cookie })).text()
      assert.equal(/id="app-permissions"/.test(screen), known, `${profile.login}, App ${known ? 'known' : 'unknown'}`)
    }
  })

  it('shows a member everything, read only', async () => {
    let { request, signIn } = setup()
    let { cookie } = await signIn(CAMILLE)
    let html = await (await request('/settings', { cookie })).text()
    assert.match(html, /Cost cap/)
    assert.match(html, /No daily cap/)
    assert.match(html, /sakuga-agent\[bot\]/)
    assert.match(html, /Everything is in place/)
    assert.doesNotMatch(html, /action="\/settings\/org/)
    assert.doesNotMatch(html, /name="trustedBots"/)
  })

  it('refuses every form to a member, and writes nothing', async () => {
    let { request, signIn, saves } = setup()
    let { cookie, csrf } = await signIn(CAMILLE)
    for (let [path, field] of [
      ['/settings/org', 'caps'],
      ['/settings/org', 'trustedBots'],
      ['/settings/org/reset', 'level'],
    ] as const) {
      let response = await request(path, { cookie, form: { _csrf: csrf, version: '0', field, dailyCapUsd: '0', alertPct: '80', trustedBots: 'evil[bot]' } })
      assert.equal(response.status, 403, `${path} ${field}`)
    }
    assert.deepEqual(saves, [])
  })

  it('KNT-150: an admin who is not the owner saves a form; an owner whom GitHub demotes to member reads only', async () => {
    let { request, signIn, auth, rows } = setup()
    auth.setRole(ORG, STRANGER, 'admin')
    let owner = await signIn(OCTOCAT)
    let admin = await signIn(STRANGER)
    assert.equal(auth.memberships.get(`${auth.userIdOf(OCTOCAT)}/${ORG.id}`)?.role, 'owner')
    assert.equal(auth.memberships.get(`${auth.userIdOf(STRANGER)}/${ORG.id}`)?.role, 'admin')
    let form = { version: '0', field: 'caps', dailyCapUsd: '2', monthlyCapUsd: '', alertPct: '80' }
    let saved = await request('/settings/org', { cookie: admin.cookie, form: { _csrf: admin.csrf, ...form } })
    assert.equal(saved.status, 303)
    assert.equal(rows[ORG.id]!.caps.dailyCapUsd, 2)

    // GitHub demotes the owner to member: at the next check, the owner is a member, and reads only.
    auth.setRole(ORG, OCTOCAT, 'member')
    let again = await signIn(OCTOCAT)
    assert.equal(auth.memberships.get(`${auth.userIdOf(OCTOCAT)}/${ORG.id}`)?.role, 'member')
    let refused = await request('/settings/org', { cookie: again.cookie, form: { _csrf: again.csrf, ...form, version: '1', dailyCapUsd: '9' } })
    assert.equal(refused.status, 403)
    assert.equal(rows[ORG.id]!.caps.dailyCapUsd, 2)
    assert.ok(owner.cookie)
  })

  it('refuses a form without the CSRF token, or from another site', async () => {
    let { request, signIn, saves } = setup()
    let { cookie } = await signIn(OCTOCAT)
    let response = await request('/settings/org', { cookie, form: { version: '0', field: 'caps', dailyCapUsd: '1', alertPct: '80' } })
    assert.equal(response.status, 403)
    assert.deepEqual(saves, [])
  })

  it('saves the limits, and the page says so', async () => {
    let { request, signIn, rows } = setup()
    let { cookie, csrf } = await signIn(OCTOCAT)
    let response = await request('/settings/org', { cookie, form: { _csrf: csrf, version: '0', field: 'caps', dailyCapUsd: '0,01', monthlyCapUsd: '', alertPct: '75' } })
    assert.equal(response.status, 303)
    assert.equal(response.headers.get('Location'), '/settings?org=saved&v=1#cap')
    assert.deepEqual(rows[ORG.id]!.caps, { dailyCapUsd: 0.01, monthlyCapUsd: null, alertPct: 75 })
    assert.deepEqual(rows[OTHER_ORG.id]!.caps, { dailyCapUsd: null, monthlyCapUsd: null, alertPct: 80 }, 'the other org keeps its limits')
    let html = await (await request('/settings?org=saved&v=1', { cookie })).text()
    assert.match(html, /Settings saved/)
    assert.match(html, /Daily cap reached, \$1\.50 of \$0\.01/)
    assert.match(html, /settings v1, changed by octocat/)
  })

  it('warns from the alert percentage, under the limit', async () => {
    let { request, signIn, rows } = setup()
    rows[ORG.id]!.caps = { dailyCapUsd: 1.8, monthlyCapUsd: null, alertPct: 80 }
    let { cookie } = await signIn(OCTOCAT)
    let html = await (await request('/settings', { cookie })).text()
    assert.match(html, /Daily alert threshold reached/)
    assert.doesNotMatch(html, /Daily cap reached/)
  })

  it('shows the errors of the limits with the values typed, and writes nothing', async () => {
    let { request, signIn, saves } = setup()
    let { cookie, csrf } = await signIn(OCTOCAT)
    let response = await request('/settings/org', { cookie, form: { _csrf: csrf, version: '0', field: 'caps', dailyCapUsd: 'beaucoup', monthlyCapUsd: '-1', alertPct: '0' } })
    assert.equal(response.status, 422)
    let html = await response.text()
    assert.match(html, /name="dailyCapUsd"[^>]* value="beaucoup"/)
    assert.match(html, /An amount in dollars/)
    assert.match(html, /A whole percentage, from 1 to 100/)
    assert.match(html, /aria-invalid="true"/)
    assert.deepEqual(saves, [])
    // REV-28: the page opens on the first field in error, and says that nothing was saved.
    assert.deepEqual(autofocused(html), ['cap-day'])
    assert.match(html, /Nothing is saved\.<\/strong> 3 fields to fix/)
  })

  it('focuses the first field in error of each form of the settings (REV-28)', async () => {
    let { request, signIn } = setup()
    let { cookie, csrf } = await signIn(OCTOCAT)
    let send = async (form: Record<string, string>) => autofocused(await (await request('/settings/org', { cookie, form: { _csrf: csrf, version: '0', ...form } })).text())
    assert.deepEqual(await send({ field: 'caps', dailyCapUsd: '', monthlyCapUsd: '', alertPct: '0' }), ['cap-alert'])
    assert.deepEqual(await send({ field: 'trustedBots', trustedBots: 'github.com/renovate' }), ['trusted-bots'])
    assert.deepEqual(await send({ field: 'models.heavy', provider: 'service', model: '', fallback: '' }), ['org-heavy-model'])
    assert.deepEqual(await send({ field: 'models.lite', provider: 'not-ours', model: 'x', fallback: '' }), ['org-lite-provider'])
  })

  it('saves the trusted bots in lowercase, and refuses a person', async () => {
    let { request, signIn, rows } = setup()
    let { cookie, csrf } = await signIn(OCTOCAT)
    let refused = await request('/settings/org', { cookie, form: { _csrf: csrf, version: '0', field: 'trustedBots', trustedBots: 'renovate[bot]\ngithub.com/renovate' } })
    assert.equal(refused.status, 422)
    assert.match(await refused.text(), /is not the login of a bot/)
    let saved = await request('/settings/org', { cookie, form: { _csrf: csrf, version: '0', field: 'trustedBots', trustedBots: 'sakuga-agent[bot]\nRenovate' } })
    assert.equal(saved.status, 303)
    assert.equal(saved.headers.get('Location'), '/settings?org=saved&v=1#bots')
    assert.deepEqual(rows[ORG.id]!.trustedBots, ['sakuga-agent[bot]', 'renovate[bot]'])
  })

  it('saves a default level and the models of a level, then "Back to the Kentō value" removes one', async () => {
    let { request, signIn, rows } = setup()
    let { cookie, csrf } = await signIn(OCTOCAT)
    assert.equal((await request('/settings/org', { cookie, form: { _csrf: csrf, version: '0', field: 'level', defaultLevel: 'balanced' } })).status, 303)
    assert.equal(
      (await request('/settings/org', { cookie, form: { _csrf: csrf, version: '1', field: 'models.heavy', provider: 'service', model: 'anthropic/claude-opus-5.5', fallback: '' } })).status,
      303,
    )
    assert.deepEqual(rows[ORG.id]!.config, { level: 'balanced', models: { heavy: { provider: 'service', model: 'anthropic/claude-opus-5.5', fallback: null } } })
    let html = await (await request('/settings', { cookie })).text()
    assert.match(html, /set for the org/)
    assert.match(html, /Back to the Kentō value<span class="visually-hidden"> for heavy/)
    let reset = await request('/settings/org/reset', { cookie, form: { _csrf: csrf, version: '2', field: 'models.heavy' } })
    assert.equal(reset.status, 303)
    assert.equal(reset.headers.get('Location'), '/settings?org=reset&v=3#defaults')
    assert.deepEqual(rows[ORG.id]!.config, { level: 'balanced' })
  })

  it('KNT-213. turns the score after a reject off for the repos, then "Back to the Kentō value" turns it on again', async () => {
    let { request, signIn, rows } = setup()
    let { cookie, csrf } = await signIn(OCTOCAT)
    let html = await (await request('/settings', { cookie })).text()
    assert.match(html, /name="rescore" value="on"[^>]* checked/)
    assert.equal((await request('/settings/org', { cookie, form: { _csrf: csrf, version: '0', field: 'rescore', rescore: 'off' } })).status, 303)
    assert.deepEqual(rows[ORG.id]!.config, { rescore: false })
    html = await (await request('/settings', { cookie })).text()
    assert.match(html, /name="rescore" value="off"[^>]* checked/)
    assert.match(html, /Back to the Kentō value<span class="visually-hidden"> for the score after a reject/)
    let reset = await request('/settings/org/reset', { cookie, form: { _csrf: csrf, version: '1', field: 'rescore' } })
    assert.equal(reset.headers.get('Location'), '/settings?org=reset&v=2#defaults')
    assert.deepEqual(rows[ORG.id]!.config, {})
  })

  it('refuses a model of a provider that the org does not have', async () => {
    let { request, signIn, saves } = setup()
    let { cookie, csrf } = await signIn(OCTOCAT)
    let response = await request('/settings/org', { cookie, form: { _csrf: csrf, version: '0', field: 'models.lite', provider: 'not-ours', model: 'x', fallback: '' } })
    assert.equal(response.status, 422)
    assert.match(await response.text(), /Choose a provider of the organization/)
    assert.deepEqual(saves, [])
  })

  it('refuses a form sent from an older version, and writes nothing', async () => {
    let { request, signIn, rows, saves } = setup()
    rows[ORG.id]!.version = 4
    rows[ORG.id]!.updatedBy = 'camille'
    let { cookie, csrf } = await signIn(OCTOCAT)
    let response = await request('/settings/org', { cookie, form: { _csrf: csrf, version: '3', field: 'caps', dailyCapUsd: '8', alertPct: '80' } })
    assert.equal(response.status, 409)
    assert.match(await response.text(), /The settings changed in the meantime<\/strong> \(v4, changed by camille/)
    assert.deepEqual(saves, [])
  })

  it('answers 400 to an unknown field, and to a reset of the limits', async () => {
    let { request, signIn } = setup()
    let { cookie, csrf } = await signIn(OCTOCAT)
    assert.equal((await request('/settings/org', { cookie, form: { _csrf: csrf, version: '0', field: 'suspendedAt' } })).status, 400)
    assert.equal((await request('/settings/org/reset', { cookie, form: { _csrf: csrf, version: '0', field: 'caps' } })).status, 400)
    assert.equal((await request('/settings/org', { cookie, form: { _csrf: csrf, version: 'x', field: 'caps' } })).status, 400)
  })

  it('names what the App lacks: a permission, an event, another webhook URL', async () => {
    let { request, signIn } = setup({
      ok: true,
      status: {
        ...APP,
        webhook: { url: 'https://old.example.dev/webhooks/github', sslVerified: false },
        installation: { ...APP.installation, permissions: { ...APP.installation.permissions, checks: 'read' }, events: ['pull_request'] },
      },
    })
    let { cookie } = await signIn(CAMILLE)
    assert.match(await (await request('/settings', { cookie })).text(), /4 items to fix/)
    let html = await (await request('/settings/app', { cookie })).text()
    assert.match(html, /4 items to fix/)
    assert.match(html, /Checks: write<span class="field-error">, granted: read/)
    assert.match(html, /issue_comment: not subscribed/)
    assert.match(html, /Kentō expects <span class="mono">https:\/\/review\.sakuga\.dev\/webhooks\/github/)
    assert.match(html, /SSL not verified/)
  })

  it('says when GitHub does not answer about the App', async () => {
    let { request, signIn } = setup({ ok: false, error: 'GET /app answered 401' })
    let { cookie } = await signIn(OCTOCAT)
    assert.match(await (await request('/settings', { cookie })).text(), /GitHub state unknown/)
    let html = await (await request('/settings/app', { cookie })).text()
    assert.match(html, /GitHub refused the key of the App, code 401\. Check GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY on the service\./)
    assert.match(html, /<summary>Technical details<\/summary><code class="mono">GET \/app answered 401<\/code>/)
    assert.match(html, /GitHub state unknown/)
    assert.doesNotMatch(html, /Redeliver from the page/)
  })
})

/** The text of an attribute or of a textarea, as the browser reads it. */
function unescape(text: string): string {
  return text.replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

/**
 * KNT-97. What the button of the save bar sends with the page as it is: the hidden fields of the form
 * #org-settings, and every field that names it in its `form` attribute (a radio button when checked).
 */
function saveBarForm(html: string): Record<string, string> {
  let attr = (tag: string, name: string) => {
    let found = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)
    return found ? unescape(found[1]!) : null
  }
  let out: Record<string, string> = {}
  let form = /<form [^>]*id="org-settings"[^>]*>([\s\S]*?)<\/form>/.exec(html)?.[1] ?? ''
  for (let [tag] of form.matchAll(/<input [^>]*type="hidden"[^>]*>/g)) out[attr(tag, 'name')!] = attr(tag, 'value') ?? ''
  for (let [tag] of html.matchAll(/<input [^>]*>/g)) {
    if (attr(tag, 'form') !== 'org-settings') continue
    if (attr(tag, 'type') === 'radio' && !/\schecked/.test(tag)) continue
    out[attr(tag, 'name')!] = attr(tag, 'value') ?? ''
  }
  for (let [, tag, text] of html.matchAll(/<textarea ([^>]*)>([\s\S]*?)<\/textarea>/g)) {
    if (attr(` ${tag}`, 'form') === 'org-settings') out[attr(` ${tag}`, 'name')!] = unescape(text!)
  }
  for (let [, tag, options] of html.matchAll(/<select ([^>]*)>([\s\S]*?)<\/select>/g)) {
    if (attr(` ${tag}`, 'form') !== 'org-settings') continue
    out[attr(` ${tag}`, 'name')!] = unescape(/<option value="([^"]*)" selected/.exec(options!)?.[1] ?? /<option value="([^"]*)"/.exec(options!)?.[1] ?? '')
  }
  return out
}

describe('one save bar for the settings of the org (KNT-97)', () => {
  it('has one form, whose id every field names, and no button per section', async () => {
    let { request, signIn } = setup()
    let { cookie } = await signIn(OCTOCAT)
    let html = await (await request('/settings', { cookie })).text()
    assert.equal((html.match(/<form [^>]*id="org-settings"/g) ?? []).length, 1)
    assert.match(html, /<form [^>]*id="org-settings"[^>]*>.*<input type="hidden" name="field" value="all" \/>.*Cancel changes.*>Save<\/button>/s)
    assert.doesNotMatch(html, /Save the cap|Save the level|Save the bots|Save the score after a reject|the model lite/)
    let form = saveBarForm(html)
    assert.deepEqual(Object.keys(form).sort(), [
      '_csrf', 'alertPct', 'dailyCapUsd', 'defaultLevel', 'field',
      'models.balanced.fallback', 'models.balanced.fallbackProvider', 'models.balanced.fallbackProviderModel', 'models.balanced.model', 'models.balanced.provider',
      'models.heavy.fallback', 'models.heavy.fallbackProvider', 'models.heavy.fallbackProviderModel', 'models.heavy.model', 'models.heavy.provider',
      'models.lite.fallback', 'models.lite.fallbackProvider', 'models.lite.fallbackProviderModel', 'models.lite.model', 'models.lite.provider',
      'monthlyCapUsd', 'rescore', 'trustedBots', 'version',
    ])
    assert.equal(form.trustedBots, 'sakuga-agent[bot]')
    // The levels in one table: Level / Provider / Model / Fallback.
    let table = /<table class="levels-table">(.*?)<\/table>/s.exec(html)?.[1] ?? ''
    assert.deepEqual([...table.matchAll(/<th scope="col">([^<]+)<\/th>/g)].map((m) => m[1]), ['Level', 'Provider', 'Model', 'Fallback'])
    assert.deepEqual([...table.matchAll(/<tr id="(org-[a-z]+)"/g)].map((m) => m[1]), ['org-lite', 'org-balanced', 'org-heavy'])
    for (let level of ['lite', 'balanced', 'heavy']) assert.match(table, new RegExp(`<label [^>]*for="org-${level}-model"[^>]*>Model of ${level}</label>`))
  })

  it('saves only the forms that changed: the levels that kept the values of Kentō stay so', async () => {
    let { request, signIn, rows, saves } = setup()
    let { cookie } = await signIn(OCTOCAT)
    let form = saveBarForm(await (await request('/settings', { cookie })).text())
    let response = await request('/settings/org', { cookie, form: { ...form, dailyCapUsd: '10', 'models.balanced.fallback': 'anthropic/claude-haiku-5.5' } })
    assert.equal(response.status, 303)
    assert.equal(response.headers.get('Location'), '/settings?org=saved&v=1#cap')
    assert.equal(saves.length, 1, 'one save, one version')
    assert.deepEqual(rows[ORG.id]!.caps, { dailyCapUsd: 10, monthlyCapUsd: null, alertPct: 80 })
    assert.deepEqual(Object.keys(rows[ORG.id]!.config), ['models'])
    assert.deepEqual(Object.keys(rows[ORG.id]!.config.models ?? {}), ['balanced'])
    assert.equal(rows[ORG.id]!.config.models?.balanced?.fallback, 'anthropic/claude-haiku-5.5')
    assert.deepEqual(rows[ORG.id]!.trustedBots, ['sakuga-agent[bot]'])
    let html = await (await request('/settings?org=saved&v=1', { cookie })).text()
    let lite = html.slice(html.indexOf('id="org-lite"'), html.indexOf('id="org-balanced"'))
    let balanced = html.slice(html.indexOf('id="org-balanced"'), html.indexOf('id="org-heavy"'))
    assert.match(lite, /value of Kentō/)
    assert.match(balanced, /set for the org/)
  })

  it('writes no version when nothing changed, and says so', async () => {
    let { request, signIn, saves } = setup()
    let { cookie } = await signIn(OCTOCAT)
    let form = saveBarForm(await (await request('/settings', { cookie })).text())
    // A textarea sends its line ends as CRLF.
    let response = await request('/settings/org', { cookie, form: { ...form, trustedBots: `${form.trustedBots}\r\n` } })
    assert.equal(response.status, 303)
    assert.equal(response.headers.get('Location'), '/settings?org=unchanged&v=0')
    assert.deepEqual(saves, [])
    assert.match(await (await request('/settings?org=unchanged&v=0', { cookie })).text(), /<strong>Nothing to save<\/strong>: the values are the ones of settings v0\./)
  })

  it('saves the cap, the level, a level, the score and the bots in one version', async () => {
    let { request, signIn, rows } = setup()
    let { cookie } = await signIn(OCTOCAT)
    let form = saveBarForm(await (await request('/settings', { cookie })).text())
    let response = await request('/settings/org', {
      cookie,
      form: { ...form, monthlyCapUsd: '150', defaultLevel: 'balanced', 'models.heavy.model': 'anthropic/claude-sonnet-5.5', rescore: 'off', trustedBots: 'renovate' },
    })
    assert.equal(response.headers.get('Location'), '/settings?org=saved&v=1#cap')
    let row = rows[ORG.id]!
    assert.equal(row.version, 1)
    assert.equal(row.caps.monthlyCapUsd, 150)
    assert.deepEqual(row.trustedBots, ['renovate[bot]'])
    assert.equal(row.config.level, 'balanced')
    assert.equal(row.config.rescore, false)
    assert.equal(row.config.models?.heavy?.model, 'anthropic/claude-sonnet-5.5')
    assert.deepEqual(Object.keys(row.config.models ?? {}), ['heavy'])
  })

  it('shows the errors of every form with the values typed, focuses the first one, and writes nothing', async () => {
    let { request, signIn, saves } = setup()
    let { cookie } = await signIn(OCTOCAT)
    let form = saveBarForm(await (await request('/settings', { cookie })).text())
    let response = await request('/settings/org', { cookie, form: { ...form, alertPct: '0', 'models.heavy.model': '', trustedBots: 'github.com/renovate' } })
    assert.equal(response.status, 422)
    let html = await response.text()
    assert.deepEqual(saves, [])
    assert.match(html, /Nothing is saved\.<\/strong> 3 fields to fix/)
    assert.match(html, /A whole percentage, from 1 to 100/)
    assert.match(html, /is not the login of a bot/)
    assert.match(html, /id="org-heavy-model"[^>]*aria-invalid="true"/)
    assert.match(html, /name="alertPct"[^>]* value="0"/)
    assert.match(html, /github\.com\/renovate<\/textarea>/)
    assert.deepEqual(autofocused(html), ['cap-alert'], 'one field takes the focus: the first in error')
    // The bar says that nothing is saved, even before a new change.
    assert.match(html, /<form [^>]*id="org-settings"[^>]*data-pending=""/)
    assert.match(html, /Nothing is saved yet/)
  })

  it('refuses a save bar sent from an older version', async () => {
    let { request, signIn, rows, saves } = setup()
    let { cookie } = await signIn(OCTOCAT)
    let form = saveBarForm(await (await request('/settings', { cookie })).text())
    rows[ORG.id]!.version = 2
    rows[ORG.id]!.updatedBy = 'camille'
    let response = await request('/settings/org', { cookie, form: { ...form, dailyCapUsd: '3' } })
    assert.equal(response.status, 409)
    assert.match(await response.text(), /The settings changed in the meantime<\/strong> \(v2, changed by camille/)
    assert.deepEqual(saves, [])
  })

  it('refuses a save bar when another save lands between its read and its save, and writes nothing', async () => {
    let { request, signIn, rows, saves, store } = setup()
    let { cookie } = await signIn(OCTOCAT)
    let form = saveBarForm(await (await request('/settings', { cookie })).text())
    // The read sees version 0, as the page; another admin saves version 1 right after it.
    let read = store.read
    store.read = async (orgId) => {
      let seen = await read(orgId)
      Object.assign(rows[ORG.id]!, { version: 1, updatedBy: 'camille' })
      return seen
    }
    let response = await request('/settings/org', { cookie, form: { ...form, dailyCapUsd: '3' } })
    assert.equal(response.status, 409)
    assert.match(await response.text(), /The settings changed in the meantime<\/strong> \(v1, changed by camille/)
    assert.deepEqual(saves, [])
    assert.equal(rows[ORG.id]!.caps.dailyCapUsd, null)
  })

  it('names the version of a save with no change, and nothing for a query without it', async () => {
    let { request, signIn } = setup()
    let { cookie } = await signIn(OCTOCAT)
    assert.match(await (await request('/settings?org=unchanged&v=0', { cookie })).text(), /Nothing to save/)
    for (let query of ['org=unchanged', 'org=unchanged&v=', 'org=unchanged&v=-1', 'org=unchanged&v=x', 'org=unchanged&v=1.5', 'org=saved&v=0']) {
      let html = await (await request(`/settings?${query}`, { cookie })).text()
      assert.doesNotMatch(html, /Nothing to save|Settings saved/, query)
    }
  })

  it('shows the screen of the App to a member, and sends a guest to the sign-in', async () => {
    let { request, signIn } = setup()
    let { cookie } = await signIn(CAMILLE)
    let response = await request('/settings/app', { cookie })
    assert.equal(response.status, 200)
    assert.match(await response.text(), /Redeliver from the page of the App/)
    let guest = await request('/settings/app')
    assert.equal(guest.status, 303)
  })
})

describe('one rule for the provider of a level (REV-27)', () => {
  const DEFAULT_ID = '0f1d6c2e-9a4b-4c3d-8e2f-1a2b3c4d5e6f'
  const runnerAnthropic = {
    id: DEFAULT_ID,
    kind: 'anthropic' as const,
    label: 'Anthropic of Sakuga',
    hint: 'Anthropic, default provider of the organization · key on the runner',
    isDefault: true,
    keyFrom: 'key on the runner',
    serviceHoldsKey: false,
    models: { lite: ['claude-haiku-4-5'] },
  }
  const catalog = (serviceKey: boolean): ProviderCatalog => ({ list: async () => [serviceOption(serviceKey), runnerAnthropic] })

  it('a level without a choice shows the "Default" provider, its key and its models, never "key of the service"', async () => {
    let { request, signIn } = setup(undefined, catalog(false))
    let { cookie } = await signIn(OCTOCAT)
    let html = await (await request('/settings', { cookie })).text()
    let lite = html.slice(html.indexOf('id="org-lite"'), html.indexOf('id="org-balanced"'))
    assert.match(lite, /Next job<\/span> <strong>Anthropic of Sakuga · key on the runner<\/strong> · <span class="mono">claude-haiku-4-5<\/span>/)
    assert.match(lite, /the (&quot;|")Default(&quot;|") provider of Providers and keys/)
    assert.match(lite, new RegExp(`<option value="${DEFAULT_ID}" selected>`), 'the form shows what runs')
    assert.match(html, /A level that you change is set for the organization: it no longer follows the (&quot;|")Default(&quot;|") provider/)
    // Without a key in the service, the OpenRouter option says "key on the runner", as its help.
    assert.match(html, /OpenRouter · key on the runner/)
    assert.doesNotMatch(html, /key of the service/)
    assert.doesNotMatch(html, /\$10 per day/, 'no level runs on the key of the service')
  })

  it('a level that chose OpenRouter says so, and the limit of the key of the service shows', async () => {
    let { request, signIn, rows } = setup(undefined, catalog(true))
    rows[ORG.id]!.config = { models: { heavy: { provider: 'service', model: 'anthropic/claude-opus-5.5', fallback: null } } }
    let { cookie } = await signIn(OCTOCAT)
    let html = await (await request('/settings', { cookie })).text()
    let heavy = html.slice(html.indexOf('id="org-heavy"'))
    assert.match(heavy, /<strong>OpenRouter · key of the service<\/strong> · <span class="mono">anthropic\/claude-opus-5.5<\/span>/)
    assert.match(heavy, /chosen for the organization, does not follow the (&quot;|")Default(&quot;|") provider/)
    assert.match(html, /The OpenRouter key of the service also has its own limit of \$10 per day/)
  })
})

