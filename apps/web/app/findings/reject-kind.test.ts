// KNT-219. The kind of a reject from the first words of its reason. The reasons are invented.
import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { isRejectKind, REJECT_KINDS, rejectKindOf } from './reject-kind.ts'
import { REACTION_REASON } from './reactions.ts'
import { REJECT_KIND_NAMES } from '@kento-review/engine/render'

describe('the kind of a reject', () => {
  let cases: [string, string][] = [
    ['wrong: the schema validates the value (schema.ts:12)', 'wrong'],
    ['Refuted: no caller passes a null id', 'wrong'],
    ['No defect: the guard of `load` covers it', 'wrong'],
    ['Not a defect, the list is sorted before', 'wrong'],
    ['False positive: the value is checked at the boundary', 'wrong'],
    ['The case cannot happen: the route needs a session', 'wrong'],
    ['Faux positif : la valeur est déjà validée', 'wrong'],
    ['False: the guard runs before the read', 'wrong'],
    ['Intended: the error stays visible on purpose', 'intended'],
    ['By design, the cache is per process', 'intended'],
    ['Deliberate: the order matches the spec', 'intended'],
    ['Comportement voulu : la bannière reste', 'intended'],
    ['accepted risk: the cache is per process, on purpose (doc in cache.ts)', 'accepted'],
    ['Accepted trade-off, documented on `limit`', 'accepted'],
    ['Documented limit: a browser without the API gets no preview', 'accepted'],
    ['Out of scope: this code comes from main through the merge', 'out-of-scope'],
    ['out-of-scope: a follow-up ticket covers it', 'out-of-scope'],
    ['Not code of this PR: the line is unchanged', 'out-of-scope'],
    ['As the finding says, no change is needed', 'no-change'],
    ['no-change: the finding asks for nothing', 'no-change'],
    ['same finding as the thread above, already refuted', 'duplicate'],
    ['Duplicate of #3cf454', 'duplicate'],
    ['  **Intended**: kept as is', 'intended'],
  ]
  for (let [reason, kind] of cases) {
    it(`reads ${kind} in "${reason}"`, () => assert.equal(rejectKindOf(reason), kind))
  }

  it('reads the explicit kind before any lead', () => {
    for (let kind of REJECT_KINDS.filter((k) => k !== 'unknown')) {
      assert.equal(rejectKindOf(`${kind}: duplicate of the thread above, out of scope, false positive`), kind)
    }
  })

  it('gives unknown to a reason with no verdict at its start, and to no reason', () => {
    assert.equal(rejectKindOf('No caller of useUser runs outside the provider'), 'unknown')
    assert.equal(rejectKindOf('The global lock is the design'), 'unknown')
    assert.equal(rejectKindOf('wrongly named, but it works'), 'unknown')
    assert.equal(rejectKindOf('False alarm is not it, the risk is real'), 'unknown')
    assert.equal(rejectKindOf('Wanted to check the cache first, it holds'), 'unknown')
    assert.equal(rejectKindOf(REACTION_REASON), 'unknown')
    assert.equal(rejectKindOf(''), 'unknown')
    assert.equal(rejectKindOf(null), 'unknown')
  })

  it('knows each kind, and only those', () => {
    for (let kind of REJECT_KINDS) assert.ok(isRejectKind(kind))
    assert.equal(isRejectKind('wontfix'), false)
    assert.equal(isRejectKind(null), false)
  })

  it('names in the footer of a thread each kind that a reject can give (KNT-225)', () => {
    assert.deepEqual([...REJECT_KIND_NAMES], REJECT_KINDS.filter((kind) => kind !== 'unknown'))
    for (let kind of REJECT_KIND_NAMES) assert.equal(rejectKindOf(`${kind}: the cause`), kind)
  })
})
