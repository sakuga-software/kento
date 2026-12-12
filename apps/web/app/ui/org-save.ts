// KNT-97. The form of the save bar of Settings sends every field of the cost cap, the default values
// and the trusted bots at once. The server keeps only the forms whose fields differ from what the page
// showed: a level that kept the values of Kentō does not become "set for the org", and a save with
// no change writes no new version.
import { ORG_FIELD_NAMES, ORG_FIELDS, saveBarNames, type OrgField } from './org-settings.tsx'

/** A field as the server compares it: the line ends of a textarea and the spaces around do not count. */
function normalize(value: FormDataEntryValue | string | null | undefined): string {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : ''
}

/** The forms of the section whose fields in `form` differ from `shown`, the values that the page showed. */
export function changedFields(form: FormData, shown: Record<OrgField, Record<string, string>>): OrgField[] {
  return ORG_FIELDS.filter((field) => {
    let full = saveBarNames(field)
    return ORG_FIELD_NAMES[field].some((name, i) => normalize(form.get(full[i]!)) !== normalize(shown[field][name]))
  })
}

/** The fields of one form, with the names that its parser reads: `models.lite.model` becomes `model`. */
export function fieldForm(form: FormData, field: OrgField): FormData {
  let out = new FormData()
  let full = saveBarNames(field)
  ORG_FIELD_NAMES[field].forEach((name, i) => {
    let value = form.get(full[i]!)
    if (typeof value === 'string') out.set(name, value)
  })
  return out
}

/** The errors of the parser of one form, under the names of the form of the save bar. */
export function saveBarErrors(field: OrgField, errors: Record<string, string>): Record<string, string> {
  let names = ORG_FIELD_NAMES[field]
  let full = saveBarNames(field)
  let out: Record<string, string> = {}
  for (let [name, message] of Object.entries(errors)) {
    let i = names.indexOf(name)
    out[i >= 0 ? full[i]! : name] = message
  }
  return out
}
