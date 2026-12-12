// REV-11 and REV-13. The settings of the org: a member reads them; an admin changes the limits, the
// defaults, the trusted bots and the providers with their keys.
import { createAction } from 'remix/router'

import { canEdit } from '../../auth/access.ts'

import { onRunnerNetwork } from '@kento-review/engine/presets'
import { UUID, type Level } from '@kento-review/protocol'

import { log } from '../../log.ts'
import { readCapsForm, readTrustedBotsForm } from '../../org-settings/model.ts'
import type { OrgSaveOutcome, OrgSettingsValues } from '../../org-settings/store.ts'
import { readKeyForm, readProviderForm } from '../../providers/form.ts'
import { choiceById } from '../../providers/presets.ts'
import { SecretsError } from '../../providers/secrets.ts'
import { readLevelForm, readModelsForm, readRescoreForm, withoutField, type ConfigField } from '../../repo-config/model.ts'
import { pageRoutes } from '../../routes.ts'
import { AppHealthPage } from '../app-health.tsx'
import { changedFields, fieldForm, saveBarErrors } from '../org-save.ts'
import {
  anchorOf,
  ORG_RESET_FIELDS,
  ORG_SAVE_FIELDS,
  orgFormValues,
  SAVE_ALL,
  type OrgField,
  type OrgForm,
  type OrgNotice,
  type OrgSaveField,
  type OrgSectionProps,
} from '../org-settings.tsx'
import { PROVIDER_NOTICES, SettingsPage, type ProviderNotice, type SettingsPageProps } from '../settings.tsx'
import type { PageFrame } from '../shell.tsx'
import type { ProvidersDependencies } from './deps.ts'
import {
  forbidden,
  formValues,
  isAdmin,
  PlaceholderPage,
  redirect,
  rulesNotice,
  SETTINGS_EXIT,
  signedOf,
  type FormContext,
  type RulesExtra,
  type ScreenContext,
  type SignedIn,
  type UiKit,
} from './kit.tsx'
import { conflictNotice, parseField, readVersionedForm, type FieldParsers } from './versioned.ts'

export type SettingsExtra = Pick<SettingsPageProps, 'notice' | 'form' | 'chosen' | 'keyError'> & {
  orgNotice?: OrgNotice | null
  orgForm?: OrgForm | null
  rules?: RulesExtra
}

/** The section of the org of the settings, or null: the service has no settings of the org, or the org is gone. */
async function orgSection(kit: UiKit, orgId: string, extra: Pick<SettingsExtra, 'orgNotice' | 'orgForm'>): Promise<OrgSectionProps | null> {
  let { deps } = kit
  let settings = deps.orgSettings
  let view = settings ? await settings.store.read(orgId) : null
  if (!settings || !view) return null
  return {
    view,
    app: settings.readAppStatus ? await settings.readAppStatus(view.githubInstallationId) : null,
    providers: await settings.providers.list(orgId),
    webhookUrl: settings.webhookUrl,
    webhookSecret: settings.webhookSecret,
    version: deps.version,
    commit: deps.commit,
    now: new Date(kit.now()),
    notice: extra.orgNotice ?? null,
    form: extra.orgForm ?? null,
  }
}

/** The settings page: the section of the org, the providers and the rules of the org. */
export async function renderSettings(kit: UiKit, context: ScreenContext, signed: SignedIn, page: PageFrame, extra: SettingsExtra, status = 200) {
  let { deps } = kit
  let providers = deps.providers
  let orgId = signed.membership.org.id
  let list = providers ? await providers.store.list(orgId) : null
  let org = await orgSection(kit, orgId, extra)
  let { orgNotice: _notice, orgForm: _form, rules: rulesExtra, ...providerExtra } = extra
  let rules = deps.rules
    ? {
        list: await deps.rules.list(orgId, null),
        form: rulesExtra?.form ?? null,
        notice: rulesExtra?.notice ?? null,
        noticeRule: rulesExtra?.noticeRule ?? null,
      }
    : null
  return context.render(
    <SettingsPage
      frame={page}
      providers={list}
      org={org}
      rules={rules}
      now={new Date(kit.now())}
      secretsConfigured={providers?.secretsConfigured ?? false}
      serviceKey={providers?.serviceKey ?? false}
      {...providerExtra}
    />,
    { status },
  )
}

// The notice is a fixed word: no text of the URL is ever written into the page.
function toSettings(notice: ProviderNotice, id?: string) {
  return redirect(`${pageRoutes.settings.href()}?notice=${notice}${id ? `#provider-${id}` : ''}`)
}

export function settingsActions(kit: UiKit) {
  let { deps } = kit

  /** The new values of the settings after one form, with the value that its parser read. */
  function applyField(current: OrgSettingsValues, key: OrgField, value: unknown): OrgSettingsValues {
    if (key === 'caps') return { ...current, caps: value as OrgSettingsValues['caps'] }
    if (key === 'trustedBots') return { ...current, trustedBots: value as string[] }
    if (key === 'level') return { ...current, config: { ...current.config, level: value as Level } }
    if (key === 'rescore') return { ...current, config: { ...current.config, rescore: value as boolean } }
    let level = key.slice('models.'.length) as Level
    return { ...current, config: { ...current.config, models: { ...current.config.models, [level]: value } } }
  }

  /**
   * REV-13. One form of the settings of the org: the save bar (KNT-97, every field at once), or one
   * field: the limits, the trusted bots, the level or the models of a level of the defaults. An
   * admin only; cop() and csrf() of the session layer ran before. `reset` removes a default of the
   * org: the repositories then inherit the value of Kentō.
   */
  async function changeOrgSettings(context: FormContext, reset: boolean) {
    let signed = signedOf(context)
    let settings = deps.orgSettings
    if (!settings) return kit.errorPage(context, 404, 'page', 'settings', SETTINGS_EXIT)
    if (!isAdmin(signed, 'org_settings.change_refused')) return forbidden()
    let read = readVersionedForm<OrgSaveField>(context.get(FormData), reset ? ORG_RESET_FIELDS : ORG_SAVE_FIELDS)
    if (!read) return kit.errorPage(context, 400, 'form', 'settings', SETTINGS_EXIT)
    let { form, field: sent, version } = read
    let orgId = signed.membership.org.id
    let page = kit.page(context)
    let catalog = settings.providers
    let parsers: FieldParsers<OrgField> = {
      caps: readCapsForm,
      trustedBots: readTrustedBotsForm,
      level: readLevelForm,
      rescore: readRescoreForm,
      models: async (form) => readModelsForm(form, await catalog.list(orgId)),
    }
    let conflict = (outcome: { version: number; updatedBy: string | null; updatedAt: Date | null }, keys: string[]) => {
      log('info', 'org_settings.conflict', { login: signed.user.login, org: signed.membership.org.name, field: keys.join(','), sent: version, current: outcome.version })
      return renderSettings(kit, context, signed, page, { orgNotice: conflictNotice(outcome) }, 409)
    }

    // The forms to save, and the value of each one.
    let values = new Map<OrgField, unknown>()
    if (sent === SAVE_ALL) {
      // KNT-97. Only the forms that differ from the page that the admin saw: the page of `version`.
      let view = await settings.store.read(orgId)
      if (!view) return kit.errorPage(context, 404, 'page', 'settings', SETTINGS_EXIT)
      if (view.version !== version) return conflict(view, [SAVE_ALL])
      let fields = changedFields(form, orgFormValues(view, await catalog.list(orgId)))
      if (fields.length === 0) return redirect(`${pageRoutes.settings.href()}?${new URLSearchParams({ org: 'unchanged', v: String(version) })}`)
      let errors: Record<string, string> = {}
      for (let field of fields) {
        let parsed = await parseField(parsers, field, fieldForm(form, field))
        if (parsed.ok) values.set(field, parsed.value)
        else Object.assign(errors, saveBarErrors(field, parsed.errors))
      }
      if (Object.keys(errors).length > 0) {
        return renderSettings(kit, context, signed, page, { orgForm: { field: SAVE_ALL, values: formValues(form), errors } }, 422)
      }
    } else if (!reset) {
      let parsed = await parseField(parsers, sent, form)
      if (!parsed.ok) {
        return renderSettings(kit, context, signed, page, { orgForm: { field: sent, values: formValues(form), errors: parsed.errors } }, 422)
      }
      values.set(sent, parsed.value)
    }
    let keys = reset ? [sent as OrgField] : [...values.keys()]
    let change = (current: OrgSettingsValues): OrgSettingsValues => {
      if (reset) return { ...current, config: withoutField(current.config, sent as ConfigField) }
      let next = current
      for (let [key, value] of values) next = applyField(next, key, value)
      return next
    }

    // What changed, for the log: set by the save, inside its transaction.
    let changed: { before: OrgSettingsValues; after: OrgSettingsValues } | undefined
    let outcome: OrgSaveOutcome = await settings.store.save(orgId, signed.user.id, version, (current) => {
      let after = change(current)
      changed = { before: current, after }
      return after
    })
    if (outcome.kind === 'not_found') return kit.errorPage(context, 404, 'page', 'settings', SETTINGS_EXIT)
    if (outcome.kind === 'conflict') return conflict(outcome, keys)
    // The log keeps what changed for the cost and the rights: the limits and the bots, before and after.
    log('info', reset ? 'org_settings.reset' : 'org_settings.saved', {
      login: signed.user.login,
      org: signed.membership.org.name,
      field: keys.join(','),
      version: outcome.version,
      ...(keys.includes('caps') && changed ? { before: changed.before.caps, after: changed.after.caps } : {}),
      // With the limits in the same save (the save bar), the bots take their own keys.
      ...(keys.includes('trustedBots') && changed
        ? keys.includes('caps')
          ? { botsBefore: changed.before.trustedBots, botsAfter: changed.after.trustedBots }
          : { before: changed.before.trustedBots, after: changed.after.trustedBots }
        : {}),
    })
    let query = new URLSearchParams({ org: reset ? 'reset' : 'saved', v: String(outcome.version) })
    return redirect(`${pageRoutes.settings.href()}?${query}#${anchorOf(keys[0]!)}`)
  }

  /** The providers and the signed-in admin of a form of the section, or the 403 to send. */
  function providerAdmin(context: ScreenContext, action: string): { signed: SignedIn; providers: ProvidersDependencies } | Response {
    let signed = signedOf(context)
    if (!deps.providers || !canEdit(signed.membership.role)) {
      log('warn', 'providers.change_refused', { login: signed.user.login, org: signed.membership.org.name, action, reason: 'not an admin' })
      return forbidden()
    }
    return { signed, providers: deps.providers }
  }

  return {
    settings: createAction(pageRoutes.settings, async (context) => {
      let signed = signedOf(context)
      let page = kit.page(context)
      if (!deps.providers && !deps.orgSettings && !deps.rules) return context.render(<PlaceholderPage frame={page} section="settings" />)
      let query = context.url.searchParams
      let notice = query.get('notice')
      let done = query.get('org')
      let version = Number(query.get('v'))
      // A save or a reset makes version 1 at least; a save with no change names the version it kept, 0 included.
      let known = Number.isSafeInteger(version) && (done === 'unchanged' ? query.has('v') && version >= 0 : version > 0)
      return renderSettings(kit, context, signed, page, {
        notice: notice !== null && notice in PROVIDER_NOTICES ? { kind: notice as ProviderNotice } : null,
        // KNT-204. The picker of "Add a provider": an id that it does not offer opens nothing.
        chosen: choiceById(query.get('preset')),
        orgNotice: (done === 'saved' || done === 'reset' || done === 'unchanged') && known ? { kind: done, version } : null,
        rules: rulesNotice(query),
      })
    }),

    // KNT-97. The health of the GitHub App, on its own screen: a member reads it, as the settings.
    settingsApp: createAction(pageRoutes.settingsApp, async (context) => {
      let signed = signedOf(context)
      let page = kit.page(context)
      let org = await orgSection(kit, signed.membership.org.id, {})
      if (!org) return kit.errorPage(context, 404, 'page', 'settings', SETTINGS_EXIT)
      return context.render(<AppHealthPage frame={page} {...org} />)
    }),

    orgSettingsSave: createAction(pageRoutes.orgSettingsSave, (context) => changeOrgSettings(context, false)),
    orgSettingsReset: createAction(pageRoutes.orgSettingsReset, (context) => changeOrgSettings(context, true)),

    // REV-11. The forms of "Providers and keys": an admin of the org on screen only. cop() and
    // csrf() of the session layer ran before. A key is read from the form, encrypted, and never
    // written back into a page, a redirect or a log.
    providerAdd: createAction(pageRoutes.providerAdd, async (context) => {
      let admin = providerAdmin(context, 'add')
      if (admin instanceof Response) return admin
      let { signed, providers } = admin
      let page = kit.page(context)
      let { values, input, errors } = readProviderForm(context.get(FormData))
      if (input && input.apiKey !== null && !providers.secretsConfigured) {
        errors.apiKey = 'The service cannot encrypt a key (KENTO_SECRETS_KEY). Keep the key on the runner.'
      }
      if (!input || errors.apiKey) return renderSettings(kit, context, signed, page, { form: { values, errors } }, 422)
      let added
      try {
        added = await providers.store.add({ ...input, orgId: signed.membership.org.id, userId: signed.user.id })
      } catch (error) {
        if (!(error instanceof SecretsError)) throw error
        return renderSettings(kit, context, signed, page, { form: { values, errors: { apiKey: error.message } } }, 422)
      }
      log('info', 'providers.added', {
        providerId: added.id,
        org: signed.membership.org.name,
        by: signed.user.login,
        kind: added.kind,
        runnerHeld: added.runnerHeld,
        isDefault: added.isDefault,
      })
      let notice: ProviderNotice = added.kind === 'ollama' ? 'added_ollama' : onRunnerNetwork(added.kind, added.baseUrl) ? 'added_local' : added.runnerHeld ? 'added_runner' : 'added'
      return toSettings(notice, added.id)
    }),

    // The answer of a test is the page itself, with the message of the probe: it never goes
    // through a URL.
    providerTest: createAction(pageRoutes.providerTest, async (context) => {
      let admin = providerAdmin(context, 'test')
      if (admin instanceof Response) return admin
      let { signed, providers } = admin
      let id = context.params.id
      let page = kit.page(context)
      let failed = (detail: string) => renderSettings(kit, context, signed, page, { notice: { kind: 'test_failed', detail } })
      let found
      try {
        found = UUID.test(id) ? await providers.store.withKey(signed.membership.org.id, id) : null
      } catch (error) {
        if (!(error instanceof SecretsError)) throw error
        log('error', 'providers.key_unreadable', { providerId: id, error: error.message })
        return failed('The master key of the service does not decrypt the key. Replace the key, or check KENTO_SECRETS_KEY on the service.')
      }
      if (!found) return toSettings('missing')
      if (found.apiKey === null) return failed('Test this provider from the runner that holds it.')
      let result = await providers.probe({ kind: found.provider.kind, baseUrl: found.provider.baseUrl, apiKey: found.apiKey })
      log(result.outcome === 'ok' ? 'info' : 'warn', 'providers.tested', {
        providerId: id,
        org: signed.membership.org.name,
        by: signed.user.login,
        outcome: result.outcome,
        ...(result.outcome === 'refused' ? { status: result.status } : {}),
      })
      if (result.outcome === 'ok') {
        await providers.store.recordOk(id, found.provider.keySetAt)
        return toSettings('tested_ok', id)
      }
      if (result.outcome === 'refused') {
        await providers.store.recordRefused(id, result.status, result.message, found.provider.keySetAt)
        return toSettings('tested_refused', id)
      }
      return failed(result.message)
    }),

    providerKey: createAction(pageRoutes.providerKey, async (context) => {
      let admin = providerAdmin(context, 'replace_key')
      if (admin instanceof Response) return admin
      let { signed, providers } = admin
      let id = context.params.id
      if (!UUID.test(id)) return toSettings('missing')
      let { apiKey, error } = readKeyForm(context.get(FormData))
      let page = kit.page(context)
      if (!apiKey) return renderSettings(kit, context, signed, page, { keyError: { id, message: error! } }, 422)
      let replaced
      try {
        replaced = await providers.store.replaceKey(signed.membership.org.id, id, apiKey)
      } catch (cause) {
        if (!(cause instanceof SecretsError)) throw cause
        return renderSettings(kit, context, signed, page, { keyError: { id, message: cause.message } }, 422)
      }
      if (!replaced) return toSettings('missing')
      log('info', 'providers.key_replaced', { providerId: id, org: signed.membership.org.name, by: signed.user.login })
      return toSettings('replaced', id)
    }),

    providerDefault: createAction(pageRoutes.providerDefault, async (context) => {
      let admin = providerAdmin(context, 'default')
      if (admin instanceof Response) return admin
      let { signed, providers } = admin
      let id = context.params.id
      let done = UUID.test(id) ? await providers.store.setDefault(signed.membership.org.id, id) : null
      if (!done) return toSettings('missing')
      log('info', 'providers.default_changed', { providerId: id, org: signed.membership.org.name, by: signed.user.login })
      return toSettings('default', id)
    }),

    providerRemove: createAction(pageRoutes.providerRemove, async (context) => {
      let admin = providerAdmin(context, 'remove')
      if (admin instanceof Response) return admin
      let { signed, providers } = admin
      let id = context.params.id
      let removed = UUID.test(id) ? await providers.store.remove(signed.membership.org.id, id) : null
      if (!removed) return toSettings('missing')
      log('info', 'providers.removed', { providerId: id, org: signed.membership.org.name, by: signed.user.login, kind: removed.kind })
      return toSettings('removed')
    }),
  }
}
