/**
 * The agent page's views, read from its query: who sees which; the host's crumbs of each; a run's follow-up words.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { resolveView } from '../../../ui/src/utils/agent-page-view.ts'
import { agentPageCrumbs } from '../../../ui/src/utils/agent-page-crumbs.ts'
import { isOpenFollowUp, runOutcomeKey } from '../../../ui/src/utils/follow-ups.ts'

const instructor = { isAdmin: false, canConfigure: false, memory: true }
const gatedAdmin = { isAdmin: true, canConfigure: false, memory: true }
const admin = { isAdmin: true, canConfigure: true, memory: true }

test.describe('agent page view', () => {
  test('the chat by default, and for an unknown view', () => {
    assert.equal(resolveView({}, admin), 'chat')
    assert.equal(resolveView({ view: 'nope' }, admin), 'chat')
    assert.equal(resolveView({ view: ['runs'] }, admin), 'chat')
  })

  test('an open conversation is a chat view, one without its id the chat', () => {
    assert.equal(resolveView({ view: 'conversation', conversation: 'c1' }, instructor), 'conversation')
    assert.equal(resolveView({ view: 'conversation' }, instructor), 'chat')
  })

  test('an instructor has the chat, their conversations and the profile; the rest is an admin\'s', () => {
    assert.equal(resolveView({ view: 'conversations' }, instructor), 'conversations')
    assert.equal(resolveView({ view: 'profile' }, instructor), 'profile')
    // what it remembers is what it may repeat: everyone who instructs it reads it
    assert.equal(resolveView({ view: 'memory' }, instructor), 'memory')
    assert.equal(resolveView({ view: 'memory' }, admin), 'memory')
    // no memory view for an agent whose memory is off (the configuration's Memory tab still has its store)
    assert.equal(resolveView({ view: 'memory' }, { ...instructor, memory: false }), 'chat')
    assert.equal(resolveView({ view: 'memory' }, { ...admin, memory: false }), 'chat')
    for (const view of ['tasks', 'runs', 'history']) {
      assert.equal(resolveView({ view }, instructor), 'chat')
      assert.equal(resolveView({ view }, admin), view)
      assert.equal(resolveView({ view }, gatedAdmin), view)
    }
    assert.equal(resolveView({ view: 'run', run: 'r1' }, admin), 'run')
    assert.equal(resolveView({ view: 'run' }, admin), 'runs')
    assert.equal(resolveView({ view: 'run', run: 'r1' }, instructor), 'chat')
  })

  test('the task form is for whoever can write a task, anyone else reads the list', () => {
    assert.equal(resolveView({ view: 'task' }, admin), 'task')
    assert.equal(resolveView({ view: 'task', task: 't1' }, admin), 'task')
    assert.equal(resolveView({ view: 'task', task: 't1' }, gatedAdmin), 'tasks')
    assert.equal(resolveView({ view: 'task' }, instructor), 'chat')
  })

  test('the organization\'s conversations, and one of them, are an admin\'s', () => {
    assert.equal(resolveView({ view: 'history', conversation: 'c1' }, admin), 'history-conversation')
    assert.equal(resolveView({ view: 'history', conversation: 'c1' }, instructor), 'chat')
  })

  test('the profile and the configuration are one place, by who can configure', () => {
    assert.equal(resolveView({ view: 'profile' }, admin), 'configure')
    assert.equal(resolveView({ view: 'configure' }, admin), 'configure')
    assert.equal(resolveView({ view: 'configure' }, gatedAdmin), 'profile')
    assert.equal(resolveView({ view: 'profile' }, gatedAdmin), 'profile')
    assert.equal(resolveView({ view: 'configure' }, instructor), 'chat')
  })
})

test.describe('agent page crumbs', () => {
  const labels = { agents: 'Agents', conversations: 'Conversations', history: 'History', tasks: 'Tasks', runs: 'Runs', profile: 'Profile', memory: 'Memory', configure: 'Configuration' }
  const crumbs = (view: any, isAdmin = true, item?: string) => agentPageCrumbs({ view, agentId: 'a1', agentTitle: 'Veille', isAdmin, labels, item })
  const agents = { text: 'Agents', to: '/agents-activity' }
  const agent = { text: 'Veille', to: '/agents-activity/agents/a1' }

  test('a new conversation names the agent last', () => {
    assert.deepEqual(crumbs('chat'), [agents, { text: 'Veille' }])
    assert.deepEqual(crumbs('chat', false), [{ text: 'Agents' }, { text: 'Veille' }])
  })

  test('a view names itself under the agent, which opens a new conversation', () => {
    assert.deepEqual(crumbs('tasks'), [agents, agent, { text: 'Tasks' }])
    assert.deepEqual(crumbs('configure'), [agents, agent, { text: 'Configuration' }])
    assert.deepEqual(crumbs('profile', false), [{ text: 'Agents' }, agent, { text: 'Profile' }])
    assert.deepEqual(crumbs('memory', false), [{ text: 'Agents' }, agent, { text: 'Memory' }])
  })

  test('an item names its list, which is a host route with its query', () => {
    assert.deepEqual(crumbs('conversation', false, 'Morning'), [{ text: 'Agents' }, agent, { text: 'Conversations', to: '/agents-activity/agents/a1?view=conversations' }, { text: 'Morning' }])
    assert.deepEqual(crumbs('history-conversation', true, 'A thread'), [agents, agent, { text: 'History', to: '/agents-activity/agents/a1?view=history' }, { text: 'A thread' }])
    assert.deepEqual(crumbs('run', true, 'Check, Dec 3'), [agents, agent, { text: 'Runs', to: '/agents-activity/agents/a1?view=runs' }, { text: 'Check, Dec 3' }])
    assert.deepEqual(crumbs('task', true, 'Digest'), [agents, agent, { text: 'Tasks', to: '/agents-activity/agents/a1?view=tasks' }, { text: 'Digest' }])
    // until the item is read, its list is the last level
    assert.deepEqual(crumbs('run'), [agents, agent, { text: 'Runs' }])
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

  test('its outcome reads "to follow up", then "handled"', () => {
    const run = { kind: 'task', status: 'done', outcome: { status: 'needs-attention' } }
    assert.equal(runOutcomeKey(run), 'to-follow-up')
    assert.equal(runOutcomeKey({ ...run, handled: { at: '2026-01-01', how: 'continued' } }), 'handled')
    assert.equal(runOutcomeKey({ ...run, outcome: { status: 'nothing-to-do' } }), 'nothing-to-do')
    assert.equal(runOutcomeKey({ kind: 'task', status: 'error' }), undefined)
  })
})
