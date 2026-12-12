import type { Handle } from 'remix/component'

import { levelCost } from '@kento-review/engine/levels'
import { LEVELS, type Level } from '@kento-review/protocol'

import { mention } from '../instance.ts'
import type { AppStatus } from '../org-settings/app-status.ts'
import { capAlerts, capReached, type CapPeriod } from '../org-settings/model.ts'
import { resetWhen } from '../org-settings/notice.ts'
import type { OrgSettingsView } from '../org-settings/store.ts'
import { kentoDefaults, SERVICE_PROVIDER, type ConfigField, type LevelModels } from '../repo-config/model.ts'
import { effectiveLevel, type EffectiveLevel } from '../repo-config/effective.ts'
import type { ProviderOption } from '../repo-config/providers.ts'
import { pageRoutes as routes } from '../routes.ts'
import { appHealth, AppState } from './app-health.tsx'
import { Button, Choice, Input, Select, Textarea, buttonClass } from './controls.tsx'
import { EffectiveLine } from './effective.tsx'
import { FallbackProviderFields } from './fallback-provider.tsx'
import { FormErrors, firstInvalid, focusIf, radioFocus } from './form-errors.tsx'
import { describedBy, FieldMessage, ResetForm, VersionFields, versionLine } from './form-fields.tsx'
import { moneyInput, usd, when } from './format.ts'
import { AlertIcon, CheckIcon } from './icons.tsx'
import { RESCORE_CHOICES } from './rescore-choices.ts'

/** The forms of the section, each one a `field` of `POST /settings/org`. */
export const ORG_FIELDS = ['caps', 'trustedBots', 'level', 'models.lite', 'models.balanced', 'models.heavy', 'rescore'] as const
export type OrgField = (typeof ORG_FIELDS)[number]
/** KNT-97. The save bar sends every field of the section at once: `field=all`. */
export const SAVE_ALL = 'all'
export const ORG_SAVE_FIELDS = [...ORG_FIELDS, SAVE_ALL] as const
export type OrgSaveField = (typeof ORG_SAVE_FIELDS)[number]
/** The id of the form of the save bar: the fields of the sections name it in their `form` attribute. */
export const SAVE_FORM_ID = 'org-settings'
/** The defaults that "Back to the Kentō value" removes from the config of the org. */
export const ORG_RESET_FIELDS = ['level', 'models.lite', 'models.balanced', 'models.heavy', 'rescore'] as const satisfies readonly ConfigField[]

/** The fields of the form of a level, in the order of the focus. */
const LEVEL_NAMES = ['provider', 'model', 'fallback', 'fallbackProvider', 'fallbackProviderModel'] as const

/** The names of the fields of each form, in the order of the focus. In the save bar, a level prefixes its own: `models.lite.model`. */
export const ORG_FIELD_NAMES: Record<OrgField, readonly string[]> = {
  caps: ['dailyCapUsd', 'monthlyCapUsd', 'alertPct'],
  level: ['defaultLevel'],
  'models.lite': LEVEL_NAMES,
  'models.balanced': LEVEL_NAMES,
  'models.heavy': LEVEL_NAMES,
  rescore: ['rescore'],
  trustedBots: ['trustedBots'],
}

/** The prefix of the fields of a level in the form of the save bar. */
export function levelPrefix(field: `models.${Level}`): string {
  return `${field}.`
}

/** The names of the fields of a form in the form of the save bar. */
export function saveBarNames(field: OrgField): string[] {
  let names = ORG_FIELD_NAMES[field]
  return field.startsWith('models.') ? names.map((name) => `${levelPrefix(field as `models.${Level}`)}${name}`) : [...names]
}

/** Where the page goes back after a form: the anchor of its section. */
export function anchorOf(field: OrgField): string {
  if (field === 'caps') return 'cap'
  if (field === 'trustedBots') return 'bots'
  return 'defaults'
}

export type OrgNotice =
  | { kind: 'saved' | 'reset' | 'unchanged'; version: number }
  | { kind: 'conflict'; version: number; updatedBy: string | null; updatedAt: Date | null }

export interface OrgForm {
  field: OrgSaveField
  values: Record<string, string>
  errors: Record<string, string>
}

export interface OrgSectionProps {
  view: OrgSettingsView
  /** What GitHub says about the App. Null: the service has no GitHub App configured. */
  app: { ok: true; status: AppStatus } | { ok: false; error: string } | null
  /** The providers that a level can use (REV-11 and REV-12). */
  providers: ProviderOption[]
  /** The URL that the webhook of the App must post to: `<public URL>/webhooks/github`. */
  webhookUrl: string | null
  /** GITHUB_WEBHOOK_SECRET is set: each delivery is checked with it. */
  webhookSecret: boolean
  version: string
  commit: string | null
  now: Date
  notice: OrgNotice | null
  form: OrgForm | null
}

const LEVEL_HINTS: Record<Level, string> = {
  lite: `Fast and the cheapest, ${levelCost('lite')} per review.`,
  balanced: `Also reads the code around the change, ${levelCost('balanced')}.`,
  heavy: `Reasons for longer, ${levelCost('heavy')}.`,
}

/** "settings v3, changed by octocat on 29 Oct at 15:02". */
export function orgVersionLine(view: Pick<OrgSettingsView, 'version' | 'updatedBy' | 'updatedAt'>): string {
  return versionLine({ name: 'settings', changed: 'changed', empty: 'settings v0, the values of Kentō' }, view)
}

const PERIOD_TEXT: Record<CapPeriod, string> = { day: 'Daily', month: 'Monthly' }

/**
 * KNT-97. The values that the page shows in the fields of a level: its own models, or what runs
 * today when the org did not choose (the "Default" provider and its models).
 */
function levelValues(view: Pick<OrgSettingsView, 'config'>, level: Level, providers: readonly ProviderOption[]): Record<string, string> {
  let set = view.config.models?.[level]
  let effective = orgEffectiveLevels(view, providers)[level]
  let shown: LevelModels = set ?? { provider: effective.provider.id, model: effective.model ?? '', fallback: effective.fallback }
  return {
    provider: shown.provider,
    model: shown.model,
    fallback: shown.fallback ?? '',
    fallbackProvider: shown.fallbackProvider?.provider ?? '',
    fallbackProviderModel: shown.fallbackProvider?.model ?? '',
  }
}

/**
 * KNT-97. The fields of the form of the save bar, as the page shows them before a change. The server
 * compares the form with them: a form that nobody changed is not saved, and a level that kept the
 * values of Kentō does not become "set for the org".
 */
export function orgFormValues(view: Pick<OrgSettingsView, 'caps' | 'trustedBots' | 'config'>, providers: readonly ProviderOption[]): Record<OrgField, Record<string, string>> {
  let kento = kentoDefaults()
  return {
    caps: { dailyCapUsd: moneyInput(view.caps.dailyCapUsd), monthlyCapUsd: moneyInput(view.caps.monthlyCapUsd), alertPct: String(view.caps.alertPct) },
    trustedBots: { trustedBots: view.trustedBots.join('\n') },
    level: { defaultLevel: view.config.level ?? kento.level },
    rescore: { rescore: (view.config.rescore ?? kento.rescore) ? 'on' : 'off' },
    'models.lite': levelValues(view, 'lite', providers),
    'models.balanced': levelValues(view, 'balanced', providers),
    'models.heavy': levelValues(view, 'heavy', providers),
  }
}

/** The values, the errors and the first field in error of one form of the section, after a form sent back. */
interface FormPart {
  values: Record<string, string>
  errors: Record<string, string>
  first: string | null
}

/**
 * The part of a form sent back that belongs to `field`: the form of that field, or the save bar,
 * whose fields of a level lose their prefix. Null: the form was another one.
 */
export function formPart(form: OrgForm | null, field: OrgField): FormPart | null {
  if (!form) return null
  let names = ORG_FIELD_NAMES[field]
  if (form.field === field) return { values: form.values, errors: form.errors, first: firstInvalid(form.errors, names) }
  if (form.field !== SAVE_ALL) return null
  let full = saveBarNames(field)
  let pick = (from: Record<string, string>) => {
    let out: Record<string, string> = {}
    names.forEach((name, i) => {
      let value = from[full[i]!]
      if (value !== undefined) out[name] = value
    })
    return out
  }
  // The page focuses one field: the first in error of the whole form.
  let first = firstInvalid(form.errors, ORG_FIELDS.flatMap((f) => saveBarNames(f)))
  let index = first === null ? -1 : full.indexOf(first)
  return { values: pick(form.values), errors: pick(form.errors), first: index >= 0 ? names[index]! : null }
}

/**
 * The settings of the org (REV-13), above "Providers and keys": the cost limit, the defaults that
 * the repositories inherit, the trusted bots, and the state of the GitHub App. An admin edits; a
 * member reads everything.
 */
/**
 * KNT-168. At the end of a section on a phone: back to the bar "Sections" at the top of the page,
 * which opens the list (settings.js). Hidden where the sidebar stays in view. Without JavaScript the
 * link leads to the list, which is part of the page.
 */
export function SectionsLink(handle: Handle<{ section: string; label: string }>) {
  // The name says where the link leads and where from: six of them on the page, and the button of
  // the bar, all show "Sections".
  return () => (
    <p class="settings-back">
      <a href="#settings-nav" data-settings-back={handle.props.section}>
        <span class="visually-hidden">Back to the </span>Sections<span class="visually-hidden"> from {handle.props.label}</span>
      </a>
    </p>
  )
}

export function OrgSettingsSections(
  handle: Handle<OrgSectionProps & { admin: boolean; csrf: string; back: Record<string, string> | null }>,
) {
  return () => {
    let props = handle.props
    let { view, now, notice, admin, form } = props
    let spent = { dayUsd: view.costs.dayUsd, monthUsd: view.costs.monthUsd }
    let hit = capReached(view.caps, spent, now)
    let alerts = hit ? [] : capAlerts(view.caps, spent)
    return (
      <>
        {hit ? (
          <div class="banner banner-alert" role="alert">
            <AlertIcon />
            <p>
              <strong>
                {PERIOD_TEXT[hit.period]} cap reached, {usd(hit.spentUsd)} of {usd(hit.capUsd)}.
              </strong>{' '}
              No new job starts. The jobs in progress finish, and the reviews start again {resetWhen(hit.resetsAt)}.{' '}
              {admin ? <a href="#cap">Raise the cap</a> : 'An admin of the organization can raise it.'}
            </p>
          </div>
        ) : null}
        {alerts.map((period) => (
          <div class="banner banner-info" role="status">
            <AlertIcon />
            <p>
              <strong>{PERIOD_TEXT[period]} alert threshold reached</strong>, {usd(period === 'day' ? spent.dayUsd : spent.monthUsd)} of{' '}
              {usd((period === 'day' ? view.caps.dailyCapUsd : view.caps.monthlyCapUsd)!)} ({view.caps.alertPct}%).
            </p>
          </div>
        ))}
        {notice ? <Notice notice={notice} /> : null}
        {form ? <FormErrors errors={form.errors} /> : null}
        <div class="org-settings">
          <CapSection {...props} />
          {props.back ? <SectionsLink section="cap" label={props.back['cap'] ?? ''} /> : null}
          <DefaultsSection {...props} />
          {props.back ? <SectionsLink section="defaults" label={props.back['defaults'] ?? ''} /> : null}
          <BotsSection {...props} />
          {props.back ? <SectionsLink section="bots" label={props.back['bots'] ?? ''} /> : null}
          {admin ? <SaveBar csrf={props.csrf} version={view.version} pending={form?.field === SAVE_ALL} /> : null}
          <AppSummary {...props} />
          {props.back ? <SectionsLink section="app" label={props.back['app'] ?? ''} /> : null}
        </div>
      </>
    )
  }
}

type SectionProps = OrgSectionProps & { admin: boolean; csrf: string }

/** One cost against its limit: the words carry it, the bar only repeats it. */
function Gauge(handle: Handle<{ label: string; spent: number; cap: number | null; alertPct: number }>) {
  return () => {
    let { label, spent, cap, alertPct } = handle.props
    let pct = cap === null ? null : cap === 0 ? 100 : Math.min(100, Math.round((spent / cap) * 100))
    let tone = pct === null ? 'idle' : pct >= 100 ? 'alert' : pct >= alertPct ? 'warn' : 'ok'
    return (
      <div class="gauge">
        <dt>{label}</dt>
        <dd>
          <span class="gauge-value">
            <strong>{usd(spent)}</strong> {cap === null ? 'no cap' : `of ${usd(cap)} (${pct}%)`}
          </span>
          {pct === null ? null : (
            <span class={`gauge-bar gauge-${tone}`} aria-hidden="true">
              <span class={`gauge-fill gauge-w${Math.round(pct / 5) * 5}`} />
            </span>
          )}
        </dd>
      </div>
    )
  }
}

/**
 * REV-27. The next job of each level of the org: the config of the org, else the "Default"
 * provider. A repository may choose another one in its Config.
 */
export function orgEffectiveLevels(view: Pick<OrgSettingsView, 'config'>, providers: readonly ProviderOption[]): Record<Level, EffectiveLevel> {
  let kento = kentoDefaults()
  let out = {} as Record<Level, EffectiveLevel>
  for (let level of LEVELS) {
    let set = view.config.models?.[level]
    out[level] = effectiveLevel(level, set ? { value: set, source: 'org' } : { value: kento.models[level], source: 'kento' }, providers)
  }
  return out
}

/** A level of the org runs on the OpenRouter key that the service holds. */
function usesServiceKey(props: Pick<OrgSectionProps, 'view' | 'providers'>): boolean {
  return Object.values(orgEffectiveLevels(props.view, props.providers)).some((e) => e.provider.id === SERVICE_PROVIDER && e.provider.serviceHoldsKey)
}

/** A text field of the form of the save bar, with its label for the list of the changes. */
function CapField(handle: Handle<{ id: string; name: string; label: string; hint: string; numeric?: boolean; part: FormPart }>) {
  return () => {
    let { id, name, label, hint, numeric, part } = handle.props
    let error = part.errors[name]
    return (
      <div class="field">
        <label class="field-label" for={id}>
          {label}
        </label>
        <Input
          class="config-cap"
          id={id}
          name={name}
          form={SAVE_FORM_ID}
          data-label={label}
          data-empty={numeric ? undefined : 'no cap'}
          value={part.values[name] ?? ''}
          inputMode={numeric ? 'numeric' : 'decimal'}
          autoComplete="off"
          {...focusIf(part.first, name)}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy(id, error, true)}
        />
        <FieldMessage id={id} error={error} hint={hint} />
      </div>
    )
  }
}

function CapSection(handle: Handle<SectionProps>) {
  return () => {
    let { view, admin, form, providers } = handle.props
    let part = formPart(form, 'caps') ?? { values: orgFormValues(view, providers).caps, errors: {}, first: null }
    return (
      <section class="card config-card" id="cap" aria-labelledby="cap-title" tabIndex={-1}>
        <header class="config-card-head">
          <h2 class="section-title" id="cap-title">
            Cost cap
          </h2>
        </header>
        {admin ? <p class="hint">Leave a field empty for no cap.</p> : null}
        <dl class="config-facts cap-facts">
          <Gauge label="Today (UTC)" spent={view.costs.dayUsd} cap={view.caps.dailyCapUsd} alertPct={view.caps.alertPct} />
          <Gauge label="This month (UTC)" spent={view.costs.monthUsd} cap={view.caps.monthlyCapUsd} alertPct={view.caps.alertPct} />
          <div>
            <dt>Cost of the day per provider</dt>
            <dd>
              {view.costs.dayByProvider.length === 0 ? (
                'No paid review today.'
              ) : (
                <ul class="cost-list">
                  {view.costs.dayByProvider.map((p) => (
                    <li>
                      <span>{p.label}</span> <strong>{usd(p.usd)}</strong>
                    </li>
                  ))}
                </ul>
              )}
            </dd>
          </div>
        </dl>
        <p class="hint">
          At the cap, no new job enters the queue. A push gets the check "Kentō · cap", and a command gets an answer. The
          jobs already in the queue or in progress finish.
          {usesServiceKey(handle.props) ? ' The OpenRouter key of the service also has its own limit of $10 per day, for the levels that use it.' : null}
        </p>
        {admin ? (
          // REV-91: the three limits on one line, each with a short hint. KNT-97: the save bar sends them.
          <div class="cap-fields">
            <CapField id="cap-day" name="dailyCapUsd" label="Daily cap ($)" hint="Set back to zero at midnight UTC." part={part} />
            <CapField id="cap-month" name="monthlyCapUsd" label="Monthly cap ($)" hint="Calendar month, in UTC." part={part} />
            <CapField id="cap-alert" name="alertPct" label="Alert threshold (%)" hint="Warns before the cap." numeric part={part} />
          </div>
        ) : (
          <p>
            {view.caps.dailyCapUsd === null ? 'No daily cap' : `${usd(view.caps.dailyCapUsd)} per day`},{' '}
            {view.caps.monthlyCapUsd === null ? 'no monthly cap' : `${usd(view.caps.monthlyCapUsd)} per month`}, alert at{' '}
            {view.caps.alertPct}%.
          </p>
        )}
      </section>
    )
  }
}

function DefaultsSection(handle: Handle<SectionProps>) {
  return () => {
    let { view, admin, csrf, form, providers } = handle.props
    let kento = kentoDefaults()
    let level = view.config.level ?? kento.level
    let part = formPart(form, 'level')
    let selected = part?.values.defaultLevel ?? level
    let error = part?.errors.defaultLevel
    let effective = orgEffectiveLevels(view, providers)
    return (
      <section class="card config-card org-defaults" id="defaults" aria-labelledby="defaults-title" tabIndex={-1}>
        <header class="config-card-head">
          <h2 class="section-title" id="defaults-title">
            Default values
          </h2>
        </header>
        <p class="hint">
          Each repo takes them in its Config, and can replace them. A repo that replaced a value keeps its own value.
        </p>
        <div class="org-default" id="org-level" tabIndex={-1}>
          <div class="config-card-head">
            <h3 class="org-default-title">Level of a push</h3>
            <OrgSource set={view.config.level !== undefined} />
          </div>
          {admin ? (
            <>
              <fieldset class="field" aria-describedby={error ? 'org-level-error' : undefined}>
                <legend class="visually-hidden">Level of a push</legend>
                {LEVELS.map((key) => (
                  <Choice
                    type="radio"
                    name="defaultLevel"
                    value={key}
                    form={SAVE_FORM_ID}
                    data-label="Level of a push"
                    checked={key === selected}
                    autoFocus={part?.first === 'defaultLevel' && key === radioFocus(selected, LEVELS) ? true : undefined}
                    label={
                      <>
                        <strong class="mono">{key}</strong>. {LEVEL_HINTS[key]}
                      </>
                    }
                  />
                ))}
                {error ? (
                  <p class="field-error" id="org-level-error">
                    {error}
                  </p>
                ) : null}
              </fieldset>
              {view.config.level !== undefined ? <OrgReset csrf={csrf} version={view.version} field="level" label="the level" /> : null}
            </>
          ) : (
            <p>
              <strong class="mono">{level}</strong>. {LEVEL_HINTS[level]}
            </p>
          )}
        </div>
        {/* KNT-97: one table, Level / Provider / Model / Fallback, in place of a block per level. */}
        <div class="org-default org-levels">
          <h3 class="org-default-title">Provider and models of each level</h3>
          <table class="levels-table">
            <thead>
              <tr>
                <th scope="col">Level</th>
                <th scope="col">Provider</th>
                <th scope="col">Model</th>
                <th scope="col">Fallback</th>
              </tr>
            </thead>
            {LEVELS.map((key) => (
              <LevelRows
                level={key}
                set={view.config.models?.[key] !== undefined}
                effective={effective[key]}
                values={formPart(form, `models.${key}`) ?? { values: levelValues(view, key, providers), errors: {}, first: null }}
                providers={providers}
                admin={admin}
                csrf={csrf}
                version={view.version}
              />
            ))}
          </table>
          {admin ? (
            <p class="hint">A level that you change is set for the organization: it no longer follows the "Default" provider.</p>
          ) : null}
        </div>
        <RescoreDefault
          value={view.config.rescore ?? kento.rescore}
          set={view.config.rescore !== undefined}
          admin={admin}
          csrf={csrf}
          version={view.version}
          part={formPart(form, 'rescore')}
        />
      </section>
    )
  }
}

/** KNT-213. Whether a `reject` that dismisses a finding re-scores the last review, for the repos that do not set it. */
function RescoreDefault(handle: Handle<{ value: boolean; set: boolean; admin: boolean; csrf: string; version: number; part: FormPart | null }>) {
  return () => {
    let { value, set, admin, csrf, version, part } = handle.props
    let current = value ? 'on' : 'off'
    let selected = part?.values.rescore ?? current
    let error = part?.errors.rescore
    let shown = RESCORE_CHOICES.find((c) => c.value === current)!
    return (
      <div class="org-default" id="org-rescore" tabIndex={-1}>
        <div class="config-card-head">
          <h3 class="org-default-title">Score after a reject</h3>
          <OrgSource set={set} />
        </div>
        {admin ? (
          <>
            <fieldset class="field" aria-describedby={error ? 'org-rescore-error' : undefined}>
              <legend class="visually-hidden">Score after a reject</legend>
              {RESCORE_CHOICES.map((choice) => (
                <Choice
                  type="radio"
                  name="rescore"
                  value={choice.value}
                  form={SAVE_FORM_ID}
                  data-label="Score after a reject"
                  data-text={choice.title}
                  checked={choice.value === selected}
                  autoFocus={part?.first === 'rescore' && choice.value === radioFocus(selected, ['on', 'off']) ? true : undefined}
                  label={
                    <>
                      <strong>{choice.title}</strong>. {choice.text}
                    </>
                  }
                />
              ))}
              {error ? (
                <p class="field-error" id="org-rescore-error">
                  {error}
                </p>
              ) : null}
            </fieldset>
            {set ? <OrgReset csrf={csrf} version={version} field="rescore" label="the score after a reject" /> : null}
          </>
        ) : (
          <p>
            <strong>{shown.title}</strong>. {shown.text}
          </p>
        )}
      </div>
    )
  }
}

/** "set for the org" or "value of Kentō". The word carries the meaning. */
function OrgSource(handle: Handle<{ set: boolean }>) {
  return () => (handle.props.set ? <span class="tag tag-info">set for the org</span> : <span class="tag tag-quiet">value of Kentō</span>)
}

function OrgReset(handle: Handle<{ csrf: string; version: number; field: OrgField; label: string }>) {
  return () => <ResetForm action={routes.orgSettingsReset.href()} to="Kentō" {...handle.props} />
}

/**
 * KNT-97. A level in the table: its row (provider, model, fallback, and the fallback provider of
 * KNT-161 folded under the fallback), then a row with what its next job runs (REV-27).
 */
function LevelRows(
  handle: Handle<{
    level: Level
    set: boolean
    effective: EffectiveLevel
    values: FormPart
    providers: ProviderOption[]
    admin: boolean
    csrf: string
    version: number
  }>,
) {
  return () => {
    let { level, set, effective, providers, admin, csrf, version } = handle.props
    let { values, errors, first } = handle.props.values
    let field = `models.${level}` as const
    let prefix = levelPrefix(field)
    let id = `org-${level}`
    let selected = values.provider ?? ''
    let providerLabel = providers.find((p) => p.id === selected)?.label ?? selected
    let fallbackProvider = values.fallbackProvider ?? ''
    let fallbackOpen = fallbackProvider !== '' || Boolean(errors.fallbackProvider || errors.fallbackProviderModel)
    let textField = (name: 'model' | 'fallback', label: string, empty?: string) => (
      <>
        <label class="visually-hidden" for={`${id}-${name}`}>
          {label} of {level}
        </label>
        <Input
          class="mono"
          id={`${id}-${name}`}
          name={`${prefix}${name}`}
          form={SAVE_FORM_ID}
          data-label={`${label} of ${level}`}
          data-empty={empty}
          placeholder={empty}
          value={values[name] ?? ''}
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
          {...focusIf(first, name)}
          aria-invalid={errors[name] ? 'true' : undefined}
          aria-describedby={describedBy(`${id}-${name}`, errors[name], false)}
        />
        <FieldMessage id={`${id}-${name}`} error={errors[name]} />
      </>
    )
    return (
      <tbody class="levels-level">
        <tr id={id} tabIndex={-1}>
          <th scope="row" data-label="Level">
            <span class="mono levels-name">{level}</span>
            <OrgSource set={set} />
            {admin && set ? <OrgReset csrf={csrf} version={version} field={field} label={level} /> : null}
          </th>
          <td data-label="Provider">
            {admin ? (
              <>
                <label class="visually-hidden" for={`${id}-provider`}>
                  Provider of {level}
                </label>
                <Select
                  id={`${id}-provider`}
                  name={`${prefix}provider`}
                  form={SAVE_FORM_ID}
                  data-label={`Provider of ${level}`}
                  {...focusIf(first, 'provider')}
                  aria-invalid={errors.provider ? 'true' : undefined}
                  aria-describedby={describedBy(`${id}-provider`, errors.provider, false)}
                >
                  {providers.map((p) => (
                    <option value={p.id} selected={p.id === selected}>
                      {p.label}
                    </option>
                  ))}
                  {selected && !providers.some((p) => p.id === selected) ? (
                    <option value={selected} selected>
                      {selected} (not available)
                    </option>
                  ) : null}
                </Select>
                <FieldMessage id={`${id}-provider`} error={errors.provider} />
              </>
            ) : (
              providerLabel
            )}
          </td>
          <td data-label="Model">{admin ? textField('model', 'Model') : <span class="mono">{values.model || 'none'}</span>}</td>
          <td data-label="Fallback">
            {admin ? (
              <>
                {textField('fallback', 'Fallback', 'none')}
                <details class="levels-fallback-provider" open={fallbackOpen}>
                  <summary>On a usage limit</summary>
                  <FallbackProviderFields
                    id={id}
                    providers={providers.filter((p) => p.id !== selected)}
                    values={values}
                    errors={errors}
                    first={first}
                    saveBar={{ form: SAVE_FORM_ID, prefix, level }}
                  />
                </details>
              </>
            ) : (
              <span class="mono">{values.fallback || 'none'}</span>
            )}
          </td>
        </tr>
        <tr class="levels-effective">
          <td colSpan={4}>
            <EffectiveLine effective={effective} scope="org" source={set ? 'org' : 'kento'} />
          </td>
        </tr>
      </tbody>
    )
  }
}

function BotsSection(handle: Handle<SectionProps>) {
  return () => {
    let { view, admin, form } = handle.props
    let part = formPart(form, 'trustedBots')
    let value = part?.values.trustedBots ?? view.trustedBots.join('\n')
    let error = part?.errors.trustedBots
    return (
      <section class="card config-card" id="bots" aria-labelledby="bots-title" tabIndex={-1}>
        <header class="config-card-head">
          <h2 class="section-title" id="bots-title">
            Trusted bots <span class="count">{view.trustedBots.length}</span>
          </h2>
        </header>
        <p class="hint">
          The PRs, the pushes and the <span class="mono">{mention()}</span> commands of these bots count as those of a person with write
          access. Kentō ignores every other bot.
        </p>
        {view.trustedBots.length === 0 ? (
          <p>No trusted bot.</p>
        ) : (
          <ul class="bot-list">
            {view.trustedBots.map((bot) => (
              <li class="mono">{bot}</li>
            ))}
          </ul>
        )}
        {admin ? (
          <div class="field">
            <label class="field-label" for="trusted-bots">
              One login per line
            </label>
            <Textarea
              class="mono config-paths"
              id="trusted-bots"
              name="trustedBots"
              form={SAVE_FORM_ID}
              data-label="Trusted bots"
              data-empty="none"
              rows={4}
              spellCheck={false}
              autoFocus={part?.first === 'trustedBots' ? true : undefined}
              aria-invalid={error ? 'true' : undefined}
              aria-describedby={describedBy('trusted-bots', error, true)}
              value={value}
            ></Textarea>
            <FieldMessage id="trusted-bots" error={error} hint={'For example renovate[bot]. Kentō adds "[bot]" if it is missing.'} />
          </div>
        ) : null}
      </section>
    )
  }
}

/**
 * KNT-97. One save bar for the cost cap, the default values and the trusted bots: the form whose id
 * the fields name. Without JavaScript it stays under the trusted bots, with its button. settings.js
 * shows it at the bottom of the window from the first change, with the list of the changes.
 */
function SaveBar(handle: Handle<{ csrf: string; version: number; pending: boolean }>) {
  return () => {
    let { csrf, version, pending } = handle.props
    return (
      <form
        id={SAVE_FORM_ID}
        class="card save-bar"
        method="post"
        action={routes.orgSettingsSave.href()}
        noValidate
        aria-label="Save the settings"
        data-save-bar=""
        data-pending={pending ? '' : undefined}
      >
        <VersionFields csrf={csrf} version={version} field={SAVE_ALL} />
        <div class="save-bar-text">
          <p class="save-bar-title" data-save-summary="" aria-live="polite">
            {pending ? 'Nothing is saved yet' : 'The cost cap, the default values and the trusted bots'}
          </p>
          <p class="hint">
            Will become settings v{version + 1}. A job already in the queue keeps its own values.
          </p>
          <ul class="save-bar-changes" data-save-list="" hidden></ul>
        </div>
        <div class="save-bar-actions">
          <a class={buttonClass()} href={routes.settings.href()}>
            Cancel changes
          </a>
          <Button variant="primary" type="submit">
            Save
          </Button>
        </div>
      </form>
    )
  }
}

/** KNT-97. The state of the GitHub App, and the link to its own screen. */
function AppSummary(handle: Handle<SectionProps>) {
  return () => {
    let { problems } = appHealth(handle.props)
    return (
      <section class="card config-card app-summary" id="app" aria-labelledby="app-title" tabIndex={-1}>
        <header class="config-card-head">
          <h2 class="section-title" id="app-title">
            GitHub App health
          </h2>
          <AppState problems={problems} />
        </header>
        <p class="hint">The installation, the webhook, the deliveries and the permissions have their own screen.</p>
        <p>
          <a class={buttonClass()} href={routes.settingsApp.href()}>
            Open the GitHub App health
          </a>
        </p>
      </section>
    )
  }
}

function Notice(handle: Handle<{ notice: OrgNotice }>) {
  return () => {
    let { notice } = handle.props
    if (notice.kind === 'conflict') {
      let by = notice.updatedBy ? ` by ${notice.updatedBy}` : ''
      let at = notice.updatedAt ? ` ${when(notice.updatedAt)}` : ''
      return (
        <div class="banner banner-alert" role="alert">
          <AlertIcon />
          <p>
            <strong>The settings changed in the meantime</strong> (v{notice.version}, changed{by}
            {at}). Nothing was saved. Read the values below again, then try again.
          </p>
        </div>
      )
    }
    if (notice.kind === 'unchanged') {
      return (
        <div class="banner banner-info" role="status">
          <p>
            <strong>Nothing to save</strong>: the values are the ones of settings v{notice.version}.
          </p>
        </div>
      )
    }
    return (
      <div class="banner banner-ok" role="status">
        <CheckIcon />
        <p>
          <strong>{notice.kind === 'saved' ? 'Settings saved' : 'Value of Kentō restored'}</strong> (v{notice.version}). The
          next job applies them. A job already in the queue keeps its own values.
        </p>
      </div>
    )
  }
}
