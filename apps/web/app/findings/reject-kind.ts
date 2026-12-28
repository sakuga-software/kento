// KNT-219. The kind of a reject: why a finding was set aside. The reason of a reject is free text, and
// most rejects come from agents that start their reason with a verdict ("Refuted:", "Intended:").
// The kind comes from the first words of the reason, with no model call.

export const REJECT_KINDS = ['wrong', 'intended', 'accepted', 'out-of-scope', 'no-change', 'duplicate', 'unknown'] as const
export type RejectKind = (typeof REJECT_KINDS)[number]

/** The text of each kind on the screens. */
export const REJECT_KIND_LABELS: Record<RejectKind, string> = {
  wrong: 'Wrong: no such defect',
  intended: 'Intended behaviour',
  accepted: 'Real, risk accepted',
  'out-of-scope': 'Real, out of this PR',
  'no-change': 'The finding asked for no change',
  duplicate: 'Duplicate',
  unknown: 'Kind not given',
}

/**
 * The first words that set each kind, in the order of the test. A reason can start with the name of
 * a kind (`wrong: …`), which is the explicit form of the command.
 */
const LEADS: readonly (readonly [Exclude<RejectKind, 'unknown'>, RegExp])[] = [
  ['no-change', /^(no-change\b|no (code )?change (is )?(needed|required|asked)|the finding (asks for|says|describes) no change|as the finding says|aucun changement)/],
  ['duplicate', /^(duplicate|dup\b|same (finding|defect) as|already (reported|raised)|doublon)/],
  ['out-of-scope', /^(out-of-scope\b|out of (the )?scope|out of this (pr|pull request)|not (the )?code of this (pr|pull request)|not in this (pr|pull request)|pre-?existing|hors (du )?(périmètre|sujet)|hors de cette pr)/],
  ['accepted', /^(accepted\b|accepted (as (it )?is|trade-?off|risk|limit)|accept the (risk|trade-?off)|documented (limit|trade-?off)|known limit|risque accepté|compromis accepté|limite (connue|documentée))/],
  ['intended', /^(intended\b|intentional|by design|as designed|deliberate|on purpose|kept on purpose|wanted[:,]|voulu|volontaire|comportement voulu)/],
  ['wrong', /^(wrong\b|refuted|false positive|false finding|false[:,]|no defect|not a (defect|bug)|(the finding )?describes no defect|cannot happen|the case cannot happen|not reproducible|faux positif|pas (un|de) (défaut|bug)|réfuté)/],
]

/** The kind of a reject from its reason: its first words, then `unknown`. */
export function rejectKindOf(reason: string | null | undefined): RejectKind {
  let lead = (reason ?? '')
    .toLowerCase()
    .replace(/^[^\p{L}]+/u, '')
    .replace(/\s+/g, ' ')
  let named = EXPLICIT.exec(lead)?.[1]
  if (isRejectKind(named)) return named
  return LEADS.find(([, pattern]) => pattern.test(lead))?.[0] ?? 'unknown'
}

/** The explicit form `<kind>: <cause>`. It comes before the leads, so that no lead can take it. */
const EXPLICIT = /^(wrong|intended|accepted|out-of-scope|no-change|duplicate)\s*[:,]/

export function isRejectKind(value: unknown): value is RejectKind {
  return typeof value === 'string' && (REJECT_KINDS as readonly string[]).includes(value)
}
