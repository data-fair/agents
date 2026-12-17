/**
 * stateful API tests for the superadmin's list of the conversations of every account (`GET /api/review`).
 *
 * Its population differs from an account's on one point: the org setting `reviewPersonalAssistant` is not
 * read, the person's consent is the only gate on the personal assistant's threads. Everything else is the
 * same rule: consent, the 30-day window, configured agents always. Anonymous threads, never consented, are
 * covered by the filter's unit test.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { MongoClient } from 'mongodb'
import { axiosAuth, superAdmin, clean } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'
import { runTurn, setReviewConsent } from '../../support/turn.ts'
import { devMongoUrl } from '../../support/mongo-url.ts'

const admin = await superAdmin
const user = await axiosAuth('test_agents_standalone')
const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' })
const instructor = await axiosAuth('test_agents_org1_user', { org: 'test_agents_org1' })

const STANDALONE = 'user/test_agents_standalone'
const ORG = 'organization/test_agents_org1'
const settings = { quotas: { external: { unlimited: true, monthlyLimit: 0 } }, reviewPersonalAssistant: false }

let client: MongoClient
let db: any

/** A personal-assistant thread of the standalone user, the org setting OFF. */
const personalThread = async (consented: boolean) => {
  await setReviewConsent(user, consented)
  return (await runTurn(user, STANDALONE)).conversationId
}

/** A configured agent's thread on the organization, by its instructor, with no consent at all. */
const agentThread = async () => {
  const agent = (await admin.post(`/api/autonomous-agents/${ORG}`, {
    title: 'Audited',
    persona: 'x',
    mcpServers: [],
    enabled: true,
    instructors: [{ mode: 'member', type: 'user', id: 'test_agents_org1_user' }]
  })).data
  await setReviewConsent(instructor, false)
  return (await runTurn(instructor, ORG, 'hello', { agentId: agent.id })).conversationId
}

const listed = async (params: Record<string, string> = {}) =>
  (await admin.get('/api/review', { params })).data.results.map((row: any) => row.conversationId)

test.describe('Superadmin review of every account', () => {
  test.beforeAll(async () => {
    client = new MongoClient(devMongoUrl)
    await client.connect()
    db = client.db()
  })
  test.afterAll(async () => { await client?.close() })

  test.beforeEach(async () => {
    await clean()
    await putMockSettings(admin, STANDALONE, settings)
    await putMockSettings(admin, ORG, settings)
  })

  test('lists a consented personal-assistant thread of an account whose setting is off, and opens it', async () => {
    const conversationId = await personalThread(true)
    const res = await admin.get('/api/review')
    const row = res.data.results.find((r: any) => r.conversationId === conversationId)
    assert.ok(row, 'listed whatever the org setting says')
    assert.deepEqual({ type: row.owner.type, id: row.owner.id }, { type: 'user', id: 'test_agents_standalone' })
    assert.equal(row.preview, 'hello')
    // The superadmin's read of the thread follows the same rule, or the row would open on a 404.
    assert.equal((await admin.get(`/api/review/${STANDALONE}/${conversationId}`)).status, 200)
    // ...while the account's own list still needs the setting.
    assert.equal((await admin.get(`/api/review/${STANDALONE}`)).data.count, 0)
  })

  test('never a thread without consent, nor one past the window', async () => {
    const declined = await personalThread(false)
    const old = await personalThread(true)
    const longAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString()
    await db.collection('conversations').updateOne({ id: old }, { $set: { lastMessageAt: longAgo } })
    const ids = await listed()
    assert.ok(!ids.includes(declined), 'not consented')
    assert.ok(!ids.includes(old), 'out of the window')
    await assert.rejects(admin.get(`/api/review/${STANDALONE}/${declined}`), { status: 404 })
  })

  test('always a configured agent\'s thread', async () => {
    const conversationId = await agentThread()
    assert.ok((await listed()).includes(conversationId))
  })

  test('filters narrow the list', async () => {
    const personal = await personalThread(true)
    const agent = await agentThread()
    assert.deepEqual(await listed({ owner: 'organization:test_agents_org1' }), [agent])
    assert.deepEqual(await listed({ owner: 'user:test_agents_standalone' }), [personal])
    assert.deepEqual(await listed({ kind: 'agent' }), [agent])
    assert.deepEqual(await listed({ kind: 'personal' }), [personal])
    assert.deepEqual(await listed({ user: 'test_agents_standalone' }), [personal])
    const odd = await admin.get('/api/review', { params: { user: 'a.b(' } })
    assert.equal(odd.status, 200)
    assert.equal(odd.data.count, 0)
  })

  test('refused to anyone but a superadmin in admin mode', async () => {
    await assert.rejects(orgAdmin.get('/api/review'), { status: 403 })
    const notInAdminMode = await axiosAuth('test_agents_superadmin')
    await assert.rejects(notInAdminMode.get('/api/review'), { status: 403 })
  })
})
