/**
 * The agent page's views, read from its query: who sees which, and the older links it still opens.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { resolveView, legacyQuery } from '../../../ui/src/utils/agent-page-view.ts'
import { isOpenFollowUp } from '../../../ui/src/utils/follow-ups.ts'

test.describe('agent page view', () => {
  test('the chat by default, and for an unknown view', () => {
    assert.equal(resolveView({}, true), 'chat')
    assert.equal(resolveView({ view: 'nope' }, true), 'chat')
    assert.equal(resolveView({ view: ['runs'] }, true), 'chat')
  })

  test('an open conversation is a chat view, one without its id the chat', () => {
    assert.equal(resolveView({ view: 'conversation', conversation: 'c1' }, false), 'conversation')
    assert.equal(resolveView({ view: 'conversation' }, false), 'chat')
  })

  test('an instructor has the chat, their conversations and the profile; the rest is an admin\'s', () => {
    for (const view of ['conversations', 'profile']) {
      assert.equal(resolveView({ view }, false), view)
      assert.equal(resolveView({ view }, true), view)
    }
    for (const view of ['tasks', 'runs', 'configure']) {
      assert.equal(resolveView({ view }, false), 'chat')
      assert.equal(resolveView({ view }, true), view)
    }
    assert.equal(resolveView({ view: 'run', run: 'r1' }, true), 'run')
    assert.equal(resolveView({ view: 'run' }, true), 'runs')
    assert.equal(resolveView({ view: 'run', run: 'r1' }, false), 'chat')
  })

  test('the links of earlier versions', () => {
    // notification urls: api/src/autonomous-agents/page-url.ts
    assert.deepEqual(legacyQuery({ tab: 'tasks' }), { view: 'tasks' })
    assert.deepEqual(legacyQuery({ tab: 'runs' }), { view: 'runs' })
    assert.deepEqual(legacyQuery({ tab: 'history' }), { view: 'runs' })
    assert.deepEqual(legacyQuery({ tab: 'conversations' }), { view: 'conversations' })
    assert.deepEqual(legacyQuery({ tab: 'history', run: 'r1' }), { view: 'run', run: 'r1' })
    assert.deepEqual(legacyQuery({ tab: 'whatever' }), {})
    // nothing to redirect
    assert.equal(legacyQuery({}), undefined)
    assert.equal(legacyQuery({ view: 'run', run: 'r1' }), undefined)
  })
})

test.describe('open follow-up', () => {
  test('a task run that needs attention, until handled', () => {
    const run = { kind: 'task', status: 'done', outcome: { status: 'needs-attention' } }
    assert.equal(isOpenFollowUp(run), true)
    assert.equal(isOpenFollowUp({ ...run, handled: { at: '2026-01-01', how: 'dismissed' } }), false)
    assert.equal(isOpenFollowUp({ ...run, outcome: { status: 'ok' } }), false)
    assert.equal(isOpenFollowUp({ ...run, kind: 'conversation' }), false)
    assert.equal(isOpenFollowUp(undefined), false)
  })
})
