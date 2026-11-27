/**
 * stateful API tests: a personal assistant's turn reads nothing written for autonomous agents. What the system prompt
 * and the tool descriptions say of approvals, planning, access requests, memory and files follows what the turn
 * offers: an assistant is offered none of it, a configured agent's chat with an administrator all of it.
 *
 * Read from the run's record: its system prompt, and the tool definitions it was offered (toolDefinitionsRef).
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { MongoClient } from 'mongodb'
import { axiosAuth, superAdmin, clean, defaultQuotas } from '../../support/axios.ts'
import { putMockSettings, mockModelRef } from '../../support/settings.ts'
import { runTurn } from '../../support/turn.ts'
import { createEnrolledAgent } from '../../support/agents.ts'
import { devMongoUrl } from '../../support/mongo-url.ts'
import { STAND_IN_PLATFORM_MCP_URL } from '../../support/platform-mcp.ts'

const admin = await superAdmin
const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' })

const AUTONOMOUS_ONLY = ['plan_task', 'approval', 'request_web_access', 'request_mcp_access', 'memory', 'write_file']

test.describe('What an assistant\'s turn reads', () => {
  let mongo: MongoClient
  test.beforeAll(async () => { mongo = await MongoClient.connect(devMongoUrl) })
  test.afterAll(async () => { await mongo.close() })

  /** The run's system prompt, then every tool it was offered: its name and description. */
  const turnText = async (ax: any, owner: string, conversationId: string) => {
    const runs = (await ax.get(`/api/conversations/${owner}/${conversationId}/runs`)).data.results as any[]
    const run = runs.at(-1)
    assert.equal(run.status, 'done', JSON.stringify(run))
    assert.ok(run.systemPrompt, 'the run records its system prompt')
    const definitions = await mongo.db().collection('tool-definitions').findOne({ _id: run.toolDefinitionsRef } as any)
    assert.ok(definitions?.tools?.length, `no tool definitions under ${run.toolDefinitionsRef}`)
    return [run.systemPrompt, ...definitions!.tools.map((t: any) => `${t.name}\n${t.description ?? ''}`)].join('\n\n')
  }
  const mentioned = (text: string) => AUTONOMOUS_ONLY.filter(word => text.toLowerCase().includes(word.toLowerCase()))

  test.beforeEach(async () => {
    await clean()
    await putMockSettings(admin, 'organization/test_agents_org1')
  })

  test('the back-office assistant\'s turn says nothing of approvals, planning, access requests, memory or files', async () => {
    await admin.post('/api/test-env/personal-assistants', { owner: { type: 'organization', id: 'test_agents_org1' }, platformMcpUrl: STAND_IN_PLATFORM_MCP_URL })
    const { conversationId } = await runTurn(orgAdmin, 'organization/test_agents_org1', 'hello', { agentId: 'back-office-assistant' })
    const text = await turnText(orgAdmin, 'organization/test_agents_org1', conversationId)
    // code_mode is offered (an administrator's turn), and its description is part of what is checked
    assert.match(text, /^code_mode$/m)
    assert.deepEqual(mentioned(text), [])
  })

  test('the portal assistant\'s turn says nothing of them either', async () => {
    const user = await axiosAuth('test_agents_standalone')
    await putMockSettings(admin, 'user/test_agents_standalone', {
      models: [{ model: mockModelRef, usage: ['assistant'], inputPricePerMillion: 1, outputPricePerMillion: 1 }],
      quotas: { ...defaultQuotas, admin: { unlimited: true, monthlyLimit: 0 } }
    })
    await admin.post('/api/test-env/personal-assistants', { owner: { type: 'user', id: 'test_agents_standalone' }, platformMcpUrl: STAND_IN_PLATFORM_MCP_URL })
    const { conversationId } = await runTurn(user, 'user/test_agents_standalone', 'hello', { agentId: 'portal-assistant' })
    assert.deepEqual(mentioned(await turnText(user, 'user/test_agents_standalone', conversationId)), [])
  })

  test('a configured agent\'s chat with an administrator still reads all of them', async () => {
    const agent = await createEnrolledAgent({
      title: 'Configured',
      persona: 'x',
      mcpServers: [],
      enabled: true,
      memory: { enabled: true },
      web: { enabled: true, allowedUrls: ['https://example.org/'] }
    })
    const { conversationId } = await runTurn(orgAdmin, 'organization/test_agents_org1', 'hello', { agentId: agent.id })
    assert.deepEqual(mentioned(await turnText(orgAdmin, 'organization/test_agents_org1', conversationId)), AUTONOMOUS_ONLY)
  })
})
