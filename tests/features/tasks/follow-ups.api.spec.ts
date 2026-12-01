/**
 * stateful API tests: the follow-up state of task runs. A needs-attention run stays open until an admin
 * dismisses it (or continues it), for every admin of the account alike.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { axiosAuth, superAdmin, clean } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'

const admin = await superAdmin
const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' })
const contrib = await axiosAuth('test_agents_org1_contrib', { org: 'test_agents_org1' })

const base = '/api/autonomous-agents/organization/test_agents_org1'
const createAgent = async (title = 'Tasker') => {
  const agent = (await admin.post(base, { title, persona: 'x', mcpServers: [], enabled: true, instructors: [{ mode: 'member', type: 'user', id: 'test_agents_org1_contrib' }] })).data
  await admin.post('/api/test-env/enrol-autonomous-agent', { agentId: agent.id })
  return agent
}
const insertRun = async (agentId: string, over: any = {}) =>
  (await admin.post('/api/test-env/task-run', { agentId, taskId: 'task-1', status: 'done', outcome: { status: 'needs-attention', summary: 'look' }, ...over })).data
const open = async (client: typeof orgAdmin, agentId: string) =>
  (await client.get(`${base}/${agentId}/runs`, { params: { followUp: 'open' } })).data

test.describe('Follow-ups of task runs', () => {
  test.beforeEach(async () => { await clean(); await putMockSettings(admin, 'organization/test_agents_org1') })

  test('lists open follow-ups only', async () => {
    const agent = await createAgent()
    const attention = await insertRun(agent.id)
    await insertRun(agent.id, { outcome: { status: 'done', summary: 'ok' } })
    await insertRun(agent.id, { handled: { at: new Date().toISOString(), how: 'dismissed', by: { id: 'u', name: 'U' } } })
    const list = await open(orgAdmin, agent.id)
    assert.equal(list.count, 1)
    assert.equal(list.results[0].id, attention.id)
    await assert.rejects(orgAdmin.get(`${base}/${agent.id}/runs`, { params: { followUp: 'closed' } }), { status: 400 })
  })

  test('dismiss closes it for every admin', async () => {
    const agent = await createAgent()
    const run = await insertRun(agent.id)
    const res = await orgAdmin.post(`${base}/${agent.id}/runs/${run.id}/dismiss`)
    assert.equal(res.data.handled.how, 'dismissed')
    assert.equal((await open(admin, agent.id)).count, 0)
    const read = (await admin.get(`${base}/${agent.id}/runs/${run.id}`)).data
    assert.equal(read.handled.how, 'dismissed')
    assert.equal(read.handled.by.id, 'test_agents_org1_admin')
  })

  test('dismiss refuses a run that is not an open follow-up', async () => {
    const agent = await createAgent()
    const done = await insertRun(agent.id, { outcome: { status: 'done', summary: 'ok' } })
    await assert.rejects(orgAdmin.post(`${base}/${agent.id}/runs/${done.id}/dismiss`), { status: 400 })
    const run = await insertRun(agent.id)
    await orgAdmin.post(`${base}/${agent.id}/runs/${run.id}/dismiss`)
    await assert.rejects(orgAdmin.post(`${base}/${agent.id}/runs/${run.id}/dismiss`), { status: 400 })
    await assert.rejects(orgAdmin.post(`${base}/${agent.id}/runs/no-such-run/dismiss`), { status: 404 })
  })

  test('dismiss is admin only', async () => {
    const agent = await createAgent()
    const run = await insertRun(agent.id)
    await assert.rejects(contrib.post(`${base}/${agent.id}/runs/${run.id}/dismiss`), { status: 403 })
    assert.equal((await open(orgAdmin, agent.id)).count, 1)
  })

  test('follow-ups counts across the account\'s agents', async () => {
    const a = await createAgent('Alpha')
    const b = await createAgent('Beta')
    await insertRun(a.id)
    await insertRun(a.id)
    await insertRun(b.id)
    const total = (await orgAdmin.get(`${base}/follow-ups`)).data
    assert.deepEqual(total, { count: 3, results: [] })
    const rows = (await orgAdmin.get(`${base}/follow-ups`, { params: { size: 10 } })).data
    assert.equal(rows.count, 3)
    assert.deepEqual(rows.results.map((r: any) => [r.agentId, r.title, r.count]), [[a.id, 'Alpha', 2], [b.id, 'Beta', 1]])
    assert.equal(rows.results[0].avatarUrl, '/simple-directory/api/avatars/user/dev-fixture-nhi/avatar.png')
    assert.equal((await orgAdmin.get(`${base}/follow-ups`, { params: { size: 1 } })).data.results.length, 1)
  })

  test('a department admin is refused follow-ups', async () => {
    const depAdmin = await axiosAuth('test_agents_org1_dep_admin', { org: 'test_agents_org1', dep: 'dep1' })
    await assert.rejects(depAdmin.get(`${base}/follow-ups`), { status: 403 })
    await assert.rejects(contrib.get(`${base}/follow-ups`), { status: 403 })
  })
})
