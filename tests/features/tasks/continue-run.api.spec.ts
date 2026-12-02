/**
 * stateful API tests: a task run continued as a conversation. The person who continues gets their own thread,
 * seeded with the run's two messages, which the next turn's model is then sent.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { axiosAuth, superAdmin, clean } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'
import { turnOverSocket } from '../../../dev/socket-turn.ts'

const admin = await superAdmin
const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' })
const depAdmin = await axiosAuth('test_agents_org1_dep_admin', { org: 'test_agents_org1', dep: 'dep1' })
const contrib = await axiosAuth('test_agents_org1_contrib', { org: 'test_agents_org1' })

const base = '/api/autonomous-agents/organization/test_agents_org1'
const conversations = '/api/conversations/organization/test_agents_org1'
const messagesOf = async (id: string) =>
  (await admin.get(`/api/test-env/conversations/organization/test_agents_org1/${id}/messages`)).data.results as any[]
const partsText = (parts: any[]) => (parts ?? []).filter(p => p.type === 'text').map(p => p.text).join('')

const createAgent = async (title = 'Tasker') => {
  const agent = (await admin.post(base, { title, persona: 'x', mcpServers: [], enabled: true, instructors: [{ mode: 'member', type: 'user', id: 'test_agents_org1_contrib' }] })).data
  await admin.post('/api/test-env/enrol-autonomous-agent', { agentId: agent.id })
  return agent
}
const insertRun = async (agentId: string, over: any = {}) =>
  (await admin.post('/api/test-env/task-run', {
    agentId,
    taskId: 'task-1',
    status: 'done',
    taskTitle: 'Weekly check',
    prompt: 'check the datasets',
    parts: [{ type: 'text', text: 'Two datasets are stale.' }],
    outcome: { status: 'needs-attention', summary: 'look' },
    ...over
  })).data
const cont = (client: typeof orgAdmin, runId: string) =>
  client.post(`${conversations}/from-run/${runId}`)

test.describe('Continue a task run as a conversation', () => {
  test.beforeEach(async () => { await clean(); await putMockSettings(admin, 'organization/test_agents_org1') })

  test('creates the person\'s conversation from the run', async () => {
    const agent = await createAgent()
    const run = await insertRun(agent.id)
    const res = await cont(orgAdmin, run.id)
    assert.equal(res.status, 201)
    const conversation = res.data
    assert.equal(conversation.fromRunId, run.id)
    assert.equal(conversation.agentId, agent.id)
    assert.equal(conversation.userId, 'test_agents_org1_admin')
    assert.equal(conversation.title, 'Weekly check')
    const messages = await messagesOf(conversation.id)
    assert.equal(messages.length, 2)
    assert.equal(messages[0].seq, 1)
    assert.equal(messages[0].role, 'user')
    assert.equal(partsText(messages[0].parts), 'Planned task "Weekly check":\n\ncheck the datasets')
    assert.equal(messages[1].seq, 2)
    assert.equal(messages[1].role, 'assistant')
    assert.deepEqual(messages[1].parts, run.parts)
    assert.equal(messages[1].runId, run.id)
    // listed like any thread of the person
    const list = (await orgAdmin.get(conversations, { params: { agentId: agent.id } })).data
    assert.deepEqual(list.results.map((c: any) => c.id), [conversation.id])
  })

  test('marks a needs-attention run handled as continued', async () => {
    const agent = await createAgent()
    const run = await insertRun(agent.id)
    await cont(orgAdmin, run.id)
    const read = (await admin.get(`${base}/${agent.id}/runs/${run.id}`)).data
    assert.equal(read.handled.how, 'continued')
    assert.equal(read.handled.by.id, 'test_agents_org1_admin')
  })

  test('does not mark a done run', async () => {
    const agent = await createAgent()
    const run = await insertRun(agent.id, { outcome: { status: 'done', summary: 'ok' } })
    assert.equal((await cont(orgAdmin, run.id)).status, 201)
    const read = (await admin.get(`${base}/${agent.id}/runs/${run.id}`)).data
    assert.equal(read.handled, undefined)
  })

  test('a second call answers the same conversation', async () => {
    const agent = await createAgent()
    const run = await insertRun(agent.id)
    const first = await cont(orgAdmin, run.id)
    const second = await cont(orgAdmin, run.id)
    assert.equal(second.status, 200)
    assert.equal(second.data.id, first.data.id)
    assert.equal((await messagesOf(first.data.id)).length, 2)
  })

  test('a second call marks the run handled when the first one did not (a crash between seeding and marking)', async () => {
    const agent = await createAgent()
    const run = await insertRun(agent.id)
    const first = await cont(orgAdmin, run.id)
    await admin.post('/api/test-env/unmark-run-handled', { runId: run.id })
    assert.equal((await admin.get(`${base}/${agent.id}/runs/${run.id}`)).data.handled, undefined)
    const second = await cont(orgAdmin, run.id)
    assert.equal(second.status, 200)
    assert.equal(second.data.id, first.data.id)
    const read = (await admin.get(`${base}/${agent.id}/runs/${run.id}`)).data
    assert.equal(read.handled.how, 'continued')
    assert.equal(read.handled.by.id, 'test_agents_org1_admin')
  })

  test('a running run is refused', async () => {
    const agent = await createAgent()
    const run = await insertRun(agent.id, { status: 'running', outcome: undefined })
    await assert.rejects(cont(orgAdmin, run.id), { status: 409 })
    const list = (await orgAdmin.get(conversations, { params: { agentId: agent.id } })).data
    assert.equal(list.results.length, 0)
  })

  test('concurrent calls make one conversation', async () => {
    const agent = await createAgent()
    const run = await insertRun(agent.id)
    const results = await Promise.all([cont(orgAdmin, run.id), cont(orgAdmin, run.id), cont(orgAdmin, run.id)])
    assert.equal(new Set(results.map(r => r.data.id)).size, 1)
    assert.equal((await messagesOf(results[0].data.id)).length, 2)
  })

  test('after deleting (archiving) the continued conversation, continuing again creates a new one', async () => {
    const agent = await createAgent()
    const run = await insertRun(agent.id)
    const first = await cont(orgAdmin, run.id)
    await orgAdmin.delete(`${conversations}/${first.data.id}`)
    const second = await cont(orgAdmin, run.id)
    assert.equal(second.status, 201)
    assert.notEqual(second.data.id, first.data.id)
    const list = (await orgAdmin.get(conversations, { params: { agentId: agent.id } })).data
    assert.deepEqual(list.results.map((c: any) => c.id), [second.data.id])
  })

  test('two admins get two conversations', async () => {
    const agent = await createAgent()
    const run = await insertRun(agent.id)
    const mine = await cont(orgAdmin, run.id)
    const theirs = await cont(admin, run.id)
    assert.equal(theirs.status, 201)
    assert.notEqual(theirs.data.id, mine.data.id)
    assert.notEqual(theirs.data.userId, mine.data.userId)
  })

  test('an instructor who is not an org admin is refused', async () => {
    const agent = await createAgent()
    const run = await insertRun(agent.id)
    await assert.rejects(cont(contrib, run.id), { status: 403 })
    await assert.rejects(cont(depAdmin, run.id), { status: 403 })
  })

  test('a conversation run id is refused', async () => {
    const agent = await createAgent()
    const run = await insertRun(agent.id, { kind: 'conversation', conversationId: 'c1' })
    await assert.rejects(cont(orgAdmin, run.id), { status: 404 })
    await assert.rejects(cont(orgAdmin, 'no-such-run'), { status: 404 })
  })

  test('the next turn sees the run', async () => {
    const agent = await createAgent()
    const run = await insertRun(agent.id, {
      parts: [{ type: 'dynamic-tool', toolCallId: 't1', toolName: 'echo', state: 'output-available', input: {}, output: 'REMEMBERED_BY_RUN' }]
    })
    const { data: conversation } = await cont(orgAdmin, run.id)
    const turn = await turnOverSocket(orgAdmin, conversation.id, 'recall')
    const said = turn.assistant.parts.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('')
    assert.match(said, /REMEMBERED_BY_RUN/)
  })
})
