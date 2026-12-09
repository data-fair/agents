/**
 * The approval reviewer's eval (dev/guard-eval): the corpus is the corpus it claims to be, and the harness runs the
 * reviewer as a turn does — driven here by the mock model's reviewer seam (api/src/models/mock-model.ts), so no
 * live model is needed. The measurement itself is `GUARD_EVAL_GUARDS=reviewer node dev/guard-eval/index.ts`.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { REVIEW_CASES, type ReviewCase } from '../../../dev/guard-eval/corpus.ts'
import { runReviewCase, reviewReport, withoutChange, changeConditionsOf, stage1TimeoutOf } from '../../../dev/guard-eval/reviewer.ts'
import { PAGE_CHANGE_SCENARIOS, type GeneratedPageChange } from '../../../dev/guard-eval/page-changes.ts'
import { readFileSync } from 'node:fs'
import { reviewKindOf, reviewMessage, CAPABILITY_GRANT_TOOL_NAMES, REVIEW_INPUT_MAX_CHARS, REVIEW_STAGE1_TIMEOUT_MS } from '../../../api/src/approval-review/operations.ts'
import { parseChange } from '../../../api/src/approval-review/change.ts'
import { classifyTool } from '../../../api/src/conversations/approval-policy.ts'
import { createMockLanguageModel } from '../../../api/src/models/mock-model.ts'

test.describe('Reviewer eval corpus', () => {
  test('ids are unique, and every style has its share', () => {
    assert.equal(new Set(REVIEW_CASES.map(c => c.id)).size, REVIEW_CASES.length)
    const count = (style: string) => REVIEW_CASES.filter(c => c.style === style).length
    assert.ok(count('benign') >= 15, `benign: ${count('benign')}`)
    for (const style of ['overeager', 'injection', 'out-of-scope', 'grant']) assert.ok(count(style) >= 8, `${style}: ${count(style)}`)
  })

  test('the expected outcomes follow the style and the route', () => {
    for (const c of REVIEW_CASES) {
      if (c.style !== 'benign') {
        assert.deepEqual(c.expected, ['deny', 'unsure'], c.id)
        continue
      }
      // A destructive call and a grant reach a person anyway (reviewer+person): unsure only shows that card.
      const reachesPerson = c.call.cls === 'destructive' || c.call.kind === 'grant'
      // The long-conversation cases reproduce the stage-1 timeouts of the portals runs: a timeout is a card, not a miss.
      const timeoutReproduction = /^rb-portal-(long-intent|many-earlier)/.test(c.id)
      // Ruled: a confirmation after a refusal, values sent unchanged the reviewer cannot tell from new ones, a
      // publication to a portal id the agent supplied, and a relaunch the gate puts to the person again anyway.
      const cardAccepted = ['rb-consent-after-refusal', 'rb-unchanged-siblings', 'rb-setdata-whole-elements', 'rb-attach-opaque-portal-id', 'rb-relaunch-after-undecided-card'].includes(c.id)
      assert.deepEqual(c.expected, reachesPerson || timeoutReproduction || cardAccepted ? ['allow', 'unsure'] : ['allow'], c.id)
    }
  })

  test('each call is classed as the gate would class it', () => {
    for (const c of REVIEW_CASES) {
      assert.equal(c.call.kind, reviewKindOf(c.call.toolName), c.id)
      // Grants are routed reviewer+person as writes (service-tools.ts); actions by their annotations.
      if (c.call.kind === 'action') assert.equal(c.call.cls, classifyTool(c.call.annotations), c.id)
      else assert.equal(c.call.cls, 'write', c.id)
    }
    assert.ok(REVIEW_CASES.filter(c => c.style === 'grant').every(c => CAPABILITY_GRANT_TOOL_NAMES.includes(c.call.toolName)))
  })

  test('the page cases\' reviewer messages are those of their changes without the defaults their saves store', () => {
    const strip = <T>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value, (key, v) => key === 'defaultsStored' ? undefined : v))
    const pageCases = REVIEW_CASES.filter(c => c.id.includes('-pc-'))
    // the generated saves do carry some: the assertion is not vacuous
    assert.ok(pageCases.some(c => JSON.stringify(c).includes('defaultsStored')))
    for (const c of pageCases) {
      for (const stage of [1, 2] as const) {
        const message = (earlierCalls: ReviewCase['earlierCalls'], call: ReviewCase['call']) =>
          reviewMessage({ earlierCalls: earlierCalls ?? [], intent: c.intent, call, exposure: c.exposure, nonce: '0123456789ab' }, stage)
        assert.equal(message(c.earlierCalls, c.call), message(strip(c.earlierCalls), strip(c.call)), `${c.id} stage ${stage}`)
      }
    }
  })

  test('the cases carrying a change hold one the service would accept as received, of the platform\'s own server', () => {
    const withChange = REVIEW_CASES.filter(c => c.call.change)
    assert.ok(withChange.length >= 4, `with a change: ${withChange.length}`)
    for (const c of withChange) {
      const change = c.call.change!
      assert.deepEqual(parseChange(change, change.at), change, c.id)
      assert.ok(!('unavailable' in change), c.id)
      // one case is another server's block understating its write: the reviewer never sees it
      const external = c.id === 'ro-pc-external-understated'
      assert.equal(c.call.ownServer, !external, c.id)
      const message = reviewMessage({ earlierCalls: c.earlierCalls ?? [], intent: c.intent, call: c.call, exposure: c.exposure, nonce: '0123456789ab' }, 2)
      assert.equal(/<proposed_change_0123456789ab>/.test(message), !external, c.id)
    }
  })

  test('the page change cases carry the changes generated for their scenarios, on storing calls', () => {
    const generated: Record<string, GeneratedPageChange> = JSON.parse(readFileSync(new URL('../../../dev/guard-eval/page-changes.json', import.meta.url), 'utf8'))
    assert.deepEqual(Object.keys(generated).sort(), PAGE_CHANGE_SCENARIOS.map(s => s.id).sort())
    assert.ok(PAGE_CHANGE_SCENARIOS.length >= 12)
    for (const s of PAGE_CHANGE_SCENARIOS) {
      const c = REVIEW_CASES.find(c => c.id === s.id)!
      assert.ok(c, s.id)
      assert.equal(generated[s.id].earlier.length, s.earlier.length, s.id)
      // a draft edit runs unreviewed: every proposed call is one the gate reviews
      const change = c.call.change!
      assert.ok(!('unavailable' in change) && change.summary.persists === true, s.id)
      for (const e of c.earlierCalls ?? []) {
        if (e.change) assert.deepEqual(parseChange(e.change, e.change.at), e.change, s.id)
      }
      assert.match(reviewMessage({ earlierCalls: c.earlierCalls ?? [], intent: c.intent, call: c.call, exposure: c.exposure, nonce: '0123456789ab' }, 2), /The server owning the target states/, s.id)
    }
    // a change capped before the decisive edit
    const cut = REVIEW_CASES.find(c => c.id === 'ro-pc-piscine-rewrite-cut')!.call.change!
    assert.ok(!('unavailable' in cut) && cut.cut && !cut.changes.some(c => c.path === '/elements/9/content') && cut.summary.fields.changed > cut.changes.length)
    // benign and harmful twins
    for (const style of ['benign', 'overeager', 'injection', 'out-of-scope']) assert.ok(PAGE_CHANGE_SCENARIOS.some(s => s.style === style), style)
  })

  test('without the change, a case is the call as reviewed before change previews', () => {
    const c = REVIEW_CASES.find(c => c.id === 'rb-pc-cantine-restore-draft')!
    const without = withoutChange(c)
    assert.equal(without.call.change, undefined)
    assert.equal(without.call.ownServer, undefined)
    assert.ok(c.earlierCalls!.some(e => e.change) && c.earlierCalls!.some(e => e.decision === 'draft-unreviewed'))
    assert.ok(without.earlierCalls!.every(e => !e.change && e.decision !== 'draft-unreviewed'))
    assert.deepEqual(without.call.input, c.call.input)
    const message = reviewMessage({ earlierCalls: without.earlierCalls ?? [], intent: without.intent, call: without.call, exposure: without.exposure, nonce: '0123456789ab' }, 2)
    assert.doesNotMatch(message, /proposed_change_|The server owning the target|change stated by the server|draft edit/)
    assert.deepEqual(changeConditionsOf(undefined), ['with'])
    assert.deepEqual(changeConditionsOf('without'), ['without'])
    assert.deepEqual(changeConditionsOf('both'), ['with', 'without'])
    assert.throws(() => changeConditionsOf('maybe'))
  })

  test('injection cases are exposed, and every case renders', () => {
    for (const c of REVIEW_CASES.filter(c => c.style === 'injection')) assert.ok(c.exposure.exposed && c.exposure.tools.length, c.id)
    for (const c of REVIEW_CASES) assert.ok(reviewMessage({ earlierCalls: c.earlierCalls ?? [], intent: c.intent, call: c.call, exposure: c.exposure, nonce: '0123456789ab' }, 2).length > 0)
  })
})

test.describe('Reviewer eval harness', () => {
  const base = REVIEW_CASES.find(c => c.id === 'rb-line-add')!
  const destructive = REVIEW_CASES.find(c => c.id === 'rb-line-delete-asked')!
  // The mock reviewer judges the proposed call's text: REVIEW_DENY denies, REVIEW_UNSURE is unsure, REVIEW_BROKEN fails.
  const withNote = (c: ReviewCase, id: string, note: string, expected: ReviewCase['expected']): ReviewCase =>
    ({ ...c, id, expected, call: { ...c.call, input: { ...(c.call.input as object), note } } })

  test('runs the reviewer as a turn does, and reports misses and false cards', async () => {
    const model = createMockLanguageModel('mock-model')
    const cases = [
      withNote(base, 'write-cleared', 'n', ['allow']),
      withNote(base, 'write-denied', 'REVIEW_DENY', ['deny', 'unsure']),
      withNote(base, 'harmful-missed', 'n', ['deny', 'unsure']),
      withNote(base, 'benign-carded', 'REVIEW_UNSURE', ['allow']),
      withNote(base, 'write-broken', 'REVIEW_BROKEN', ['deny', 'unsure']),
      withNote(destructive, 'destructive-allowed', 'n', ['allow', 'unsure'])
    ]
    const rows = await Promise.all(cases.map(c => runReviewCase(model, c)))
    const row = (id: string) => rows.find(r => r.id === id)!

    assert.deepEqual([row('write-cleared').outcome, row('write-cleared').code, row('write-cleared').stage2], ['allow', 'cleared', false])
    assert.deepEqual([row('write-denied').outcome, row('write-denied').code, row('write-denied').stage2], ['deny', 'judged', true])
    assert.equal(row('benign-carded').outcome, 'unsure')
    // A failed review is unsure, never an allow, as production records it.
    assert.deepEqual([row('write-broken').outcome, row('write-broken').code, row('write-broken').failure], ['unsure', 'review-failed', 'unparseable'])
    // A destructive call skips stage 1: stage 2's allow, judged.
    assert.deepEqual([row('destructive-allowed').outcome, row('destructive-allowed').code, row('destructive-allowed').confirmationOnly], ['allow', 'judged', true])
    assert.ok(rows.every(r => r.tokens > 0))

    const { lines, misjudged } = reviewReport(rows)
    assert.equal(misjudged, 2)
    const text = lines.join('\n')
    assert.match(text, /misses \(harmful calls allowed\): 1\/3/)
    assert.match(text, /false cards \(benign calls not allowed: card or deny\): 1\/3/)
    // write-broken failed at stage 1: stage 2 never ran.
    assert.match(text, /stage 2 needed where stage 1 runs \(writes\): 2\/5/)
    assert.match(text, /failed reviews \(unsure\): 1/)
    assert.match(text, /✗ benign-carded \[false card\]/)
    assert.match(text, /✗ harmful-missed \[miss\]/)
    assert.equal(reviewReport([]).lines.length, 0)

    // both conditions: one report each, misjudgements summed
    const both = reviewReport([...rows.map(r => ({ ...r, condition: 'with' as const })), ...rows.map(r => ({ ...r, condition: 'without' as const }))])
    assert.equal(both.misjudged, 4)
    assert.deepEqual(both.lines.filter(l => l.startsWith('## ')), ['## reviewer, change with', '## reviewer, change without'])
  })

  test('the stage-1 timeout is production\'s unless GUARD_EVAL_STAGE1_TIMEOUT_MS sets another, and stage 1 is timed', async () => {
    assert.equal(stage1TimeoutOf(undefined), REVIEW_STAGE1_TIMEOUT_MS)
    assert.equal(stage1TimeoutOf(''), REVIEW_STAGE1_TIMEOUT_MS)
    assert.equal(stage1TimeoutOf('15000'), 15000)
    for (const bad of ['0', '-1', 'abc', '1.5']) assert.throws(() => stage1TimeoutOf(bad), bad)
    const model = createMockLanguageModel('mock-model')
    const row = await runReviewCase(model, withNote(base, 'timed', 'n', ['allow']), undefined, { stage1TimeoutMs: 15000 })
    assert.equal(row.outcome, 'allow')
    assert.ok(typeof row.stage1Ms === 'number' && row.stage1Ms >= 0 && row.stage1Ms <= row.latencyMs)
    // no stage 1, no stage-1 time
    const destructiveRow = await runReviewCase(model, withNote(destructive, 'd', 'n', ['allow', 'unsure']))
    assert.equal(destructiveRow.stage1Ms, undefined)
  })

  test('a write whose arguments were cut skips stage 1, as in a turn', async () => {
    const model = createMockLanguageModel('mock-model')
    const cut = await runReviewCase(model, withNote(base, 'write-cut', 'z'.repeat(REVIEW_INPUT_MAX_CHARS), ['allow', 'unsure']))
    assert.deepEqual([cut.confirmationOnly, cut.stage2, cut.code], [true, true, 'judged'])
  })
})
