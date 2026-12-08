import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import type { ModelMessage } from 'ai'
import { keptIncrements, placeIncrements, hostIncrementsOf } from '../../../api/src/conversations/host-placement.ts'
import { HOST_CONTEXT_PART, type HostIncrement } from '../../../api/src/agent-session/host-increments.ts'
import { KEEP_TOOL_RESULTS } from '../../../api/src/conversations/compaction-policy.ts'

const user = (text: string): ModelMessage => ({ role: 'user', content: text })
const assistant = (text: string): ModelMessage => ({ role: 'assistant', content: [{ type: 'text', text }] })
const call = (toolName: string): ModelMessage => ({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName, input: {} }] })
const result = (text: string): ModelMessage => ({ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'wait_for_user_action', output: { type: 'text', value: text } }] })
const increment: HostIncrement = { intro: true, state: { a: '1' }, events: [], trailing: [] }
const entry = (seq: number) => ({ seq, increment })

test.describe('placing the host increments', () => {
  test('an increment goes at the head of the person\'s message before its turn', () => {
    const input = [user('hi'), assistant('hello')]
    const out = placeIncrements(input, [1, 2], [{ seq: 2, text: 'A' }])
    assert.deepEqual(out[0].content, [{ type: 'text', text: 'A' }, { type: 'text', text: 'hi' }])
    assert.equal(out.length, 2)
    assert.equal(input[0].content, 'hi', 'the input is not mutated')
  })

  test('the current turn\'s increment goes at the head of the last message, the person\'s', () => {
    const out = placeIncrements([user('hi'), assistant('hello'), user('again')], [1, 2, 3], [{ seq: 4, text: 'B' }])
    assert.deepEqual(out[2].content, [{ type: 'text', text: 'B' }, { type: 'text', text: 'again' }])
  })

  test('a wake turn\'s increment is a user message of its own, after the wait\'s result', () => {
    const out = placeIncrements([user('hi'), call('wait_for_user_action'), result('clicked')], [1, 2, 2], [{ seq: 3, text: 'B' }])
    assert.equal(out.length, 4)
    assert.deepEqual(out[3], { role: 'user', content: [{ type: 'text', text: 'B' }] })
  })

  test('a turn that left no message still places its increment where its turn was', () => {
    const out = placeIncrements([user('hi'), assistant('a'), user('next'), assistant('b')], [1, 2, 5, 6], [{ seq: 3, text: 'C' }])
    assert.deepEqual(out[2], { role: 'user', content: [{ type: 'text', text: 'C' }] })
    assert.equal(out[3].content, 'next')
  })

  test('two increments landing in one place keep their order, the older first', () => {
    // A turn that left no message (stopped before any output), then the next turn's: both go before the
    // same point, and the latest line per key must be read last.
    const textsOf = (messages: ModelMessage[]) => messages.flatMap(m => Array.isArray(m.content) ? (m.content as any[]).filter(c => c.type === 'text').map(c => c.text) : [m.content])
    const atEnd = placeIncrements([user('hi'), assistant('a')], [1, 2], [{ seq: 3, text: 'old' }, { seq: 4, text: 'new' }])
    assert.deepEqual(textsOf(atEnd).slice(-2), ['old', 'new'])
    const own = placeIncrements([user('hi'), call('wait_for_user_action'), result('clicked')], [1, 2, 2], [{ seq: 3, text: 'old' }, { seq: 4, text: 'new' }])
    assert.deepEqual(textsOf(own).slice(-2), ['old', 'new'])
    const before = placeIncrements([user('hi'), assistant('a')], [1, 3], [{ seq: 2, text: 'old' }, { seq: 3, text: 'new' }])
    assert.deepEqual(before[0].content, [{ type: 'text', text: 'old' }, { type: 'text', text: 'new' }, { type: 'text', text: 'hi' }])
  })

  test('placing twice from the same data gives the same messages', () => {
    const input = [user('hi'), call('wait_for_user_action'), result('clicked'), assistant('done'), user('again')]
    const seqs = [1, 2, 2, 3, 4]
    const placed = [{ seq: 2, text: 'A' }, { seq: 3, text: 'B' }, { seq: 5, text: 'C' }]
    assert.deepEqual(placeIncrements(input, seqs, placed), placeIncrements(structuredClone(input), seqs, placed))
  })

  test('after a recap, only the increments after it are kept', () => {
    assert.deepEqual(keptIncrements([entry(3), entry(7)], { recap: { generation: 1, coversUpToSeq: 4 }, cleared: [] }).map(x => x.seq), [7])
  })

  test(`after a tier 1 clear, only the ${KEEP_TOOL_RESULTS} latest are kept`, () => {
    assert.deepEqual(keptIncrements([entry(1), entry(3), entry(5), entry(7)], { cleared: ['call-1'] }).map(x => x.seq), [3, 5, 7])
    assert.deepEqual(keptIncrements([entry(1), entry(3), entry(5), entry(7)], { cleared: [] }).map(x => x.seq), [1, 3, 5, 7])
  })

  test('the increments of stored turns are read from the head of assistant records', () => {
    const stored = [
      { seq: 1, role: 'user', parts: [{ type: 'text', text: 'hi' }] },
      { seq: 2, role: 'assistant', parts: [{ type: HOST_CONTEXT_PART, data: increment }, { type: 'text', text: 'hello' }] },
      { seq: 3, role: 'assistant', parts: [{ type: 'text', text: 'no increment' }] }
    ]
    assert.deepEqual(hostIncrementsOf(stored), [entry(2)])
  })
})
