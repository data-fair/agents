/**
 * stateful E2E: an audited chat says so, and never asks for review consent.
 */
import { expect } from '@playwright/test'
import { test } from '../../fixtures/login.ts'
import { clean, superAdmin } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'

const admin = await superAdmin

test.describe('Audited chat notice', () => {
  test.beforeEach(async () => {
    await clean()
    await putMockSettings(admin, 'organization/test_agents_org1', { reviewPersonalAssistant: true })
  })

  test('an instructor reads, from the notice, what the agent remembers, and cannot change it', async ({ page, goToWithAuth }) => {
    const agent = (await admin.post('/api/autonomous-agents/organization/test_agents_org1', {
      title: 'Audited',
      persona: 'x',
      mcpServers: [],
      enabled: true,
      memory: { enabled: true },
      instructors: [{ mode: 'member', type: 'user', id: 'test_agents_org1_user' }]
    })).data
    await admin.put(`/api/memory/organization/test_agents_org1/${agent.id}/document`, { description: 'Core facts', content: '- the sales dataset is "ventes"' }, { params: { path: 'MEMORY.md' } })
    await admin.put(`/api/memory/organization/test_agents_org1/${agent.id}/document`, { description: 'Notes', content: '<img src="https://images.example.com/x.png" onerror="window.__memoryXss = 1"> plain' }, { params: { path: 'notes.md' } })
    await goToWithAuth(`/agents/organization/test_agents_org1/chat?agentId=${agent.id}`, 'test_agents_org1_user', { org: 'test_agents_org1' })
    // an empty conversation states it in full, under its welcome
    const intro = page.getByTestId('agent-chat-audited-intro')
    await expect(intro).toContainText('shared in the organization', { timeout: 20000 })
    await expect(intro).toContainText('with other people')
    await intro.getByTestId('agent-chat-memory').click()
    await page.getByTestId('memory-document-MEMORY.md').click()
    // read-only: the text is rendered, with no editor
    const content = page.getByTestId('memory-content')
    await expect(content.locator('li')).toHaveText('the sales dataset is "ventes"')
    await expect(content.locator('.CodeMirror, textarea')).toHaveCount(0)
    // rendered sanitized: memory text can come from tool output
    await page.getByTestId('memory-document-notes.md').click()
    await expect(content).toContainText('plain')
    await expect(content.locator('img')).toHaveCount(0) // another site's image becomes a link
    await expect(content.locator('[onerror]')).toHaveCount(0)
    expect(await page.evaluate(() => (window as any).__memoryXss)).toBeUndefined()
    await expect(page.getByTestId('memory-save')).toHaveCount(0)
  })

  test('an audited chat shows the notice, no consent sheet, and its debug dialog offers the review link and no consent toggle, whatever reviewPersonalAssistant says', async ({ page, goToWithAuth }) => {
    await putMockSettings(admin, 'organization/test_agents_org1', { reviewPersonalAssistant: false })
    const agent = (await admin.post('/api/autonomous-agents/organization/test_agents_org1', { title: 'Audited', persona: 'x', mcpServers: [], enabled: true })).data
    await goToWithAuth(`/agents/organization/test_agents_org1/chat?agentId=${agent.id}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await expect(page.getByTestId('agent-chat-audited-intro')).toBeVisible({ timeout: 20000 })
    await expect(page.getByTestId('agent-chat-input')).toBeVisible({ timeout: 20000 })
    const input = page.getByPlaceholder('Type your message...')
    await expect(input).toBeEnabled({ timeout: 10000 })
    await input.fill('hello')
    await page.getByRole('button', { name: 'Send' }).click()
    // the turn itself fails (the agent is not enrolled); only that the conversation exists matters here
    await expect(page.locator('.assistant-content').last()).toBeVisible({ timeout: 20000 })
    // once the conversation has messages, a caption under the composer recalls it
    await expect(page.getByTestId('agent-chat-audited-notice')).toContainText('Visible to administrators')
    await expect(page.getByTestId('agent-chat-audited-intro')).toHaveCount(0)
    // The consent sheet would show after a first response: an audited chat never asks.
    await expect(page.getByText('This assistant can store your conversation on the server')).toHaveCount(0)
    await page.getByRole('button', { name: /^Conversation info$|^Informations sur la conversation$/ }).click()
    await expect(page.getByRole('button', { name: 'Open review' })).toBeVisible()
    // The consent toggle is the tab's one setting: with none to ask, there is no tab.
    await expect(page.getByRole('tab', { name: 'Settings' })).toHaveCount(0)
    await expect(page.getByText('Store my conversations for review')).toHaveCount(0)
  })

  test('the personal assistant shows no audited notice', async ({ page, goToWithAuth }) => {
    await goToWithAuth('/agents/organization/test_agents_org1/chat', 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await expect(page.getByTestId('agent-chat-input')).toBeVisible({ timeout: 20000 })
    await expect(page.getByTestId('agent-chat-audited-notice')).toHaveCount(0)
    await expect(page.getByTestId('agent-chat-audited-intro')).toHaveCount(0)
  })
})
