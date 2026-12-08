/**
 * E2E for the org-admin self-service config form (OrgConfigSection), which
 * writes PUT /api/settings/:type/:id/org: role mapping picked from the merged
 * catalog, per-profile credit quotas, input moderation and personal-assistant review.
 *
 * The org admin is logged straight into the organization account: the page
 * checks the role of the session's current account.
 */

import { expect, type Page } from '@playwright/test'
import { test } from '../../fixtures/login.ts'
import { clean, superAdmin } from '../../support/axios.ts'
import { putSettings } from '../../support/settings.ts'

// the form is split in tabs (quotas / moderation and review / models)
const openTab = (page: Page, name: string) => page.locator('#configuration').getByRole('tab', { name }).click()

const seedProviderAndModel = async () => {
  const admin = await superAdmin
  // superadmin-owned half only: the org half is what the form under test writes
  await putSettings(admin, 'organization/test_agents_org1', {
    providers: [{ id: 'mock-provider', type: 'mock', name: 'Mock Provider', enabled: true }],
    models: [{
      model: { id: 'mock-model', name: 'Mock Model', provider: { type: 'mock', name: 'Mock Provider', id: 'mock-provider' } },
      usage: ['assistant', 'summarizer', 'moderator'],
      inputPricePerMillion: 0,
      outputPricePerMillion: 0
    }]
  })
}

test.describe('Org admin config UI', () => {
  test.beforeEach(async () => {
    await clean()
  })

  test('maps a role from the catalog, sets a profile quota, toggles personal-assistant review and persists', async ({ page, goToWithAuth }) => {
    await seedProviderAndModel()

    await goToWithAuth('/agents/organization/test_agents_org1', 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await expect(page.getByRole('tab', { name: 'Model per use' })).toBeVisible({ timeout: 15000 })
    await page.waitForTimeout(800)

    // A stored config must load clean, otherwise the Save clicked below could
    // "succeed" without the edits having registered.
    await expect(page.getByRole('button', { name: 'Save' })).not.toBeVisible()

    // A per-profile credit quota, shown against the account-wide allowance
    // (unlimited in dev: DEFAULT_CREDITS=-1)
    await expect(page.getByText('Account global limit: unlimited.')).toBeVisible()
    await page.getByRole('spinbutton', { name: 'Each contributor - Per month' }).fill('42')
    // Each autonomous agent's own line: limited by default even where the stored quotas predate it, and editable
    const agentLimit = page.getByRole('spinbutton', { name: 'Each autonomous agent - Per month' })
    await expect(agentLimit).toHaveValue('2500')
    await agentLimit.fill('300')
    // The pool's 0 is "no cap" on the server: shown as unlimited, so "0 = no access" holds for every row.
    // Unchecking it gives a starting cap to edit.
    const poolUnlimited = page.getByRole('checkbox', { name: 'All anonymous and external users together - Unlimited' })
    await expect(poolUnlimited).toBeChecked()
    await poolUnlimited.click()
    const poolLimit = page.getByRole('spinbutton', { name: 'All anonymous and external users together - Per month' })
    await expect(poolLimit).toHaveValue('1000')
    await poolLimit.fill('800')

    // Model mapping comes last: the defaults are the recommended choice
    await openTab(page, 'Model per use')
    await expect(page.getByText('Leave the uses empty for the default models')).toBeVisible()

    // An unmapped role shows the model it falls back to, so leaving it empty
    // does not read as missing information
    await expect(page.getByRole('combobox', { name: 'Assistant' })).toHaveAttribute('placeholder', 'Default: Global Mock Model (Global Mock)')
    await expect(page.getByRole('combobox', { name: 'Moderator' })).toHaveAttribute('placeholder', 'Default: Global Mock Model (Global Mock)')

    // Map the assistant role through the catalog-backed autocomplete: the option
    // list proves GET /api/catalog/organization/test_agents_org1?usage=assistant answered.
    await page.getByRole('combobox', { name: 'Assistant' }).click()
    await expect(page.getByRole('option', { name: 'Global Mock Model (Global Mock)' })).toBeVisible()
    await page.getByRole('option', { name: 'Mock Model (Mock Provider)' }).click()

    // And the personal-assistant review switch
    await openTab(page, 'Moderation and conversation review')
    await page.getByText('Review personal assistant conversations').click()

    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Changes have been saved')).toBeVisible()

    // Reload: everything round-trips and the form is clean again
    await page.reload()
    await expect(page.getByRole('tab', { name: 'Model per use' })).toBeVisible({ timeout: 15000 })
    // The stored ref is matched against the freshly fetched catalog and shown as
    // the autocomplete's selection (a slot, not the input's value).
    await expect(page.getByRole('spinbutton', { name: 'Each contributor - Per month' })).toHaveValue('42')
    await expect(page.getByRole('spinbutton', { name: 'Each autonomous agent - Per month' })).toHaveValue('300')
    await expect(page.getByRole('spinbutton', { name: 'All anonymous and external users together - Per month' })).toHaveValue('800')
    await openTab(page, 'Model per use')
    await expect(page.getByText('Mock Model (Mock Provider)')).toBeVisible()
    await openTab(page, 'Moderation and conversation review')
    await expect(page.getByRole('checkbox', { name: 'Review personal assistant conversations' })).toBeChecked()
    await page.waitForTimeout(800)
    await expect(page.getByRole('button', { name: 'Save' })).not.toBeVisible()
  })

  // Regression (moved here from settings.e2e.spec.ts when `reviewPersonalAssistant` moved
  // from the superadmin form to this one): sections that are `required` but
  // conditionally hidden get pruned by vjsf on the first edit, which used to
  // raise a global "required information" error the moment an unrelated,
  // always-visible switch was toggled on an otherwise empty config.
  // The same edit then checks that Cancel discards it after confirmation.
  test('Toggling review on an empty config raises no required error, and Cancel discards it', async ({ page, goToWithAuth }) => {
    await goToWithAuth('/agents/organization/test_agents_org1', 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await expect(page.getByRole('tab', { name: 'Model per use' })).toBeVisible({ timeout: 15000 })

    await openTab(page, 'Moderation and conversation review')
    await page.getByText('Review personal assistant conversations').click()
    await expect(page.getByRole('checkbox', { name: 'Review personal assistant conversations' })).toBeChecked()
    // the pruning (and the error it raised) happens once vjsf settles after the edit
    await page.waitForTimeout(500)

    await expect(page.getByText('required information')).not.toBeVisible()
    await expect(page.getByRole('button', { name: 'Save' })).toBeEnabled()

    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('button', { name: 'Discard changes', exact: true }).click()

    await expect(page.getByRole('checkbox', { name: 'Review personal assistant conversations' })).not.toBeChecked()
    await expect(page.getByRole('button', { name: 'Save' })).not.toBeVisible()
  })

  // A personal account is its own admin, and the quotas form hides the two
  // org-only profiles there (`context.accountType`), which vjsf then prunes
  // from the body — the endpoint must still accept it.
  test('a personal account can save its own config', async ({ page, goToWithAuth }) => {
    await goToWithAuth('/agents/user/test_agents_standalone', 'test_agents_standalone')
    await expect(page.getByRole('tab', { name: 'Model per use' })).toBeVisible({ timeout: 15000 })
    await expect(page.getByRole('cell', { name: 'Each admin', exact: true })).toBeVisible()
    await expect(page.getByRole('cell', { name: 'Each contributor', exact: true })).not.toBeVisible()

    await openTab(page, 'Moderation and conversation review')
    await page.getByText('Review personal assistant conversations').click()
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Changes have been saved')).toBeVisible()

    await page.reload()
    await expect(page.getByRole('tab', { name: 'Model per use' })).toBeVisible({ timeout: 15000 })
    await openTab(page, 'Moderation and conversation review')
    await expect(page.getByRole('checkbox', { name: 'Review personal assistant conversations' })).toBeChecked()
    await page.waitForTimeout(800)
    await expect(page.getByRole('button', { name: 'Save' })).not.toBeVisible()
  })

  test('a non-admin member is pointed to the chat panel', async ({ page, goToWithAuth }) => {
    await goToWithAuth('/agents/organization/test_agents_org1', 'test_agents_org1_user', { org: 'test_agents_org1' })
    await expect(page.getByTestId('chat-panel-notice')).toBeVisible({ timeout: 15000 })
    await expect(page.getByRole('tab', { name: 'Model per use' })).toHaveCount(0)
  })
})
