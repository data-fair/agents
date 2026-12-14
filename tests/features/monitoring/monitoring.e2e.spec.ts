/**
 * stateful E2E tests, validate monitoring UI
 */

import { expect } from '@playwright/test'
import { test } from '../../fixtures/login.ts'
import { superAdmin, clean } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'

const owner = { type: 'user', id: 'test_agents_standalone' }

function dailyPeriod (daysAgo: number): string {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() - daysAgo)
  return `daily:${d.toISOString().slice(0, 10)}`
}

function monthlyPeriod (monthsAgo: number): string {
  const d = new Date()
  d.setUTCMonth(d.getUTCMonth() - monthsAgo)
  return `monthly:${d.toISOString().slice(0, 7)}`
}

test.describe('Monitoring UI', () => {
  test.beforeEach(async () => {
    await clean()
  })

  test('Shows per-user histogram with day selector', async ({ page, goToWithAuth }) => {
    const admin = await superAdmin
    await putMockSettings(admin, 'user/test_agents_standalone')

    await admin.post('/api/test-env/usage', { owner, userId: 'user-a', cost: 10, period: dailyPeriod(0) })

    await goToWithAuth('/agents/admin/user/test_agents_standalone', 'test_agents_superadmin', { adminMode: true })

    await page.locator('#section-activity').scrollIntoViewIfNeeded()
    await page.locator('#section-activity').getByRole('tab', { name: 'Per user' }).click()
    await expect(page.getByText('Per-user usage (last 7 days)')).toBeVisible()

    // Verify day selector buttons are present (7 days)
    const dayButtons = page.locator('.v-btn-toggle .v-btn')
    await expect(dayButtons).toHaveCount(7)
  })

  test('Shows one histogram, monthly or daily, stackable with a breakdown selector', async ({ page, goToWithAuth }) => {
    const admin = await superAdmin
    await putMockSettings(admin, 'user/test_agents_standalone')

    await admin.post('/api/test-env/usage', {
      owner,
      cost: 5,
      period: dailyPeriod(0),
      breakdown: { modelRole: { assistant: 5 } }
    })
    await admin.post('/api/test-env/usage', {
      owner,
      cost: 30,
      period: monthlyPeriod(0),
      breakdown: { modelRole: { assistant: 30 } }
    })

    await goToWithAuth('/agents/admin/user/test_agents_standalone', 'test_agents_superadmin', { adminMode: true })

    await page.locator('#section-activity').scrollIntoViewIfNeeded()
    // one chart at a time, its period picked like its breakdown
    await expect(page.locator('#section-activity canvas')).toHaveCount(1)
    await page.locator('#section-activity .v-select').filter({ hasText: 'Breakdown' }).click()
    await page.getByRole('option', { name: 'By model use' }).click()
    await expect(page.locator('#section-activity canvas')).toHaveCount(1)
    await expect(page.getByText('No data available')).toHaveCount(0)
    await page.locator('#section-activity .v-select').filter({ hasText: 'Period' }).click()
    await page.getByRole('option', { name: 'By day, last 30 days' }).click()
    await expect(page.locator('#section-activity canvas')).toHaveCount(1)
    await expect(page.getByText('No data available')).toHaveCount(0)
  })

  test('Shows the platform monitor with owner breakdown on the admin home', async ({ page, goToWithAuth }) => {
    const admin = await superAdmin
    await admin.post('/api/test-env/usage', { owner, cost: 5, period: dailyPeriod(0) })
    await admin.post('/api/test-env/usage', { owner, cost: 5, period: monthlyPeriod(0) })
    await admin.post('/api/test-env/usage', { owner: { type: 'organization', id: 'test_agents_org1' }, cost: 3, period: dailyPeriod(0) })
    await admin.post('/api/test-env/usage', { owner: { type: 'organization', id: 'test_agents_org1' }, cost: 3, period: monthlyPeriod(0) })

    await goToWithAuth('/agents/admin', 'test_agents_superadmin', { adminMode: true })

    await page.locator('#section-platform').scrollIntoViewIfNeeded()
    await expect(page.getByText('Platform monthly usage (12 months)')).toBeVisible()
    await expect(page.getByText('Platform daily usage (30 days)')).toBeVisible()
    await expect(page.locator('#section-platform canvas')).toHaveCount(2)

    // drilling down on one account keeps the same chart shape; accounts are listed by name, not id
    const selects = page.locator('#section-platform .v-select')
    await selects.nth(1).click()
    await expect(page.getByRole('option', { name: 'Test Organization 1' })).toBeVisible()
    await page.getByRole('option', { name: 'Test Standalone' }).click()
    await expect(page.locator('#section-platform canvas')).toHaveCount(2)
  })

  test('Shows no data message when empty', async ({ page, goToWithAuth }) => {
    const admin = await superAdmin
    await putMockSettings(admin, 'user/test_agents_standalone')

    await goToWithAuth('/agents/admin/user/test_agents_standalone', 'test_agents_superadmin', { adminMode: true })

    await page.locator('#section-activity').scrollIntoViewIfNeeded()
    // Both histograms should show no data
    const noDataMessages = page.getByText('No data available')
    await expect(noDataMessages.first()).toBeVisible()
  })
})
