/**
 * stateful E2E tests of an autonomous agent's page: chat first, a right menu of views by role, its
 * configuration in place (the one place an agent is edited), its runs and their follow-ups.
 */

import { expect, type Page } from '@playwright/test'
import { test } from '../../fixtures/login.ts'
import { axiosAuth, clean, superAdmin } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'
import { turnOverSocket } from '../../../dev/socket-turn.ts'
import { describeScheduling } from '../../../shared/task-schedule.ts'

const admin = await superAdmin
const asSuperAdmin = { adminMode: true } as const
const asOrgUser = { org: 'test_agents_org1' } as const

const createAgent = async (over: any = {}) => {
  const created = await admin.post('/api/autonomous-agents/organization/test_agents_org1', {
    title: 'Page agent', persona: 'You answer briefly.', mcpServers: [], enabled: true, ...over
  })
  return created.data.id as string
}
/** An agent the chat can talk to: an unenrolled one refuses every turn, and dev cannot complete a real enrolment. */
const createEnrolled = async (over: any = {}) => {
  const agentId = await createAgent(over)
  await admin.post('/api/test-env/enrol-autonomous-agent', { agentId })
  return agentId
}

const agentBase = (agentId: string) => `/api/autonomous-agents/organization/test_agents_org1/${agentId}`
const pageUrl = (agentId: string, query = '') => `/agents/organization/test_agents_org1/agents/${agentId}${query}`
const configureUrl = (agentId: string) => pageUrl(agentId, '?view=configure')
const getAgent = async (agentId: string) => (await admin.get(agentBase(agentId))).data
/** An option of the security tab's route for changes (the destructive route offers the same two). */
const changesRoute = (page: Page, option: string) =>
  page.getByRole('radiogroup', { name: 'Changes' }).getByRole('radio', { name: option })
// The Save of the configuration block, in its top bar rather than below the form.
const saveButton = (page: Page) => page.locator('#autonomous-agent-configuration .v-card').getByRole('button', { name: 'Save' })
const menuItem = (page: Page, key: string) => page.getByTestId(`agent-menu-${key}`)
const deleteFromMenu = async (page: Page) => {
  await menuItem(page, 'delete').click({ timeout: 20000 })
  await expect(page.getByRole('dialog')).toContainText('Delete the autonomous agent, its conversations, its tasks and its identity?')
  await page.getByTestId('autonomous-agent-delete-confirm').click()
}
const daily = { type: 'daily', month: '*', dayOfWeek: '*', dayOfMonth: '*', hour: 8, minute: 0, timeZone: 'Europe/Paris' }
/** A task run, seeded and waited to its end as history.e2e.spec.ts does it. */
const seedRun = async (agentId: string) => {
  const base = agentBase(agentId)
  const task = (await admin.post(`${base}/tasks`, { title: 'Greeting', prompt: 'hello', scheduling: [daily] })).data
  const runId = (await admin.post(`${base}/tasks/${task.id}/run`)).data.runId as string
  for (let i = 0; i < 150; i++) {
    if ((await admin.get(`${base}/runs/${runId}`)).data.status !== 'running') return runId
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('run never ended')
}
/** A finished task run that needs attention: an open follow-up, of a task that exists. */
const seedFollowUp = async (agentId: string, outcome = { status: 'needs-attention', summary: 'Two datasets are stale' }) => {
  const task = (await admin.post(`${agentBase(agentId)}/tasks`, { title: 'Weekly check', prompt: 'check the datasets', scheduling: [daily] })).data
  const run = (await admin.post('/api/test-env/task-run', {
    agentId,
    taskId: task.id,
    taskTitle: 'Weekly check',
    status: 'done',
    prompt: 'check the datasets',
    parts: [{ type: 'text', text: 'Two datasets are stale.' }],
    outcome,
    endedAt: new Date().toISOString()
  })).data
  return run.id as string
}
/** On the agent's page, on that run, whatever the order of the query's parameters. */
const expectRunView = async (page: Page, agentId: string, runId: string) => {
  await expect.poll(() => {
    const url = new URL(page.url())
    return [url.pathname.endsWith(`/agents/${agentId}`), url.searchParams.get('view'), url.searchParams.get('run')]
  }, { timeout: 20000 }).toEqual([true, 'run', runId])
}
/** The breadcrumbs the page sends its host; standalone, it logs them (ui/src/utils/breadcrumbs.ts). */
const watchBreadcrumbs = (page: Page) => {
  const sent: { text: string, to?: string }[][] = []
  page.on('console', async (msg) => {
    if (msg.text().startsWith('Breadcrumbs:')) sent.push(await msg.args()[1].jsonValue())
  })
  return sent
}
const sendMessage = async (page: Page, text: string) => {
  const input = page.getByTestId('agent-chat-input')
  await input.waitFor({ state: 'visible', timeout: 20000 })
  await input.locator('textarea:not([aria-hidden="true"])').fill(text)
  await page.getByTestId('agent-chat-send').click()
}

test.describe('Autonomous agent page', () => {
  test.beforeEach(async () => {
    await clean()
    await putMockSettings(admin, 'organization/test_agents_org1')
  })

  test('an instructor sees chat, conversations and profile only', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled({ instructors: [{ mode: 'member', type: 'user', id: 'test_agents_org1_user' }] })
    await admin.post(`${agentBase(agentId)}/tasks`, { title: 'Morning digest', prompt: 'hello', scheduling: [daily] })
    const breadcrumbs = watchBreadcrumbs(page)
    await goToWithAuth(pageUrl(agentId), 'test_agents_org1_user', asOrgUser)

    // chat first, in the main area
    await expect(page.getByTestId('agent-chat-input')).toBeVisible({ timeout: 20000 })
    await expect(page.getByTestId('agent-page-header')).toContainText('Page agent')
    // the agents list of the host is for admins: no link to it
    await expect.poll(() => breadcrumbs.at(-1)).toEqual([{ text: 'Agents' }, { text: 'Page agent' }])
    await expect(page.getByTestId('agent-page-header').getByTestId('agent-avatar')).toBeVisible()
    for (const key of ['new', 'conversations', 'profile']) await expect(menuItem(page, key)).toBeVisible()
    for (const key of ['tasks', 'runs', 'configure', 'delete']) await expect(menuItem(page, key)).toHaveCount(0)
    await expect(page.getByTestId('autonomous-agent-enabled')).toHaveCount(0)

    // the profile says what the agent is for, its planned tasks in plain words
    await menuItem(page, 'profile').click()
    await expect(page).toHaveURL(/view=profile/)
    const profile = page.getByTestId('agent-profile')
    await expect(profile).toContainText('You answer briefly.')
    await expect(profile).toContainText('Morning digest')
    await expect(profile).toContainText(describeScheduling([daily as any], 'en'))

    // their own conversations, not the organization's
    await menuItem(page, 'conversations').click()
    await expect(page).toHaveURL(/view=conversations/)
    await expect(page.getByTestId('agent-conversations')).toBeVisible()
    await expect(page.getByTestId('agent-conversations-review')).toHaveCount(0)

    // an admin view asked by url falls back to the chat
    await goToWithAuth(configureUrl(agentId), 'test_agents_org1_user', asOrgUser)
    await expect(page.getByTestId('agent-chat-input')).toBeVisible({ timeout: 20000 })
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveCount(0)
  })

  test('an admin sees every item and configures in place', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled()
    const breadcrumbs = watchBreadcrumbs(page)
    await goToWithAuth(pageUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    for (const key of ['new', 'conversations', 'tasks', 'runs', 'profile', 'configure', 'delete']) {
      await expect(menuItem(page, key)).toBeVisible({ timeout: 20000 })
    }
    await expect.poll(() => breadcrumbs.at(-1)).toEqual([{ text: 'Agents', to: '/agents-activity' }, { text: 'Page agent' }])
    await expect(page.getByTestId('autonomous-agent-enabled')).toBeVisible()

    await menuItem(page, 'configure').click()
    await expect(page).toHaveURL(/view=configure/)
    const persona = page.getByRole('textbox', { name: 'Persona' })
    await expect(persona).toHaveValue('You answer briefly.', { timeout: 20000 })
    await persona.fill('You answer at length.')
    await saveButton(page).click()
    await expect(saveButton(page)).toBeHidden({ timeout: 10000 })
    expect((await getAgent(agentId)).persona).toBe('You answer at length.')
    // saving keeps the view
    await expect(page).toHaveURL(/view=configure/)
    await expect(persona).toHaveValue('You answer at length.')

    // an unsaved edit survives a visit to another view
    await persona.fill('An unsaved edit.')
    await menuItem(page, 'tasks').click()
    await expect(page).toHaveURL(/view=tasks/)
    await menuItem(page, 'configure').click()
    await expect(persona).toHaveValue('An unsaved edit.')
  })

  test('the chat talks to the agent', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled({ instructors: [{ mode: 'member', type: 'user', id: 'test_agents_org1_user' }] })
    await goToWithAuth(pageUrl(agentId), 'test_agents_org1_user', asOrgUser)
    await sendMessage(page, 'hello')
    await expect(page.getByTestId('agent-chat-transcript')).toContainText('world', { timeout: 15000 })
    await expect(page).toHaveURL(/view=conversation&conversation=[^&]+/)
    const conversationId = new URL(page.url()).searchParams.get('conversation')

    // listed in their conversations, and opened from there
    await menuItem(page, 'new').click()
    await expect(page).not.toHaveURL(/conversation=/)
    await expect(page.getByTestId('agent-chat-transcript').filter({ hasText: 'world' })).toHaveCount(0)
    await menuItem(page, 'conversations').click()
    const row = page.getByTestId('agent-conversation')
    await expect(row).toHaveCount(1)
    await row.click()
    await expect(page).toHaveURL(new RegExp(`view=conversation&conversation=${conversationId}`))
    await expect(page.getByTestId('agent-chat-transcript')).toContainText('world', { timeout: 15000 })
  })

  test('a bare chat view opens the person\'s most recent thread', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled({ instructors: [{ mode: 'member', type: 'user', id: 'test_agents_org1_user' }] })
    const orgUser = await axiosAuth('test_agents_org1_user', asOrgUser)
    await turnOverSocket(orgUser, { agentId }, 'hello')
    // a moment apart, so the second is the most recent
    await new Promise(resolve => setTimeout(resolve, 50))
    const newer = await turnOverSocket(orgUser, { agentId }, 'hello again')

    // a fresh tab (a dashboard link): no thread of its own, so the person's most recent one
    await goToWithAuth(pageUrl(agentId), 'test_agents_org1_user', asOrgUser)
    await expect(page).toHaveURL(new RegExp(`view=conversation&conversation=${newer.conversationId}`), { timeout: 20000 })
    await expect(page.locator('.agent-chat__user-bubble').last()).toHaveText('hello again', { timeout: 15000 })

    // "New conversation" starts a new one, rather than going back to the most recent
    await menuItem(page, 'new').click()
    await expect(page).not.toHaveURL(/conversation=/)
    await expect(page.locator('.agent-chat__user-bubble')).toHaveCount(0)
    await page.waitForTimeout(1000)
    await expect(page).not.toHaveURL(/conversation=/)
  })

  test('continue a run', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled()
    const runId = await seedFollowUp(agentId)
    await goToWithAuth(pageUrl(agentId, '?view=runs'), 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByTestId('agent-menu-runs-badge')).toHaveText('1', { timeout: 20000 })
    const row = page.getByTestId('agent-run')
    await expect(row.getByTestId('agent-run-follow-up')).toBeVisible()
    await row.click()
    await expectRunView(page, agentId, runId)

    await page.getByTestId('agent-run-continue').click()
    await expect(page).toHaveURL(/view=conversation&conversation=[^&]+/, { timeout: 10000 })
    await expect(page.getByTestId('agent-chat-transcript')).toContainText('Two datasets are stale.', { timeout: 15000 })
    const continued = page.getByTestId('agent-continued-from')
    await expect(continued).toContainText('Continued from the run of Weekly check')
    await expect(page.getByTestId('agent-menu-runs-badge')).toHaveCount(0)

    // back to the run, which says it was continued and lists the conversation
    await continued.getByRole('link').click()
    await expectRunView(page, agentId, runId)
    await expect(page.getByTestId('agent-run-handled')).toContainText('Continued by Test Superadmin')
    await expect(page.getByTestId('agent-run-dismiss')).toHaveCount(0)
    await expect(page.getByTestId('agent-run-conversation')).toHaveCount(1)
    // still continuable: the person's own thread again
    await page.getByTestId('agent-run-continue').click()
    await expect(page).toHaveURL(/view=conversation&conversation=[^&]+/, { timeout: 10000 })
    await expect(page.getByTestId('agent-chat-transcript')).toContainText('Two datasets are stale.', { timeout: 15000 })
  })

  test('continue a run that needs no attention', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled()
    const runId = await seedFollowUp(agentId, { status: 'done', summary: 'All fresh' })
    await goToWithAuth(pageUrl(agentId, `?view=run&run=${runId}`), 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByTestId('agent-run-continue')).toBeVisible({ timeout: 20000 })
    await expect(page.getByTestId('agent-run-dismiss')).toHaveCount(0)
    await page.getByTestId('agent-run-continue').click()
    await expect(page).toHaveURL(/view=conversation&conversation=[^&]+/, { timeout: 10000 })
    await expect(page.getByTestId('agent-chat-transcript')).toContainText('Two datasets are stale.', { timeout: 15000 })
    expect((await admin.get(`${agentBase(agentId)}/runs/${runId}`)).data.handled).toBeUndefined()
  })

  test('dismiss a run', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled()
    const runId = await seedFollowUp(agentId)
    await goToWithAuth(pageUrl(agentId, `?view=run&run=${runId}`), 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByTestId('agent-menu-runs-badge')).toHaveText('1', { timeout: 20000 })
    await page.getByTestId('agent-run-dismiss').click()
    await expect(page.getByTestId('agent-run-handled')).toContainText('Dismissed by Test Superadmin', { timeout: 10000 })
    await expect(page.getByTestId('agent-menu-runs-badge')).toHaveCount(0)
    await expect(page.getByTestId('agent-run-dismiss')).toHaveCount(0)
    expect((await admin.get(`${agentBase(agentId)}/runs/${runId}`)).data.handled.how).toBe('dismissed')
    // a dismissed run can still be continued
    await page.getByTestId('agent-run-continue').click()
    await expect(page).toHaveURL(/view=conversation&conversation=[^&]+/, { timeout: 10000 })
    await expect(page.getByTestId('agent-chat-transcript')).toContainText('Two datasets are stale.', { timeout: 15000 })
    expect((await admin.get(`${agentBase(agentId)}/runs/${runId}`)).data.handled.how).toBe('dismissed')
  })

  test('old run links redirect', async ({ page, goToWithAuth }) => {
    // What a notification url relies on (api/src/autonomous-agents/page-url.ts): the run's own route,
    // `?tab=tasks`, and the earlier `?tab=history&run=…`.
    const agentId = await createEnrolled()
    const runId = await seedRun(agentId)

    await goToWithAuth(`${pageUrl(agentId)}/runs/${runId}`, 'test_agents_superadmin', asSuperAdmin)
    await expectRunView(page, agentId, runId)
    await expect(page.getByTestId('task-run-view')).toContainText('Greeting', { timeout: 20000 })

    await goToWithAuth(pageUrl(agentId, `?tab=history&run=${runId}`), 'test_agents_superadmin', asSuperAdmin)
    await expectRunView(page, agentId, runId)
    await expect(page.getByTestId('task-run-view')).toContainText('Greeting', { timeout: 20000 })

    await goToWithAuth(pageUrl(agentId, '?tab=tasks'), 'test_agents_superadmin', asSuperAdmin)
    await expect(page).toHaveURL(/view=tasks/, { timeout: 20000 })
    await expect(page.getByTestId('agent-task')).toHaveCount(1)
    await goToWithAuth(pageUrl(agentId, '?tab=history'), 'test_agents_superadmin', asSuperAdmin)
    await expect(page).toHaveURL(/view=runs/, { timeout: 20000 })
    await expect(page.getByTestId('agent-run')).toHaveCount(1)
  })

  test('a person who may not instruct gets the 403 notice', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled()
    await goToWithAuth(pageUrl(agentId), 'test_agents_org1_contrib', asOrgUser)
    await expect(page.getByTestId('autonomous-agent-unavailable')).toContainText('not allowed', { timeout: 20000 })
    await expect(page.getByTestId('agent-chat-input')).toHaveCount(0)
  })

  test('the org page lists the agent as a link to its page', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    await goToWithAuth('/agents/organization/test_agents_org1', 'test_agents_superadmin', asSuperAdmin)
    await page.getByTestId('autonomous-agent-list').getByRole('link', { name: /Page agent/ }).click({ timeout: 20000 })

    await expect(page).toHaveURL(new RegExp(`/agents/organization/test_agents_org1/agents/${agentId}`))
    await expect(page.getByTestId('agent-page-header')).toContainText('Page agent', { timeout: 20000 })
  })

  test('the page opens pre-filled, and an edited persona is saved and survives a reload', { tag: '@smoke' }, async ({ page, goToWithAuth }) => {
    // What only e2e can show: that the page actually loads the stored values into the form. The dangerous
    // half — that the body it builds keeps every writable field, nhi included — is pinned
    // deterministically in edit-draft.unit.spec.ts, including a guard that fails if the write-req
    // schema gains a property the form does not carry.
    const agentId = await createEnrolled({ approvalRoutes: { write: 'reviewer+person' } })
    await goToWithAuth(configureUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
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
    const saved = await getAgent(agentId)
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

  test('header toggle keeps unsaved edits', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    await goToWithAuth(configureUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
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
    await deleteFromMenu(page)
    await expect(page).toHaveURL(/\/agents\/organization\/test_agents_org1$/, { timeout: 20000 })
    await expect(admin.get(agentBase(agentId))).rejects.toMatchObject({ status: 404 })
  })

  test('deleting an autonomous agent whose identity the directory refuses to delete', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled()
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
    await deleteFromMenu(page)
    await removal
    expect(order).toEqual(['agent', 'identity'])
    await expect(page.locator('.v-snackbar').filter({ hasText: 'identity' })).toBeVisible({ timeout: 10000 })
    // the agent itself is deleted all the same
    await expect(page).toHaveURL(/\/agents\/organization\/test_agents_org1$/, { timeout: 20000 })
    await expect(admin.get(agentBase(agentId))).rejects.toMatchObject({ status: 404 })
  })

  test('a failing agent deletion leaves its identity alone', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled()
    const directoryDeletes: string[] = []
    page.on('request', req => {
      if (req.method() === 'DELETE' && req.url().includes('/simple-directory/')) directoryDeletes.push(req.url())
    })
    await page.route(`**/api/autonomous-agents/organization/test_agents_org1/${agentId}`, async route => {
      if (route.request().method() !== 'DELETE') return route.continue()
      await route.fulfill({ status: 500, json: { message: 'boom' } })
    })
    await goToWithAuth(pageUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    await deleteFromMenu(page)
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
    await goToWithAuth(configureUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    for (const key of ['mission', 'tools', 'security', 'memory']) {
      await expect(page.getByTestId(`autonomous-agent-config-tab-${key}`)).toBeVisible({ timeout: 20000 })
    }
    await page.getByRole('textbox', { name: 'Persona' }).fill('You answer at length.')
    await expect(saveButton(page)).toBeEnabled()

    // One draft across the tabs: the persona edited in Mission is saved with the route picked in Security.
    await page.getByTestId('autonomous-agent-config-tab-security').click()
    await expect(page).toHaveURL(/config=security/)
    await expect(page).toHaveURL(/view=configure/)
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
    await goToWithAuth(configureUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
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
    const agentId = await createEnrolled()
    await goToWithAuth(configureUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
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
    await goToWithAuth(configureUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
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

  // Enrolling waits for unsaved edits: autonomous-agents.e2e.spec.ts, on its unenrolled-agent test.
})
