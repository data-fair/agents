/**
 * stateful API tests: the agents a person may instruct on an account, and the avatar of an agent.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { axiosAuth, superAdmin, clean } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'
import { turnOverSocket } from '../../../dev/socket-turn.ts'

const admin = await superAdmin
const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' })
const orgMember = await axiosAuth('test_agents_org1_user', { org: 'test_agents_org1' })
const depAdmin = await axiosAuth('test_agents_org1_dep_admin', { org: 'test_agents_org1', dep: 'dep1' })

const base = '/api/autonomous-agents/organization/test_agents_org1'
const createAgent = async (over: any = {}) => {
  const agent = (await admin.post(base, { title: 'Probe', persona: 'x', mcpServers: [], enabled: true, ...over })).data
  await admin.post('/api/test-env/enrol-autonomous-agent', { agentId: agent.id, clientId: 'client-' + agent.id })
  return agent
}
const insertRun = async (agentId: string) =>
  (await admin.post('/api/test-env/task-run', { agentId, taskId: 'task-1', status: 'done', outcome: { status: 'needs-attention', summary: 'look' } })).data
const instructor = [{ mode: 'member', type: 'user', id: 'test_agents_org1_user' }]

test.describe('Agents of a person', () => {
  test.beforeEach(async () => { await clean(); await putMockSettings(admin, 'organization/test_agents_org1') })

  test('mine lists the agents I may instruct', async () => {
    const a = await createAgent({ title: 'A agent', instructors: instructor })
    await createAgent({ title: 'B agent' })
    await createAgent({ title: 'C disabled', enabled: false, instructors: instructor })
    const res = (await orgMember.get(`${base}/mine`)).data
    assert.equal(res.count, 1)
    assert.deepEqual(res.results.map((r: any) => r.id), [a.id])
    assert.equal(res.results[0].title, 'A agent')
    assert.deepEqual(res.results[0].avatarOwner, { type: 'user', id: `client-${a.id}`, name: 'A agent' })
    assert.equal('followUps' in res.results[0], false)
  })

  test('mine is sorted by title', async () => {
    await createAgent({ title: 'Zed' })
    await createAgent({ title: 'Alpha' })
    const res = (await orgAdmin.get(`${base}/mine`)).data
    assert.deepEqual(res.results.map((r: any) => r.title), ['Alpha', 'Zed'])
  })

  test('mine gives admins their follow-up counts', async () => {
    const a = await createAgent({ title: 'Alpha', instructors: instructor })
    const b = await createAgent({ title: 'Beta' })
    await insertRun(a.id)
    await insertRun(a.id)
    const res = (await orgAdmin.get(`${base}/mine`)).data
    const byId = new Map(res.results.map((r: any) => [r.id, r]))
    assert.equal((byId.get(a.id) as any).followUps, 2)
    assert.equal((byId.get(b.id) as any).followUps, 0)
    // an instructor who is not an admin, and a department admin, get none
    assert.equal('followUps' in (await orgMember.get(`${base}/mine`)).data.results[0], false)
    assert.equal((await depAdmin.get(`${base}/mine`)).data.results.some((r: any) => 'followUps' in r), false)
  })

  test('mine is empty on a personal account', async () => {
    const res = (await orgAdmin.get('/api/autonomous-agents/user/test_agents_org1_admin/mine')).data
    assert.deepEqual(res, { results: [], count: 0 })
  })

  test('the agent carries its avatarOwner', async () => {
    const a = await createAgent({ instructors: instructor })
    const expected = { type: 'user', id: `client-${a.id}`, name: 'Probe' }
    assert.deepEqual((await admin.get(`${base}/${a.id}`)).data.avatarOwner, expected)
    assert.deepEqual((await orgMember.get(`${base}/${a.id}`)).data.avatarOwner, expected, 'an instructor gets it too')
    assert.deepEqual((await admin.get(base)).data.results.find((r: any) => r.id === a.id).avatarOwner, expected)
    const bare = (await admin.post(base, { title: 'Bare', persona: 'x', mcpServers: [], enabled: true })).data
    assert.equal((await admin.get(`${base}/${bare.id}`)).data.avatarOwner, undefined)
  })

  test('the conversations list without agentId omits configured agents', async () => {
    const a = await createAgent({ instructors: instructor })
    const configured = await turnOverSocket(orgAdmin, { agentId: a.id, title: 'With agent' }, 'hello')
    const personal = await turnOverSocket(orgAdmin, { agentId: 'back-office-assistant', title: 'Personal' }, 'hello')
    const list = (await orgAdmin.get('/api/conversations/organization/test_agents_org1')).data.results
    assert.ok(list.some((c: any) => c.id === personal.conversationId))
    assert.ok(!list.some((c: any) => c.id === configured.conversationId))
    // one agent's own list is unchanged
    assert.equal((await orgAdmin.get(`/api/conversations/organization/test_agents_org1?agentId=${a.id}`)).data.count, 1)
  })

  test('the agents picker route is gone', async () => {
    await assert.rejects(orgAdmin.get('/api/conversations/organization/test_agents_org1/agents'), { status: 404 })
  })
})
