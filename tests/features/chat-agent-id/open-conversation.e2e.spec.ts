/**
 * stateful E2E test: the chat opened on a given conversation, with the agent's face, and the back-office
 * chat that serves the personal assistants only.
 *
 * An agent's page embeds the chat bound to one agent and, from its list of conversations, to one of
 * them: the chat must open THAT thread rather than the one its tab last followed. The agent is shown by
 * its avatar, in the header and beside its answers, and an avatar that cannot load leaves the robot
 * icon rather than a broken image.
 */
import { expect, type Page } from '@playwright/test'
import { test } from '../../fixtures/login.ts'
import { axiosAuth, clean, superAdmin } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'

const admin = await superAdmin
const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' })

// A 1x1 transparent PNG: what simple-directory would serve as the agent's avatar.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')

const composer = (page: Page) => page.getByTestId('agent-chat-input').locator('textarea:not([aria-hidden="true"])')
const fillAndSend = async (page: Page, text: string) => {
  await composer(page).fill(text)
  await page.getByTestId('agent-chat-send').click()
}
const login = 'test_agents_org1_admin'
const loginOpts = { org: 'test_agents_org1' }

test.describe('The chat bound to an agent and a conversation', () => {
  let agentId: string
  let avatarUrl: string

  test.beforeEach(async () => {
    await clean()
    await putMockSettings(admin, 'organization/test_agents_org1')
    const created = await admin.post('/api/autonomous-agents/organization/test_agents_org1', {
      title: 'Face agent', persona: 'You answer briefly.', mcpServers: [], enabled: true
    })
    agentId = created.data.id
    await admin.post('/api/test-env/enrol-autonomous-agent', { agentId })
    avatarUrl = (await admin.get(`/api/autonomous-agents/organization/test_agents_org1/${agentId}`)).data.avatarUrl
    expect(avatarUrl).toBeTruthy()
  })

  const chatUrl = (query = '') => `/agents/organization/test_agents_org1/chat?agentId=${agentId}${query}`
  const threads = async () => (await orgAdmin.get(`/api/conversations/organization/test_agents_org1?agentId=${agentId}`)).data.results

  test('opens the given conversation', async ({ page, goToWithAuth }) => {
    // Two threads: the first one, then the one the tab follows last — what it would reopen by itself.
    await goToWithAuth(chatUrl(), login, loginOpts)
    await fillAndSend(page, 'hello')
    await expect(page.getByTestId('agent-chat-transcript')).toContainText('world', { timeout: 15000 })
    await expect.poll(async () => (await threads()).length).toBe(1)
    const [first] = await threads()

    await page.getByTestId('agent-chat-reset').click()
    await expect(page.getByTestId('agent-chat-transcript')).toHaveCount(0)
    await fillAndSend(page, 'long answer')
    await expect(page.getByTestId('agent-chat-transcript')).toContainText('deliberately long answer', { timeout: 15000 })
    await expect.poll(async () => (await threads()).length).toBe(2)

    await goToWithAuth(chatUrl(`&conversationId=${first.id}`), login, loginOpts)
    const transcript = page.getByTestId('agent-chat-transcript')
    await expect(transcript).toContainText('hello', { timeout: 15000 })
    await expect(transcript).toContainText('world')
    await expect(transcript).not.toContainText('deliberately long answer')
  })

  test('shows the agent\'s avatar', async ({ page, goToWithAuth }) => {
    await page.route('**/simple-directory/api/avatars/**', route => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }))
    await goToWithAuth(chatUrl(), login, loginOpts)
    await expect(page.getByTestId('agent-chat-header').locator(`img[src="${avatarUrl}"]`)).toBeVisible({ timeout: 20000 })
    await fillAndSend(page, 'hello')
    const transcript = page.getByTestId('agent-chat-transcript')
    await expect(transcript).toContainText('world', { timeout: 15000 })
    await expect(transcript.locator(`img[src="${avatarUrl}"]`).first()).toBeVisible()
  })

  test('an avatar that cannot load leaves the robot icon, not a broken image', async ({ page, goToWithAuth }) => {
    await page.route('**/simple-directory/api/avatars/**', route => route.fulfill({ status: 404, body: '' }))
    await goToWithAuth(chatUrl(), login, loginOpts)
    const avatar = page.getByTestId('agent-chat-header').getByTestId('agent-avatar')
    await expect(avatar.locator('.v-icon')).toBeVisible({ timeout: 20000 })
    await expect(avatar.locator('img')).toHaveCount(0)
  })
})

test.describe('The back-office chat', () => {
  test.beforeEach(async () => {
    await clean()
    await putMockSettings(admin, 'organization/test_agents_org1')
    const created = await admin.post('/api/autonomous-agents/organization/test_agents_org1', {
      title: 'Other agent', persona: 'You answer briefly.', mcpServers: [], enabled: true
    })
    await admin.post('/api/test-env/enrol-autonomous-agent', { agentId: created.data.id })
  })

  test('the back-office chat has no agent picker', async ({ page, goToWithAuth }) => {
    await goToWithAuth('/agents/organization/test_agents_org1/chat?agents=1', login, loginOpts)
    await page.getByTestId('agent-chat-input').waitFor({ state: 'visible', timeout: 20000 })
    await expect(page.getByTestId('agent-chat-title')).toBeVisible()
    await expect(page.getByTestId('agent-chat-agent-picker')).toHaveCount(0)
  })
})
