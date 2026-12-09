import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { nextIncrement, renderIncrement, HOST_CHANGES_HEADER, type HostIncrement } from '../../../api/src/agent-session/host-increments.ts'
import { HOST_STATE_INTRO } from '../../../api/src/agent-session/host-events.ts'
import { foldToldWithResults } from '../../../api/src/conversations/host-placement.ts'

const snap = (state: Record<string, string>) => ({ state: Object.entries(state).map(([key, detail]) => ({ name: key, key, detail, at: 1000 })), recent: [] })
const event = (name: string, at = 1000) => ({ name, at })
const inc = (state: HostIncrement['state'], intro = false): HostIncrement => ({ intro, state, events: [], trailing: [] })
const foldTold = (increments: HostIncrement[]) => foldToldWithResults(increments.map((increment, i) => ({ seq: i + 1, increment })), [], [], new Set())

test.describe('host context increments', () => {
  test('the first increment tells the whole state, with the intro', () => {
    const first = nextIncrement({}, snap({ language: 'fr', location: '/datasets' }), [], [])!
    assert.equal(first.intro, true)
    assert.deepEqual(first.state, { language: 'fr', location: '/datasets' })
    const text = renderIncrement(first)
    assert.ok(text.includes(HOST_STATE_INTRO))
    assert.match(text, /^<hidden-context>\n<host-state>\n/)
    assert.match(text, /- language: fr\n- location: \/datasets\n<\/host-state>\n<\/hidden-context>$/)
  })

  test('nothing changed, nothing told', () => {
    assert.equal(nextIncrement({ language: 'fr' }, snap({ language: 'fr' }), [], []), null)
    assert.equal(nextIncrement({}, undefined, [], []), null)
  })

  test('only the changed keys, and a removed key as no longer reported', () => {
    const next = nextIncrement({ language: 'fr', wizard: '{"step":"action"}' }, snap({ language: 'fr', location: '/dataset/x' }), [], [])!
    assert.equal(next.intro, false)
    assert.deepEqual(next.state, { location: '/dataset/x', wizard: null })
    const text = renderIncrement(next)
    assert.ok(text.includes(HOST_CHANGES_HEADER))
    assert.ok(!text.includes(HOST_STATE_INTRO))
    assert.match(text, /- location: \/dataset\/x\n- wizard: \(no longer reported\)/)
    assert.doesNotMatch(text, /- language:/)
  })

  test('a key back to the value told earlier is told again', () => {
    const told = foldTold([inc({ metadata: '{"unsaved":false}' }, true), inc({ metadata: '{"unsaved":true}' })])
    assert.deepEqual(nextIncrement(told, snap({ metadata: '{"unsaved":false}' }), [], [])!.state, { metadata: '{"unsaved":false}' })
  })

  test('the fold applies increments in order, a removal deleting the key', () => {
    assert.deepEqual(foldTold([inc({ a: '1', b: '2' }, true), inc({ a: '3', b: null })]), { a: '3' })
  })

  test('events and a reminder alone make an increment with no state block', () => {
    const next = nextIncrement({ language: 'fr' }, snap({ language: 'fr' }), [event('clicked save')], ['You were waiting for the person'])!
    assert.deepEqual(next.state, {})
    const text = renderIncrement(next)
    assert.doesNotMatch(text, /<host-state>/)
    assert.match(text, /clicked save[\s\S]*You were waiting for the person/)
  })

  test('a keyed event is left to the state, as before', () => {
    const next = nextIncrement({}, snap({ a: '1' }), [{ name: 'navigated', key: 'location', detail: '/x', at: 1 }], [])!
    assert.deepEqual(next.events, [])
  })

  test('the same increment renders the same text', () => {
    const next = nextIncrement({}, snap({ a: '1' }), [event('x', 1000)], [])!
    assert.equal(renderIncrement(structuredClone(next)), renderIncrement(next))
  })
})
