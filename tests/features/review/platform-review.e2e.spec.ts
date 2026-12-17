/**
 * E2E test for the conversations of every account, on the superadmin's home page: listed under the platform's
 * rule (consent, not the org setting), narrowed by a filter, and opened from a pasted id.
 */
import { expect } from '@playwright/test'
import { test } from '../../fixtures/login.ts'
import { axiosAuth, clean, superAdmin } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'
import { runTurn, setReviewConsent } from '../../support/turn.ts'

const admin = await superAdmin
const user = await axiosAuth('test_agents_standalone')
const instructor = await axiosAuth('test_agents_org1_user', { org: 'test_agents_org1' })
const asSuperAdmin = { adminMode: true } as const
const settings = { quotas: { external: { unlimited: true, monthlyLimit: 0 } }, reviewPersonalAssistant: false }

test.describe('Superadmin conversations of every account', () => {
  test.beforeEach(async () => {
    await clean()
    await putMockSettings(admin, 'user/test_agents_standalone', settings)
    await putMockSettings(admin, 'organization/test_agents_org1', settings)
  })

  test('lists, filters and opens the threads of every account', async ({ page, goToWithAuth }) => {
    await setReviewConsent(user, true)
    const personal = (await runTurn(user, 'user/test_agents_standalone')).conversationId
    const agent = (await admin.post('/api/autonomous-agents/organization/test_agents_org1', {
      title: 'Audited',
      persona: 'x',
      mcpServers: [],
      enabled: true,
      instructors: [{ mode: 'member', type: 'user', id: 'test_agents_org1_user' }]
    })).data
    await runTurn(instructor, 'organization/test_agents_org1', 'hello', { agentId: agent.id })

    await goToWithAuth('/agents/admin', 'test_agents_superadmin', asSuperAdmin)
    const section = page.locator('#section-conversations')
    await expect(section.getByTestId('review-row')).toHaveCount(2, { timeout: 15000 })

    // narrowed to the configured agents' threads
    await section.getByRole('combobox', { name: 'Type' }).click({ force: true })
    await page.getByRole('option', { name: 'Configured agent' }).click()
    await expect(section.getByTestId('review-row')).toHaveCount(1)
    await expect(section.getByTestId('review-row')).toContainText('Audited')

    // a link with no conversation in it says so, rather than doing nothing
    await section.getByLabel('Conversation id or link').fill('https://x/agents/user/u/chat')
    await section.getByLabel('Conversation id or link').press('Enter')
    await expect(section.getByText('No conversation id in this input.')).toBeVisible()

    // a pasted agent-page link opens the thread, in its account
    await section.getByLabel('Conversation id or link').fill(`https://x/data-fair/agents-activity/agents/a1?view=history&conversation=${personal}`)
    await section.getByLabel('Conversation id or link').press('Enter')
    await expect(page).toHaveURL(new RegExp(`/agents/admin/user/test_agents_standalone/review/${personal}`))
    await expect(page.getByText('hello', { exact: true })).toBeVisible({ timeout: 10000 })
  })

  test('the header account picker still opens an account', async ({ page, goToWithAuth }) => {
    await goToWithAuth('/agents/admin', 'test_agents_superadmin', asSuperAdmin)
    // the header's picker comes first; the conversations section has a second one, as a filter
    await page.getByPlaceholder('Search an organization name').first().fill('test_agents_org1')
    await page.getByRole('option').first().click()
    await expect(page).toHaveURL(/\/agents\/admin\/organization\/test_agents_org1/)
  })
})
