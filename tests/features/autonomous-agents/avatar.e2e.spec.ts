/**
 * stateful E2E tests of the agent's avatar: shown wherever the agent appears (the org list, its page, the
 * review list and page), the robot icon for an agent without identity, and its upload by an org admin.
 */

import { expect } from '@playwright/test'
import { test } from '../../fixtures/login.ts'
import { axiosAuth, clean, superAdmin } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'
import { createEnrolledAgent } from '../../support/agents.ts'
import { startTurnOverSocket } from '../../../dev/socket-turn.ts'

const admin = await superAdmin
const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' })
const asSuperAdmin = { adminMode: true } as const
const AVATAR = '/simple-directory/api/avatars/user/test_agents_org1_agent_nhi/avatar.png'
const agentBase = (agentId: string) => `/api/autonomous-agents/organization/test_agents_org1/${agentId}`
const ONE_PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64')

test.describe('Agent avatar', () => {
  test.beforeEach(async () => {
    await clean()
    await putMockSettings(admin, 'organization/test_agents_org1')
  })

  test('the agent list, page and review show the avatar', async ({ page, goToWithAuth }) => {
    const agent = await createEnrolledAgent({ title: 'Faced agent', persona: 'x', mcpServers: [], enabled: true })
    const started = await startTurnOverSocket(orgAdmin, { agentId: agent.id }, 'hello')
    for (let i = 0; i < 150; i++) {
      if ((await admin.get(`${agentBase(agent.id)}/runs/${started.runId}`)).data.status !== 'running') break
      await new Promise(resolve => setTimeout(resolve, 100))
    }

    await goToWithAuth('/agents/organization/test_agents_org1', 'test_agents_superadmin', asSuperAdmin)
    const row = page.getByTestId('autonomous-agent-list').getByRole('link').filter({ hasText: 'Faced agent' })
    // owner-avatar's image (a v-img) loads once it is in view
    await row.scrollIntoViewIfNeeded({ timeout: 20000 })
    await expect(row.locator('img')).toHaveAttribute('src', AVATAR, { timeout: 20000 })

    await page.getByRole('tab', { name: 'Stored conversations' }).click()
    const reviewRow = page.getByTestId('review-row').first()
    await reviewRow.scrollIntoViewIfNeeded({ timeout: 20000 })
    await expect(reviewRow.locator('img')).toHaveAttribute('src', AVATAR, { timeout: 20000 })
    await reviewRow.click()
    await expect(page.getByTestId('review-participants').locator('img')).toHaveAttribute('src', AVATAR, { timeout: 20000 })

    await goToWithAuth(`/agents/organization/test_agents_org1/agents/${agent.id}`, 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByTestId('agent-chat-header').locator('img')).toHaveAttribute('src', AVATAR, { timeout: 20000 })
  })

  test('an agent without identity shows the robot icon', async ({ page, goToWithAuth }) => {
    const created = await admin.post('/api/autonomous-agents/organization/test_agents_org1', { title: 'Bare agent', persona: 'x', mcpServers: [], enabled: true })
    const requests: string[] = []
    page.on('request', request => { if (request.url().includes('/avatars/')) requests.push(request.url()) })
    await goToWithAuth('/agents/organization/test_agents_org1', 'test_agents_superadmin', asSuperAdmin)
    const row = page.getByTestId('autonomous-agent-list').getByRole('link').filter({ hasText: 'Bare agent' })
    await expect(row).toBeVisible({ timeout: 20000 })
    await expect(row.locator('img')).toHaveCount(0)
    await expect(row.getByTestId('agent-avatar-placeholder').locator('svg')).toBeVisible()
    expect(created.data.id).toBeTruthy()
    expect(requests).toEqual([])
  })

  test('an admin uploads an avatar', async ({ page, goToWithAuth }) => {
    const agent = await createEnrolledAgent({ title: 'Faced agent', persona: 'x', mcpServers: [], enabled: true })
    await goToWithAuth(`/agents/organization/test_agents_org1/agents/${agent.id}?view=configure`, 'test_agents_superadmin', asSuperAdmin)
    const field = page.getByTestId('agent-avatar-field')
    const preview = field.locator('img')
    await expect(preview).toHaveAttribute('src', AVATAR, { timeout: 20000 })
    // the generated avatar first, then the uploaded one-pixel image under the same URL: the preview is refreshed
    await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 20000 }).toBeGreaterThan(1)
    await field.locator('input[type=file]').setInputFiles({ name: 'face.png', mimeType: 'image/png', buffer: ONE_PIXEL_PNG })
    await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 20000 }).toBe(1)
    await expect(preview).toHaveAttribute('src', AVATAR)
  })
})
