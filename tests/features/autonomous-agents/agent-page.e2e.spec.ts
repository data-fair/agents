/**
 * stateful E2E tests of an autonomous agent's admin page: the one place an agent is edited.
 */

import { expect, type Page } from '@playwright/test'
import { test } from '../../fixtures/login.ts'
import { clean, superAdmin } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'
import { startMcpFixture } from '../../support/mcp-fixture.ts'

const admin = await superAdmin
const asSuperAdmin = { adminMode: true } as const

const createAgent = async (over: any = {}) => {
  const created = await admin.post('/api/autonomous-agents/organization/test_agents_org1', {
    title: 'Page agent', persona: 'You answer briefly.', mcpServers: [], enabled: true, ...over
  })
  return created.data.id as string
}

const pageUrl = (agentId: string, query = '') => `/agents/organization/test_agents_org1/agents/${agentId}${query}`
const getAgent = async (agentId: string) => (await admin.get(`/api/autonomous-agents/organization/test_agents_org1/${agentId}`)).data
// The Save of the configuration block, in its top bar rather than below the form.
/** An option of the security tab's route for changes (the destructive route offers the same two). */
const changesRoute = (page: Page, option: string) =>
  page.getByRole('radiogroup', { name: 'Changes' }).getByRole('radio', { name: option })
const saveButton = (page: Page) => page.locator('#autonomous-agent-configuration .v-card').getByRole('button', { name: 'Save' })
const deleteFromHeader = async (page: Page) => {
  await page.getByTestId('autonomous-agent-actions').click({ timeout: 20000 })
  await page.getByTestId('autonomous-agent-delete').click()
  await expect(page.getByRole('dialog')).toContainText('Delete the autonomous agent, its conversations, its tasks and its identity?')
  await page.getByTestId('autonomous-agent-delete-confirm').click()
}
const daily = { type: 'daily', month: '*', dayOfWeek: '*', dayOfMonth: '*', hour: 8, minute: 0, timeZone: 'Europe/Paris' }
/** A task run, seeded and waited to its end as history.e2e.spec.ts does it. */
const seedRun = async (agentId: string) => {
  const base = `/api/autonomous-agents/organization/test_agents_org1/${agentId}`
  const task = (await admin.post(`${base}/tasks`, { title: 'Greeting', prompt: 'hello', scheduling: [daily] })).data
  const runId = (await admin.post(`${base}/tasks/${task.id}/run`)).data.runId as string
  for (let i = 0; i < 150; i++) {
    if ((await admin.get(`${base}/runs/${runId}`)).data.status !== 'running') return runId
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('run never ended')
}

test.describe('Autonomous agent page', () => {
  test.beforeEach(async () => {
    await clean()
    await putMockSettings(admin, 'organization/test_agents_org1')
  })

  test('the org page lists the agent as a link to its page', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    await goToWithAuth('/agents/organization/test_agents_org1', 'test_agents_superadmin', asSuperAdmin)
    await page.getByTestId('autonomous-agent-list').getByRole('link', { name: /Page agent/ }).click({ timeout: 20000 })

    await expect(page).toHaveURL(new RegExp(`/agents/organization/test_agents_org1/agents/${agentId}`))
    // The form is loaded from the stored agent, not merely rendered empty.
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Page agent', { timeout: 20000 })
  })

  test('the page opens pre-filled, and an edited persona is saved and survives a reload', { tag: '@smoke' }, async ({ page, goToWithAuth }) => {
    // What only e2e can show: that the page actually loads the stored values into the form. The dangerous
    // half — that the body it builds keeps every writable field, nhi included — is pinned
    // deterministically in edit-draft.unit.spec.ts, including a guard that fails if the write-req
    // schema gains a property the form does not carry.
    const agentId = await createAgent({ approvalRoutes: { write: 'reviewer+person' } })
    await admin.post('/api/test-env/enrol-autonomous-agent', { agentId })
    await goToWithAuth(pageUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    const persona = page.getByRole('textbox', { name: 'Persona' })
    await expect(persona).toHaveValue('You answer briefly.', { timeout: 20000 })
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Page agent')
    // The client id is never shown: the enrolment travels in the draft, and the save below keeps it.
    await expect(page.getByRole('textbox', { name: 'Client id' })).toHaveCount(0)
    // The stored approval routes, not just the fields: a form that dropped them would reset them on save.
    await page.getByTestId('autonomous-agent-config-tab-security').click()
    await expect(changesRoute(page, 'Reviewed, then confirmed by a person')).toBeChecked()
    await page.getByTestId('autonomous-agent-config-tab-mission').click()
    // A loaded agent is clean: the Save below is caused by the edit, not by a spurious diff.
    await expect(page.getByRole('button', { name: 'Save' })).toBeHidden()

    await persona.fill('You answer at length.')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('button', { name: 'Save' })).toBeHidden({ timeout: 10000 })
    const saved = (await admin.get(`/api/autonomous-agents/organization/test_agents_org1/${agentId}`)).data
    expect(saved.persona).toBe('You answer at length.')
    expect(saved.nhi?.clientId).toBe('dev-fixture-nhi')
    expect(saved.approvalRoutes.write).toBe('reviewer+person')
    // The saved agent is the new baseline, and a further edit is still noticed.
    await persona.fill('You answer in French.')
    await expect(page.getByRole('button', { name: 'Save' })).toBeVisible()
    await persona.fill('You answer at length.')
    await expect(page.getByRole('button', { name: 'Save' })).toBeHidden()

    await page.reload()
    await expect(page.getByRole('textbox', { name: 'Persona' })).toHaveValue('You answer at length.', { timeout: 20000 })
    await expect(page.getByRole('button', { name: 'Save' })).toBeHidden()
  })

  test('activity deep links', async ({ page, goToWithAuth }) => {
    // What a notification url relies on (api/src/autonomous-agents/page-url.ts): `?tab=tasks`, and the
    // earlier `?tab=history&run=…`, redirected to the run's own page.
    const agentId = await createAgent()
    await admin.post('/api/test-env/enrol-autonomous-agent', { agentId })
    const runId = await seedRun(agentId)

    await goToWithAuth(pageUrl(agentId, `?tab=history&run=${runId}`), 'test_agents_superadmin', asSuperAdmin)
    await expect(page).toHaveURL(new RegExp(`/agents/${agentId}/runs/${runId}$`), { timeout: 20000 })
    await expect(page.getByTestId('task-run-view')).toContainText('Greeting', { timeout: 20000 })

    await goToWithAuth(pageUrl(agentId, '?tab=tasks'), 'test_agents_superadmin', asSuperAdmin)
    const activity = page.locator('#autonomous-agent-activity')
    await expect(activity.getByRole('tab', { name: 'Scheduled tasks' })).toHaveAttribute('aria-selected', 'true', { timeout: 20000 })
    // the configuration is there too, above
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Page agent')

    // one level of tabs, and the query follows a tab change, so a reload or a shared link keeps it
    await activity.getByRole('tab', { name: 'Task runs' }).click()
    await expect(page).toHaveURL(/tab=runs/)
    await expect(activity.getByTestId('agent-run')).toHaveCount(1)
    // the earlier name of that tab still opens it
    await goToWithAuth(pageUrl(agentId, '?tab=history'), 'test_agents_superadmin', asSuperAdmin)
    await expect(activity.getByRole('tab', { name: 'Task runs' })).toHaveAttribute('aria-selected', 'true', { timeout: 20000 })
  })

  test('header toggle keeps unsaved edits', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    await goToWithAuth(pageUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    const persona = page.getByRole('textbox', { name: 'Persona' })
    await persona.fill('You answer at length.', { timeout: 20000 })

    // The switch saves on its own, from the stored agent: the persona edit is not saved with it.
    const enabled = page.getByTestId('autonomous-agent-enabled').getByRole('checkbox')
    await expect(enabled).toBeChecked()
    await enabled.click()
    await expect.poll(async () => (await getAgent(agentId)).enabled, { timeout: 10000 }).toBe(false)
    expect((await getAgent(agentId)).persona).toBe('You answer briefly.')
    await expect(enabled).not.toBeChecked()

    // ...and the re-read agent does not drop the unsaved edit.
    await expect(persona).toHaveValue('You answer at length.')
    await saveButton(page).click()
    await expect(saveButton(page)).toBeHidden({ timeout: 10000 })
    const saved = await getAgent(agentId)
    expect(saved.persona).toBe('You answer at length.')
    // the configuration's save does not revert the header's toggle
    expect(saved.enabled).toBe(false)
  })

  test('deleting an autonomous agent', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    await goToWithAuth(pageUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    await deleteFromHeader(page)
    await expect(page).toHaveURL(/\/agents\/organization\/test_agents_org1$/, { timeout: 20000 })
    await expect(admin.get(`/api/autonomous-agents/organization/test_agents_org1/${agentId}`)).rejects.toMatchObject({ status: 404 })
  })

  test('deleting an autonomous agent whose identity the directory refuses to delete', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    await admin.post('/api/test-env/enrol-autonomous-agent', { agentId })
    await goToWithAuth(pageUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    // The DELETE must actually reach the directory, which (file storage in dev) refuses it — and only
    // after the agent's own DELETE.
    const order: string[] = []
    page.on('request', req => {
      if (req.method() !== 'DELETE') return
      const path = new URL(req.url()).pathname
      if (path === '/simple-directory/api/organizations/test_agents_org1/nhis/dev-fixture-nhi') order.push('identity')
      else if (path.endsWith(`/api/autonomous-agents/organization/test_agents_org1/${agentId}`)) order.push('agent')
    })
    const removal = page.waitForRequest(req => req.method() === 'DELETE' &&
      new URL(req.url()).pathname === '/simple-directory/api/organizations/test_agents_org1/nhis/dev-fixture-nhi')
    await deleteFromHeader(page)
    await removal
    expect(order).toEqual(['agent', 'identity'])
    await expect(page.locator('.v-snackbar').filter({ hasText: 'identity' })).toBeVisible({ timeout: 10000 })
    // the agent itself is deleted all the same
    await expect(page).toHaveURL(/\/agents\/organization\/test_agents_org1$/, { timeout: 20000 })
    await expect(admin.get(`/api/autonomous-agents/organization/test_agents_org1/${agentId}`)).rejects.toMatchObject({ status: 404 })
  })

  test('a failing agent deletion leaves its identity alone', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    await admin.post('/api/test-env/enrol-autonomous-agent', { agentId })
    const directoryDeletes: string[] = []
    page.on('request', req => {
      if (req.method() === 'DELETE' && req.url().includes('/simple-directory/')) directoryDeletes.push(req.url())
    })
    await page.route(`**/api/autonomous-agents/organization/test_agents_org1/${agentId}`, async route => {
      if (route.request().method() !== 'DELETE') return route.continue()
      await route.fulfill({ status: 500, json: { message: 'boom' } })
    })
    await goToWithAuth(pageUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    await deleteFromHeader(page)
    await expect(page.locator('.v-snackbar').filter({ hasText: /boom|delete/i })).toBeVisible({ timeout: 10000 })
    await expect(page).toHaveURL(new RegExp(`/agents/${agentId}`))
    expect(directoryDeletes).toEqual([])
    expect((await getAgent(agentId)).nhi?.clientId).toBe('dev-fixture-nhi')
  })

  test('an unknown agent says so instead of leaving the page blank', async ({ page, goToWithAuth }) => {
    await goToWithAuth(pageUrl('no-such-agent'), 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByTestId('autonomous-agent-unavailable')).toContainText('does not exist', { timeout: 20000 })
  })

  test('configuration is split in tabs with save in the bar', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    await goToWithAuth(pageUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    for (const key of ['mission', 'tools', 'security', 'memory']) {
      await expect(page.getByTestId(`autonomous-agent-config-tab-${key}`)).toBeVisible({ timeout: 20000 })
    }
    await page.getByRole('textbox', { name: 'Persona' }).fill('You answer at length.')
    await expect(saveButton(page)).toBeEnabled()

    // One draft across the tabs: the persona edited in Mission is saved with the route picked in Security.
    await page.getByTestId('autonomous-agent-config-tab-security').click()
    await expect(page).toHaveURL(/config=security/)
    await changesRoute(page, 'Reviewed, then confirmed by a person').check()
    await saveButton(page).click()
    await expect(saveButton(page)).toBeHidden({ timeout: 10000 })
    const saved = await getAgent(agentId)
    expect(saved.approvalRoutes).toEqual({ write: 'reviewer+person', destructive: 'reviewer+person' })
    expect(saved.persona).toBe('You answer at length.')

    // The kill switch is not part of the form, in any tab (the hidden ones included): it is in the header.
    await expect(page.locator('#autonomous-agent-configuration').getByRole('checkbox', { name: 'Enabled', exact: true, includeHidden: true })).toHaveCount(0)
    // The organization's own roles are offered (read from simple-directory), the default selected.
    const role = page.getByRole('combobox', { name: 'Role in the organization' })
    await expect(role).toHaveValue('user')
    await role.click({ force: true })
    await expect(page.getByRole('option', { name: 'admin' })).toBeVisible()
    await expect(page.getByRole('option', { name: 'user' })).toBeVisible()
  })

  test('the mission tab edits the persona and the instructions directly', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent({ approvalRoutes: { write: 'reviewer', destructive: 'reviewer' } })
    await goToWithAuth(pageUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByTestId('autonomous-agent-config-tab-mission')).toHaveText('Mission', { timeout: 20000 })
    const persona = page.getByRole('textbox', { name: 'Persona' })
    await expect(persona).toHaveValue('You answer briefly.')
    // Examples are a starting point offered at creation only: once created, the agent's own text is edited.
    await expect(page.getByTestId('autonomous-agent-example')).toHaveCount(0)

    await persona.fill('My very own persona.')
    await page.getByRole('textbox', { name: 'Instructions' }).fill('Check the datasets every morning.')
    await saveButton(page).click()
    await expect(saveButton(page)).toBeHidden({ timeout: 10000 })
    const saved = await getAgent(agentId)
    expect(saved.persona).toBe('My very own persona.')
    expect(saved.instructions).toBe('Check the datasets every morning.')
    expect(saved.approvalRoutes).toEqual({ write: 'reviewer', destructive: 'reviewer' })
  })

  test('identity sync failure is reported', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    await admin.post('/api/test-env/enrol-autonomous-agent', { agentId })
    await goToWithAuth(pageUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    await page.getByRole('textbox', { name: 'Name' }).fill('Renamed agent', { timeout: 20000 })
    // The PATCH must actually reach the directory, which (file storage in dev) refuses it.
    const patch = page.waitForRequest(req => req.method() === 'PATCH' &&
      new URL(req.url()).pathname === '/simple-directory/api/organizations/test_agents_org1/nhis/dev-fixture-nhi')
    await saveButton(page).click()
    expect((await patch).postDataJSON()).toEqual({ name: 'Renamed agent (autonomous agent)' })

    const alert = page.getByTestId('autonomous-agent-identity-sync-error')
    await expect(alert).toBeVisible({ timeout: 10000 })
    await expect(alert).toContainText('the new name')
    // the agent itself is saved: the divergence is accepted, and said
    const saved = await getAgent(agentId)
    expect(saved.title).toBe('Renamed agent')
    expect(saved.nhi?.clientId).toBe('dev-fixture-nhi')
  })

  test('an agent stored with empty instructions has a working page', async ({ page, goToWithAuth }) => {
    // The blank example has no instructions: a stored '' once read as a permanent unsaved change, and the
    // leave guard then made every link on the page inert.
    const agentId = await createAgent({ instructions: '' })
    await goToWithAuth(pageUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Page agent', { timeout: 20000 })
    await expect(saveButton(page)).toBeHidden()

    await page.getByTestId('autonomous-agent-config-tab-tools').click()
    await expect(page.getByText('External MCP servers')).toBeVisible()
    await page.getByTestId('autonomous-agent-config-tab-mission').click()
    await page.getByRole('textbox', { name: 'Persona' }).fill('You answer at length.')
    await saveButton(page).click()
    await expect(saveButton(page)).toBeHidden({ timeout: 10000 })
    expect((await getAgent(agentId)).persona).toBe('You answer at length.')
  })

  test('the tools tab offers the opt-in skills of the agent\'s servers, and a picked one is saved', async ({ page, goToWithAuth }) => {
    // dev-review-mcp is the dev MCP process over the fixture: skills closures and templates (always), closure-report (opt-in)
    const agentId = await createAgent({ mcpServers: [{ serverId: 'dev-review-mcp' }] })
    await goToWithAuth(pageUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    await page.getByTestId('autonomous-agent-config-tab-tools').click({ timeout: 20000 })
    const picker = page.getByRole('combobox', { name: 'Opt-in skills' })
    await picker.click()
    const options = page.getByRole('listbox', { name: 'Opt-in skills' }).getByRole('option')
    await expect(options).toHaveText(['closure-report'], { timeout: 10000 })
    await options.first().click()
    await page.keyboard.press('Escape')
    await saveButton(page).click()
    await expect(saveButton(page)).toBeHidden({ timeout: 10000 })
    expect((await getAgent(agentId)).activatedSkills).toEqual(['closure-report'])
  })

  test('the opt-in skills picker lists a name two servers publish once, and an unavailable name as unavailable', async ({ page, goToWithAuth }) => {
    // dev-review-mcp (the dev MCP process) and dev-public-mcp (the fixture) both publish closure-report
    const fixture = await startMcpFixture(Number(process.env.MCP_FIXTURE_PORT))
    try {
      const agentId = await createAgent({ mcpServers: [{ serverId: 'dev-review-mcp' }, { serverId: 'dev-public-mcp' }], activatedSkills: ['retired-skill'] })
      await goToWithAuth(pageUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
      await page.getByTestId('autonomous-agent-config-tab-tools').click({ timeout: 20000 })
      await page.getByRole('combobox', { name: 'Opt-in skills' }).click()
      const options = page.getByRole('listbox', { name: 'Opt-in skills' }).getByRole('option')
      await expect(options).toHaveCount(2, { timeout: 10000 })
      await expect(options).toHaveText(['closure-report', 'retired-skill (unavailable)'])
    } finally {
      await fixture.close()
    }
  })

  test('a non-admin instructor is told to use the chat panel, and can post to the agent from the chat', async ({ page, goToWithAuth }) => {
    // The capability the cross-account instructor grant exists for, on the same chat every other
    // person uses (the server side: runtime.api.spec.ts).
    const agentId = await createAgent({ instructors: [{ mode: 'member', type: 'user', id: 'test_agents_org1_user' }] })
    // An unenrolled agent refuses every turn; dev cannot complete a real enrolment.
    await admin.post('/api/test-env/enrol-autonomous-agent', { agentId })
    await goToWithAuth(pageUrl(agentId), 'test_agents_org1_user', { org: 'test_agents_org1' })
    await expect(page.getByTestId('chat-panel-notice')).toContainText('open the chat panel', { timeout: 20000 })
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveCount(0)

    // The chat the panel loads, with this agent picked.
    await page.goto(`/agents/organization/test_agents_org1/chat?agentId=${agentId}&agents=1`)
    await page.getByTestId('agent-chat-input').waitFor({ state: 'visible', timeout: 20000 })
    await expect(page.getByTestId('agent-chat-error')).toBeHidden()
    await page.getByTestId('agent-chat-input').locator('textarea:not([aria-hidden="true"])').fill('hello')
    await page.getByTestId('agent-chat-send').click()
    await expect(page.getByTestId('agent-chat-transcript')).toContainText('world', { timeout: 15000 })
  })

  // Enrolling waits for unsaved edits: autonomous-agents.e2e.spec.ts, on its unenrolled-agent test.
})
