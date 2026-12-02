/**
 * stateful E2E test: which personal assistant answers. The back office names it (`back-office-assistant`,
 * as data-fair does); the `?agents=1` of earlier embedding components still means the back office; with
 * nothing named, the portal assistant. The client says, because the server cannot: the back office is a
 * path on the main portal's domain.
 */
import { expect } from '@playwright/test'
import { test } from '../../fixtures/login.ts'
import { axiosAuth, clean, superAdmin } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'

const admin = await superAdmin
const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' })

test.describe('The personal assistant of each office', () => {
  test.beforeEach(async () => {
    await clean()
    await putMockSettings(admin, 'organization/test_agents_org1')
  })

  for (const [query, expected] of [['', 'portal-assistant'], ['?agentId=back-office-assistant', 'back-office-assistant'], ['?agents=1', 'back-office-assistant']]) {
    test(`a chat opened with "${query || 'nothing'}" talks to ${expected}`, async ({ page, goToWithAuth }) => {
      await goToWithAuth(`/agents/organization/test_agents_org1/chat${query}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
      await page.getByTestId('agent-chat-input').locator('textarea:not([aria-hidden="true"])').fill('hello')
      await page.getByTestId('agent-chat-send').click()
      await expect(page.getByText('world', { exact: true })).toBeVisible({ timeout: 15000 })
      const threads = (await orgAdmin.get('/api/conversations/organization/test_agents_org1')).data.results
      expect(threads.map((t: any) => t.agentId)).toEqual([expected])
    })
  }
})
