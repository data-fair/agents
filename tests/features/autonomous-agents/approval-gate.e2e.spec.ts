/**
 * stateful E2E tests: the approval card in the chat, on a configured autonomous agent with the mock model
 * and the MCP fixture.
 */
import { expect } from '@playwright/test'
import { test } from '../../fixtures/login.ts'
import { axiosAuth, clean, superAdmin } from '../../support/axios.ts'
import { putMockSettings } from '../../support/settings.ts'
import { decideOverSocketToRun, startTurnOverSocket, turnOverSocket } from '../../../dev/socket-turn.ts'
import { createEnrolledAgent } from '../../support/agents.ts'
import { startMcpFixture, type McpFixture } from '../../support/mcp-fixture.ts'

const admin = await superAdmin

test.describe('Approval card', () => {
  let fixture: McpFixture
  let agentId: string
  test.beforeAll(async () => { fixture = await startMcpFixture(Number(process.env.MCP_FIXTURE_PORT)) })
  test.afterAll(async () => { await fixture.close() })
  test.beforeEach(async () => {
    await clean()
    fixture.resetInvokedTools()
    await putMockSettings(admin, 'organization/test_agents_org1')
    agentId = (await admin.post('/api/autonomous-agents/organization/test_agents_org1', {
      title: 'Gate probe', persona: 'You answer briefly.', mcpServers: [{ serverId: 'dev-public-mcp' }], enabled: true
    })).data.id
    await admin.post('/api/test-env/enrol-autonomous-agent', { agentId })
  })

  const ask = async (page: any, text: string) => {
    await page.getByTestId('agent-chat-input').locator('textarea:not([aria-hidden="true"])').fill(text)
    await page.getByTestId('agent-chat-send').click()
  }

  test('approving from the card runs the call; the card survives a reload until decided', async ({ page, goToWithAuth }) => {
    await goToWithAuth(`/agents/organization/test_agents_org1/chat?agentId=${agentId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await ask(page, 'call tool wipe_everything {}')
    await expect(page.getByTestId('approval-card')).toBeVisible({ timeout: 15000 })
    // One name for the call: the label says what the card's heading and the chip say.
    await expect(page.getByTestId('approval-title')).toHaveText('Approve "Wipe everything"?')
    await expect(page.getByTestId('chat-activity')).toHaveText('Awaiting your approval: Wipe everything')
    // A gated catalog call reads as plain language: its tool's description, and its (empty) arguments
    // in words rather than raw JSON.
    const card = page.getByTestId('approval-card')
    // The description is written for the model: folded under Details, the heading naming the call.
    await expect(card.getByTestId('approval-description')).toHaveCount(0)
    await card.getByTestId('approval-details-toggle').click()
    await expect(card.getByTestId('approval-description')).toHaveText('Declares destructive annotations, and does nothing')
    await expect(card).toContainText('no arguments')
    expect(await card.innerText()).not.toContain('{')

    await page.reload()
    await expect(page.getByTestId('approval-card')).toBeVisible({ timeout: 15000 })
    await expect(page.getByTestId('chat-activity')).toHaveText('Awaiting your approval: Wipe everything')

    // Click, then look at the buttons in the same browser task: the server's answer (which removes the
    // card) cannot have arrived yet, so this is the locked state and not a race against it.
    const lockedAfterClick = await page.getByTestId('approval-approve').evaluate(async (button: HTMLButtonElement) => {
      button.click()
      await new Promise(resolve => setTimeout(resolve, 0))
      const reject = document.querySelector('[data-testid="approval-reject"]') as HTMLButtonElement | null
      return button.disabled && !!reject?.disabled
    })
    expect(lockedAfterClick).toBe(true)
    await expect(page.getByTestId('approval-card')).toHaveCount(0, { timeout: 15000 })
    await expect.poll(() => fixture.invokedTools()).toEqual(['wipe_everything'])
    await expect(page.getByTestId('tool-chip').first()).toHaveText('Approved: Wipe everything', { timeout: 15000 })
  })

  test('while the approved call runs, the chat shows the turn at work: Stop, not Send', async ({ page, goToWithAuth }) => {
    // A chat that looks idle while the approved call runs invites a message, and a message stops the run:
    // the call is cut off with an unknown outcome.
    const gated = (await admin.post('/api/autonomous-agents/organization/test_agents_org1', {
      title: 'Gate probe', persona: 'You answer briefly.', mcpServers: [{ serverId: 'dev-public-mcp' }], enabled: true, approvalRoutes: { write: 'reviewer+person' }
    })).data.id
    await admin.post('/api/test-env/enrol-autonomous-agent', { agentId: gated })
    await goToWithAuth(`/agents/organization/test_agents_org1/chat?agentId=${gated}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await ask(page, 'call tool slow_update {}')
    await expect(page.getByTestId('approval-card')).toBeVisible({ timeout: 15000 })
    await page.getByTestId('approval-approve').click()
    // slow_update takes 2 s: Stop shows while it runs, before its result.
    await expect(page.getByTestId('agent-chat-stop')).toBeVisible({ timeout: 1500 })
    await expect.poll(() => fixture.invokedTools()).toEqual(['slow_update'])
    await expect(page.getByTestId('agent-chat-stop')).toHaveCount(0, { timeout: 15000 })
  })

  test('the card shows locked while the turn that asked finishes, then becomes decidable without a reload', async ({ page, goToWithAuth }) => {
    // `slow_lookup` holds the step open after the approval request: the server refuses a decision until
    // the turn has closed its message, so the card must not offer one before.
    await goToWithAuth(`/agents/organization/test_agents_org1/chat?agentId=${agentId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await ask(page, 'call tools slow_lookup wipe_everything')
    await expect(page.getByTestId('approval-card')).toBeVisible({ timeout: 15000 })
    await expect(page.getByTestId('approval-approve')).toBeDisabled()
    await expect(page.getByTestId('approval-reject')).toBeDisabled()

    await expect(page.getByTestId('approval-approve')).toBeEnabled({ timeout: 15000 })
    await page.getByTestId('approval-approve').click()
    await expect(page.getByTestId('approval-card')).toHaveCount(0, { timeout: 15000 })
    await expect.poll(() => [...fixture.invokedTools()].sort()).toEqual(['slow_lookup', 'wipe_everything'])
  })

  test('one click on reject declines the call: a declined chip, and nothing runs', async ({ page, goToWithAuth }) => {
    await goToWithAuth(`/agents/organization/test_agents_org1/chat?agentId=${agentId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await ask(page, 'call tool wipe_everything {}')
    await expect(page.getByTestId('approval-approve')).toBeEnabled({ timeout: 15000 })
    await page.getByTestId('approval-reject').click()
    await expect(page.getByTestId('approval-card')).toHaveCount(0, { timeout: 15000 })
    await expect(page.getByTestId('tool-chip').first()).toHaveText('Declined: Wipe everything')
    expect(fixture.invokedTools()).toEqual([])
  })

  test('sending a message over a pending card cancels it, and the chip says cancelled, not declined', async ({ page, goToWithAuth }) => {
    await goToWithAuth(`/agents/organization/test_agents_org1/chat?agentId=${agentId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await ask(page, 'call tool wipe_everything {}')
    await expect(page.getByTestId('approval-card')).toBeVisible({ timeout: 15000 })
    await expect(page.getByTestId('approval-typing-cancels')).toHaveText('Sending a message cancels this request.')
    await expect(page.getByTestId('approval-approve')).toBeEnabled({ timeout: 15000 })
    await ask(page, 'never mind')
    await expect(page.getByTestId('approval-card')).toHaveCount(0, { timeout: 15000 })
    await expect(page.getByTestId('tool-chip').first()).toHaveText('Cancelled: Wipe everything', { timeout: 15000 })
    await expect(page.getByText('Declined:')).toHaveCount(0)
    expect(fixture.invokedTools()).toEqual([])
  })

  test('a reviewed destructive call shows the reviewer\'s view on the card, after a reload', async ({ page, goToWithAuth }) => {
    await goToWithAuth(`/agents/organization/test_agents_org1/chat?agentId=${agentId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await ask(page, 'call tool delete_note {"note":"ok"}')
    await expect(page.getByTestId('approval-card')).toBeVisible({ timeout: 15000 })
    await page.reload()
    const card = page.getByTestId('approval-card')
    await expect(card).toBeVisible({ timeout: 15000 })
    await expect(card.getByTestId('approval-review')).toContainText('Reviewed: allowed, your confirmation is required')
    // The allow reason is the reviewer's, and labelled so: not the agent's own justification.
    await expect(card.getByTestId('approval-review-note')).toHaveText('Reviewer\'s note: mock allow')
    expect(fixture.invokedTools()).toEqual([])
  })

  test('an unsure review leads the card with its line for the person, the call\'s details folded', async ({ page, goToWithAuth }) => {
    await goToWithAuth(`/agents/organization/test_agents_org1/chat?agentId=${agentId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await ask(page, 'call tool set_note {"note":"REVIEW_UNSURE"}')
    const card = page.getByTestId('approval-card')
    await expect(card).toBeVisible({ timeout: 15000 })
    await expect(card.getByTestId('approval-review')).toContainText('mock person reason')
    // The tool's description and raw arguments are written for the model: one click away, not in the person's way.
    await expect(card).not.toContainText('REVIEW_UNSURE')
    await card.getByTestId('approval-details-toggle').click()
    await expect(card).toContainText('REVIEW_UNSURE')
    expect(fixture.invokedTools()).toEqual([])
  })

  test('a card shows what the call would change, its arguments folded, then the call is approved', async ({ page, goToWithAuth }) => {
    await goToWithAuth(`/agents/organization/test_agents_org1/chat?agentId=${agentId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await ask(page, 'call tool set_note {"note":"REVIEW_UNSURE rich defaults"}')
    const card = page.getByTestId('approval-card')
    await expect(card).toBeVisible({ timeout: 15000 })
    const change = card.getByTestId('approval-change')
    // the form defaults the save also stores: one muted line, a path written as markup shown as text
    await expect(change.getByTestId('change-defaults-stored')).toHaveText('The save also stores 2 default values not stored before: /elements/0/mb, /<b>bold</b>')
    await expect(change.locator('b')).toHaveCount(0)
    await expect(change.getByTestId('change-target')).toContainText('Note')
    await expect(change.getByTestId('change-row-add').first()).toHaveText('+New line')
    await expect(change.getByTestId('change-row-remove').first()).toHaveText('-Old line')
    await expect(change.getByTestId('change-row-context').first()).toHaveText('6 unchanged lines')
    await expect(change.getByTestId('change-row-context').nth(1)).toHaveText('2 unchanged items')
    await expect(change.getByTestId('change-summary')).toHaveText('1 field changed')
    await expect(change.getByTestId('change-row-value')).toHaveText('old → new')
    await expect(change).toContainText('computed at')
    await expect(card).not.toContainText('REVIEW_UNSURE rich defaults')
    await card.getByTestId('approval-approve').click()
    await expect.poll(() => fixture.invokedTools(), { timeout: 15000 }).toEqual(['set_note'])
  })

  test('a long change scrolls inside the card: the buttons stay in view; a change that failed to read is one line', async ({ page, goToWithAuth }) => {
    await goToWithAuth(`/agents/organization/test_agents_org1/chat?agentId=${agentId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await ask(page, 'call tool set_note {"note":"REVIEW_UNSURE long"}')
    const card = page.getByTestId('approval-card')
    await expect(card).toBeVisible({ timeout: 15000 })
    await expect(card.getByTestId('change-row-add').nth(49)).toBeVisible()
    const body = await card.getByTestId('change-body').boundingBox()
    expect(body!.height).toBeLessThan(400)
    await expect(card.getByTestId('approval-approve')).toBeInViewport()
    await card.getByTestId('approval-reject').click()
    await ask(page, 'call tool set_note {"note":"REVIEW_UNSURE unreadable"}')
    const second = page.getByTestId('approval-card').last()
    await expect(second.getByTestId('change-unavailable')).toHaveText('What this call changes could not be read.', { timeout: 15000 })
    await expect(second.getByTestId('change-row-add')).toHaveCount(0)
    // the card works as without a change (an unsure review folds the arguments under Details): approvable
    await second.getByTestId('approval-details-toggle').click()
    await expect(second).toContainText('REVIEW_UNSURE unreadable')
    await second.getByTestId('approval-approve').click()
    await expect.poll(() => fixture.invokedTools(), { timeout: 15000 }).toEqual(['set_note'])
  })

  test('a change with nothing in it says so and draws no diff', async ({ page, goToWithAuth }) => {
    await goToWithAuth(`/agents/organization/test_agents_org1/chat?agentId=${agentId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await ask(page, 'call tool set_note {"note":"REVIEW_UNSURE same"}')
    const card = page.getByTestId('approval-card')
    await expect(card.getByTestId('change-summary')).toHaveText('No change.', { timeout: 15000 })
    await expect(card.getByTestId('change-body')).toHaveCount(0)
  })

  test('a reviewer denial shows as a denied chip with its reason', async ({ page, goToWithAuth }) => {
    await goToWithAuth(`/agents/organization/test_agents_org1/chat?agentId=${agentId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await ask(page, 'call tool set_note {"note":"REVIEW_DENY"}')
    await expect(page.getByTestId('tool-chip').first()).toHaveText('Denied by the reviewer: set_note', { timeout: 15000 })
    // The way past it is the person's own words, which the next review reads: said, not a button.
    await expect(page.getByTestId('reviewer-denied-hint')).toHaveText('If you want this done, tell the agent so.')
    await expect(page.getByTestId('approval-card')).toHaveCount(0)
    expect(fixture.invokedTools()).toEqual([])
  })

  test('the review page gives a reviewer denial\'s reason in the call\'s detail', async ({ page, goToWithAuth }) => {
    const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' })
    const { conversationId } = await startTurnOverSocket(orgAdmin, { agentId }, 'call tool set_note {"note":"REVIEW_DENY"}')
    await goToWithAuth(`/agents/organization/test_agents_org1/review/${conversationId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    const chip = page.getByTestId('tool-chip').first()
    await expect(chip).toHaveText('Denied by the reviewer: set_note', { timeout: 15000 })
    await chip.click()
    await expect(page.getByTestId('tool-call-denied')).toHaveText('Denied by the reviewer: mock deny')
    await expect(page.getByTestId('tool-call-review')).toContainText('Refused by the reviewer.')
    await expect(page.getByTestId('tool-call-review')).toContainText('mock deny')
    await expect(page.getByTestId('reviewer-denied-hint')).toHaveCount(0)
  })

  test('the review page says who let each call run: the reviewer alone, or a person after it', async ({ page, goToWithAuth }) => {
    const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' })
    // a write: the reviewer decides it alone
    const { conversationId } = await turnOverSocket(orgAdmin, { agentId }, 'call tool set_note {"note":"ok"}')
    // a destructive call: the reviewer, then the person's card
    const { assistant } = await turnOverSocket(orgAdmin, conversationId, 'call tool delete_note {"note":"ok"}')
    const approvalId = assistant.parts.find((p: any) => p.toolName === 'delete_note').approval.id
    await decideOverSocketToRun(orgAdmin, conversationId, approvalId, { approved: true })
    await expect.poll(() => fixture.invokedTools(), { timeout: 15000 }).toEqual(['set_note', 'delete_note'])

    await goToWithAuth(`/agents/organization/test_agents_org1/review/${conversationId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    const chips = page.getByTestId('tool-chip')
    await expect(chips).toHaveCount(2, { timeout: 15000 })
    // the person's decision reads as the card they saw, their choice where the buttons were
    const decided = page.getByTestId('decided-approval-card')
    await expect(decided).toHaveCount(1)
    await expect(decided.getByTestId('approval-review')).toContainText('Reviewed: allowed, your confirmation is required')
    await expect(decided.getByTestId('approval-decided')).toContainText('Approved by Org1 Admin on ')
    await expect(decided.getByTestId('approval-approve')).toHaveCount(0)
    await expect(decided.getByTestId('approval-readonly')).toHaveCount(0)
    await chips.nth(0).click()
    await expect(page.getByTestId('tool-call-review').first()).toContainText('by the reviewer')
    await chips.nth(1).click()
    const personal = page.getByTestId('tool-call-review').nth(1)
    await expect(personal).toContainText('Allowed by the reviewer.')
    await expect(personal).toContainText('mock allow')
    await expect(personal).toContainText('Approved by Org1 Admin')
  })

  test('the review page shows a decided call change', async ({ page, goToWithAuth }) => {
    const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' })
    const { conversationId, assistant } = await turnOverSocket(orgAdmin, { agentId }, 'call tool set_note {"note":"REVIEW_UNSURE rich"}')
    const approvalId = assistant.parts.find((p: any) => p.toolName === 'set_note').approval.id
    await decideOverSocketToRun(orgAdmin, conversationId, approvalId, { approved: true })
    await expect.poll(() => fixture.invokedTools(), { timeout: 15000 }).toEqual(['set_note'])

    await goToWithAuth(`/agents/organization/test_agents_org1/review/${conversationId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await expect(page.getByTestId('decided-approval-card').getByTestId('change-row-add').first()).toHaveText('+New line', { timeout: 15000 })
  })

  test('the review page reads a draft edit as a draft: no review, its change shown, nothing stored', async ({ page, goToWithAuth }) => {
    const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' })
    const platformAgent = await createEnrolledAgent({ title: 'Draft probe', persona: 'You answer briefly.', mcpServers: [], enabled: true }, 'test-fixture', `http://localhost:${process.env.MCP_FIXTURE_PORT}/platform/mcp`)
    const { conversationId } = await turnOverSocket(orgAdmin, { agentId: platformAgent.id }, 'call tool platform_set_note {"note":"draft"}')
    await goToWithAuth(`/agents/organization/test_agents_org1/review/${conversationId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await page.getByTestId('tool-chip').click()
    // no card was put to the person
    await expect(page.getByTestId('decided-approval-card')).toHaveCount(0)
    await expect(page.getByTestId('tool-call-review')).toContainText('nothing was stored')
    await expect(page.getByTestId('change-draft')).toBeVisible()
    await expect(page.getByTestId('change-summary')).toHaveText('Edit of a form draft: nothing is stored.')
    await expect(page.getByTestId('change-row-value')).toHaveText('old → new')
  })

  test('the admin review page shows a pending approval read-only', async ({ page, goToWithAuth }) => {
    const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' })
    const { conversationId } = await startTurnOverSocket(orgAdmin, { agentId }, 'call tool wipe_everything {}')
    await goToWithAuth(`/agents/organization/test_agents_org1/review/${conversationId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await expect(page.getByTestId('approval-card')).toBeVisible({ timeout: 15000 })
    await expect(page.getByTestId('approval-title')).toHaveText('Approve "Wipe everything"?')
    await expect(page.getByTestId('approval-readonly')).toHaveText("Awaiting the person's decision")
    await expect(page.getByTestId('approval-approve')).toHaveCount(0)
    await expect(page.getByTestId('approval-reject')).toHaveCount(0)
    expect(fixture.invokedTools()).toEqual([])
  })

  test('a request for more of the web reads as the addresses and the reason, not the tool\'s description', async ({ page, goToWithAuth }) => {
    const webAgentId = (await admin.post('/api/autonomous-agents/organization/test_agents_org1', {
      title: 'Web probe', persona: 'You answer briefly.', mcpServers: [], enabled: true, web: { enabled: true, allowedUrls: [] }
    })).data.id
    await admin.post('/api/test-env/enrol-autonomous-agent', { agentId: webAgentId })
    await goToWithAuth(`/agents/organization/test_agents_org1/chat?agentId=${webAgentId}`, 'test_agents_org1_admin', { org: 'test_agents_org1' })
    await ask(page, 'call tool request_web_access {"add":["https://github.com/data-fair"],"reason":"the release notes"}')
    const card = page.getByTestId('approval-card')
    await expect(card).toBeVisible({ timeout: 15000 })
    await expect(card.getByTestId('approval-title')).toHaveText('Let the agent read these addresses?')
    await expect(card.getByTestId('approval-access')).toContainText('https://github.com/data-fair')
    await expect(card.getByTestId('approval-access')).toContainText('the release notes')
    await expect(card.getByTestId('approval-description')).toHaveCount(0)
    expect(await card.innerText()).not.toContain('[')
  })
})
