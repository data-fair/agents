/**
 * stateful API tests: the personal assistant acts as the person through their own session, and reads only. A
 * write of its servers is never offered, so nothing ever asks the person for an approval; a read runs at once.
 * A plain member's turns too: the person is the conversation's owner, whoever they are in the organization.
 *
 * The MCP fixture is started, but which catalog entry serves a tool name is not asserted (the dev catalog
 * lists the same fixture tools under several entries): the stored call's state says whether it ran.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { axiosAuth, superAdmin, clean, defaultQuotas } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'
import { giveAssistantsDevServers } from '../../support/personal-assistants.ts'
import { startMcpFixture, type McpFixture } from '../../support/mcp-fixture.ts'
import { turnOverSocket } from '../../../dev/socket-turn.ts'

const admin = await superAdmin
const member = await axiosAuth('test_agents_org1_user', { org: 'test_agents_org1' })

const callPart = (message: any, toolName: string) =>
  message.parts.find((p: any) => p.type === 'dynamic-tool' && p.toolName === toolName)

test.describe('The personal assistant\'s read-only tools', () => {
  let fixture: McpFixture
  test.beforeAll(async () => { fixture = await startMcpFixture(Number(process.env.MCP_FIXTURE_PORT)) })
  test.afterAll(async () => { await fixture.close() })
  test.beforeEach(async () => {
    await clean()
    // A plain member may use the assistant once their role has a model quota.
    await putMockSettings(admin, 'organization/test_agents_org1', { quotas: { ...defaultQuotas, user: { unlimited: true, monthlyLimit: 0 } } })
    // the dev fixtures serving `echo` and `slow_lookup`, on the assistant whatever servers the deployment gives it
    await giveAssistantsDevServers()
  })

  test('a write is never offered, and nothing asks the person', async () => {
    const { run, assistant } = await turnOverSocket(member, { agentId: 'portal-assistant' }, 'call tool echo {"value":"x"}')
    const offered = run.calls.flatMap((c: any) => c.toolNames ?? [])
    assert.ok(!offered.includes('echo'), offered.join())
    assert.ok(offered.includes('slow_lookup'), offered.join())
    assert.ok(!assistant.parts.some((p: any) => p.state === 'approval-requested'), JSON.stringify(assistant.parts))
    assert.notEqual(run.stopReason, 'awaiting-approval')
    assert.ok(!fixture.invokedTools().includes('echo'))
  })

  test('a read runs without asking', async () => {
    const { run, assistant } = await turnOverSocket(member, { agentId: 'portal-assistant' }, 'call tool slow_lookup {}')
    assert.equal(run.stopReason, 'completed', JSON.stringify(run))
    assert.equal(callPart(assistant, 'slow_lookup').state, 'output-available')
  })
})
