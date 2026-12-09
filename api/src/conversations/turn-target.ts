/**
 * Where a turn reads its context from and writes its record to: the seam between the model loop and
 * what the turn is a turn OF.
 *
 * The loop (executor.ts, runModelLoop) produces a turn's parts and nothing else, and the driver
 * (executor.ts, driveTurn) runs it to a terminal state. Everything that makes those parts a
 * CONVERSATION's lives here:
 *  - loading and compacting the stored history, and folding the page's context into it;
 *  - persisting the structure mid-turn;
 *  - streaming frames to whoever watches;
 *  - settling a call an earlier turn made;
 *  - writing the final record and closing the run, on both ends of a turn: `close` when it returned,
 *    `fail` when it threw.
 * A planned task's run is the other implementation (../tasks/task-target.ts): its record is the run
 * itself, and nobody watches it.
 */

import { maybeTitleConversation } from './title.ts'
import mongo from '#mongo'
import { InvalidToolApprovalSignatureError, type ModelMessage } from 'ai'
import type { Conversation, ConversationMessage } from '#types'
import { wakeIfAnswered } from './waits.ts'
import {
  runStopReasonMessage, partsText, withAppendedText, textPart,
  type MessagePart, type ConversationTurnRun, type RunStopReason
} from './operations.ts'
import type { ChatActivity } from '@agents/shared/agent-activity'
import type { UsageIdentity } from '../usage/operations.ts'
import type { getSettings } from '../settings/service.ts'
import type { AgentSession } from '../agent-session/session.ts'
import type { TurnSurface, TaskOutcome } from './service-tools.ts'
import { chatFactsOnly, withServerFacts, personRoleFact, siteFact, LOCATION_KEY } from '../agent-session/host-events.ts'
import { usesPageTools } from '../agent-session/personal-agent.ts'
import { isPersonalAgentId } from '@agents/shared/agent-audit'
import { MODERATION_REFUSAL } from '../moderation/operations.ts'
import { loadHistory, compactHistory, type HistoryContext } from './turn-history.ts'
import { turnStartHistory, pageToolsKey, type ToolContext } from './step-context.ts'
import { keptIncrements, placeIncrements, foldToldWithResults } from './host-placement.ts'
import { nextIncrement, renderIncrement, HOST_CONTEXT_PART, type HostIncrement } from '../agent-session/host-increments.ts'
import { pendingWaitReminder, settleInterruptedParts, type InterruptReason, type StopCause } from './interrupted-turn.ts'
import { updateMessage, settleStoredToolPart, repauseStoredScript, storeEarlierScriptTrace, finishRun, conversationCost, saveToolContext, type ApprovedCallsEnd } from './service.ts'
import { storeScriptPause, scriptPauseOf, dropScriptPause } from '../code-mode/pauses.ts'
import type { CodeModeApprovalInterrupt } from '@ai-sdk/code-mode'
import type { ScriptDecision, ScriptSpent } from '../code-mode/code-tools.ts'
import { sessionFor, notifyMessage, notifyActivity } from '../agent-session/registry.ts'
import { livePartsOf } from './live-runs.ts'
import { reviewContextOfConversation, type ReviewContext } from '../approval-review/operations.ts'
import log from '@data-fair/lib-node/log.js'

/** What a watcher is told while a turn runs. A target nobody watches sends nothing. */
export interface TurnFrames {
  delta: (kind: 'text' | 'reasoning', text: string) => void
  activity: (value: ChatActivity | null) => void
  /**
   * This turn's message as it stands, mid-turn (`pending`). The SETTLED frame is not the loop's: `close`
   * and `fail` send exactly one, once the message is closed in the store. One end-of-turn frame is a
   * contract — a client reads `pending: false` as "this turn is done", so a duplicate reads as the next
   * turn's answer — and an approval card must not be decidable before its message is closed (see
   * decideApproval).
   */
  message: (parts: MessagePart[]) => void
  /** A code_mode script's nested calls, as stored parts, under the call that ran it (api/src/code-mode/code-tools.ts). */
  trace: (frame: { parentToolCallId: string, name: string, parts: MessagePart[], pending: boolean }) => void
}

export interface TurnHistoryRequest {
  identity: UsageIdentity
  budget: number
  settings: Awaited<ReturnType<typeof getSettings>>
  abortSignal: AbortSignal
  agentId: string
}

/** A decided pause of the previous turn's script, to resume. */
export interface DecidedScriptPause {
  /** The code_mode call, as stored: `approval-responded`, its `toolMetadata.nested` the call it stopped at. */
  part: Extract<MessagePart, { type: 'dynamic-tool' }>
  /** Its continuation; none once expired (the TTL removed it). */
  interrupt?: CodeModeApprovalInterrupt
  /** The decisions made on that continuation before it paused again (parallel calls), the latest excluded. */
  earlierDecisions: ScriptDecision[]
  /** Its trace so far: the calls made before the pause. */
  trace: MessagePart[]
  /** What the script had used before the pause, counted again in the turn that resumes it. */
  spent?: ScriptSpent
}

export interface TurnScriptPauses {
  /** The previous message's paused scripts the person has decided on: what this turn resumes first. */
  decided: () => Promise<DecidedScriptPause[]>
  /** Keep a pause's continuation for its decision; false when too large to keep. */
  store: (toolCallId: string, interrupt: CodeModeApprovalInterrupt, decisions: ScriptDecision[], spent: ScriptSpent) => Promise<boolean>
  /** A resumed script that paused again: its earlier part asks once more (repauseStoredScript). */
  repause: (toolCallId: string, ask: { approvalId: string, toolMetadata: Record<string, unknown> }) => Promise<void>
  /** A resumed script's whole trace, onto its earlier message. */
  storeTrace: (parentToolCallId: string, parts: MessagePart[]) => Promise<void>
  /** A pause resumed: its continuation is no longer needed. */
  drop: (toolCallId: string) => Promise<void>
}

/** What one turn produced. The model loop replaces the body that fills this in. */
export interface TurnResult {
  /** The turn's ordered parts — the record itself, not a rendering of it. */
  parts: MessagePart[]
  steps: number
  credits: number
  stopReason: RunStopReason
  /** Which ceiling stopped it, when the stop reason alone would be ambiguous. */
  stopDetail?: string
  /** The wait the turn handed over on, left open for the person to answer (stopReason 'waiting'). */
  handover?: { toolCallId: string, expecting?: string }
  /** The turn ended on a call needing the person's approval (stopReason 'awaiting-approval'). */
  awaitingApproval?: true
  /** The tool awaiting approval when its card is not in this turn's parts (a resumed script paused again). */
  approvalToolName?: string
  /**
   * The idle watchdog aborted the stream. The SDK ends an aborted stream without throwing, so the turn
   * still returns — but approved calls run before any part is emitted, unseen by the watchdog, and one
   * slower than its timeout may have run (or still be running) when it fired.
   */
  idleAborted?: true
  /**
   * Set when the parts ALREADY say what went wrong, so no stop-reason notice is appended.
   *
   * One turn, one explanation. An empty completion is the case: it reports `error` — the run must
   * record a fault, and a test and an admin both read that — while its message already carries the
   * "I was not able to produce a response" fallback. Without this the person got both that sentence
   * and a generic "this turn failed", which reads as two different failures.
   */
  selfExplained?: boolean
  /** Refused before any model call (disabled, no identity, a quota, moderation): its parts are the refusal. */
  refused?: true
}

/**
 * How a turn that THREW ended, as the driver (executor.ts, driveTurn) classified it: the target settles
 * its record from this and closes the run.
 */
export interface TurnFailure {
  stopReason: RunStopReason
  /** The run's terminal status: a late moderation block is `done`, declining WAS the answer. */
  status: 'error' | 'aborted' | 'done'
  /** The error recorded on the run; absent for a late moderation block. */
  error?: string
  /** What the throw may say to the person, the transcript and the model (publicErrorDetail). */
  detail: string
  /** Why the turn was stopped, when it was: absent for a turn that failed on its own. */
  stopCause?: StopCause
  /** What the calls still open are settled as having been interrupted by. */
  interrupt: InterruptReason
  /** The throw itself, for a target that must tell one kind of failure from another. */
  cause: unknown
}

export interface TurnTarget {
  /** Which tools the service adds to the turn (see ./service-tools.ts). */
  surface: TurnSurface
  /** The zone "today" is told in, in the system prompt: a task run's schedule's. Undefined = the default zone. */
  timeZone?: string
  /** The page in front of the person, as the turn started: its tools and host events. Undefined is normal. */
  session?: AgentSession
  /** The site the conversation was started on, when it recorded one: a configured agent's home. */
  conversationSiteUrl?: string
  /**
   * The conversation message this turn writes: what a page attaching mid-turn is shown the answer so far
   * as (see ./live-runs.ts), and the history bound recorded on the turn's telemetry.
   */
  messageSeq?: number
  /** The model's context for this turn, within budget, as it is sent. */
  /**
   * `prefixCleared`: results cleared before the first step because the page's tools changed since the last turn.
   * `previewRevisions`: the revision of the change each stored call was decided on, by call id (a replayed approval sends it).
   */
  history: (request: TurnHistoryRequest) => Promise<{ messages: ModelMessage[], credits: number, hostContext: string, context?: HistoryContext, hostPart?: MessagePart, toolContext?: ToolContext, prefixCleared?: string[], previewRevisions?: Record<string, string> }>
  /**
   * Keep what the turn's last request sent (step-context.ts state) for the next turn's history: a conversation's turns
   * follow each other; a task run starts fresh, and has none.
   */
  saveToolContext?: (state: ToolContext) => Promise<void>
  /** Persist the turn's structure as it stands: called when a call opens or settles. */
  persist: (parts: MessagePart[]) => Promise<void>
  frames: TurnFrames
  /** A result for a call an EARLIER turn made: an approved call the SDK executed on replay. */
  settleEarlierCall: (toolCallId: string, settled: Parameters<typeof settleStoredToolPart>[2]) => Promise<void>
  /**
   * Where a code_mode script paused for a person is kept until the decision, and found again to resume it
   * (api/src/code-mode, model-loop.ts). A conversation's only: a task run has no person to decide.
   */
  scriptPauses?: TurnScriptPauses
  /**
   * What the approval reviewer judges a call against (api/src/approval-review): the people's messages, or the
   * task's prompt without its payloads, beside `instructions` (the agent's persona and instructions).
   */
  reviewContext: (instructions: string) => Promise<ReviewContext>
  /** Where `report_outcome` lands: only a task run has an outcome to report (see ./service-tools.ts). */
  reportOutcome?: (outcome: TaskOutcome) => void
  /** The normal end: write the record and close the run. */
  close: (result: TurnResult) => Promise<void>
  /** The end of a turn that threw: settle the record from what it produced, and close the run. */
  fail: (failure: TurnFailure) => Promise<void>
}

/**
 * Tell a watching page what its conversation has cost so far (see the `cost` frame). Only when
 * someone is watching: the aggregate is cheap, but there is no reason to run it for nobody.
 */
const sendConversationCost = async (conversationId: string, known?: number) => {
  const session = sessionFor(conversationId)
  if (!session) return
  session.send({ type: 'cost', conversationCost: await conversationCost(conversationId, known === undefined ? undefined : { credits: known }) })
}

/**
 * Close a conversation's run that failed before its target was opened: no assistant message exists
 * (appendMessage itself failed), so the run carries the failure alone. Otherwise the same rules as
 * `fail`, and a watcher is told the turn ended.
 */
export const closeConversationRunBare = async (run: ConversationTurnRun, failure: TurnFailure) => {
  const { status, stopReason, error, detail } = failure
  const finished = await finishRun(run, { status, stopReason, ...(error !== undefined ? { error } : {}) })
    .catch(finishErr => { log.error('autonomous agent run could not be closed out', { code: 'run-close-out', runId: run.id, err: finishErr }); return undefined })
  await sendConversationCost(run.conversationId, finished?.conversationCredits).catch(() => {})
  sessionFor(run.conversationId)?.send({ type: 'turn-end', stopReason, detail })
}

/**
 * A conversation's turn: history from its messages, the record on its assistant message (`message`,
 * created empty and pending by runTurn), frames to whoever watches it NOW.
 *
 * A turn that handed over looks, once closed, for an answer the person gave while it was finishing
 * (`wakeIfAnswered`, waits.ts).
 */
export const conversationTarget = (
  run: ConversationTurnRun,
  message: Pick<ConversationMessage, 'id' | 'seq'>,
  conversation: Conversation
): TurnTarget => {
  const messageSeq = message.seq
  // WHO SEES THIS TURN: whoever watches the conversation now, read at each send. The session the turn
  // started with is still what its page tools and host events belong to; but a reload or a second tab
  // replaces it mid-turn, and a turn sending to the session it began with went silent for the page
  // actually open — not even its `turn-end` arrived.
  const watcher = () => sessionFor(run.conversationId)
  const session = sessionFor(run.conversationId)
  // The earlier message a resumed script paused again on (scriptPauses.repause): sent once the run is closed.
  let repaused: Awaited<ReturnType<typeof repauseStoredScript>> = null
  return {
    surface: 'chat',
    session,
    ...(conversation.siteUrl ? { conversationSiteUrl: conversation.siteUrl } : {}),
    messageSeq,
    history: async ({ identity, budget, settings, abortSignal, agentId }) => {
      const loaded = await loadHistory(run.conversationId, messageSeq, conversation)
      // The results the previous turn's last request sent cleared, cleared again before anything reads the history, and
      // the old ones cleared when the page's tools changed since (turnStartHistory): the increment below then tells
      // again what they told (foldToldWithResults), and an unchanged prefix stays as it was sent.
      const toolContext = conversation.toolContext
      const pageTools = session && usesPageTools(agentId) ? pageToolsKey(session.tools()) : undefined
      const start = turnStartHistory(loaded.messages, toolContext, pageTools, budget)
      const compacted = await compactHistory(run, identity, { ...loaded, messages: start.messages }, budget, settings, abortSignal, { agentId })
      // What the page reported, told by stored increments (agent-session/host-increments.ts): the keys
      // that changed since the increments still sent told them, the events drained, then the reminder that
      // the person was waited on, LAST so it is the final thing the model reads before their words (in the
      // interrupted wait's own result it sat ahead of the new question, and judged runs answered the
      // question and never waited again).
      const kept = keptIncrements(loaded.hostIncrements, compacted.context)
      let increment: HostIncrement | null = null
      // An APPROVAL run tells nothing, and leaves the events pending for the next turn: the SDK executes
      // the decided calls only when the history ends on the tool message holding the decision, and an
      // increment placed after it left the approved call unrun and unanswered.
      if (run.trigger !== 'approval') {
        const reminder = pendingWaitReminder(compacted.messages)
        // An agent that does not work through its page (usesPageTools) is told the chat's own facts only.
        const pageStore = session && (usesPageTools(agentId) ? session.hostEvents : chatFactsOnly(session.hostEvents, session.chatFactKeys))
        // A configured agent is told who it talks to (the person's role in its organization) and on which site.
        const configured = !isPersonalAgentId(agentId)
        const facts = [
          ...(configured && run.triggeredByRole ? [personRoleFact(run.triggeredByRole)] : []),
          ...(configured && conversation.siteUrl ? [siteFact(conversation.siteUrl)] : [])
        ]
        const store = withServerFacts(pageStore ?? null, facts)
        increment = nextIncrement(
          // The page values a tool result still sent reported after an action count as told too.
          foldToldWithResults(kept, compacted.messages, compacted.seqs, session?.hostEvents.knownKeys() ?? new Set()),
          store?.snapshot(),
          store?.hasPending() ? store.takePending() : [],
          reminder ? [reminder] : []
        )
      }
      const told = [...kept, ...(increment ? [{ seq: messageSeq, increment }] : [])]
      const messages = placeIncrements(compacted.messages, compacted.seqs, told.map(entry => ({ seq: entry.seq, text: renderIncrement(entry.increment) })))
      return {
        messages,
        credits: compacted.credits,
        hostContext: increment ? renderIncrement(increment) : '',
        context: compacted.context,
        ...(toolContext || start.prefixCleared.length ? { toolContext: { ...toolContext, cleared: [...(toolContext?.cleared ?? []), ...start.prefixCleared] } } : {}),
        ...(start.prefixCleared.length ? { prefixCleared: start.prefixCleared } : {}),
        ...(increment ? { hostPart: { type: HOST_CONTEXT_PART, data: increment } as unknown as MessagePart } : {}),
        previewRevisions: loaded.previewRevisions
      }
    },
    saveToolContext: async (state) => { await saveToolContext(run.conversationId, state) },
    persist: async (parts) => { await updateMessage(run.conversationId, messageSeq, { parts, pending: true }) },
    frames: {
      delta: (kind, text) => { watcher()?.send({ type: 'delta', kind, text }) },
      activity: (value) => { notifyActivity(run.conversationId, value) },
      message: (parts) => { notifyMessage(run.conversationId, { seq: messageSeq, parts }, true) },
      trace: (frame) => { watcher()?.send({ type: 'trace', ...frame }) }
    },
    settleEarlierCall: async (toolCallId, settled) => {
      const message = await settleStoredToolPart(run.conversationId, toolCallId, settled)
      if (message) notifyMessage(run.conversationId, message)
    },
    scriptPauses: {
      // From the last message before this turn's, as the SDK executes approvals from the last message only — the last
      // the replay keeps: an earlier approval run that paused the script again left its own message empty.
      decided: async () => {
        const recent = await mongo.messages
          .find({ conversationId: run.conversationId, seq: { $lt: messageSeq } }, { projection: { _id: 0, role: 1, parts: 1 } })
          .sort({ seq: -1 })
          .limit(20)
          .toArray()
        const previous = recent.find(message => (message.parts ?? []).some(part => part.type !== 'step-start'))
        if (previous?.role !== 'assistant') return []
        const parts = (previous.parts ?? []) as MessagePart[]
        const decided: DecidedScriptPause[] = []
        for (const part of parts) {
          if (part.type !== 'dynamic-tool' || part.state !== 'approval-responded' || !(part.toolMetadata as { nested?: unknown } | undefined)?.nested) continue
          const trace = parts.find(p => p.type === 'data-trace' && (p as { data?: { parentToolCallId?: string } }).data?.parentToolCallId === part.toolCallId) as { data?: { parts?: MessagePart[] } } | undefined
          const pause = await scriptPauseOf(run.conversationId, part.toolCallId)
          decided.push({ part, ...(pause ? { interrupt: pause.interrupt } : {}), earlierDecisions: pause?.decisions ?? [], trace: trace?.data?.parts ?? [], ...(pause?.spent ? { spent: pause.spent } : {}) })
        }
        return decided
      },
      store: async (toolCallId, interrupt, decisions, spent) => await storeScriptPause({ conversationId: run.conversationId, toolCallId, owner: run.owner, interrupt, decisions, spent }),
      // The page is shown the new card once this run is closed (close, below): decided while the run still finishes,
      // its finishRun would settle the call as not run (settleApprovedWithoutResult).
      repause: async (toolCallId, ask) => {
        repaused = await repauseStoredScript(run.conversationId, toolCallId, ask) ?? repaused
      },
      storeTrace: async (parentToolCallId, parts) => {
        const message = await storeEarlierScriptTrace(run.conversationId, parentToolCallId, parts)
        if (message) notifyMessage(run.conversationId, message)
      },
      drop: async (toolCallId) => { await dropScriptPause(run.conversationId, toolCallId) }
    },
    // Every message the people wrote in this conversation, as stored (an action button's hidden context
    // included, part of the user turn), not the model's compacted view: a recap is the model's words. And the
    // gated calls between them, with how each was decided (reviewContextOfConversation).
    reviewContext: async (instructions) => {
      const stored = await mongo.messages
        .find({ conversationId: run.conversationId, role: { $in: ['user', 'assistant'] }, seq: { $lt: messageSeq } }, { projection: { _id: 0, role: 1, parts: 1 } })
        .sort({ seq: 1 })
        .toArray()
      // The chat's language (a chat fact, host-state), for the card's line: absent on a turn no page watches.
      const language = session?.hostEvents.snapshot().state.find(event => event.key === 'language')?.detail
      return reviewContextOfConversation(stored.map(message => ({ role: message.role, parts: (message.parts ?? []) as MessagePart[] })), instructions, language)
    },

    close: async (result) => {
      // An approval run's approved calls left without a result (finishRun settles them): "did not run"
      // is certain on THIS path — the SDK executes approved calls before the first step and reports
      // every one of them, so a call still `approval-responded` after a run that RETURNED was never
      // executed (its replay ended on a message posted before the run started). Except after an idle
      // abort, which ends the stream without throwing while a slow approved call may still be executing.
      const approvedCalls: ApprovedCallsEnd = result.refused
        ? { ran: 'no', detail: `the turn was refused: ${partsText(result.parts).trim() || 'no reason given'}` }
        : result.idleAborted
          ? { ran: 'unknown', detail: 'the model stream went silent' }
          : { ran: 'no', detail: 'the turn continuing from the decision ended without reaching it' }
      // A turn that stopped for a reason other than finishing explains itself, appended to
      // whatever it did manage to produce.
      // A handover is not a stop to explain: its own message, already in the parts, says what is next.
      const notice = result.stopReason === 'completed' || result.stopReason === 'waiting' || result.stopReason === 'awaiting-approval' || result.selfExplained
        ? ''
        : runStopReasonMessage(result.stopReason, result.stopDetail)
      const finalParts = notice ? withAppendedText(result.parts, notice) : result.parts
      // The answer and the run's close in one write sequence — see finishRun.
      // A run stopped by a guard or a budget is still a completed run: it did work and said so. But a
      // turn that REFUSED — no enrolled identity, an exhausted credit cap — returns stopReason 'error'
      // without throwing, and must not be reported as done.
      const handoverLocation = result.handover
        ? sessionFor(run.conversationId)?.hostEvents.snapshot().state.find(event => event.key === LOCATION_KEY)?.detail
        : undefined
      const finished = await finishRun(
        run,
        { status: result.stopReason === 'error' ? 'error' : 'done', stopReason: result.stopReason },
        {
          message: { seq: messageSeq, patch: { parts: finalParts as any, pending: false } },
          approvedCalls,
          ...(result.handover
            ? {
                conversation: {
                  pendingWait: {
                    messageSeq,
                    toolCallId: result.handover.toolCallId,
                    ...(result.handover.expecting ? { expecting: result.handover.expecting } : {}),
                    since: new Date().toISOString(),
                    ...(handoverLocation ? { location: handoverLocation } : {}),
                    // The person whose turn handed over: their action starts the next one, billed as theirs.
                    ...(run.triggeredBy ? { triggeredBy: run.triggeredBy } : {}),
                    ...(run.triggeredByRole ? { triggeredByRole: run.triggeredByRole } : {})
                  }
                }
              }
            : {})
        }
      )
      // The turn's one settled frame (see TurnFrames), as stored: notice included, and an approval card
      // decidable only now that its message is closed.
      notifyMessage(run.conversationId, { seq: messageSeq, parts: finalParts })
      if (repaused) notifyMessage(run.conversationId, repaused)

      // The conversation's total, now including this turn — returned by the close itself — then the
      // end-of-turn signal, so a page that refreshes on turn-end already holds the new figure.
      // Best-effort: a figure for a display must never turn a finished turn into a failed one.
      await sendConversationCost(run.conversationId, finished.conversationCredits).catch(() => {})
      // A handover's label, BEFORE turn-end: it outlives the turn — it tells the person the next move is
      // theirs, and keeps Stop on screen to decline it — and sent first there is no instant between the
      // turn ending and the wait showing, in which the chat would read as simply done.
      if (result.handover) {
        notifyActivity(run.conversationId, { kind: 'waiting', expecting: result.handover.expecting ?? '' })
      }
      if (result.awaitingApproval) {
        const pending = finalParts.find(p => p.type === 'dynamic-tool' && p.state === 'approval-requested')
        // A script's card is its paused call's: the label names that tool, not code_mode.
        const nested = pending?.type === 'dynamic-tool' ? (pending.toolMetadata as { nested?: { toolName?: string } } | undefined)?.nested?.toolName : undefined
        notifyActivity(run.conversationId, { kind: 'approval', toolName: result.approvalToolName ?? nested ?? (pending?.type === 'dynamic-tool' ? pending.toolName : '') })
      }
      // A title for a new conversation, from its first exchange (conversations/title.ts). Off the
      // person's path; a refused first turn has nothing to title.
      if (!result.refused) maybeTitleConversation(run).catch(err => log.warn('could not title a conversation', { code: 'conversation-title', conversationId: run.conversationId, err }))
      // The end-of-turn signal, so a watching page stops its spinner without polling for it.
      sessionFor(run.conversationId)?.send({
        type: 'turn-end',
        stopReason: result.stopReason,
        ...(result.stopDetail ? { detail: result.stopDetail } : {})
      })
      if (result.handover) {
        // The person may have acted while the turn was still finishing: that answer is already buffered.
        await wakeIfAnswered(run.conversationId).catch(err => log.error('could not wake a conversation on its pending wait', { code: 'conversation-wake', conversationId: run.conversationId, err }))
      }
    },

    fail: async ({ stopReason, status, error, detail, stopCause, interrupt, cause }) => {
      // The message is finalised FIRST, and the run closed after, because the terminal run state
      // is the end-of-turn signal a reader stops on: closing the run first
      // would leave every failed, aborted and timed-out turn showing a message stuck `pending`.
      //
      // This does NOT give up the guarantee that sent these two the other way round originally —
      // that whatever brought us here (a mongo blip, a shutdown) is likely to fail the message
      // write too, and a run left `running` is worse than a message left without its notice,
      // since the run is what every reader and the boot sweep key on. That is preserved by
      // CATCHING the message write rather than by ordering it last: finishRun still runs.
      //
      // APPENDED to what was persisted, not replacing it. `message` is the empty document created
      // before the turn, so the partial text and the tool traffic the executor has since written live
      // only in the store — replacing the parts here would delete the record of everything the turn
      // actually did, which is exactly what must survive a failure.
      // From MEMORY when the turn ran here, which is the common case: the answer's text is written
      // only at the end, so the store holds the tool traffic but not what was said around it — a
      // reply stopped mid-sentence would lose its words from the record. The store is the fallback for
      // a turn that never got as far as producing parts.
      const live = livePartsOf(run.id)
      const persisted = live
        ? { parts: live }
        : await mongo.messages
          .findOne({ id: message.id }, { projection: { _id: 0, parts: 1 } })
          .catch(() => null)
      // Every call still open gets a result saying why it never completed (port of main's #73): a call
      // with no result is dropped on replay, so the model would never learn what it had been doing —
      // judged runs then denied work they had done and redid it.
      const settled = settleInterruptedParts((persisted?.parts ?? []) as MessagePart[], interrupt)
      // No stop notice when the person SPOKE: their message follows and answers it, and the notice
      // would be replayed to the model as its own words. Stop, the clock and errors keep theirs.
      const finalParts = stopCause === 'late-block'
        // A LATE moderation block: the reply to a message that should never have been answered is
        // dropped, and the person reads the same refusal as an on-time block. The tool calls already
        // made stay, settled, because they happened — and a call without its result is dropped on
        // replay, which would hide from the model that it had acted.
        ? [...settled.filter(part => part.type === 'dynamic-tool'), { type: 'data-refusal', data: { kind: 'moderation' } } as MessagePart, textPart(MODERATION_REFUSAL)]
        : interrupt === 'message' ? settled : withAppendedText(settled, runStopReasonMessage(stopReason, detail))
      // Approved calls left without a result (finishRun settles them): whether one ran before the throw
      // is not known here — except for a signature that failed verification, which the SDK checks
      // before executing anything (a secret rotated between the request and the decision).
      const approvedCalls: ApprovedCallsEnd = InvalidToolApprovalSignatureError.isInstance(cause)
        ? { ran: 'no', detail: 'the approval could not be verified (its signature did not match)' }
        : { ran: 'unknown', detail }
      // The message, then the run (finishRun) — the message write CAUGHT inside it, so whatever failed
      // it still lets the run close.
      const finished = await finishRun(
        run,
        { status, stopReason, ...(error !== undefined ? { error } : {}) },
        { message: { seq: messageSeq, patch: { parts: finalParts as any, pending: false } }, approvedCalls }
      ).catch(finishErr => { log.error('autonomous agent run could not be closed out', { code: 'run-close-out', runId: run.id, err: finishErr }); return undefined })
      // Same reason as the success path: the notice explaining the failure has to reach the page that
      // is watching, not only the store. `turn-end` alone stops the spinner without saying why. From
      // the parts just written, rather than read back.
      notifyMessage(run.conversationId, { seq: messageSeq, parts: finalParts })
      // A failed turn ends the same way for a watcher as a successful one: the page must stop waiting
      // whatever happened. "Failure is a message, not a silence" applies to the socket too.
      //
      // LAST, as on the success path, and that order is the contract: `turn-end` means "the record is
      // final". It used to go out first, before the message was settled — so anything reacting to it,
      // a client refetching or a test reading the record, could see an interrupted turn's calls still
      // open. Found by the interrupted-turn api spec, which passed alone and failed in sequence.
      await sendConversationCost(run.conversationId, finished?.conversationCredits).catch(() => {})
      sessionFor(run.conversationId)?.send({ type: 'turn-end', stopReason, detail })
    }
  }
}
