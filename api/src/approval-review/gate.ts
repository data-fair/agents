/**
 * The review gate: the one AI SDK `toolApproval` function deciding each tool call of a configured agent's turn
 * (docs/architecture/autonomous-agents.md, "Routes"). Pure: the review itself is a
 * parameter (createTurnReviewer, ./service.ts), so the decision table is unit-tested on its own.
 *
 * A function form of `toolApproval` replaces the tools' own `needsApproval` (the SDK consults only one), so the
 * gate answers for every tool: the reviewed ones by their route, the others by their `needsApproval`. It also
 * composes the denial of approved calls whose tool is gone (./../conversations/approved-calls.ts), and is called
 * again on replay of a person-approved call, where anything but `denied` runs it.
 *
 * Nested `code_mode` calls do not pass through `toolApproval`: their wrapper (api/src/code-mode/code-tools.ts) calls
 * `reviewNested`, pausing the script for a person where the record asks one (`asksPerson`, in a chat), and
 * `noteNested` for every nested call that ran, so a script that read outside content makes the turn exposed.
 */
import { isDeepStrictEqual } from 'node:util'
import type { ModelMessage, ToolApprovalConfiguration, ToolSet } from 'ai'
import type { ReviewRoute } from '@agents/shared/approval-policy'
import type { ApprovalClass } from '../conversations/approval-policy.ts'
import { goneApprovedToolNames, TOOL_NO_LONGER_AVAILABLE } from '../conversations/approved-calls.ts'
import { isScanned } from '../tripwire/operations.ts'
import { CODE_MODE_TOOL_NAME } from '../code-mode/operations.ts'
import type { ReviewChange } from './change.ts'
import { BREAKER_TRIPPED_REASON, BUDGET_SPENT_REASON, PERSON_NEEDED_REASON, createReviewBreaker, earlierCallOfRecord, refusalTextOf, type CheckedArgument, type EarlierCall, type Exposure, type ProposedCall, type ReviewKind, type ReviewRecord } from './operations.ts'

export type { ReviewRoute }

export interface GateTool {
  needsApproval?: unknown
  annotations?: Record<string, unknown>
  server?: string
  title?: string
  /** The arguments its server checks before the call (`x-checked`, checkedArgumentsOf). */
  checked?: Record<string, CheckedArgument>
  /** Present on the tools the reviewer judges: their route, class and kind. */
  review?: { route: ReviewRoute, cls: ApprovalClass, kind: ReviewKind, destructiveRoute?: ReviewRoute }
  /**
   * What a call would change, read from its server's preview tool before the call is decided (SourcedTool.preview):
   * never throws by contract, `unavailable` on any failure. Absent on a page tool.
   */
  preview?: (input: unknown) => Promise<ReviewChange>
  /** Its server is this platform's own (isBuiltInServerId): only then does the service state the change itself. */
  ownServer?: boolean
}

export interface ReviewGate {
  toolApproval: ToolApprovalConfiguration<ToolSet, any>
  /** A nested `code_mode` call to a reviewed tool, judged against the latest step's messages. */
  reviewNested (toolCallId: string, toolName: string, input: unknown): Promise<ReviewRecord>
  /** The source of a script whose calls are reviewed (one resumed in a later run, whose code_mode call this gate did not see). */
  noteScript (toolCallId: string, js: string): void
  /** A nested call that ran (reviewed or not): its tool's output entered the script. */
  noteNested (toolName: string): void
  recordOf (toolCallId: string): ReviewRecord | undefined
  /** The change its server previewed for a gated call, reviewed or put to a person: stored as `toolMetadata.change`. */
  changeOf (toolCallId: string): ReviewChange | undefined
  readonly tripped: boolean
}

type Status = { type: 'approved' | 'denied' | 'user-approval', reason?: string } | { type: 'not-applicable' }

/**
 * Whether `messages` hold a person's approval of this call: on replay, it is not reviewed again. Only the LAST
 * message's responses count, when it is a tool message, as the SDK's own collectToolApprovals reads them: a
 * response is answered by the replay that follows it, so an older one is history, never a pass for a new call.
 */
const approvedIn = (messages: ModelMessage[], toolCallId: string): boolean => {
  const last = messages.at(-1)
  if (last?.role !== 'tool' || !Array.isArray(last.content)) return false
  const granted = new Set((last.content as any[]).filter(part => part.type === 'tool-approval-response' && part.approved === true).map(part => part.approvalId))
  if (!granted.size) return false
  for (const message of messages) {
    if (message.role !== 'assistant' || !Array.isArray(message.content)) continue
    for (const part of message.content as any[]) {
      if (part.type === 'tool-approval-request' && part.toolCallId === toolCallId && granted.has(part.approvalId)) return true
    }
  }
  return false
}

/**
 * A call that stores nothing, as the platform's own server states it: a form edit of the caller's session
 * (`summary.persists === false`, strictly). Another server's statement, an unavailable change or an absent flag is
 * no such statement: the call is reviewed. The save that stores the session's edits is reviewed with their net change.
 */
const isDraftEdit = (tool: GateTool, change: ReviewChange | undefined): boolean =>
  tool.ownServer === true && !!change && !('unavailable' in change) && change.summary.persists === false

const withReason = (type: 'approved' | 'denied' | 'user-approval', reason: string): Status => reason ? { type, reason } : { type }

/**
 * Whether a review's record puts the call to a person, where one can decide (a chat): unsure, or an allow on the
 * `reviewer+person` route. Never a deny, nor a call refused unreviewed (a tripped breaker, a spent budget): the rule
 * statusOf applies to a direct call, for a script's (its wrapper pauses the script on it).
 */
/** The call's own server states it is destructive and that it stores its change (a form save that publishes). */
const isDestructiveChange = (tool: GateTool, change: ReviewChange | undefined): boolean =>
  tool.ownServer === true && !!change && !('unavailable' in change) && change.target.destructive === true && change.summary.persists !== false

export const asksPerson = (record: ReviewRecord, route: ReviewRoute): boolean =>
  record.code !== 'breaker-tripped' && record.code !== 'draft' && (record.outcome === 'unsure' || (record.outcome === 'allow' && (route !== 'reviewer' || record.personAgain === true)))

/**
 * What a review's record decides: a denial is final; unsure asks a person in a chat and denies elsewhere. A denial
 * tells the model not to work around it (reviewerDenialText), a failed review that it could not be reviewed
 * (reviewUnavailableText, refusalTextOf); a card's reason is the reviewer's own, for the person.
 */
const statusOf = (record: ReviewRecord, route: ReviewRoute, surface: 'chat' | 'task'): Status => {
  // A draft edit is as a read for approval: it runs, with no card on any route.
  if (record.code === 'draft') return { type: 'approved' }
  if (record.outcome === 'deny' || (record.outcome === 'unsure' && surface === 'task')) return { type: 'denied', reason: refusalTextOf(record) }
  if (record.outcome === 'unsure') return withReason('user-approval', record.reason)
  return withReason(route === 'reviewer' && !record.personAgain ? 'approved' : 'user-approval', record.reason)
}

export const createReviewGate = (opts: {
  /** Live: the loop's tool map changes between steps. */
  tools: () => Record<string, GateTool>
  /** The turn's starting history, for goneApprovedToolNames. */
  history: ModelMessage[]
  surface: 'chat' | 'task'
  review: (call: ProposedCall, exposure: Exposure, earlierCalls: EarlierCall[]) => Promise<ReviewRecord>
  /**
   * The conversation's gated calls before this turn (reviewContextOfConversation), and how many of the people's
   * messages the intent shows: this turn's calls follow the last one.
   */
  earlier?: { calls: EarlierCall[], afterMessage: number }
  /** `turnScripts`: the code_mode calls of this turn, whose scripts' calls are noted as they run (noteNested) */
  exposure: (messages: ModelMessage[], turnScripts: ReadonlySet<string>) => Exposure
  /**
   * Whether the turn's credit budget is spent (R16). The loop checks it between steps only; a script's calls run
   * inside one step, each review spending credits, so a nested call checks it first and is denied once it is.
   */
  budgetSpent?: () => boolean
}): ReviewGate => {
  const breaker = createReviewBreaker()
  const records = new Map<string, ReviewRecord>()
  // Scanned tools whose output entered a script this turn: not in any step's messages, a script's own result
  // being the script's.
  const nestedScanned = new Set<string>()
  // The source of each script of the turn, by its code_mode call id: a nested call (`<id>:tool-N`) is reviewed with it.
  const scripts = new Map<string, string>()
  const scriptOf = (nestedCallId: string) => scripts.get(nestedCallId.replace(/:tool-\d+$/, ''))
  // The messages of the latest step, for nested calls: the context their script was written in.
  let stepMessages: ModelMessage[] = opts.history
  // This turn's reviewed calls, in order, as decided: the next review sees them after the earlier turns' ones.
  const turnCalls: EarlierCall[] = []
  // Each gated call's preview, asked of its server once per call: a second consult or a replay reads it again. Keyed
  // by the call id AND its tool and arguments: a provider may pass the model's own ids through, and a reused id with
  // another call must not inherit a preview (it decides whether a call is reviewed at all).
  const previews = new Map<string, { toolName: string, input: unknown, pending: Promise<ReviewChange> }>()
  const changes = new Map<string, ReviewChange>()

  /**
   * What the call would change, before any route decides it. Its outcome never changes the status: a failed preview
   * neither blocks nor allows (a rejection, against the contract, reads as unavailable).
   */
  const previewOf = async (toolCallId: string, toolName: string, tool: GateTool, input: unknown): Promise<ReviewChange | undefined> => {
    const preview = tool.preview
    if (!preview) {
      changes.delete(toolCallId)
      return undefined
    }
    let memo = previews.get(toolCallId)
    if (!memo || memo.toolName !== toolName || !isDeepStrictEqual(memo.input, input)) {
      memo = { toolName, input, pending: preview(input).catch((): ReviewChange => ({ unavailable: true, at: new Date().toISOString(), cause: 'error' })) }
      previews.set(toolCallId, memo)
    }
    const pending = await memo.pending
    // another server's change is marked: stored for the person's card as that server's description, never reviewed
    const change: ReviewChange = tool.ownServer === true ? pending : { ...pending, external: true }
    changes.set(toolCallId, change)
    return change
  }

  const draftRecord = (messages: ModelMessage[]): ReviewRecord =>
    ({ outcome: 'allow', reason: '', code: 'draft', exposed: exposureFor(messages).exposed, at: new Date().toISOString() })

  const toolOf = (toolName: string): GateTool | undefined => {
    const tools = opts.tools()
    return Object.hasOwn(tools, toolName) ? tools[toolName] : undefined
  }

  const exposureFor = (messages: ModelMessage[]): Exposure => {
    const base = opts.exposure(messages, new Set(scripts.keys()))
    if (!nestedScanned.size) return base
    return { exposed: true, tools: [...new Set([...base.tools, ...nestedScanned])] }
  }

  // `nested`: a script's call. In a chat it asks a person as a direct call does (its script pauses); it differs in
  // being checked against the budget first, the loop's own check running between steps only.
  const review = async (toolCallId: string, toolName: string, tool: GateTool & { review: NonNullable<GateTool['review']> }, input: unknown, messages: ModelMessage[], nested: boolean) => {
    // ONCE TRIPPED, every further reviewed call is denied unreviewed: the turn stops after its step, but a running
    // script, or the step's later calls, would otherwise go on trying variants until one is allowed. Not counted.
    const settle = (record: ReviewRecord, change?: ReviewChange) => {
      records.set(toolCallId, record)
      // Unsure goes to a person only in a chat; an allow goes to one on the reviewer+person route.
      const awaitingPerson = opts.surface === 'chat' && asksPerson(record, record.route ?? tool.review.route)
      turnCalls.push(earlierCallOfRecord(toolName, input, record, { awaitingPerson, inScript: nested, afterMessage: opts.earlier?.afterMessage ?? 0, ...(change ? { change } : {}) }))
      return record
    }
    // Refused unreviewed: no preview either, the call will not run.
    if (breaker.tripped) {
      return settle({ outcome: 'deny', reason: BREAKER_TRIPPED_REASON, code: 'breaker-tripped', exposed: exposureFor(messages).exposed, at: new Date().toISOString() })
    }
    if (nested && opts.budgetSpent?.()) {
      return settle({ outcome: 'deny', reason: BUDGET_SPENT_REASON, code: 'budget', exposed: exposureFor(messages).exposed, at: new Date().toISOString() })
    }
    const change = await previewOf(toolCallId, toolName, tool, input)
    // A draft edit: not reviewed, no card, not counted by the breaker (nor ending a run of denials).
    if (isDraftEdit(tool, change)) return settle(draftRecord(messages), change)
    // A call its own server states is destructive (a save of a form over a live document publishes) is reviewed and
    // routed as one, whatever the class of the tool it goes through (the form tools are one group for every form).
    const destructive = tool.review.cls !== 'destructive' && isDestructiveChange(tool, change)
    const route = destructive ? tool.review.destructiveRoute ?? 'reviewer+person' : tool.review.route
    if (destructive && route === 'reviewer+person' && opts.surface === 'task') {
      return settle({ outcome: 'deny', reason: PERSON_NEEDED_REASON, code: 'person-needed', exposed: exposureFor(messages).exposed, at: new Date().toISOString(), route }, change)
    }
    const call: ProposedCall = {
      toolName,
      ...(tool.server ? { server: tool.server } : {}),
      ...(tool.title ? { title: tool.title } : {}),
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
      ...(tool.checked && Object.keys(tool.checked).length ? { checked: tool.checked } : {}),
      input,
      cls: destructive ? 'destructive' : tool.review.cls,
      kind: tool.review.kind,
      ...(change ? { change } : {}),
      ...(tool.ownServer ? { ownServer: true } : {}),
      ...(nested && scriptOf(toolCallId) !== undefined ? { script: scriptOf(toolCallId) } : {})
    }
    const earlierCalls = [...(opts.earlier?.calls ?? []), ...turnCalls]
    const reviewed = await opts.review(call, exposureFor(messages), earlierCalls)
    // The same call as a card the person left undecided goes to a person again, whatever the reviewer now says
    // (ReviewRecord.personAgain). Only in a chat, the one place a card can be left undecided.
    const again = opts.surface === 'chat' && reviewed.outcome === 'allow' &&
      earlierCalls.some(earlier => earlier.decision === 'undecided-by-person' && earlier.toolName === toolName && isDeepStrictEqual(earlier.input, input))
    const record = settle({ ...reviewed, ...(again ? { personAgain: true as const } : {}), ...(destructive ? { route } : {}) }, change)
    // A failed review is no judgment at all: it neither counts as a denial nor ends a run of them. An unsure counts
    // as a denial where it denies (a task run): variants retried there are refused all the same.
    if (record.code !== 'review-failed') breaker.count(record, opts.surface === 'task')
    return record
  }

  const toolApproval: ToolApprovalConfiguration<ToolSet, any> = async ({ toolCall, messages }) => {
    stepMessages = messages
    const { toolCallId, toolName, input } = toolCall
    if (toolName === CODE_MODE_TOOL_NAME && typeof (input as { js?: unknown } | undefined)?.js === 'string') scripts.set(toolCallId, (input as { js: string }).js)
    if (goneApprovedToolNames(opts.history, opts.tools()).includes(toolName)) return { type: 'denied', reason: TOOL_NO_LONGER_AVAILABLE }
    if (approvedIn(messages, toolCallId)) return { type: 'user-approval' }
    const tool = toolOf(toolName)
    // A function-form needsApproval is not resolved here: any one set counts as asking, which fails safe (a card).
    // None of this service's tools has one; resolving it would need the SDK's own tool context.
    if (!tool?.review) {
      if (!tool?.needsApproval) return { type: 'not-applicable' }
      // Put to a person unreviewed: the card shows what it would change. A draft edit runs without the card.
      const change = await previewOf(toolCallId, toolName, tool, input)
      if (isDraftEdit(tool, change)) {
        const record = draftRecord(messages)
        records.set(toolCallId, record)
        turnCalls.push(earlierCallOfRecord(toolName, input, record, { awaitingPerson: false, inScript: false, afterMessage: opts.earlier?.afterMessage ?? 0, ...(change ? { change } : {}) }))
        return { type: 'approved' }
      }
      return { type: 'user-approval' }
    }
    const record = await review(toolCallId, toolName, tool as GateTool & { review: NonNullable<GateTool['review']> }, input, messages, false)
    return statusOf(record, record.route ?? tool.review.route, opts.surface)
  }

  return {
    toolApproval,
    async reviewNested (toolCallId, toolName, input) {
      const tool = toolOf(toolName)
      // The wrapper reviews only reviewed tools: anything else reaching here is a wiring mistake, refused.
      if (!tool?.review) throw new Error(`${toolName} is not a reviewed tool`)
      return await review(toolCallId, toolName, tool as GateTool & { review: NonNullable<GateTool['review']> }, input, stepMessages, true)
    },
    noteScript (toolCallId, js) {
      scripts.set(toolCallId, js)
    },
    noteNested (toolName) {
      if (isScanned(toolName, toolOf(toolName)?.annotations)) nestedScanned.add(toolName)
    },
    recordOf: (toolCallId) => records.get(toolCallId),
    changeOf: (toolCallId) => changes.get(toolCallId),
    get tripped () { return breaker.tripped }
  }
}
