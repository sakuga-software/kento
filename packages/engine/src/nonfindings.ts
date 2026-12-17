// KNT-153. A finding that names no defect: its fix says that nothing needs to change, or it asks the
// author to confirm something. The first is dropped; the second becomes a question of the review,
// which opens no thread, never blocks and never counts in the score.
import type { Answer, Finding, Question } from './findings.ts';

/** The most questions that a review shows. */
export const MAX_QUESTIONS = 5;

/**
 * A fix that says that no change is needed, as the whole text of the fix. A longer fix goes through
 * noChangeWithReasons.
 */
export const NO_CHANGE: readonly RegExp[] = [
  /^\W*(none|n\/a|nothing|no fix|no changes?)\W*$/i,
  /^\W*(none|nothing|no fix|no action|no (code )?changes?)( is| are)? (needed|required|necessary)( here)?\W*$/i,
  /^\W*nothing (needs|has) to change( here)?\W*$/i,
  /^\W*(leave|keep) (it|this|the code|the current (code|behaviou?r))? ?as (it )?is\W*$/i,
  /^\W*accept (the|this) (current )?(behaviou?r|risk|trade-?off|limitation)\W*$/i,
];

/**
 * A fix that asks the author to confirm, as the whole text of the fix. "Please make sure the
 * handler returns 404" and "Confirm with a cap of 3 retries, then fail" name a change: no match.
 */
export const ASKS: readonly RegExp[] = [
  /^\W*please confirm\b/i,
  /^\W*confirm (that|whether)\b/i,
  /^\W*confirm (with|that) (the )?(product|ticket|author|team)\b/i,
  /^[^.?]*\b(is|was) (this|that)\b[^.?]*\b(intended|intentional|deliberate|on purpose)\?\W*$/i,
];

/**
 * One clause that says that no change is needed, in English or in French. A clause is a part of the
 * fix between two marks of punctuation (clausesOf). A clause with a scope, like "here" or "for now",
 * can put the change in another place or at another time: it is no match. A verdict like "the code
 * is correct" is no match either: the next clause can state a defect in words that no list knows.
 */
export const NO_CHANGE_CLAUSE: readonly RegExp[] = [
  /^(none|n\/a|nothing|no fix|no changes?)$/i,
  /^(none|nothing|no fix|no action|no (code )?changes?)( is| are)? (needed|required|necessary)( in practice)?$/i,
  /^nothing (needs|has) to change$/i,
  /^(leave|keep) (it|this|that|the code|the current (code|behaviou?r)|the (\w+ ){0,2}(check|guard|code|order|value|test|call|default|name)|X)? ?as (it )?is$/i,
  /^accept (the|this) (current )?(behaviou?r|risk|trade-?off|limitation)$/i,
  /^(aucun|pas de) changement( de code)?( n.est)? (nécessaire|requis)$/i,
  /^aucune (correction|modification)( n.est)? (nécessaire|requise)$/i,
  /^rien à (changer|corriger)$/i,
  /^(laisser|garder) (le code |cela |ceci )?tel quel$/i,
];

const word = (words: string) => String.raw`(?<![\p{L}\d_])(${words})(?![\p{L}\d_])`;
const verb = (joins: string, verbs: string) => String.raw`(^|(?<![\p{L}\d_])(${joins})\s+)(${verbs})(?![\p{L}\d_])`;

/**
 * A word that makes a clause more than a reason to keep the code: a contrast or a condition, a
 * request, a defect, or a verb that starts a change. "The guard covers it" is a reason; "but `save`
 * must reject it", "only after hashing", "a test is missing" and "add a check" are not.
 */
const NAMES_A_CHANGE = new RegExp(
  [
    word('but|instead|otherwise|only|unless|if|however|though|although|until|except|then'),
    word('must|should|need|needs|needed|has to|have to|ought|can|could|may|would|might|optional|optionally|consider|recommend|suggest|prefer|better|ideally|worth|belongs?|elsewhere|later|follow-up|todo|fixme'),
    word('missing|lacks?|wrong|incorrect|broken|leaks?|unsafe|insecure|vulnerable|bug|crash(es)?|fails?|races?'),
    verb(
      'and|or|also|just|please',
      'add|use|return|replace|remove|rename|move|guard|check|verify|wrap|call|set|make|change|drop|delete|handle|validate|throw|log|document|update|pass|extract|split|cap|clamp|escape|avoid|switch|store|cache|fix|test|keep|leave|reject|limit|sort|filter|catch|retry|await|lock|reset|clear|cancel|ensure',
    ),
    // An alternative at the start of a clause offers a change, even without a verb: "or a neutral message".
    '^(?:or|ou|alternatively|alternativement)(?![\\p{L}\\d])',
    word('mais|sauf|si|seulement|uniquement|plutôt|sinon|toutefois|cependant|doit|doivent|devrait|faut|faudrait|mieux|manque'),
    verb('et|ou|puis', 'ajouter|utiliser|retourner|renvoyer|remplacer|supprimer|retirer|renommer|déplacer|vérifier|appeler|gérer|valider|tester|corriger|échapper|garder|laisser'),
  ].join('|'),
  'iu',
);

const LABEL = /^(fix|suggested fix|correction|solution)$/i;

/**
 * The clauses of a text: its parts between the marks `.` `;` `:` `,` `!` `?` and a dash, each mark
 * followed by a space or at the end. A code span becomes `X`, so that a name like `a.b` or `add()`
 * splits nothing and names no change. A label like "Fix:" is no clause.
 */
function clausesOf(text: string): string[] {
  return text
    .replace(/`[^`]*`/g, 'X')
    .split(/[.;:,!?]+(?=\s|$)|\s[—–-]\s/)
    .map((clause) => clause.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '').replace(/\s+/g, ' '))
    .filter((clause) => clause && !LABEL.test(clause));
}

/**
 * Whether a text says that no change is needed, and gives at most its reasons: at least one clause
 * says no change (NO_CHANGE_CLAUSE), and no other clause names a change (NAMES_A_CHANGE). "No change
 * is needed: the guard of the caller covers it" says no change; "No change is needed in `parse`, but
 * `save` must reject an empty name" asks for one.
 */
export function noChangeWithReasons(text: string): boolean {
  const clauses = clausesOf(text);
  const noChange = clauses.filter((clause) => NO_CHANGE_CLAUSE.some((pattern) => pattern.test(clause)));
  return noChange.length > 0 && clauses.every((clause) => noChange.includes(clause) || !NAMES_A_CHANGE.test(clause));
}

/**
 * Whether the fix of a `minor` finding says that no change is needed.
 * - The whole fix matches a pattern of NO_CHANGE.
 * - Or, with no suggestion and no patch, the fix says no change and only gives its reasons
 *   (noChangeWithReasons).
 *
 * A `major` or `critical` finding is never dropped: its fix can name a change in words that no
 * pattern knows, and the cost of a lost defect is higher.
 */
export function saysNoChange(finding: Pick<Finding, 'fix' | 'severity'> & Partial<Pick<Finding, 'suggestion' | 'patch'>>): boolean {
  if (finding.severity !== 'minor') return false;
  const fix = (finding.fix ?? '').trim();
  if (NO_CHANGE.some((pattern) => pattern.test(fix))) return true;
  if ((finding.suggestion ?? '').trim() || (finding.patch ?? '').trim()) return false;
  return noChangeWithReasons(fix);
}

/**
 * Whether a `minor` finding only asks the author to confirm: its fix (its title when the fix is
 * empty) is a request to confirm in one clause, and it gives no suggestion and no patch. A finding
 * whose fix names a change keeps its thread, whatever its title asks.
 */
export function asksToConfirm(finding: Pick<Finding, 'title' | 'fix' | 'severity' | 'suggestion' | 'patch'>): boolean {
  if (finding.severity !== 'minor' || (finding.suggestion ?? '').trim() || (finding.patch ?? '').trim()) return false;
  const fix = (finding.fix ?? '').trim();
  const text = fix || (finding.title ?? '').trim();
  // One clause: "Confirm that `pages` rounds up: use Math.ceil" and "Confirm whether the id can be
  // null and add a guard" ask for a change after the colon or the "and".
  const oneClause = !/[,:;]|\b(but|instead|then|otherwise|and|or)\b/i.test(text.replace(/\W+$/, ''));
  return oneClause && ASKS.some((pattern) => pattern.test(text));
}

/** The text of a question that a finding asks: its fix, or its title and its scenario when it has no fix. */
function questionOf(finding: Finding): Question {
  const fix = (finding.fix ?? '').trim();
  const question = fix || `${finding.title.trim()} ${(finding.scenario ?? '').trim()}`.trim();
  return { path: finding.path, question };
}

/**
 * The answer with `moved` findings turned into questions by `toQuestion`. The questions of moved
 * findings come first: each stands for a candidate defect. The questions of the model fill the rest,
 * up to MAX_QUESTIONS. A moved finding with no room left stays a finding, so that no defect is lost.
 * `moved` holds the findings that became questions.
 */
export function moveToQuestions<A extends Answer>(answer: A, candidates: readonly Finding[], toQuestion: (finding: Finding) => Question): { answer: A; moved: Finding[] } {
  if (!candidates.length) return { answer, moved: [] };
  const moved = candidates.slice(0, MAX_QUESTIONS);
  const given = (Array.isArray(answer.questions) ? answer.questions : []).filter((q) => q && typeof q.question === 'string' && q.question.trim());
  const questions = [...moved.map(toQuestion), ...given].slice(0, MAX_QUESTIONS);
  const findings = answer.findings.filter((f) => !moved.includes(f));
  return { answer: { ...answer, findings, questions }, moved };
}

/**
 * The answer without its non-findings: a finding whose fix says no change goes, and a finding that
 * asks to confirm becomes a question (moveToQuestions). A finding of severity `critical` stays: a
 * hole that the model calls "accept the risk" is still a hole. `asked`: the findings that became
 * questions.
 */
export function splitNonFindings<A extends Answer>(answer: A): { answer: A; dropped: Finding[]; asked: Finding[] } {
  const dropped = answer.findings.filter((f) => saysNoChange(f));
  const kept = { ...answer, findings: answer.findings.filter((f) => !dropped.includes(f)) };
  const candidates = kept.findings.filter((f) => f.severity !== 'critical' && asksToConfirm(f));
  const given = (Array.isArray(answer.questions) ? answer.questions : []).filter((q) => q && typeof q.question === 'string' && q.question.trim());
  if (!candidates.length) return { answer: { ...kept, questions: given.slice(0, MAX_QUESTIONS) }, dropped, asked: [] };
  const { answer: out, moved } = moveToQuestions(kept, candidates, questionOf);
  return { answer: out, dropped, asked: moved };
}
