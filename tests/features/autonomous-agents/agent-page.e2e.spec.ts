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
import { startMcpFixture } from '../../support/mcp-fixture.ts'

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
/** Delete is a configuration act: from the status block at the top of the configuration. */
const deleteFromConfiguration = async (page: Page) => {
  await page.getByTestId('autonomous-agent-delete').click({ timeout: 20000 })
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

  test('an instructor sees the chat, their conversations and the profile only', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled({ instructors: [{ mode: 'member', type: 'user', id: 'test_agents_org1_user' }] })
    await admin.post(`${agentBase(agentId)}/tasks`, { title: 'Morning digest', prompt: 'hello', scheduling: [daily] })
    const breadcrumbs = watchBreadcrumbs(page)
    await goToWithAuth(pageUrl(agentId), 'test_agents_org1_user', asOrgUser)

    // chat first, in the main area, the agent named by the chat header alone
    await expect(page.getByTestId('agent-chat-input')).toBeVisible({ timeout: 20000 })
    await expect(page.getByTestId('agent-chat-title')).toHaveText('Page agent')
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(0)
    // the agents list of the host is for admins: no link to it
    await expect.poll(() => breadcrumbs.at(-1)).toEqual([{ text: 'Agents' }, { text: 'Page agent' }])
    for (const key of ['new', 'conversations', 'profile']) await expect(menuItem(page, key)).toBeVisible()
    for (const key of ['admin', 'tasks', 'runs', 'history', 'configure']) await expect(menuItem(page, key)).toHaveCount(0)
    // no admin's tools in the chat: no technical details, no state chips; no thread controls on the page
    for (const id of ['agent-chat-debug', 'agent-chat-state-disabled', 'agent-chat-state-no-identity', 'agent-chat-history', 'agent-chat-reset']) {
      await expect(page.getByTestId(id)).toHaveCount(0)
    }

    // the profile says what the agent is for, its planned tasks in plain words
    await menuItem(page, 'profile').click()
    await expect(page).toHaveURL(/view=profile/)
    const profile = page.getByTestId('agent-profile')
    await expect(profile.getByRole('heading', { level: 1 })).toHaveText('Profile')
    await expect(profile).toContainText('You answer briefly.')
    await expect(profile).toContainText('Morning digest')
    await expect(profile).toContainText(describeScheduling([daily as any], 'en'))
    await expect(page.getByTestId('autonomous-agents-gated')).toHaveCount(0)

    // their own conversations, not the organization's
    await menuItem(page, 'conversations').click()
    await expect(page).toHaveURL(/view=conversations/)
    await expect(page.getByTestId('agent-conversations')).toContainText('Your conversations with this agent.')
    await expect(page.getByTestId('agent-conversations-empty')).toContainText('No conversation with this agent yet.')
    await page.getByTestId('agent-conversations-empty').getByRole('link').click()
    await expect(page.getByTestId('agent-chat-input')).toBeVisible()
    await expect(page).not.toHaveURL(/view=/)

    // an admin view asked by url falls back to the chat
    await goToWithAuth(configureUrl(agentId), 'test_agents_org1_user', asOrgUser)
    await expect(page.getByTestId('agent-chat-input')).toBeVisible({ timeout: 20000 })
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveCount(0)
  })

  test('an admin who can configure has the configuration in place of the profile', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled()
    const breadcrumbs = watchBreadcrumbs(page)
    await goToWithAuth(pageUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    for (const key of ['new', 'conversations', 'admin', 'tasks', 'runs', 'history', 'configure']) {
      await expect(menuItem(page, key)).toBeVisible({ timeout: 20000 })
    }
    await expect(menuItem(page, 'profile')).toHaveCount(0)
    await expect.poll(() => breadcrumbs.at(-1)).toEqual([{ text: 'Agents', to: '/agents-activity' }, { text: 'Page agent' }])
    // the chat's button for the technical details, for admins; they open in the chat's place, the page around it stays
    await expect(page.getByTestId('agent-chat-debug')).toHaveAttribute('title', 'Conversation info')
    await page.getByTestId('agent-chat-debug').click()
    await expect(page.getByTestId('agent-chat-details')).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByTestId('agent-chat-input')).toBeHidden()
    await expect(menuItem(page, 'configure')).toBeVisible()
    await page.getByRole('button', { name: 'Close' }).click()
    await expect(page.getByTestId('agent-chat-input')).toBeVisible()
    // the chat is the page: on its background, not a card's
    await expect(page.locator('.agent-chat')).toHaveClass(/bg-background/)
    // an enrolled, enabled agent: nothing to say about its state
    await expect(page.getByTestId('agent-chat-state-disabled')).toHaveCount(0)
    await expect(page.getByTestId('agent-chat-state-no-identity')).toHaveCount(0)

    await menuItem(page, 'configure').click()
    await expect(page).toHaveURL(/view=configure/)
    await expect(page.getByRole('heading', { level: 1, name: 'Configuration' })).toBeVisible()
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

    // the profile asked by url is the configuration, for whoever can configure
    await goToWithAuth(pageUrl(agentId, '?view=profile'), 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByRole('textbox', { name: 'Persona' })).toHaveValue('You answer at length.', { timeout: 20000 })
    await expect(page.getByTestId('agent-profile')).toHaveCount(0)
  })

  test('an admin held back by the rollout gate reads the profile and the tasks', async ({ page, goToWithAuth }) => {
    // The dev config keeps the rollout gate on: an org admin outside admin mode cannot write.
    const agentId = await createEnrolled()
    await admin.post(`${agentBase(agentId)}/tasks`, { title: 'Morning digest', prompt: 'hello', scheduling: [daily] })
    await goToWithAuth(pageUrl(agentId), 'test_agents_org1_admin', asOrgUser)
    for (const key of ['new', 'conversations', 'profile', 'admin', 'tasks', 'runs', 'history']) {
      await expect(menuItem(page, key)).toBeVisible({ timeout: 20000 })
    }
    await expect(menuItem(page, 'configure')).toHaveCount(0)

    await menuItem(page, 'profile').click()
    await expect(page.getByTestId('autonomous-agents-gated')).toBeVisible()
    await expect(page.getByTestId('agent-profile')).toContainText('You answer briefly.')
    // the configuration asked by url is the profile
    await goToWithAuth(configureUrl(agentId), 'test_agents_org1_admin', asOrgUser)
    await expect(page.getByTestId('agent-profile')).toBeVisible({ timeout: 20000 })
    await expect(page.getByRole('textbox', { name: 'Persona' })).toHaveCount(0)

    // the tasks, read-only: no write the API would refuse
    await menuItem(page, 'tasks').click()
    await expect(page.getByTestId('agent-task')).toHaveCount(1, { timeout: 20000 })
    await expect(page.getByTestId('agent-task-new')).toHaveCount(0)
    await expect(page.getByTestId('agent-task').getByRole('switch')).toHaveCount(0)
    await expect(page.getByTestId('agent-task-run-now')).toHaveCount(0)
    await page.getByTestId('agent-task-actions').click()
    await expect(page.getByTestId('agent-task-notifications')).toBeVisible()
    for (const id of ['agent-task-edit', 'agent-task-trigger', 'agent-task-delete']) await expect(page.getByTestId(id)).toHaveCount(0)
  })

  test('the chat says what stops the agent, to its admins', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent({ enabled: false })
    await goToWithAuth(pageUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByTestId('agent-chat-state-disabled')).toHaveText('Disabled', { timeout: 20000 })
    await expect(page.getByTestId('agent-chat-state-no-identity')).toHaveText('No identity')
  })

  test('the chat talks to the agent', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled({ instructors: [{ mode: 'member', type: 'user', id: 'test_agents_org1_user' }], memory: { enabled: true } })
    await goToWithAuth(pageUrl(agentId), 'test_agents_org1_user', asOrgUser)
    // an empty conversation states, under its welcome, that it is not private
    await expect(page.getByTestId('agent-chat-audited-intro')).toContainText('This agent is shared in the organization.', { timeout: 20000 })
    // its memory is in the page's menu, not in the notice
    await expect(page.getByTestId('agent-chat-memory')).toHaveCount(0)
    await expect(page.getByTestId('agent-chat-audited-notice')).toHaveCount(0)
    await sendMessage(page, 'hello')
    await expect(page.getByTestId('agent-chat-transcript')).toContainText('world', { timeout: 15000 })
    await expect(page).toHaveURL(/view=conversation&conversation=[^&]+/)
    const conversationId = new URL(page.url()).searchParams.get('conversation')
    // once it has messages, a caption under the composer recalls it
    await expect(page.getByTestId('agent-chat-audited-intro')).toHaveCount(0)
    await expect(page.getByTestId('agent-chat-audited-notice')).toContainText('Visible to administrators')
    await page.getByTestId('agent-chat-audited-details').click()
    await expect(page.getByText('Its administrators can read your exchanges')).toBeVisible()
    await page.keyboard.press('Escape')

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

    // its memory, read-only for an instructor, from the menu
    await menuItem(page, 'memory').click()
    await expect(page).toHaveURL(/view=memory/)
    await expect(page.getByTestId('agent-memory-view')).toBeVisible()
    await expect(page.getByTestId('memory-save')).toHaveCount(0)
  })

  test('the bare page is a new conversation, even for a person who has threads', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled({ instructors: [{ mode: 'member', type: 'user', id: 'test_agents_org1_user' }] })
    const orgUser = await axiosAuth('test_agents_org1_user', asOrgUser)
    await turnOverSocket(orgUser, { agentId }, 'hello')

    // a dashboard link: a new conversation, the earlier ones in Conversations
    await goToWithAuth(pageUrl(agentId), 'test_agents_org1_user', asOrgUser)
    await expect(page.getByTestId('agent-chat-input')).toBeVisible({ timeout: 20000 })
    await page.waitForTimeout(1000)
    // its memory is off (the default): no Memory item
    await expect(menuItem(page, 'conversations')).toBeVisible()
    await expect(menuItem(page, 'memory')).toHaveCount(0)
    await expect(page).not.toHaveURL(/conversation=/)
    await expect(page.locator('.agent-chat__user-bubble')).toHaveCount(0)

    // the same tab, after a conversation of its own: its bare url is still a new one
    await sendMessage(page, 'hello again')
    await expect(page).toHaveURL(/view=conversation&conversation=[^&]+/, { timeout: 15000 })
    await page.goto(pageUrl(agentId))
    await expect(page.getByTestId('agent-chat-input')).toBeVisible({ timeout: 20000 })
    await page.waitForTimeout(1000)
    await expect(page).not.toHaveURL(/conversation=/)
    await expect(page.locator('.agent-chat__user-bubble')).toHaveCount(0)
  })

  test('the conversations view lists one\'s own threads only, the organization\'s are in the history', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled({ instructors: [{ mode: 'member', type: 'user', id: 'test_agents_org1_user' }] })
    const orgUser = await axiosAuth('test_agents_org1_user', asOrgUser)
    const theirs = await turnOverSocket(orgUser, { agentId }, 'a member asks')

    await goToWithAuth(pageUrl(agentId, '?view=conversations'), 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByTestId('agent-conversations-empty')).toBeVisible({ timeout: 20000 })
    await expect(page.getByTestId('agent-conversation')).toHaveCount(0)

    await menuItem(page, 'history').click()
    await expect(page).toHaveURL(/view=history/)
    const history = page.getByTestId('agent-history')
    await expect(history.getByRole('heading', { level: 1 })).toHaveText('Conversation history')
    await expect(history).toContainText('read-only, according to their consent')
    const row = history.getByTestId('review-row')
    await expect(row).toHaveCount(1, { timeout: 20000 })
    // opened in the agent's page, in the review component, not on the account's review page
    await row.click()
    await expect.poll(() => {
      const url = new URL(page.url())
      return [url.pathname.endsWith(`/agents/${agentId}`), url.searchParams.get('view'), url.searchParams.get('conversation')]
    }).toEqual([true, 'history', theirs.conversationId])
    const opened = page.getByTestId('agent-history-conversation')
    await expect(opened.getByTestId('review-participants')).toContainText('Org1 User', { timeout: 20000 })
    await expect(opened).toContainText('a member asks')
    await expect(menuItem(page, 'history')).toHaveClass(/v-list-item--active/)
  })

  test('the status block of the configuration: identity, switch and delete', async ({ page, goToWithAuth }) => {
    const enrolled = await createEnrolled()
    await goToWithAuth(configureUrl(enrolled), 'test_agents_superadmin', asSuperAdmin)
    const status = page.getByTestId('autonomous-agent-status')
    await expect(status.getByTestId('autonomous-agent-identity')).toContainText('Acts as its own identity', { timeout: 20000 })
    await expect(status.getByTestId('autonomous-agent-enrol')).toHaveCount(0)
    const enabled = status.getByTestId('autonomous-agent-enabled').getByRole('checkbox')
    await enabled.click()
    await expect.poll(async () => (await getAgent(enrolled)).enabled, { timeout: 10000 }).toBe(false)
    await expect(status.getByTestId('autonomous-agent-delete')).toBeVisible()

    const unenrolled = await createAgent()
    await goToWithAuth(configureUrl(unenrolled), 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByTestId('autonomous-agent-status').getByTestId('autonomous-agent-enrol')).toHaveText('Create the identity', { timeout: 20000 })
  })

  test('the tasks list says each task\'s last outcome and links to its runs', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled()
    await seedFollowUp(agentId)
    const other = (await admin.post(`${agentBase(agentId)}/tasks`, { title: 'Never run', prompt: 'hello', scheduling: [daily] })).data
    await goToWithAuth(pageUrl(agentId, '?view=tasks'), 'test_agents_superadmin', asSuperAdmin)
    const weekly = page.getByTestId('agent-task').filter({ hasText: 'Weekly check' })
    await expect(weekly.getByTestId('agent-run-outcome')).toHaveText('To follow up', { timeout: 20000 })
    await expect(page.getByTestId('agent-task').filter({ hasText: 'Never run' })).toContainText('Never ran yet')

    // its runs, filtered on it
    await weekly.getByTestId('agent-task-runs').click()
    await expect(page).toHaveURL(/view=runs/)
    await expect(page).toHaveURL(/task=/)
    await expect(page.getByTestId('agent-run')).toHaveCount(1)
    await expect(page.getByTestId('agent-runs-task-filter')).toContainText('Weekly check')
    // the other task's runs: none
    await goToWithAuth(pageUrl(agentId, `?view=runs&task=${other.id}`), 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByTestId('agent-runs-empty')).toHaveText('No run matches these filters.', { timeout: 20000 })
  })

  test('the runs view shows its filters only once the agent has runs', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled()
    await goToWithAuth(pageUrl(agentId, '?view=runs'), 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByTestId('agent-runs-empty')).toHaveText('No task run yet.', { timeout: 20000 })
    await expect(page.getByTestId('agent-runs-follow-up-filter')).toHaveCount(0)
  })

  test('an outsider is refused, not told of an outage', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled()
    // the host frames the agent's page on the viewer's own account: a personal account cannot own an agent
    await goToWithAuth(`/agents/user/test_agents_standalone/agents/${agentId}`, 'test_agents_standalone')
    await expect(page.getByTestId('autonomous-agent-unavailable')).toHaveText('You do not have access to this agent.', { timeout: 20000 })
    // a member of another organization, on the agent's own account
    await goToWithAuth(pageUrl(agentId), 'test_agents_org2_user', { org: 'test_agents_org2' })
    await expect(page.getByTestId('autonomous-agent-unavailable')).toHaveText('You do not have access to this agent.', { timeout: 20000 })
  })

  test('the host\'s crumbs follow the view', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled({ instructors: [{ mode: 'member', type: 'user', id: 'test_agents_org1_user' }] })
    const runId = await seedFollowUp(agentId)
    const orgUser = await axiosAuth('test_agents_org1_user', asOrgUser)
    const theirs = await turnOverSocket(orgUser, { agentId }, 'a member asks')
    const mine = await turnOverSocket(admin, { agentId }, 'hello')

    // A fake host: a page of the same site that frames the agent's page and records the crumbs it posts.
    await goToWithAuth('/agents/', 'test_agents_superadmin', asSuperAdmin)
    const host = async (query: string) => {
      await page.evaluate((src) => {
        (window as any).crumbs = []
        window.onmessage = (event) => { if (event.data?.breadcrumbs) (window as any).crumbs.push(event.data.breadcrumbs) }
        document.body.innerHTML = `<iframe src="${src}" style="width: 1200px; height: 800px"></iframe>`
      }, pageUrl(agentId, query))
    }
    const lastCrumbs = () => page.evaluate(() => (window as any).crumbs.at(-1))
    const base = `/agents-activity/agents/${agentId}`
    const agents = { text: 'Agents', to: '/agents-activity' }
    const agent = { text: 'Page agent', to: base }

    await host('')
    await expect.poll(lastCrumbs, { timeout: 20000 }).toEqual([agents, { text: 'Page agent' }])

    // a resumed conversation: under Conversations, by its title or its date
    await host(`?view=conversation&conversation=${mine.conversationId}`)
    await expect.poll(async () => (await lastCrumbs())?.slice(0, 3), { timeout: 20000 })
      .toEqual([agents, agent, { text: 'Conversations', to: `${base}?view=conversations` }])
    await expect.poll(async () => (await lastCrumbs())?.length).toBe(4)

    for (const [query, text] of [['conversations', 'Conversations'], ['history', 'Conversation history'], ['tasks', 'Planned tasks'], ['runs', 'Runs'], ['configure', 'Configuration']]) {
      await host(`?view=${query}`)
      await expect.poll(lastCrumbs, { timeout: 20000 }).toEqual([agents, agent, { text }])
    }

    // an organization's conversation: under the history
    await host(`?view=history&conversation=${theirs.conversationId}`)
    await expect.poll(async () => (await lastCrumbs())?.slice(0, 3), { timeout: 20000 })
      .toEqual([agents, agent, { text: 'Conversation history', to: `${base}?view=history` }])
    await expect.poll(async () => (await lastCrumbs())?.length).toBe(4)

    // a run: under Runs, by its task and date
    await host(`?view=run&run=${runId}`)
    await expect.poll(async () => (await lastCrumbs())?.slice(0, 3), { timeout: 20000 })
      .toEqual([agents, agent, { text: 'Runs', to: `${base}?view=runs` }])
    await expect.poll(async () => (await lastCrumbs())?.[3]?.text, { timeout: 20000 }).toMatch(/^Weekly check, /)

    // a navigation inside the frame posts the new view's crumbs
    await host('?view=tasks')
    await page.frameLocator('iframe').getByTestId('agent-task-runs').click({ timeout: 20000 })
    await expect.poll(lastCrumbs, { timeout: 20000 }).toEqual([agents, agent, { text: 'Runs' }])

    // a person who is not an admin: Agents is no link
    await goToWithAuth('/agents/', 'test_agents_org1_user', asOrgUser)
    await host('?view=profile')
    await expect.poll(lastCrumbs, { timeout: 20000 }).toEqual([{ text: 'Agents' }, agent, { text: 'Profile' }])
  })

  test('continue a run', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled()
    const runId = await seedFollowUp(agentId)
    await goToWithAuth(pageUrl(agentId, '?view=runs'), 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByTestId('agent-menu-runs-badge')).toHaveText('1', { timeout: 20000 })
    const row = page.getByTestId('agent-run')
    await expect(row.getByTestId('agent-run-follow-up')).toBeVisible()
    await expect(row.getByTestId('agent-run-outcome')).toHaveText('To follow up')
    await row.click()
    await expectRunView(page, agentId, runId)
    // one title, the task's; no back button (the crumbs lead back)
    const view = page.getByTestId('task-run-view')
    await expect(view.getByRole('heading', { level: 1 })).toHaveText('Weekly check', { timeout: 20000 })
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    await expect(view.getByRole('link', { name: /Back/ })).toHaveCount(0)
    await expect(page.getByTestId('agent-run-dismiss')).toHaveText('Mark as handled')
    // the task's own prompt under its title, not the model's English framing
    await expect(view.locator('.agent-chat__user-bubble')).toContainText('Planned task “Weekly check”')
    await expect(view.locator('.agent-chat__user-bubble')).toContainText('check the datasets')
    await expect(view.locator('.agent-chat__user-bubble')).not.toContainText('Planned task "')

    await page.getByTestId('agent-run-continue').click()
    await expect(page).toHaveURL(/view=conversation&conversation=[^&]+/, { timeout: 10000 })
    await expect(page.getByTestId('agent-chat-transcript')).toContainText('Two datasets are stale.', { timeout: 15000 })
    await expect(page.locator('.agent-chat__user-bubble').first()).toContainText('Planned task “Weekly check”')
    const continued = page.getByTestId('agent-continued-from')
    // continuing closed the follow-up, and the line says so
    await expect(continued).toContainText('Continued from the run of Weekly check')
    await expect(continued).toContainText('now marked as handled.')
    await expect(page.getByTestId('agent-menu-runs-badge')).toHaveCount(0)

    // back to the run, which says it was continued and lists the conversation
    await continued.getByRole('link').click()
    await expectRunView(page, agentId, runId)
    await expect(page.getByTestId('agent-run-handled')).toContainText('Handled by Test Superadmin on')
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
    // nothing was to follow up: the line says only where the conversation comes from
    await expect(page.getByTestId('agent-continued-from')).toContainText('Continued from the run of Weekly check')
    await expect(page.getByTestId('agent-continued-from')).not.toContainText('handled')
    expect((await admin.get(`${agentBase(agentId)}/runs/${runId}`)).data.handled).toBeUndefined()
  })

  test('dismiss a run', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled()
    const runId = await seedFollowUp(agentId)
    await goToWithAuth(pageUrl(agentId, `?view=run&run=${runId}`), 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByTestId('agent-menu-runs-badge')).toHaveText('1', { timeout: 20000 })
    await page.getByTestId('agent-run-dismiss').click()
    await expect(page.getByTestId('agent-run-handled')).toContainText('Marked as handled by Test Superadmin on', { timeout: 10000 })
    await expect(page.getByTestId('agent-menu-runs-badge')).toHaveCount(0)
    await expect(page.getByTestId('agent-run-dismiss')).toHaveCount(0)
    expect((await admin.get(`${agentBase(agentId)}/runs/${runId}`)).data.handled.how).toBe('dismissed')
    // a dismissed run can still be continued
    await page.getByTestId('agent-run-continue').click()
    await expect(page).toHaveURL(/view=conversation&conversation=[^&]+/, { timeout: 10000 })
    await expect(page.getByTestId('agent-chat-transcript')).toContainText('Two datasets are stale.', { timeout: 15000 })
    expect((await admin.get(`${agentBase(agentId)}/runs/${runId}`)).data.handled.how).toBe('dismissed')
  })

  test('notification links open their view', async ({ page, goToWithAuth }) => {
    // The links api/src/autonomous-agents/page-url.ts builds: a run's view, and the tasks view for a pause.
    const agentId = await createEnrolled()
    const runId = await seedRun(agentId)

    await goToWithAuth(pageUrl(agentId, `?view=run&run=${runId}`), 'test_agents_superadmin', asSuperAdmin)
    await expectRunView(page, agentId, runId)
    await expect(page.getByTestId('task-run-view')).toContainText('Greeting', { timeout: 20000 })

    await goToWithAuth(pageUrl(agentId, '?view=tasks'), 'test_agents_superadmin', asSuperAdmin)
    await expect(page.getByTestId('agent-task')).toHaveCount(1, { timeout: 20000 })
  })

  test('a person who may not instruct gets the 403 notice', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled()
    await goToWithAuth(pageUrl(agentId), 'test_agents_org1_contrib', asOrgUser)
    await expect(page.getByTestId('autonomous-agent-unavailable')).toHaveText('You do not have access to this agent.', { timeout: 20000 })
    await expect(page.getByTestId('agent-chat-input')).toHaveCount(0)
  })

  test('the org page lists the agent as a link to its page', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    await goToWithAuth('/agents/organization/test_agents_org1', 'test_agents_superadmin', asSuperAdmin)
    await page.getByTestId('autonomous-agent-list').getByRole('link', { name: /Page agent/ }).click({ timeout: 20000 })

    await expect(page).toHaveURL(new RegExp(`/agents/organization/test_agents_org1/agents/${agentId}`))
    await expect(page.getByTestId('agent-chat-title')).toHaveText('Page agent', { timeout: 20000 })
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
    await goToWithAuth(configureUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    await deleteFromConfiguration(page)
    await expect(page).toHaveURL(/\/agents\/organization\/test_agents_org1$/, { timeout: 20000 })
    await expect(admin.get(agentBase(agentId))).rejects.toMatchObject({ status: 404 })
  })

  test('deleting an autonomous agent whose identity the directory refuses to delete', async ({ page, goToWithAuth }) => {
    const agentId = await createEnrolled()
    await goToWithAuth(configureUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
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
    await deleteFromConfiguration(page)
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
    await goToWithAuth(configureUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
    await deleteFromConfiguration(page)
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
    // What the agent may do, who may make it act, then what is checked: each a titled section, in that order.
    const security = page.locator('[data-testid^="autonomous-agent-security-"]')
    await expect(security.getByRole('heading', { level: 2 })).toHaveText(['What the agent may do', 'Who may instruct', 'Approval'])
    // no identity yet: its role, department and scopes are the identity's, chosen beside the button creating it
    await expect(page.getByTestId('autonomous-agent-security-rights')).toContainText('those of its identity, once created')
    // what adding someone means is said before the list, not in a tooltip
    await expect(page.getByTestId('autonomous-agent-instructors-warning')).toContainText('borrows this autonomous agent\'s permissions')
    await changesRoute(page, 'Reviewed, then confirmed by a person').check()
    await saveButton(page).click()
    await expect(saveButton(page)).toBeHidden({ timeout: 10000 })
    const saved = await getAgent(agentId)
    expect(saved.approvalRoutes).toEqual({ write: 'reviewer+person', destructive: 'reviewer+person' })
    expect(saved.persona).toBe('You answer at length.')

    // The kill switch is not part of the form, in any tab (the hidden ones included): it is in the status block.
    await expect(page.locator('#autonomous-agent-configuration').getByRole('checkbox', { name: 'Enabled', exact: true, includeHidden: true })).toHaveCount(0)
    // The organization's own roles are offered beside the identity's creation (read from simple-directory), the
    // least privilege selected.
    const role = page.getByTestId('autonomous-agent-status').getByTestId('autonomous-agent-role')
    await expect(role).toContainText('user')
    await role.click()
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
    expect((await patch).postDataJSON()).toEqual({ name: 'Renamed agent' })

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

  test('the tools tab offers the opt-in skills of the agent\'s servers, and a picked one is saved', async ({ page, goToWithAuth }) => {
    // dev-review-mcp is the dev MCP process over the fixture: skills closures and templates (always), closure-report (opt-in)
    const agentId = await createAgent({ mcpServers: [{ serverId: 'dev-review-mcp' }] })
    await goToWithAuth(configureUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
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
      await goToWithAuth(configureUrl(agentId), 'test_agents_superadmin', asSuperAdmin)
      await page.getByTestId('autonomous-agent-config-tab-tools').click({ timeout: 20000 })
      await page.getByRole('combobox', { name: 'Opt-in skills' }).click()
      const options = page.getByRole('listbox', { name: 'Opt-in skills' }).getByRole('option')
      await expect(options).toHaveCount(2, { timeout: 10000 })
      await expect(options).toHaveText(['closure-report', 'retired-skill (unavailable)'])
    } finally {
      await fixture.close()
    }
  })

  // Enrolling waits for unsaved edits: autonomous-agents.e2e.spec.ts, on its unenrolled-agent test.
})
