/**
 * stateful E2E tests of the Scheduled tasks tab of an autonomous agent's page: an agent's planned tasks, planned
 * and run from there.
 */

import { expect, type Page } from '@playwright/test'
import { test } from '../../fixtures/login.ts'
import { clean, superAdmin } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'

const admin = await superAdmin
const asSuperAdmin = { adminMode: true } as const
const daily = { type: 'daily', month: '*', dayOfWeek: '*', dayOfMonth: '*', hour: 8, minute: 0, timeZone: 'Europe/Paris' }

const createAgent = async (over: any = {}) => {
  const agent = (await admin.post('/api/autonomous-agents/organization/test_agents_org1', {
    title: 'Tasks agent', persona: 'You answer briefly.', mcpServers: [], enabled: true, ...over
  })).data
  await admin.post('/api/test-env/enrol-autonomous-agent', { agentId: agent.id })
  return agent.id as string
}
const tasksUrl = (agentId: string) => `/api/autonomous-agents/organization/test_agents_org1/${agentId}/tasks`
const createTask = async (agentId: string, over: any = {}) =>
  (await admin.post(tasksUrl(agentId), { title: 'Morning digest', prompt: 'hello', scheduling: [daily], ...over })).data
const awaitRunEnd = async (agentId: string, runId: string) => {
  for (let i = 0; i < 150; i++) {
    const run = (await admin.get(`/api/autonomous-agents/organization/test_agents_org1/${agentId}/runs/${runId}`)).data
    if (run.status !== 'running') return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('run never ended')
}
// Paused as the scheduler pauses a task after five failed runs in a row, with its real reason
// (api/src/tasks/follow-up.ts) — through the seam rather than five real failing runs: the pause itself
// is task-runs.api.spec.ts's ('five failures in a row pause the task').
const pausedTask = async (agentId: string) => {
  const task = await createTask(agentId, { title: 'Failing digest' })
  await admin.post('/api/test-env/pause-task', { taskId: task.id, reason: 'paused after 5 consecutive failed runs' })
  return task
}

const openTasks = async (page: Page, goToWithAuth: any, agentId: string) => {
  await goToWithAuth(`/agents/organization/test_agents_org1/agents/${agentId}?view=tasks`, 'test_agents_superadmin', asSuperAdmin)
  await expect(page.getByRole('button', { name: 'New task' })).toBeVisible({ timeout: 20000 })
}
const taskItem = (page: Page, title: string) => page.getByTestId('agent-task').filter({ hasText: title })
/** Picks an action of a task's menu: edit, notifications, trigger or delete. */
const taskAction = async (page: Page, title: string, action: 'edit' | 'notifications' | 'trigger' | 'delete') => {
  await taskItem(page, title).getByTestId('agent-task-actions').click()
  // Dispatched on the item, not a pointer click: the menu still moves while the page settles below it,
  // and a pointer click aimed at the item then landed on the menu's padding (about 1 run in 25).
  await page.getByTestId(`agent-task-${action}`).dispatchEvent('click')
}

/** Adds a schedule rule of `type` at hour:minute to the dialog's form. */
const addRule = async (page: Page, type: string, hour: string, minute = '0') => {
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Add a schedule' }).click()
  // the outer combobox wrapper, not the input it overlays (which intercepts clicks); a new rule
  // starts as the first variant
  await dialog.getByRole('combobox').filter({ hasText: 'Monthly' }).last().click()
  await page.getByRole('option', { name: type, exact: true }).click()
  await dialog.getByRole('textbox', { name: 'Hour' }).last().fill(hour)
  await dialog.getByRole('textbox', { name: 'Minute' }).last().fill(minute)
}
const fillTaskForm = async (page: Page, title: string, type: string) => {
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: 'Title' }).fill(title)
  await dialog.getByRole('textbox', { name: 'Instruction' }).fill('Summarize the news.')
  await addRule(page, type, '8')
}

test.describe('Agent page, Tasks tab', () => {
  test.beforeEach(async () => {
    await clean()
    await putMockSettings(admin, 'organization/test_agents_org1')
  })

  test('a weekly task is created through the form, described and given a next run', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    await openTasks(page, goToWithAuth, agentId)
    await page.getByRole('button', { name: 'New task' }).click()
    await fillTaskForm(page, 'Weekly digest', 'Weekly')
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()

    await expect(page.getByRole('dialog')).toBeHidden()
    const item = taskItem(page, 'Weekly digest')
    await expect(item).toContainText('every Monday at 08:00 (Europe/Paris)')
    await expect(item.getByTestId('agent-task-next-run')).toContainText(/\d/)
    const stored = (await admin.get(tasksUrl(agentId))).data.results
    expect(stored.map((t: any) => t.title)).toEqual(['Weekly digest'])
  })

  test('a schedule under the minimum interval shows the refusal in the dialog, which stays open', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    await openTasks(page, goToWithAuth, agentId)
    await page.getByRole('button', { name: 'New task' }).click()
    await fillTaskForm(page, 'Too often', 'Daily')
    // a second daily rule ten minutes later: two runs within the minimum interval of 60 minutes
    const dialog = page.getByRole('dialog')
    await addRule(page, 'Daily', '8', '10')
    await dialog.getByRole('button', { name: 'Save' }).click()

    await expect(dialog.getByTestId('agent-task-form-error')).toContainText('minimum interval')
    await expect(dialog).toBeVisible()
    expect((await admin.get(tasksUrl(agentId))).data.results).toEqual([])
  })

  test('a paused task says why and how to resume it; saving it resumes it', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    await pausedTask(agentId)
    await openTasks(page, goToWithAuth, agentId)
    const item = taskItem(page, 'Failing digest')
    await expect(item.getByTestId('agent-task-paused')).toContainText('Paused')
    await expect(item).toContainText('5 consecutive failed runs')
    await expect(item).toContainText('Saving the task resumes it')

    await taskAction(page, 'Failing digest', 'edit')
    await expect(page.getByRole('dialog').getByRole('textbox', { name: 'Title' })).toHaveValue('Failing digest')
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('dialog')).toBeHidden()
    await expect(item.getByTestId('agent-task-paused')).toBeHidden()
    await expect(item.getByTestId('agent-task-next-run')).toContainText(/\d/)
  })

  test('a paused task switched off reads as disabled, not as paused', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    const task = await pausedTask(agentId)
    // switched off as the switch does it: the task as it is, `enabled` false — which keeps the pause
    await admin.put(`${tasksUrl(agentId)}/${task.id}`, { title: task.title, prompt: task.prompt, scheduling: task.scheduling, enabled: false })
    await openTasks(page, goToWithAuth, agentId)
    const item = taskItem(page, 'Failing digest')
    await expect(item.getByRole('checkbox', { name: 'Enabled' })).not.toBeChecked()
    await expect(item.getByTestId('agent-task-paused')).toBeHidden()
    await expect(item).not.toContainText('Saving the task resumes it')
  })

  // Run now is how an admin probes a task the scheduler will not run: a paused one, or one switched
  // off. Only a disabled AGENT refuses it (below). The task's state is task-runs.api.spec.ts's to pin
  // (paused and switched off); this is the button, on a paused task.
  test('run now starts a run of the task, even a paused one', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    const task = await pausedTask(agentId)
    await openTasks(page, goToWithAuth, agentId)
    const item = taskItem(page, 'Failing digest')
    // precondition: the state the scheduler would not run
    await expect(item.getByTestId('agent-task-paused')).toBeVisible()
    await item.getByRole('button', { name: 'Run now' }).click()
    await expect(page.getByText('The run has started')).toBeVisible()
    await expect(item.getByTestId('agent-task-run-error')).toBeHidden()
    const runs = (await admin.get(`/api/autonomous-agents/organization/test_agents_org1/${agentId}/runs`, { params: { taskId: task.id } })).data.results
    expect(runs.map((r: any) => r.trigger)).toEqual(['manual'])
    await awaitRunEnd(agentId, runs[0].id)
  })

  test('run now on a disabled agent shows the refusal next to the task', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent({ enabled: false })
    await createTask(agentId)
    await openTasks(page, goToWithAuth, agentId)
    const item = taskItem(page, 'Morning digest')
    await item.getByRole('button', { name: 'Run now' }).click()
    await expect(item.getByTestId('agent-task-run-error')).toContainText('the autonomous agent is disabled')
  })

  test('the enabled switch saves the task, and a disabled task has no next run', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    const task = await createTask(agentId)
    await openTasks(page, goToWithAuth, agentId)
    const item = taskItem(page, 'Morning digest')
    await expect(item.getByTestId('agent-task-next-run')).toBeVisible()
    await item.getByRole('checkbox', { name: 'Enabled' }).click()
    await expect(item.getByTestId('agent-task-next-run')).toBeHidden()
    const stored = (await admin.get(`${tasksUrl(agentId)}/${task.id}`)).data
    expect(stored.enabled).toBe(false)
    expect(stored.prompt).toBe('hello')
  })

  test('delete asks for confirmation, then removes the task', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    await createTask(agentId)
    await openTasks(page, goToWithAuth, agentId)
    const item = taskItem(page, 'Morning digest')
    await taskAction(page, 'Morning digest', 'delete')
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm deletion' }).click()
    await expect(item).toHaveCount(0)
    expect((await admin.get(tasksUrl(agentId))).data.results).toEqual([])
  })

  test('an admin sees a task\'s trigger URL, and regenerating it changes the key', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    const task = await createTask(agentId)
    await openTasks(page, goToWithAuth, agentId)
    await taskAction(page, 'Morning digest', 'trigger')
    // The URL carries no key: it is sent in the x-webhook-key header, out of access logs.
    const url = page.getByTestId('task-trigger-url')
    await expect(url).toHaveText(new RegExp(`/tasks/${task.id}/_trigger$`))
    const key = page.getByTestId('task-trigger-key')
    await expect(page.getByRole('dialog')).toContainText('x-webhook-key')
    const before = await key.textContent()
    expect(before).toBe((await admin.get(`${tasksUrl(agentId)}/${task.id}/webhook-key`)).data)
    await page.getByRole('dialog').getByRole('button', { name: 'Regenerate' }).click()
    await page.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(key).not.toHaveText(before!)
    expect(await key.textContent()).toBe((await admin.get(`${tasksUrl(agentId)}/${task.id}/webhook-key`)).data)
  })

  test('an admin opens a task\'s notifications: the events subscription page, for its four topics', async ({ page, goToWithAuth }) => {
    const agentId = await createAgent()
    const task = await createTask(agentId)
    await openTasks(page, goToWithAuth, agentId)
    await taskAction(page, 'Morning digest', 'notifications')
    const frame = page.locator('d-frame')
    await expect(frame).toHaveAttribute('src', /\/events\/embed\/subscribe\?/)
    const src = new URL(String(await frame.getAttribute('src')), 'http://x')
    expect(src.searchParams.get('key')?.split(',')).toEqual(['done', 'needs-attention', 'failed', 'paused'].map(kind => `agents:task-${kind}:${task.id}`))
    expect(src.searchParams.get('sender')?.split(',')).toEqual(Array(4).fill('organization:test_agents_org1'))
    expect(src.searchParams.get('register')).toBe('false')
  })
})
