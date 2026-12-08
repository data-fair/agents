/**
 * stateful API tests: conversations with a configured autonomous agent are never private.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { axiosAuth, superAdmin, clean } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'
import { runTurn } from '../../support/turn.ts'
import { createEnrolledAgent } from '../../support/agents.ts'

const admin = await superAdmin
const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' })
const instructor = await axiosAuth('test_agents_org1_user', { org: 'test_agents_org1' })

const createAgent = async () => (await admin.post('/api/autonomous-agents/organization/test_agents_org1', {
  title: 'Audited',
  persona: 'x',
  mcpServers: [],
  enabled: true,
  instructors: [{ mode: 'member', type: 'user', id: 'test_agents_org1_user' }]
})).data

/** A thread with one exchange, by the instructor, WITHOUT any consent cookie. */
const instructorThread = async (agentId: string) =>
  (await runTurn(instructor, 'organization/test_agents_org1', 'hello', { agentId })).conversationId

test.describe('Audited conversations', () => {
  test.beforeEach(async () => {
    await clean()
    // reviewPersonalAssistant deliberately OFF: an audited thread must not depend on it
    await putMockSettings(admin, 'organization/test_agents_org1', { reviewPersonalAssistant: false })
  })

  test('an org admin reviews an instructor thread with no reviewPersonalAssistant and no consent', async () => {
    const agent = await createAgent()
    const conversationId = await instructorThread(agent.id)
    const list = await orgAdmin.get('/api/review/organization/test_agents_org1')
    assert.equal(list.status, 200)
    assert.deepEqual(list.data.results.map((r: any) => r.conversationId), [conversationId])
    const read = await orgAdmin.get(`/api/review/organization/test_agents_org1/${conversationId}`)
    assert.equal(read.data.conversation.id, conversationId)
    // not enrolled: a title, no identity to draw an avatar for
    assert.equal(list.data.results[0].agentTitle, 'Audited')
    assert.equal('avatarOwner' in list.data.results[0], false)
    const where = await orgAdmin.get(`/api/review/conversation/${conversationId}`)
    assert.deepEqual(where.data.owner, { type: 'organization', id: 'test_agents_org1' })
  })

  test('the review and its export resolve the tools the model was offered, described', async () => {
    // Enrolled, so its turn runs and offers tools (one with no identity is refused before any model call).
    const agent = await createEnrolledAgent({ title: 'Described', persona: 'x', mcpServers: [], enabled: true })
    const { conversationId } = await runTurn(orgAdmin, 'organization/test_agents_org1', 'hello', { agentId: agent.id })
    const read = (await orgAdmin.get(`/api/review/organization/test_agents_org1/${conversationId}`)).data
    // enrolled: the review row and payload carry the owner its avatar is drawn for
    const avatarOwner = { type: 'user', id: agent.nhi.clientId, name: 'Described' }
    assert.deepEqual(read.avatarOwner, avatarOwner)
    assert.deepEqual((await orgAdmin.get('/api/review/organization/test_agents_org1')).data.results[0].avatarOwner, avatarOwner)
    const run = read.runs[0]
    assert.equal(run.status, 'done', JSON.stringify(run))
    const ref = run.toolDefinitionsRef
    assert.match(ref ?? '', /^tools-[0-9a-f]{32}$/)
    const tools = read.toolDefinitions[ref]
    // every tool offered, each with what the model was told about it
    assert.deepEqual(tools.map((tool: any) => tool.name), run.calls.find((call: any) => call.modelRole === 'assistant').toolNames)
    // the built-in data-fair server's (dev/mcp-server.ts /platform/), which the agent's identity reaches
    const closures = tools.find((tool: any) => tool.name === 'platform_list_road_closures')
    assert.ok(closures?.description?.length > 0, JSON.stringify(tools.map((tool: any) => tool.name)))
    assert.equal(closures.inputSchema.type, 'object')

    // the export carries the same set once, as a blob under the key the run names
    const exported = (await admin.get(`/api/review/organization/test_agents_org1/${conversationId}/export`, { responseType: 'text', transformResponse: r => r })).data as string
    const records = exported.trim().split('\n').map(line => JSON.parse(line))
    const blobs = records.filter(record => record.type === 'blob' && record.ref === ref)
    assert.equal(blobs.length, 1)
    assert.deepEqual(blobs[0].value, tools)
    assert.equal(records.find(record => record.type === 'run').toolDefinitionsRef, ref)
    assert.match(records[0].guide, /toolDefinitionsRef/)
  })

  test('the list narrows to one agent\'s conversations', async () => {
    const [first, second] = [await createAgent(), await createAgent()]
    const firstThread = await instructorThread(first.id)
    await instructorThread(second.id)
    const all = (await orgAdmin.get('/api/review/organization/test_agents_org1')).data
    assert.equal(all.count, 2)
    const one = (await orgAdmin.get('/api/review/organization/test_agents_org1', { params: { agentId: first.id } })).data
    assert.equal(one.count, 1)
    assert.deepEqual(one.results.map((r: any) => r.conversationId), [firstThread])
  })

  test('a non-admin instructor cannot review, not even their own audited thread', async () => {
    const agent = await createAgent()
    await instructorThread(agent.id)
    await assert.rejects(instructor.get('/api/review/organization/test_agents_org1'), { status: 403 })
  })

  test('the person deleting an audited thread archives it, and the archive sweep keeps it', async () => {
    const agent = await createAgent()
    const conversationId = await instructorThread(agent.id)
    await instructor.delete(`/api/conversations/organization/test_agents_org1/${conversationId}`)
    // gone for them
    await assert.rejects(instructor.get(`/api/test-env/conversations/organization/test_agents_org1/${conversationId}/messages`), { status: 404 })
    // still the organization's record, even after a sweep run far in the future
    await admin.post('/api/test-env/purge-expired-archives', { now: '2030-01-01T00:00:00.000Z' })
    const read = await orgAdmin.get(`/api/review/organization/test_agents_org1/${conversationId}`)
    assert.ok(read.data.conversation.archivedAt)
  })

  test('a personal-assistant thread stays consent-gated', async () => {
    // Review Focus 4: the audit change must not widen the personal assistant's privacy model.
    const { conversationId } = await runTurn(orgAdmin, 'organization/test_agents_org1') // agentId 'portal-assistant'
    const list = await orgAdmin.get('/api/review/organization/test_agents_org1')
    assert.equal(list.data.results.length, 0)
    await assert.rejects(orgAdmin.get(`/api/review/organization/test_agents_org1/${conversationId}`), { status: 404 })
  })
})
