// KNT-97. The health of the GitHub App of the org, on its own screen (`/settings/app`): the
// installation, the webhook, the deliveries, the permissions and the events. The settings keep a
// card with its state and a link to it.
import type { Handle } from 'remix/component'

import { checkPermissions, missingEvents, REQUIRED_EVENTS } from '../org-settings/model.ts'
import type { DeliveryView } from '../org-settings/store.ts'
import { pageRoutes } from '../routes.ts'
import { buttonClass } from './controls.tsx'
import { agoOrDate, plural, when } from './format.ts'
import { AlertIcon, CheckIcon } from './icons.tsx'
import type { OrgSectionProps } from './org-settings.tsx'
import { appStatusReason, deliveryReason, reasonSentence, TechDetails } from './reasons.tsx'
import { Shell, type PageFrame } from './shell.tsx'

const PERMISSION_LABELS: Record<string, string> = {
  contents: 'Contents',
  pull_requests: 'Pull requests',
  issues: 'Issues',
  checks: 'Checks',
  members: 'Members (organization)',
  metadata: 'Metadata',
}
const ACCESS: Record<'read' | 'write', string> = { read: 'read', write: 'write' }

export type AppHealthProps = Pick<OrgSectionProps, 'view' | 'app' | 'webhookUrl' | 'webhookSecret' | 'version' | 'commit' | 'now'>

/** What the screen checks, and the number of items to fix. Null `problems`: GitHub did not answer, or there is no App. */
export function appHealth(props: Pick<AppHealthProps, 'view' | 'app' | 'webhookUrl'>) {
  let { view, app, webhookUrl } = props
  let status = app?.ok ? app.status : null
  let permissions = status ? checkPermissions(status.installation.permissions) : []
  let missing = status ? missingEvents(status.installation.events) : []
  let urlMismatch = status?.webhook && webhookUrl ? status.webhook.url !== webhookUrl : false
  let suspended = view.suspendedAt ?? status?.installation.suspendedAt ?? null
  let sslOff = status?.webhook ? !status.webhook.sslVerified : false
  let problems = status ? permissions.filter((p) => !p.ok).length + missing.length + (urlMismatch ? 1 : 0) + (sslOff ? 1 : 0) + (suspended ? 1 : 0) : null
  return { status, permissions, missing, urlMismatch, suspended, problems }
}

/** "Everything is in place", "2 items to fix" or "GitHub state unknown". */
export function AppState(handle: Handle<{ problems: number | null }>) {
  return () => {
    let { problems } = handle.props
    if (problems === null) return <span class="status status-stale">GitHub state unknown</span>
    if (problems === 0) {
      return (
        <span class="status status-online">
          <CheckIcon /> Everything is in place
        </span>
      )
    }
    return (
      <span class="status status-alert">
        <AlertIcon /> {problems} {plural(problems, 'item')} to fix
      </span>
    )
  }
}

/** The screen `/settings/app`: a member reads it, as the settings. */
export function AppHealthPage(handle: Handle<AppHealthProps & { frame: PageFrame }>) {
  return () => {
    let { frame, ...props } = handle.props
    return (
      <Shell frame={frame} section="settings" title="GitHub App health" lead="The installation of Kentō on GitHub, its webhook, its deliveries and its permissions.">
        <p class="members-back">
          <a href={`${pageRoutes.settings.href()}#app`}>Back to the settings</a>
        </p>
        {/* The column of 760 px of the settings. */}
        <div class="settings-layout">
          <AppSection {...props} />
        </div>
      </Shell>
    )
  }
}

function deliveryText(delivery: DeliveryView): string {
  return `${delivery.event}${delivery.action ? `.${delivery.action}` : ''} · ${delivery.status} ${delivery.outcome}`
}

function DeliveryLine(handle: Handle<{ delivery: DeliveryView | null; now: Date }>) {
  return () => {
    let { delivery, now } = handle.props
    if (!delivery) return <>None in the last 30 days.</>
    let reason = deliveryReason(delivery)
    return (
      <>
        <span class="mono">{deliveryText(delivery)}</span>{' '}
        <time dateTime={delivery.receivedAt.toISOString()} title={when(delivery.receivedAt)}>
          {agoOrDate(delivery.receivedAt, now)}
        </time>
        {reason ? <span class="hint delivery-reason">{reasonSentence(reason)}</span> : null}
        <TechDetails raw={reason?.raw ?? null} />
      </>
    )
  }
}

function AppSection(handle: Handle<AppHealthProps>) {
  return () => {
    let { view, app, webhookUrl, webhookSecret, version, commit, now } = handle.props
    let { status, permissions, missing, urlMismatch, suspended, problems } = appHealth(handle.props)
    let appError = app && !app.ok ? appStatusReason(app.error) : null
    return (
      <section class="card config-card app-status" id="app" aria-labelledby="app-title" tabIndex={-1}>
        <header class="config-card-head">
          <h2 class="section-title" id="app-title">
            GitHub App
          </h2>
          <AppState problems={problems} />
        </header>
        {appError ? (
          <div class="hint" role="note">
            <p>{reasonSentence(appError)}</p>
            <TechDetails raw={appError.raw} />
          </div>
        ) : null}
        {!app ? (
          <p class="hint" role="note">
            The service has no GitHub App (<span class="mono">GITHUB_APP_ID</span>). It reads neither its permissions nor its webhook.
          </p>
        ) : null}
        <dl class="config-facts">
          <div id="app-installation" tabIndex={-1}>
            <dt>Installation</dt>
            <dd>
              {status ? (
                <a href={status.installation.htmlUrl}>
                  {view.login} · no. {view.githubInstallationId}
                </a>
              ) : (
                <>
                  {view.login} · no. {view.githubInstallationId}
                </>
              )}
              {suspended ? <span class="tag tag-alert">suspended</span> : null} · {view.repos.total} visible {plural(view.repos.total, 'repo')}
              {status ? (status.installation.repositorySelection === 'all' ? ' (all)' : ' (chosen)') : ''}, {view.repos.enabled} enabled
            </dd>
          </div>
          <div id="app-webhook" tabIndex={-1}>
            <dt>Webhook URL</dt>
            <dd>
              <span class="mono">{status?.webhook?.url ?? webhookUrl ?? 'unknown'}</span>
              {urlMismatch ? (
                <span class="field-error">
                  Kentō expects <span class="mono">{webhookUrl}</span>
                </span>
              ) : null}
              {status?.webhook && !status.webhook.sslVerified ? <span class="tag tag-alert">SSL not verified</span> : null}
            </dd>
          </div>
          <div>
            <dt>Signature</dt>
            <dd>
              {webhookSecret
                ? 'Checked on each delivery (X-Hub-Signature-256). A delivery with a wrong signature gets 401, and Kentō does not keep it.'
                : 'Not configured (GITHUB_WEBHOOK_SECRET), and the webhook answers 503.'}
            </dd>
          </div>
          <div id="app-deliveries" tabIndex={-1}>
            <dt>Last event</dt>
            <dd>
              <DeliveryLine delivery={view.deliveries.last} now={now} />
            </dd>
          </div>
          <div>
            <dt>Last push or PR</dt>
            <dd>
              <DeliveryLine delivery={view.deliveries.lastPullRequest} now={now} />
            </dd>
          </div>
          <div>
            <dt>Failures in 24 h</dt>
            <dd>
              <strong>{view.deliveries.failures24h}</strong> of {view.deliveries.total24h} {plural(view.deliveries.total24h, 'delivery', 'deliveries')}
              {view.deliveries.lastFailure ? (
                <>
                  <span class="hint"> · last failure </span>
                  <DeliveryLine delivery={view.deliveries.lastFailure} now={now} />
                </>
              ) : null}
            </dd>
          </div>
          {status ? (
            <div id="app-permissions" tabIndex={-1}>
              <dt>Permissions</dt>
              <dd>
                <ul class="permission-list">
                  {permissions.map((p) => (
                    <li>
                      {p.ok ? <CheckIcon /> : <AlertIcon />} {PERMISSION_LABELS[p.name] ?? p.name}: {ACCESS[p.needed]}
                      {p.ok ? null : <span class="field-error">, granted: {p.granted ? ACCESS[p.granted] : 'nothing'}</span>}
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          ) : null}
          {status ? (
            <div>
              <dt>Events</dt>
              <dd>
                {REQUIRED_EVENTS.map((event) => (
                  <span class={`tag ${missing.includes(event) ? 'tag-alert' : 'tag-ok'}`}>
                    {event}
                    {missing.includes(event) ? ': not subscribed' : ''}
                  </span>
                ))}
              </dd>
            </div>
          ) : null}
          <div>
            <dt>Service</dt>
            <dd>
              Dokploy, project Kentō, application <span class="mono">web</span> · version <span class="mono">{version}</span>
              {commit ? (
                <>
                  {' '}
                  · commit <span class="mono">{commit.slice(0, 9)}</span>
                </>
              ) : null}
            </dd>
          </div>
        </dl>
        {status ? (
          <p>
            <a class={buttonClass()} href={status.deliveriesUrl}>
              Redeliver from the page of the App
            </a>{' '}
            <span class="hint">Open "Recent Deliveries", choose a delivery, then "Redeliver".</span>
          </p>
        ) : null}
      </section>
    )
  }
}
