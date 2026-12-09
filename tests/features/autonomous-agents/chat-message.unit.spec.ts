/**
 * stateless unit tests for mapping a stored autonomous agent message onto the ChatMessage
 * shape the existing transcript component renders
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { autonomousAgentMessageToChat, type StoredConversationMessage } from '../../../ui/src/utils/autonomous-agent-chat-message.ts'
import { PENDING_APPROVAL_SUPERSEDED, PENDING_APPROVAL_ACTED } from '../../../shared/approval-cancel.ts'
import { appendStreamedText, appendStreamedReasoning } from '../../../ui/src/utils/chat-message.ts'

const base: StoredConversationMessage = {
  seq: 1,
  role: 'user'
}

test.describe('autonomousAgentMessageToChat', () => {
  test('a call carries the change its server previewed, when well formed', () => {
    const change = { target: {}, summary: {}, changes: [], cut: false, at: '2026-12-07T10:00:00.000Z' }
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      parts: [
        { type: 'dynamic-tool', toolCallId: 'a', toolName: 't', state: 'input-available', input: {}, toolMetadata: { change } },
        { type: 'dynamic-tool', toolCallId: 'b', toolName: 't', state: 'input-available', input: {}, toolMetadata: { change: { unavailable: true, at: 'x' } } },
        { type: 'dynamic-tool', toolCallId: 'c', toolName: 't', state: 'input-available', input: {}, toolMetadata: { change: { bogus: 1 } } }
      ] as any
    })
    assert.deepEqual(chat.toolInvocations?.map(t => t.change), [change, { unavailable: true, at: 'x' }, undefined])
  })

  test('a task run\'s prompt reads as the task\'s own, not as the model\'s English framing', async () => {
    const { runAsMessages } = await import('../../../api/src/tasks/run-messages.ts')
    const [prompt] = runAsMessages({ id: 'r1', taskTitle: 'Veille', prompt: 'Vérifie les jeux de données' })
    // the model reads the framed text (data parts are not sent to it)
    assert.match((prompt.parts[0] as any).text, /^Planned task "Veille"/)
    const chat = autonomousAgentMessageToChat({ seq: 1, role: 'user', parts: prompt.parts as any })
    assert.equal(chat.content, 'Vérifie les jeux de données')
    assert.equal(chat.taskTitle, 'Veille')
  })

  test('what the page told the turn, at the head of its record, shows nothing', () => {
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      parts: [{ type: 'data-host-context', data: { intro: true, state: { page: 'the datasets list' }, events: [], trailing: [] } } as any, { type: 'text', text: 'hello' }]
    })
    assert.equal(chat.content, 'hello')
    assert.deepEqual(chat.blocks, [{ type: 'text', text: 'hello' }])
  })

  test('carries role and content through', () => {
    const chat = autonomousAgentMessageToChat({ ...base, parts: [{ type: 'text', text: 'hello' }] })
    assert.equal(chat.role, 'user')
    assert.equal(chat.content, 'hello')
  })

  test('a user turn shows what the person asked, its hidden context apart', () => {
    const chat = autonomousAgentMessageToChat({ ...base, parts: [{ type: 'text', text: '<hidden-context>\nThe dataset is "roads".\n</hidden-context>\n\nCreate a dataset' }] })
    assert.equal(chat.content, 'Create a dataset')
    assert.equal(chat.hiddenContext, 'The dataset is "roads".')
    assert.equal(autonomousAgentMessageToChat({ ...base, parts: [{ type: 'text', text: 'hello' }] }).hiddenContext, undefined)
    // an assistant never had any: its text is kept whole, whatever it quotes
    const quoted = '<hidden-context>\nx\n</hidden-context>\n\ny'
    assert.equal(autonomousAgentMessageToChat({ ...base, role: 'assistant', parts: [{ type: 'text', text: quoted }] }).content, quoted)
  })

  test('a message with no parts maps to an empty string, never undefined', () => {
    // ChatMessage.content is required and the renderer indexes into it; a pending assistant
    // message legitimately has none yet.
    const chat = autonomousAgentMessageToChat({ ...base, role: 'assistant' })
    assert.equal(chat.content, '')
  })

  test('reasoning is carried where it happened, one block per step, so the chat folds it in place', () => {
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      parts: [
        { type: 'step-start' },
        { type: 'reasoning', text: 'Planning ' },
        { type: 'reasoning', text: 'the call.' },
        { type: 'text', text: 'Let me check.' },
        { type: 'dynamic-tool', toolCallId: 'c1', toolName: 'select_row', state: 'output-available', input: {}, output: 'ok' },
        { type: 'step-start' },
        // withheld by the provider: nothing to fold
        { type: 'reasoning', text: '' },
        { type: 'reasoning', text: 'Reading the result.' },
        { type: 'text', text: 'Done.' }
      ] as any
    })
    assert.deepEqual(chat.blocks, [
      { type: 'reasoning', text: 'Planning the call.' },
      { type: 'text', text: 'Let me check.' },
      { type: 'tools', toolCallIds: ['c1'] },
      { type: 'reasoning', text: 'Reading the result.' },
      { type: 'text', text: 'Done.' }
    ])
  })

  test('streamed reasoning lands after what the message already shows', () => {
    let message = appendStreamedText({ role: 'assistant', content: '', blocks: [] }, 'Let me check.')
    message = appendStreamedReasoning(message, 'Hmm, ')
    message = appendStreamedReasoning(message, 'right.')
    assert.deepEqual(message.blocks, [{ type: 'text', text: 'Let me check.' }, { type: 'reasoning', text: 'Hmm, right.' }])
  })

  test('a tool call that has produced its output is done', () => {
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      pending: false,
      parts: [
        { type: 'text', text: 'x' },
        { type: 'dynamic-tool', toolCallId: 't1', toolName: 'echo', state: 'output-available', input: {}, output: 'r' }
      ]
    })
    assert.deepEqual(chat.toolInvocations, [{ toolCallId: 't1', toolName: 'echo', state: 'done', input: {}, output: 'r' }])
  })

  test('a call carries what went wrong: the error of a failed one, the reason a denied one was refused', () => {
    // What the review page opens a call to read. Both used to stop at the conversion.
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      parts: [
        { type: 'dynamic-tool', toolCallId: 't1', toolName: 'echo', state: 'output-error', input: {}, errorText: 'boom' },
        { type: 'dynamic-tool', toolCallId: 't2', toolName: 'drop', state: 'output-denied', input: {}, approval: { id: 'a1', approved: false, reason: 'not today' } }
      ]
    })
    assert.equal(chat.toolInvocations?.[0].errorText, 'boom')
    assert.equal(chat.toolInvocations?.[1].deniedReason, 'not today')
  })

  test('a call carries its arguments, so a wait chip can say what it waits for', () => {
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      parts: [{ type: 'dynamic-tool', toolCallId: 'w1', toolName: 'wait_for_user_action', state: 'input-available', input: { message: 'Ready.', expecting: 'you to click Create' } }]
    })
    assert.equal((chat.toolInvocations?.[0].input as any).expecting, 'you to click Create')
  })

  test('text from separate steps reads as separate paragraphs, not one run-on sentence', () => {
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      parts: [
        { type: 'step-start' },
        { type: 'text', text: 'I found the levels.' },
        { type: 'dynamic-tool', toolCallId: 't1', toolName: 'set_display', state: 'output-available', input: {}, output: 'ok' },
        { type: 'step-start' },
        { type: 'text', text: 'It is on screen now.' }
      ]
    })
    assert.equal(chat.content, 'I found the levels.\n\nIt is on screen now.')
  })

  test('a call still waiting for its output is pending, so the spinner is honest', () => {
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      pending: true,
      parts: [{ type: 'dynamic-tool', toolCallId: 't1', toolName: 'echo', state: 'input-available', input: {} }]
    })
    assert.equal(chat.toolInvocations?.[0].state, 'pending')
  })

  test('each call of a parallel step reports its OWN progress', () => {
    // The distinction the AI SDK's per-call states bought. Progress used to be read off the MESSAGE,
    // so every chip in a step waited on the slowest call in it — a finished call kept spinning until
    // the whole turn ended.
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      pending: true,
      parts: [
        { type: 'dynamic-tool', toolCallId: 't1', toolName: 'fast', state: 'output-available', input: {}, output: 'r' },
        { type: 'dynamic-tool', toolCallId: 't2', toolName: 'slow', state: 'input-available', input: {} }
      ]
    })
    assert.deepEqual(chat.toolInvocations?.map(i => i.state), ['done', 'pending'])
  })

  test('a FAILED tool call is still shown as done, not as running forever', () => {
    // ChatMessage has no failure state for a tool call. Reporting 'pending' would leave a
    // spinner turning for a call that will never return; the failure is surfaced outside the
    // transcript instead, where its arguments and error can be read.
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      pending: true,
      parts: [
        { type: 'text', text: 'x' },
        { type: 'dynamic-tool', toolCallId: 't1', toolName: 'echo', state: 'output-error', input: {}, errorText: 'boom' }
      ]
    })
    assert.equal(chat.toolInvocations?.[0].state, 'done')
  })
})

test.describe('approval states', () => {
  test('a call awaiting approval carries its approval id; a rejected one reads as denied', () => {
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      parts: [
        { type: 'dynamic-tool', toolCallId: 'a', toolName: 'wipe', state: 'approval-requested', input: {}, approval: { id: 'ap1' }, toolMetadata: { serverId: 'dev', annotations: { title: 'Wipe it all' }, description: 'Wipes.' } } as any,
        { type: 'dynamic-tool', toolCallId: 'b', toolName: 'wipe', state: 'output-denied', input: {}, approval: { id: 'ap2', approved: false } } as any
      ]
    })
    assert.equal(chat.toolInvocations?.[0].state, 'awaiting-approval')
    assert.equal(chat.toolInvocations?.[0].approvalId, 'ap1')
    assert.equal(chat.toolInvocations?.[0].serverId, 'dev')
    // What the card reads: the tool's declared title and the description recorded on the gated call.
    assert.equal(chat.toolInvocations?.[0].toolTitle, 'Wipe it all')
    assert.equal(chat.toolInvocations?.[0].description, 'Wipes.')
    assert.equal(chat.toolInvocations?.[1].state, 'denied')
    assert.equal(chat.toolInvocations?.[0].approvalLocked, undefined, 'a closed message is decidable')
  })

  test('a call someone approved says so; a rejected or never-gated one does not', () => {
    const decided = (approved: boolean) => ({ userId: 'u1', userName: 'Una', approved, at: '2026-10-08T00:00:00.000Z' })
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      parts: [
        { type: 'dynamic-tool', toolCallId: 'a', toolName: 'plan_task', state: 'output-available', input: {}, output: 'ok', approval: { id: 'ap1', approved: true }, toolMetadata: { decision: decided(true) } } as any,
        { type: 'dynamic-tool', toolCallId: 'b', toolName: 'plan_task', state: 'output-denied', input: {}, approval: { id: 'ap2', approved: false }, toolMetadata: { decision: decided(false) } } as any,
        { type: 'dynamic-tool', toolCallId: 'c', toolName: 'echo', state: 'output-available', input: {}, output: 'ok' } as any
      ]
    })
    assert.deepEqual(chat.toolInvocations?.map(i => [i.state, i.approved]), [['done', true], ['denied', undefined], ['done', undefined]])
  })

  test('the reviewer\'s view reaches the card, and its denial the chip, with its own reason', () => {
    const review = (outcome: string, reason: string, code = 'judged') => ({ outcome, reason, code, exposed: false, at: '2026-11-03T00:00:00.000Z' })
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      parts: [
        { type: 'dynamic-tool', toolCallId: 'a', toolName: 'delete_note', state: 'approval-requested', input: {}, approval: { id: 'ap1' }, toolMetadata: { review: review('allow', 'as asked') } } as any,
        // The model-facing text is in approval.reason; the person reads the reviewer's own reason.
        { type: 'dynamic-tool', toolCallId: 'b', toolName: 'set_note', state: 'output-denied', input: {}, approval: { id: 'ap2', approved: false, isAutomatic: true, reason: 'The reviewer did not allow this call: out of scope. Do not try…' }, toolMetadata: { review: review('deny', 'out of scope') } } as any,
        // Reviewed, then a person rejected it: the person's decline, not the reviewer's.
        { type: 'dynamic-tool', toolCallId: 'c', toolName: 'delete_note', state: 'output-denied', input: {}, approval: { id: 'ap3', approved: false, reason: 'not today' }, toolMetadata: { review: review('allow', '') } } as any
      ]
    })
    const [card, denied, declined] = chat.toolInvocations ?? []
    assert.deepEqual(card.review, { outcome: 'allow', reason: 'as asked', code: 'judged' })
    assert.equal(denied.state, 'denied')
    assert.equal(denied.deniedByReviewer, true)
    assert.equal(denied.deniedReason, 'out of scope')
    const denial = (id: string, extra: object) => autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      parts: [{ type: 'dynamic-tool', toolCallId: id, toolName: 'set_note', state: 'output-denied', input: {}, approval: { id: 'ap' + id, approved: false, isAutomatic: true, reason: 'The reviewer did not allow this call: out of scope.' }, toolMetadata: { review: { ...review('deny', 'out of scope'), ...extra } } } as any]
    } as any).toolInvocations?.[0]
    assert.equal(denial('x', { personReason: 'Hors de ce qui était demandé.' })?.deniedReason, 'Hors de ce qui était demandé.')
    assert.equal(denial('y', {})?.deniedReason, 'out of scope')
    const withPerson = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      parts: [{ type: 'dynamic-tool', toolCallId: 'p', toolName: 'save', state: 'approval-requested', input: {}, approval: { id: 'app' }, toolMetadata: { review: { ...review('unsure', 'saveForm persists'), personReason: 'Sera enregistré dans le brouillon.' } } } as any]
    } as any)
    assert.deepEqual(withPerson.toolInvocations?.[0].review, { outcome: 'unsure', reason: 'saveForm persists', personReason: 'Sera enregistré dans le brouillon.', code: 'judged' })
    assert.equal(declined.deniedByReviewer, undefined)
    assert.equal(declined.deniedReason, 'not today')
  })

  test('every reviewed or decided call carries who let it run or stopped it, for the review page', () => {
    const review = { outcome: 'allow', reason: 'as asked', code: 'judged', exposed: false, at: '2026-11-03T00:00:00.000Z' }
    const decision = { approved: true, userId: 'u1', userName: 'Alice', at: '2026-11-03T00:01:00.000Z' }
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      parts: [
        // allowed by the reviewer alone: no card, no person
        { type: 'dynamic-tool', toolCallId: 'a', toolName: 'set_note', state: 'output-available', input: {}, output: 'ok', approval: { id: 'ap1', approved: true, isAutomatic: true }, toolMetadata: { review } } as any,
        // reviewed, then approved by a person
        { type: 'dynamic-tool', toolCallId: 'b', toolName: 'delete_note', state: 'output-available', input: {}, output: 'ok', approval: { id: 'ap2', approved: true }, toolMetadata: { review, decision } } as any,
        // neither
        { type: 'dynamic-tool', toolCallId: 'c', toolName: 'echo', state: 'output-available', input: {}, output: 'ok' } as any
      ]
    } as any)
    const [byReviewer, byPerson, plain] = chat.toolInvocations ?? []
    assert.deepEqual(byReviewer.decision, { review })
    assert.deepEqual(byPerson.decision, { review, person: { approved: true, userId: 'u1', userName: 'Alice', at: '2026-11-03T00:01:00.000Z' } })
    assert.equal(plain.decision, undefined)
    // the card's own field stays the pending card's
    assert.equal(byReviewer.review, undefined)
  })

  test('an approval cancelled by a message or by the page reads as cancelled, not as a refusal', () => {
    const denied = (id: string, reason: string) => ({ type: 'dynamic-tool', toolCallId: id, toolName: 'wipe', state: 'output-denied', input: {}, approval: { id: 'ap' + id, approved: false, reason } } as any)
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      parts: [
        denied('a', PENDING_APPROVAL_SUPERSEDED),
        denied('b', PENDING_APPROVAL_ACTED),
        denied('c', 'not now'),
        { type: 'dynamic-tool', toolCallId: 'd', toolName: 'wipe', state: 'output-denied', input: {}, approval: { id: 'apd', approved: false, isAutomatic: true, reason: PENDING_APPROVAL_SUPERSEDED }, toolMetadata: { review: { outcome: 'deny', reason: 'out of scope', code: 'judged' } } } as any
      ]
    })
    const [message, page, person, reviewer] = chat.toolInvocations ?? []
    assert.equal(message.cancelled, 'message')
    assert.equal(message.deniedReason, undefined)
    assert.equal(page.cancelled, 'page')
    assert.equal(page.deniedReason, undefined)
    assert.equal(person.deniedReason, 'not now')
    assert.equal(person.cancelled, undefined)
    assert.equal(reviewer.deniedByReviewer, true)
    assert.equal(reviewer.cancelled, undefined)
  })

  test('a card is locked while the message asking is still being written, and unlocked once it is closed', () => {
    // The server refuses a decision on a pending message (it would be overwritten by the turn's last writes).
    const parts = [{ type: 'dynamic-tool', toolCallId: 'a', toolName: 'wipe', state: 'approval-requested', input: {}, approval: { id: 'ap1' } } as any]
    const finishing = autonomousAgentMessageToChat({ ...base, role: 'assistant', pending: true, parts })
    assert.equal(finishing.toolInvocations?.[0].state, 'awaiting-approval')
    assert.equal(finishing.toolInvocations?.[0].approvalLocked, true)
    const closed = autonomousAgentMessageToChat({ ...base, role: 'assistant', pending: false, parts })
    assert.equal(closed.toolInvocations?.[0].approvalLocked, undefined)
  })

  test('a script paused on a call carries that call for its card; the script keeps its own name and title', () => {
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      parts: [{
        type: 'dynamic-tool',
        toolCallId: 'cm',
        toolName: 'code_mode',
        state: 'approval-requested',
        input: { js: '…' },
        approval: { id: 'cm:tool-3:interrupt' },
        toolMetadata: { serverId: 'code-mode', nested: { toolName: 'slow_update', input: { v: 1 }, title: 'Update slowly', serverId: 'dev-public-mcp' }, review: { outcome: 'allow', reason: 'ok', code: 'judged' } }
      } as any]
    })
    const call = chat.toolInvocations?.[0]
    assert.equal(call?.toolName, 'code_mode')
    assert.equal(call?.state, 'awaiting-approval')
    assert.equal(call?.approvalId, 'cm:tool-3:interrupt')
    assert.equal(call?.toolTitle, undefined)
    assert.equal(call?.serverId, 'code-mode')
    assert.deepEqual(call?.nested, { toolName: 'slow_update', input: { v: 1 }, toolTitle: 'Update slowly', serverId: 'dev-public-mcp' })
    assert.equal(call?.review?.outcome, 'allow')
  })
})

test.describe('a script trace stored on the message', () => {
  test('becomes the panel of its code_mode call', () => {
    const chat = autonomousAgentMessageToChat({
      seq: 2,
      role: 'assistant',
      parts: [
        { type: 'dynamic-tool', toolCallId: 'd1', toolName: 'code_mode', state: 'output-available', input: {}, output: 'summary' },
        {
          type: 'data-trace',
          data: {
            parentToolCallId: 'd1',
            name: 'code_mode',
            parts: [
              { type: 'dynamic-tool', toolCallId: 'w1', toolName: 'query_data', state: 'output-available', input: {}, output: 'rows' },
              { type: 'text', text: 'Analysis complete' }
            ]
          }
        } as any
      ]
    })
    const panel = chat.tracePanels?.d1?.messages[0]
    assert.equal(panel?.content, 'Analysis complete')
    assert.deepEqual(panel?.toolInvocations?.map(call => call.toolName), ['query_data'])
    // and the transcript part is not mistaken for anything of the lead's own
    assert.equal(chat.content, '')
    assert.deepEqual(chat.toolInvocations?.map(call => call.toolName), ['code_mode'])
  })

  test('a gated call carries the files its card shows', () => {
    const chat = autonomousAgentMessageToChat({
      seq: 2,
      role: 'assistant',
      pending: false,
      parts: [{
        type: 'dynamic-tool',
        toolCallId: 'c1',
        toolName: 'import_table',
        state: 'approval-requested',
        input: { file: '/clean.csv', title: 'Clean' },
        approval: { id: 'a1' },
        toolMetadata: { serverId: 'dev-public-mcp', files: { file: { path: '/clean.csv', mimeType: 'text/csv', size: 52 } } }
      } as any]
    })
    assert.deepEqual(chat.toolInvocations?.[0].files, { file: { path: '/clean.csv', mimeType: 'text/csv', size: 52 } })
  })
})

test.describe('the order of a message', () => {
  test('blocks keep the order of the parts: calls show between the text around them', () => {
    const call = (id: string) => ({ type: 'dynamic-tool', toolCallId: id, toolName: 'echo', state: 'output-available', input: {}, output: 'ok' }) as any
    const chat = autonomousAgentMessageToChat({
      ...base,
      role: 'assistant',
      parts: [
        { type: 'step-start' } as any,
        { type: 'text', text: 'Let me look.' },
        call('c1'), call('c2'),
        { type: 'step-start' } as any,
        { type: 'text', text: 'Found it.' },
        call('c3'),
        { type: 'text', text: 'Done.' }
      ]
    })
    assert.deepEqual(chat.blocks, [
      { type: 'text', text: 'Let me look.' },
      { type: 'tools', toolCallIds: ['c1', 'c2'] },
      { type: 'text', text: 'Found it.' },
      { type: 'tools', toolCallIds: ['c3'] },
      { type: 'text', text: 'Done.' }
    ])
    // the flat views are unchanged
    assert.equal(chat.content, 'Let me look.\n\nFound it.\n\nDone.')
    assert.deepEqual(chat.toolInvocations?.map(i => i.toolCallId), ['c1', 'c2', 'c3'])
  })

  test('streamed text goes after the last calls, or onto the last text', () => {
    const afterCalls = appendStreamedText({ role: 'assistant', content: 'A', blocks: [{ type: 'text', text: 'A' }, { type: 'tools', toolCallIds: ['c1'] }] }, 'B')
    assert.deepEqual(afterCalls.blocks, [{ type: 'text', text: 'A' }, { type: 'tools', toolCallIds: ['c1'] }, { type: 'text', text: 'B' }])
    assert.equal(afterCalls.content, 'AB')
    const onText = appendStreamedText(afterCalls, 'C')
    assert.deepEqual(onText.blocks?.at(-1), { type: 'text', text: 'BC' })
    // a message without blocks only grows its content
    assert.equal(appendStreamedText({ role: 'assistant', content: 'x' }, 'y').blocks, undefined)
  })
})
