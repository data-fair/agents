/**
 * stateful E2E tests of the compact list of a person's agents, the page data-fair's dashboard embeds.
 */

import { expect } from '@playwright/test'
import { test } from '../../fixtures/login.ts'
import { clean, superAdmin } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'

const admin = await superAdmin
const URL = '/agents/embed/agents-compact'
const AVATAR = '/simple-directory/api/avatars/user/client-'
const instructor = [{ mode: 'member', type: 'user', id: 'test_agents_org1_user' }]

const createAgent = async (over: Record<string, unknown> = {}) => {
  const agent = (await admin.post('/api/autonomous-agents/organization/test_agents_org1', { title: 'Probe', persona: 'x', mcpServers: [], enabled: true, ...over })).data
  await admin.post('/api/test-env/enrol-autonomous-agent', { agentId: agent.id, clientId: 'client-' + agent.id })
  return agent
}

// The messages the page sends to its host, collected where a host would hear them (the page is its own parent here).
const collectMessages = async (page: any) => {
  await page.addInitScript(() => {
    (window as any).__hostMessages = []
    window.addEventListener('message', (e) => {
      if (Array.isArray(e.data) && e.data[1] === 'custom' && e.data[2]?.type === 'agents-compact') (window as any).__hostMessages.push(e.data[2])
    })
  })
}
const messages = (page: any) => page.evaluate(() => (window as any).__hostMessages)

test.describe('Agents compact', () => {
  test.beforeEach(async () => {
    await clean()
    await putMockSettings(admin, 'organization/test_agents_org1')
  })

  test('lists the agents I may instruct with avatars and links', async ({ page, goToWithAuth }) => {
    const a = await createAgent({ title: 'Alpha agent', instructors: instructor })
    await createAgent({ title: 'Hidden agent' })
    await collectMessages(page)
    await goToWithAuth(URL, 'test_agents_org1_user', { org: 'test_agents_org1' })
    const items = page.getByTestId('agents-compact-item')
    await expect(items).toHaveCount(1, { timeout: 20000 })
    await expect(items.first()).toContainText('Alpha agent')
    await expect(items.first().locator('img')).toHaveAttribute('src', new RegExp(`^${AVATAR}${a.id}/avatar.png`))
    await expect(items.first()).toHaveAttribute('href', new RegExp(`/data-fair/agents-activity/agents/${a.id}$`))
    await expect(items.first()).toHaveAttribute('target', '_top')
    await expect(page.getByTestId('agents-compact-create')).toHaveCount(0)
    await expect.poll(() => messages(page)).toEqual([{ type: 'agents-compact', empty: false }])
  })

  test('shows follow-up badges to admins only', async ({ page, goToWithAuth }) => {
    const a = await createAgent({ title: 'Alpha agent', instructors: instructor })
    await admin.post('/api/test-env/task-run', { agentId: a.id, taskId: 'task-1', status: 'done', outcome: { status: 'needs-attention', summary: 'look' } })
    await goToWithAuth(URL, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await expect(page.getByTestId('agents-compact-follow-ups')).toContainText('1', { timeout: 20000 })
    await goToWithAuth(URL, 'test_agents_org1_user', { org: 'test_agents_org1' })
    await expect(page.getByTestId('agents-compact-item')).toHaveCount(1, { timeout: 20000 })
    await expect(page.getByTestId('agents-compact-follow-ups')).toHaveCount(0)
  })

  test('reports empty for a person with no agent', async ({ page, goToWithAuth }) => {
    await createAgent({ title: 'Hidden agent' })
    await collectMessages(page)
    await goToWithAuth(URL, 'test_agents_org1_user', { org: 'test_agents_org1' })
    await expect(page.getByTestId('agents-compact-empty')).toBeVisible({ timeout: 20000 })
    await expect.poll(() => messages(page)).toEqual([{ type: 'agents-compact', empty: true }])
  })

  test('offers creation only when the person may create', async ({ page, goToWithAuth }) => {
    // an org admin outside admin mode: the rollout gate is on, no creation, nothing to list
    await collectMessages(page)
    await goToWithAuth(URL, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await expect(page.getByTestId('agents-compact-empty')).toBeVisible({ timeout: 20000 })
    await expect(page.getByTestId('agents-compact-create')).toHaveCount(0)

    // a superadmin in admin mode is no member: its account is personal, which never offers creation.
    // (The positive case, the rule with the gate off or in admin mode, is can-create-agents.unit.spec.ts.)
    await goToWithAuth(URL, 'test_agents_superadmin', { adminMode: true })
    await expect(page.getByTestId('agents-compact-empty')).toBeVisible({ timeout: 20000 })
    await expect(page.getByTestId('agents-compact-create')).toHaveCount(0)
    await expect.poll(() => messages(page)).toEqual([{ type: 'agents-compact', empty: true }])
  })
})
