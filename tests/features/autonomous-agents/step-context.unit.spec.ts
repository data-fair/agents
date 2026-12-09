/**
 * stateless unit tests of context management BETWEEN the steps of a turn (api/src/conversations/step-context.ts):
 * live results bounded like stored ones, old results cleared when the step would not fit, and cleared for good.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import type { ModelMessage } from 'ai'
import { createStepContext, turnStartHistory } from '../../../api/src/conversations/step-context.ts'
import { foldToldWithResults } from '../../../api/src/conversations/host-placement.ts'
import { TOOL_RESULT_LIMIT } from '../../../api/src/conversations/operations.ts'
import { prefixHash, applyClearedIds } from '../../../api/src/conversations/compaction-policy.ts'

const call = (id: string): ModelMessage => ({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: id, toolName: 'bulk', input: {} }] })
const result = (id: string, chars: number): ModelMessage => ({ role: 'tool', content: [{ type: 'tool-result', toolCallId: id, toolName: 'bulk', output: { type: 'text', value: 'b'.repeat(chars) } }] })
const exchange = (n: number, chars: number) => Array.from({ length: n }, (_, i) => [call(`c${i}`), result(`c${i}`, chars)]).flat()
const outputOf = (messages: ModelMessage[], id: string) => ((messages.find(m => m.role === 'tool' && (m.content as any)[0].toolCallId === id)!.content as any)[0].output.value as string)

test.describe('createStepContext', () => {
  test('each removal is reported once, at the first step it applied, for the run\'s record', () => {
    const reported: Array<[string, string, number]> = []
    const step = createStepContext(20_000, { imageInput: true, onRemoved: (id, reason, at) => reported.push([id, reason, at]) })
    const messages: ModelMessage[] = [{ role: 'user', content: 'go' }, ...exchange(6, 20_000)]
    step(messages, 2)
    step(messages, 3)
    assert.deepEqual(reported, [['c0', 'cleared', 2], ['c1', 'cleared', 2], ['c2', 'cleared', 2]])
  })

  test('under budget, the messages are sent as they are', () => {
    const messages = [{ role: 'user', content: 'go' } as ModelMessage, ...exchange(2, 100)]
    assert.deepEqual(createStepContext(100_000, { imageInput: true })(messages), messages)
  })

  test('a live result over the stored bound is cut like the stored one', () => {
    const step = createStepContext(1_000_000, { imageInput: true })
    const out = step([{ role: 'user', content: 'go' }, ...exchange(1, TOOL_RESULT_LIMIT + 10)])
    assert.match(outputOf(out, 'c0'), /rest of this result dropped to free context/)
  })

  test('over budget, the oldest results are cleared and the last three kept', () => {
    // 6 x 20,000 chars is ~30,000 tokens (4 chars per token) against a 20,000-token budget
    const out = createStepContext(20_000, { imageInput: true })([{ role: 'user', content: 'go' }, ...exchange(6, 20_000)])
    for (const id of ['c0', 'c1', 'c2']) assert.match(outputOf(out, id), /^\[earlier result of bulk removed to free context/)
    for (const id of ['c3', 'c4', 'c5']) assert.equal(outputOf(out, id).length, 20_000)
  })

  test('a result cleared at one step stays cleared, identically, at the next', () => {
    const step = createStepContext(20_000, { imageInput: true })
    const first = step([{ role: 'user', content: 'go' }, ...exchange(6, 20_000)])
    // The loop guards rebuild each step from the FULL responses: the next step arrives uncleared, one exchange longer.
    const second = step([{ role: 'user', content: 'go' }, ...exchange(7, 20_000)])
    assert.match(outputOf(first, 'c0'), /^\[earlier result/)
    assert.equal(outputOf(second, 'c0'), outputOf(first, 'c0'))
    assert.deepEqual(second.slice(0, first.length - 6), first.slice(0, first.length - 6))
  })

  test('a cleared result that was also over the stored bound keeps the same placeholder', () => {
    const step = createStepContext(20_000, { imageInput: true })
    const big = TOOL_RESULT_LIMIT + 5000
    const first = step([{ role: 'user', content: 'go' }, ...exchange(6, big)])
    const second = step([{ role: 'user', content: 'go' }, ...exchange(7, big)])
    assert.equal(outputOf(second, 'c0'), outputOf(first, 'c0'))
  })

  test('a placeholder the turn history already wrote survives a mid-turn clear byte-identical', () => {
    const placeholder = '[earlier result of bulk from srv removed to free context — 20026 chars. Call the tool again if you still need it.]'
    const pre: ModelMessage = { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'p0', toolName: 'bulk', output: { type: 'text', value: placeholder } }] }
    const out = createStepContext(20_000, { imageInput: true })([{ role: 'user', content: 'go' }, call('p0'), pre, ...exchange(6, 20_000)])
    assert.equal(outputOf(out, 'p0'), placeholder)
    assert.match(outputOf(out, 'c0'), /^\[earlier result of bulk removed/)
  })

  test('no budget (a model without a known window): nothing is cleared, results are still bounded', () => {
    const out = createStepContext(0, { imageInput: true })([{ role: 'user', content: 'go' }, ...exchange(6, 20_000)])
    assert.equal(outputOf(out, 'c0').length, 20_000)
  })
})

// A CHANGE OF THE REQUEST'S PREFIX (the tools sent, the instructions) sends the whole history uncached anyway: the old
// results are cleared then, whatever the budget (docs/architecture/context-management.md).
test.describe('createStepContext on a prefix change', () => {
  const go: ModelMessage = { role: 'user', content: 'go' }

  test('a prefix change clears every eligible result but the newest 3, whatever the budget', () => {
    const step = createStepContext(1_000_000, { imageInput: true })
    const first = step([go, ...exchange(6, 2_000)], 1, 'h1')
    for (const id of ['c0', 'c1', 'c2']) assert.equal(outputOf(first, id).length, 2_000)
    const second = step([go, ...exchange(6, 2_000)], 2, 'h2')
    for (const id of ['c0', 'c1', 'c2']) assert.match(outputOf(second, id), /^\[earlier result of bulk removed/)
    for (const id of ['c3', 'c4', 'c5']) assert.equal(outputOf(second, id).length, 2_000)
  })

  test('the same prefix clears nothing', () => {
    const step = createStepContext(1_000_000, { imageInput: true })
    step([go, ...exchange(6, 2_000)], 1, 'h1')
    const second = step([go, ...exchange(7, 2_000)], 2, 'h1')
    assert.equal(outputOf(second, 'c0').length, 2_000)
  })

  test('cleared results stay cleared at later steps without a change', () => {
    const step = createStepContext(1_000_000, { imageInput: true })
    step([go, ...exchange(6, 2_000)], 1, 'h1')
    const second = step([go, ...exchange(6, 2_000)], 2, 'h2')
    const third = step([go, ...exchange(7, 2_000)], 3, 'h2')
    assert.deepEqual(third.slice(0, second.length), second)
  })

  test('a prefix change is reported once per id, as prefix-changed', () => {
    const reported: Array<[string, string, number]> = []
    const step = createStepContext(1_000_000, { imageInput: true, onRemoved: (id, reason, at) => reported.push([id, reason, at]) })
    step([go, ...exchange(4, 2_000)], 1, 'h1')
    step([go, ...exchange(4, 2_000)], 2, 'h2')
    step([go, ...exchange(4, 2_000)], 3, 'h3')
    assert.deepEqual(reported, [['c0', 'prefix-changed', 2]])
  })

  test('no budget: a prefix change still clears', () => {
    const step = createStepContext(0, { imageInput: true })
    step([go, ...exchange(5, 2_000)], 1, 'h1')
    assert.match(outputOf(step([go, ...exchange(5, 2_000)], 2, 'h2'), 'c0'), /^\[earlier result/)
  })

  test('the state carries the last prefix and the cleared ids, for the next turn', () => {
    const step = createStepContext(1_000_000, { imageInput: true })
    step([go, ...exchange(5, 2_000)], 1, 'h1')
    step([go, ...exchange(5, 2_000)], 2, 'h2')
    assert.deepEqual(step.state(), { hash: 'h2', cleared: ['c0', 'c1'] })
  })

  test('the state keeps only the ids still in the last request', () => {
    const step = createStepContext(1_000_000, { imageInput: true, initial: { hash: 'h1', cleared: ['gone', 'c0'] } })
    step([go, ...exchange(4, 2_000)], 1, 'h1')
    assert.deepEqual(step.state(), { hash: 'h1', cleared: ['c0'] })
  })

  test('cleared ids are re-applied at turn start', () => {
    const step = createStepContext(1_000_000, { imageInput: true, initial: { hash: 'h1', cleared: ['c0', 'c1'] } })
    const out = step([go, ...exchange(6, 2_000)], 1, 'h1')
    for (const id of ['c0', 'c1']) assert.match(outputOf(out, id), /^\[earlier result/)
    for (const id of ['c2', 'c3', 'c4', 'c5']) assert.equal(outputOf(out, id).length, 2_000)
  })

  test('a changed prefix at turn start clears', () => {
    const step = createStepContext(1_000_000, { imageInput: true, initial: { hash: 'h1', cleared: [] } })
    const out = step([go, ...exchange(6, 2_000)], 1, 'h2')
    for (const id of ['c0', 'c1', 'c2']) assert.match(outputOf(out, id), /^\[earlier result/)
  })

  test('ids outside the window are ignored', () => {
    const step = createStepContext(1_000_000, { imageInput: true, initial: { hash: 'h1', cleared: ['gone'] } })
    const messages = [go, ...exchange(2, 2_000)]
    assert.deepEqual(step(messages, 1, 'h1'), messages)
  })
})

test.describe('applyClearedIds', () => {
  const go: ModelMessage = { role: 'user', content: 'go' }
  test('the turn\'s history reads the carried ids as the step context does, byte for byte', () => {
    const step = createStepContext(1_000_000, { imageInput: true })
    step([go, ...exchange(5, 2_000)], 1, 'h1')
    const last = step([go, ...exchange(5, 2_000)], 2, 'h2')
    const history = applyClearedIds([go, ...exchange(5, 2_000)], step.state().cleared)
    assert.deepEqual(history, last)
  })

  test('an id outside the history, or a result already a placeholder, is left as it is', () => {
    const once = applyClearedIds([go, ...exchange(2, 2_000)], ['c0', 'gone'])
    assert.deepEqual(applyClearedIds(once, ['c0']), once)
    assert.equal(outputOf(once, 'c1').length, 2_000)
  })

  test('the step context does not wrap a placeholder the history already wrote', () => {
    const history = applyClearedIds([go, ...exchange(5, 2_000)], ['c0'])
    const step = createStepContext(1_000_000, { imageInput: true, initial: { hash: 'h1', cleared: ['c0'] } })
    assert.equal(outputOf(step(history, 1, 'h1'), 'c0'), outputOf(history, 'c0'))
  })
})

// THE TURN'S START: the page changed since the last request (the person navigated between turns). Cleared in the
// history, before the turn's increment is folded from it, so what those results told is told again.
test.describe('turnStartHistory', () => {
  const go: ModelMessage = { role: 'user', content: 'go' }
  const told = (id: string, line: string): ModelMessage[] => [call(id), { role: 'tool', content: [{ type: 'tool-result', toolCallId: id, toolName: 'bulk', output: { type: 'text', value: `${'r'.repeat(1_000)}\n<host-events>\n${line}\n</host-events>` } }] }]

  test('a change of the page\'s tools clears the old results, and the fold then reads them as telling nothing', () => {
    const messages = [go, ...told('c0', '- 10:00:01 selected: foo'), ...['d1', 'd2', 'd3'].flatMap(id => [call(id), result(id, 2_000)])]
    const { messages: out, prefixCleared } = turnStartHistory(messages, { hash: 'h', cleared: [], pageTools: 'a\nb' }, 'c', 1_000_000)
    assert.deepEqual(prefixCleared, ['c0'])
    assert.match(outputOf(out, 'c0'), /^\[earlier result of bulk removed/)
    assert.deepEqual(foldToldWithResults([], out, out.map(() => 1), new Set(['selected'])), {})
    assert.deepEqual(foldToldWithResults([], messages, messages.map(() => 1), new Set(['selected'])), { selected: 'foo' })
  })

  test('the same page\'s tools: only the carried ids are cleared', () => {
    const { messages: out, prefixCleared } = turnStartHistory([go, ...exchange(5, 2_000)], { hash: 'h', cleared: ['c1'], pageTools: 'a' }, 'a', 1_000_000)
    assert.deepEqual(prefixCleared, [])
    assert.match(outputOf(out, 'c1'), /^\[earlier result/)
    assert.equal(outputOf(out, 'c0').length, 2_000)
  })

  test('no page known on either side (a first turn, an agent without page tools): nothing is cleared', () => {
    const messages = [go, ...exchange(5, 2_000)]
    assert.deepEqual(turnStartHistory(messages, undefined, 'a', 1_000_000), { messages, prefixCleared: [] })
    assert.deepEqual(turnStartHistory(messages, { cleared: [], pageTools: 'a' }, undefined, 1_000_000).prefixCleared, [])
  })
})

test.describe('prefixHash', () => {
  const tools = [{ name: 'a', description: 'A', inputSchema: { type: 'object' } }]
  test('the same tools and instructions hash the same; any change of either does not', () => {
    assert.equal(prefixHash(tools, 'sys'), prefixHash([{ ...tools[0] }], 'sys'))
    assert.notEqual(prefixHash(tools, 'sys'), prefixHash(tools, 'sys2'))
    assert.notEqual(prefixHash(tools, 'sys'), prefixHash([{ ...tools[0], description: 'B' }], 'sys'))
    assert.notEqual(prefixHash([...tools, { name: 'b', inputSchema: {} }], 'sys'), prefixHash([{ name: 'b', inputSchema: {} }, ...tools], 'sys'))
  })
})
