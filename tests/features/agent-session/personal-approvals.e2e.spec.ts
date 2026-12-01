/**
 * stateful E2E test: the personal assistant reads only, so its chat never shows an approval card, to a plain
 * member of the organization on their own thread (see personal-approvals.api.spec.ts for the tool set itself).
 */
import { expect } from '@playwright/test'
import { test } from '../../fixtures/login.ts'
import { clean, superAdmin, defaultQuotas } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'
import { giveAssistantsDevServers } from '../../support/personal-assistants.ts'
import { startMcpFixture, type McpFixture } from '../../support/mcp-fixture.ts'

const admin = await superAdmin

test.describe('The personal assistant\'s read-only chat', () => {
  let fixture: McpFixture
  test.beforeAll(async () => { fixture = await startMcpFixture(Number(process.env.MCP_FIXTURE_PORT)) })
  test.afterAll(async () => { await fixture.close() })
  test.beforeEach(async () => {
    await clean()
    await putMockSettings(admin, 'organization/test_agents_org1', { quotas: { ...defaultQuotas, user: { unlimited: true, monthlyLimit: 0 } } })
    // the dev fixtures serving `echo` and `slow_lookup`, on the assistant whatever servers the deployment gives it
    await giveAssistantsDevServers()
  })

  const send = async (page: any, text: string) => {
    await page.getByTestId('agent-chat-input').locator('textarea:not([aria-hidden="true"])').fill(text)
    await page.getByTestId('agent-chat-send').click()
  }

  test('a member\'s read runs without a card, a write is not run and asks nothing', async ({ page, goToWithAuth }) => {
    await goToWithAuth('/agents/organization/test_agents_org1/chat', 'test_agents_org1_user', { org: 'test_agents_org1' })
    await send(page, 'call tool slow_lookup {}')
    await expect(page.getByTestId('tool-chip').first()).toHaveAttribute('data-state', 'done', { timeout: 15000 })
    await send(page, 'call tool echo {"value":"x"}')
    await expect(page.getByTestId('tool-chip')).toHaveCount(2, { timeout: 15000 })
    // the model asked for a tool it was not offered: the call fails, it never waits on the person
    await expect(page.getByTestId('tool-chip').nth(1)).toHaveAttribute('data-state', 'failed', { timeout: 15000 })
    await expect(page.getByTestId('approval-card')).toHaveCount(0)
    expect(fixture.invokedTools()).not.toContain('echo')
  })
})
