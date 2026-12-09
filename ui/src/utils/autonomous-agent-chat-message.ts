/**
 * Maps a stored autonomous agent message onto the ChatMessage shape the in-page chat's transcript
 * component already renders.
 *
 * Shared so the two types meet in one tested place. The transcript is reused nearly unchanged — its
 * one autonomous-agent prop is the agent's API path, where an approval card reads the task a planning
 * call changes — so anything the ChatMessage shape cannot carry is surfaced around the transcript
 * rather than inside it.
 */

import { isDynamicToolUIPart } from 'ai'
import type { ChatMessage, ChatMessageBlock } from './chat-message.ts'

// Named once in shared/, for both sides of the socket. This file used to declare it, and was the only
// place that had it right — the server used an open bag and the wire used unknown[].
import type { MessagePart } from '@agents/shared/message-parts'
import type { ReviewChange } from '@agents/shared/review-change'
import { splitHiddenContext } from '@agents/shared/hidden-context'
import { PENDING_APPROVAL_SUPERSEDED, PENDING_APPROVAL_ACTED } from '@agents/shared/approval-cancel'

/** A pending approval the server rejected because the person wrote or used the page instead of deciding. */
const cancellationOf = (approval: { isAutomatic?: boolean, reason?: string }): 'message' | 'page' | undefined => {
  if (approval.isAutomatic) return undefined
  if (approval.reason === PENDING_APPROVAL_SUPERSEDED) return 'message'
  if (approval.reason === PENDING_APPROVAL_ACTED) return 'page'
  return undefined
}

/**
 * The stored message as the UI reads it, described structurally so `shared/` needs no `#types`
 * alias (which resolves only inside the api workspace).
 */
export interface StoredConversationMessage {
  seq: number
  role: 'user' | 'assistant'
  pending?: boolean
  /**
   * The turn's ordered parts, as stored. This is the conversation of record — the same shape the model
   * is replayed from — so the UI renders the same thing the model saw rather than a parallel summary
   * that can drift from it.
   *
   * The AI SDK's own type. It replaced a hand-written union declared here, which was the third copy of
   * the same shape and had already drifted from the other two.
   */
  parts?: AutonomousAgentPart[]
}
export type AutonomousAgentPart = MessagePart

type InvocationReview = NonNullable<NonNullable<ChatMessage['toolInvocations']>[number]['review']>
/** The reviewer's record on a call (ReviewRecord in api/src/approval-review/operations.ts), when it is well formed. */
const reviewOf = (call: unknown): InvocationReview | undefined => {
  const review = (call as any).toolMetadata?.review
  if (!review || typeof review.reason !== 'string' || typeof review.outcome !== 'string' || typeof review.code !== 'string') return undefined
  return review
}

/** What the call would change (toolMetadata.change, api/src/approval-review/change.ts), when well formed. */
const changeOf = (call: unknown): ReviewChange | undefined => {
  const change = (call as any).toolMetadata?.change
  if (!change || typeof change !== 'object' || typeof change.at !== 'string') return undefined
  if (change.unavailable === true) return change
  return Array.isArray(change.changes) && change.summary && change.target ? change : undefined
}

type InvocationDecision = NonNullable<NonNullable<ChatMessage['toolInvocations']>[number]['decision']>
/** The reviewer's verdict and the person's decision recorded on a call (conversations/service.ts decideApproval). */
const decisionOf = (call: unknown, review: InvocationReview | undefined): InvocationDecision | undefined => {
  const decided = (call as any).toolMetadata?.decision
  const person = decided && typeof decided.approved === 'boolean'
    ? { approved: decided.approved, ...(typeof decided.userName === 'string' ? { userName: decided.userName } : {}), ...(typeof decided.userId === 'string' ? { userId: decided.userId } : {}), ...(typeof decided.at === 'string' ? { at: decided.at } : {}) }
    : undefined
  if (!review && !person) return undefined
  return { ...(review ? { review } : {}), ...(person ? { person } : {}) }
}

type InvocationNested = NonNullable<NonNullable<ChatMessage['toolInvocations']>[number]['nested']>
/** The call a paused script stopped at (toolMetadata.nested, api/src/conversations/model-loop.ts), when well formed. */
const nestedOf = (call: unknown): InvocationNested | undefined => {
  const nested = (call as any).toolMetadata?.nested
  if (!nested || typeof nested.toolName !== 'string') return undefined
  return {
    toolName: nested.toolName,
    ...('input' in nested ? { input: nested.input } : {}),
    ...(typeof nested.title === 'string' ? { toolTitle: nested.title } : {}),
    ...(typeof nested.serverId === 'string' ? { serverId: nested.serverId } : {})
  }
}

/**
 * What the review page adds to a message from its run's record: a note at the start of a step (counted from 1, the
 * message's step-start parts), and the label of the outcome reminder, both in the reader's language.
 */
export interface MessageReviewNotes {
  stepNotes?: Record<number, Array<{ label: string, text: string }>>
  reminderLabel?: string
}

export function autonomousAgentMessageToChat (message: StoredConversationMessage, notes: MessageReviewNotes = {}): ChatMessage {
  const parts = message.parts ?? []
  const chat: ChatMessage = {
    role: message.role,
    // Required by ChatMessage, and a pending assistant message legitimately has none yet — the
    // renderer indexes into this, so it must never be undefined.
    //
    // Separate parts are separate paragraphs. The loop merges a step's text into one part, so a new
    // text part means a step or a tool call came between — joined with nothing, the sentences on
    // either side ran together ("…levels.Now let me…").
    content: parts.filter(p => p.type === 'text').map(p => p.text).join('\n\n')
  }
  // A user turn is STORED wrapped when an action button supplied hidden context: the person asked only the
  // visible half, and every reader shows that; the review page shows the rest folded (hiddenContext).
  if (message.role === 'user') {
    const { visible, hidden } = splitHiddenContext(chat.content)
    chat.content = visible
    if (hidden !== undefined) chat.hiddenContext = hidden
    // A task run's prompt (api/src/tasks/run-messages.ts): the model read it framed in English, a person reads
    // the task's own prompt under its title, which the transcript names in the reader's language.
    const taskPrompt = parts.find(p => (p as any).type === 'data-task-prompt') as any
    if (taskPrompt && typeof taskPrompt.data?.prompt === 'string') {
      chat.content = taskPrompt.data.prompt
      if (typeof taskPrompt.data.title === 'string') chat.taskTitle = taskPrompt.data.title
    }
  }

  // One part per tool call, carrying its own state — so a call that FAILED is readable directly, where
  // it used to be recovered by joining a call part to a separate result part on their shared id. The
  // results are carried too, but only a transcript that shows tool details (the review page, a task
  // run) renders them: the chat shows what the agent did, not what it fetched.
  const calls = parts.filter(isDynamicToolUIPart)
  if (calls.length) {
    chat.toolInvocations = calls.map(call => {
      const review = reviewOf(call)
      const change = changeOf(call)
      return {
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        // What the chip is labelled from: a wait's chip names what it waits for. Dropped here, every
        // wait chip read "Waiting for: " with nothing after it.
        input: call.input,
        ...(call.state === 'output-available' ? { output: call.output } : {}),
        ...(call.state === 'output-error' ? { errorText: call.errorText } : {}),
        ...(typeof (call as any).toolMetadata?.tripwire?.excerpt === 'string' && (call as any).toolMetadata.tripwire.source
          ? { tripwire: { excerpt: (call as any).toolMetadata.tripwire.excerpt, source: (call as any).toolMetadata.tripwire.source } }
          : {}),
        // A reviewer's denial (api/src/approval-review) gives the model its own text in approval.reason; the person
        // reads the reviewer's reason, kept in toolMetadata.review. A person's rejection after a review is theirs.
        ...(call.state === 'output-denied' && call.approval.isAutomatic && review
          ? { deniedByReviewer: true as const, ...((review.personReason || review.reason) ? { deniedReason: review.personReason || review.reason } : {}) }
          : call.state === 'output-denied' && call.approval.reason && !cancellationOf(call.approval) ? { deniedReason: call.approval.reason } : {}),
        // Not a refusal: the person wrote or used the page instead of deciding.
        ...(call.state === 'output-denied' && cancellationOf(call.approval) ? { cancelled: cancellationOf(call.approval) } : {}),
        // What the reviewer made of a call put to a person, for its card.
        ...(call.state === 'approval-requested' && review ? { review: { outcome: review.outcome, reason: review.reason, ...(review.personReason ? { personReason: review.personReason } : {}), code: review.code } } : {}),
        // PER CALL, not per message. The states before an output arrives are exactly the ones still
        // running, so a parallel step now shows each call finishing as it finishes, instead of every
        // chip waiting on the slowest. A failed call is 'done', because ChatMessage has no failure
        // state and a spinner turning for a call that will never return is worse than a plain chip —
        // the failure is shown outside the transcript, with its arguments and error.
        // Awaiting approval and denied are their own states: the first renders as a card the person acts
        // on, the second as a declined chip. An approved call still running is pending.
        ...(call.state === 'approval-requested' ? { approvalId: call.approval.id } : {}),
        // Shown but not yet decidable while the message asking is still being written: the server refuses
        // a decision until the turn has closed it (it would be overwritten by the turn's last writes).
        ...(call.state === 'approval-requested' && message.pending ? { approvalLocked: true } : {}),
        ...(typeof (call as any).toolMetadata?.serverId === 'string' ? { serverId: (call as any).toolMetadata.serverId } : {}),
        // What an approval card reads, so it speaks the tool's words rather than its name.
        ...(typeof (call as any).toolMetadata?.annotations?.title === 'string' ? { toolTitle: (call as any).toolMetadata.annotations.title } : {}),
        ...(typeof (call as any).toolMetadata?.description === 'string' ? { description: (call as any).toolMetadata.description } : {}),
        // The files a gated call would send (api/src/files/call-path.ts describeFileArguments), for its card.
        ...((call as any).toolMetadata?.files && typeof (call as any).toolMetadata.files === 'object' ? { files: (call as any).toolMetadata.files } : {}),
        ...(change ? { change } : {}),
        // A script paused on a call that needs the person: that call, for its card (api/src/code-mode).
        ...(nestedOf(call) ? { nested: nestedOf(call) } : {}),
        // The decision recorded on the call (conversations/service.ts decideApproval). Without it an approved
        // call's chip read like any other, and a judged agent could tell the person it still awaited approval.
        ...((call as any).toolMetadata?.decision?.approved === true ? { approved: true as const } : {}),
        ...(decisionOf(call, review) ? { decision: decisionOf(call, review) } : {}),
        state: call.state === 'approval-requested'
          ? 'awaiting-approval'
          : call.state === 'output-denied'
            ? 'denied'
            : (call.state === 'input-streaming' || call.state === 'input-available' || call.state === 'approval-responded') ? 'pending' : 'done'
      }
    })
  }
  // The order the parts were written in, which the flat views above lose: a call made between two
  // sentences shows between them, not after the whole answer. Consecutive calls (one step's) share a row.
  const blocks: ChatMessageBlock[] = []
  let step = 0
  for (const part of parts) {
    if (part.type === 'step-start') {
      step++
      for (const note of notes.stepNotes?.[step] ?? []) blocks.push({ type: 'note', ...note })
    } else if ((part as any).type === 'data-outcome-reminder' && typeof (part as any).data?.text === 'string') {
      // A task run reminded to report: the message the model was sent, where it was sent.
      blocks.push({ type: 'note', label: notes.reminderLabel ?? 'Reminder sent to the model', text: (part as any).data.text })
    } else if (part.type === 'text') {
      if (part.text) blocks.push({ type: 'text', text: part.text })
    } else if (part.type === 'reasoning') {
      // A step's reasoning where it happened, in one block however many parts the provider streamed it in.
      // Some providers send an empty one (the reasoning itself withheld): nothing to fold, so no block.
      const last = blocks[blocks.length - 1]
      if (last?.type === 'reasoning') last.text += part.text
      else if (part.text?.trim()) blocks.push({ type: 'reasoning', text: part.text })
    } else if (isDynamicToolUIPart(part)) {
      const last = blocks[blocks.length - 1]
      if (last?.type === 'tools') last.toolCallIds.push(part.toolCallId)
      else blocks.push({ type: 'tools', toolCallIds: [part.toolCallId] })
    }
  }
  chat.blocks = blocks
  // A script's stored trace, under its code_mode call — the panel a reloaded thread or the review page
  // shows. Live, the chat gets the same thing from `trace` frames, and those win.
  for (const part of parts as any[]) {
    if (part?.type !== 'data-trace' || !part.data?.parentToolCallId) continue
    chat.tracePanels = {
      ...chat.tracePanels,
      [part.data.parentToolCallId]: { messages: [autonomousAgentMessageToChat({ seq: 0, role: 'assistant', parts: part.data.parts ?? [] })] }
    }
  }
  return chat
}
