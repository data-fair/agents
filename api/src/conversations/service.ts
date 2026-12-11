/**
 * service.ts contains stateful logic (mongo, config) built on top of operations.ts
 */

import mongo from '#mongo'
import { personalAgent, isPersonalAgentId } from '../agent-session/personal-agent.ts'
import { personalAssistantsOf } from '../agent-session/personal-servers.ts'
import { sessionFor, notifyMessage, notifyActivity } from '../agent-session/registry.ts'
import { assertRoleQuota, assertCanUseModel } from '../auth.ts'
import { nanoid } from 'nanoid'
import { type AccountKeys, httpError } from '@data-fair/lib-express'
import { expiredArchiveFilter } from '../retention.ts'
import Debug from 'debug'
import type { AutonomousAgent, Conversation, ConversationRun } from '#types'
import { mergeRunInputs, type RunInputs } from './operations.ts'
// The stored shape, whose `parts` carry the library's own part type (see mongo.ts).
import type { StoredMessage } from '#mongo'
import type { MessagePart } from '@agents/shared/message-parts'
import { PENDING_APPROVAL_SUPERSEDED, PENDING_APPROVAL_ACTED } from '@agents/shared/approval-cancel'
import { withheldErrorText, webhookIndexOf, WITHHELD_RESULT, WITHHELD_LATE_RESULT, type TripRecord } from '../tripwire/operations.ts'
import { replaceWebhookPayload } from '../tasks/operations.ts'
import { markRunHandled } from '../tasks/service.ts'
import { runAsMessages } from '../tasks/run-messages.ts'
import { canInstruct, type InstructableAgent } from '../autonomous-agents/operations.ts'
import type { SessionStateAuthenticated } from '@data-fair/lib-common-types/session/index.js'
import { getAutonomousAgent, assertOrganizationOwner, assertCanOwnAgent } from '../autonomous-agents/service.ts'
import { getSettings } from '../settings/service.ts'
import { deleteConversationFiles } from '../files/service.ts'
import log from '@data-fair/lib-node/log.js'
import { dropScriptPause, dropConversationScriptPauses } from '../code-mode/pauses.ts'

const debug = Debug('df-agents:conversations')

/**
 * Who may START a conversation with this agent.
 *
 * Still a grant, and still the sentence that matters when adding someone: a configured agent acts with
 * its OWN non-human identity, which may reach further than the person using it. What this no longer
 * governs is reading or writing an existing conversation — see assertOwnsConversation.
 */
export const assertCanInstruct = (autonomousAgent: InstructableAgent, session: SessionStateAuthenticated) => {
  if (!canInstruct(autonomousAgent, session)) {
    throw httpError(403, 'you are not allowed to instruct this autonomous agent')
  }
}

/**
 * A conversation belongs to ONE person, and only they may read or write it.
 *
 * This replaces `assertCanInstruct` on every conversation-scoped route, and it is the whole of what
 * dropping the shared timeline means in access terms. The previous rule — anyone who may instruct the
 * agent may read every thread of it — is what made an org admin a reader of everyone's conversations,
 * and what the attribution envelope existed to make safe.
 *
 * `adminMode` is the only escape, as everywhere else in this service: a superadmin acting deliberately,
 * not an org admin by virtue of their role. An org admin sees nothing by default, which is the privacy
 * position the design takes.
 */
export const assertOwnsConversation = (conversation: { userId?: string }, session: SessionStateAuthenticated) => {
  if (session.user.adminMode) return
  if (conversation.userId && conversation.userId === session.user.id) return
  throw httpError(403, 'this conversation belongs to someone else')
}

/** The autonomous agent behind a request, 404 when it is not this owner's. */
export const requireAutonomousAgent = async (owner: AccountKeys, agentId: string) => {
  const autonomousAgent = await resolveAgent(owner, agentId)
  if (!autonomousAgent) throw httpError(404, 'unknown autonomous agent')
  return autonomousAgent
}

/**
 * The agent a conversation names: a configured one from the store, or the personal assistant.
 *
 * ONE resolver, because the loop does not care which kind of agent it is serving. Everything downstream — the system prompt, the tool gathering, the guards, the spend — reads
 * the same shape; only the reserved id and the absence of an `nhi` distinguish them, and the second is
 * what the identity port keys on.
 *
 * The personal assistant is built per call rather than stored,
 * so it costs no collection and no migration (see ../agent-session/personal-agent.ts).
 */
export const resolveAgent = async (owner: AccountKeys, agentId: string) => {
  // The personal assistant FIRST, which is also what reserves its id: a configured agent sharing it
  // would otherwise shadow it, and a conversation naming it would resolve to the wrong identity.
  if (isPersonalAgentId(agentId)) return { ...personalAgent(agentId, personalAssistantsOf(owner)), owner } as unknown as AutonomousAgent
  // Anything else is a CONFIGURED agent, and those remain organization-owned: their identity rests on
  // an NHI, which simple-directory binds to exactly one organization. Asserted rather than left to the
  // lookup below returning nothing — it would, since configured agents are stored org-owned, but a 404
  // reads as "no such agent" when the real answer is "not on this kind of account".
  assertOrganizationOwner(owner)
  return await getAutonomousAgent(owner, agentId)
}

/**
 * A conversation, scoped by owner. The owner scoping IS the cross-account guard here,
 * which is why a conversation of another account reads as 404 rather than 403.
 */
export const requireConversation = async (owner: AccountKeys, conversationId: string) => {
  const conversation = await mongo.conversations.findOne(
    // ARCHIVED threads are excluded, which is what makes "the person deleted it" true for them even
    // though the document survives for review: this is the lookup behind reading a thread, posting to
    // it, and binding a socket to it, so excluding it here covers all three at once rather than in
    // each route. Review reads the collection directly and therefore still sees them.
    { id: conversationId, 'owner.type': owner.type, 'owner.id': owner.id, archivedAt: { $exists: false } },
    { projection: { _id: 0 } }
  )
  if (!conversation) throw httpError(404, 'unknown conversation')
  return conversation
}

/**
 * A conversation by id alone, for a caller that does not know which account it belongs to.
 *
 * THE SOCKET IS THAT CALLER, and getting this wrong broke the embedded case completely. A page embeds
 * the chat of the account that owns the data — so a person using someone else's portal is an EXTERNAL
 * caller: their session account is their own, the conversation belongs to the host account, and the
 * two legitimately differ. The session derived the owner from the session's account, so every turn in
 * that configuration answered "unknown conversation" while the account's own members were fine.
 *
 * Resolving by id is not a weaker gate, it is a different one: a conversation belongs to ONE person,
 * so the caller is then checked against `userId` by `assertOwnsConversation` — which is the rule the
 * HTTP routes apply too — and the role quota is enforced per turn by the executor's own gate. What is
 * gone is only the assumption that a thread lives in the caller's own account.
 */
export const requireConversationById = async (conversationId: string) => {
  const conversation = await mongo.conversations.findOne(
    { id: conversationId, archivedAt: { $exists: false } },
    { projection: { _id: 0 } }
  )
  if (!conversation) throw httpError(404, 'unknown conversation')
  return conversation
}

/**
 * Hide a thread from the person while keeping it reviewable.
 *
 * Returns false when there was nothing to archive, so a caller cannot mistake "already gone" for
 * "archived".
 */
export const archiveConversation = async (conversationId: string): Promise<boolean> => {
  const archived = await mongo.conversations.findOneAndUpdate(
    { id: conversationId, archivedAt: { $exists: false } },
    { $set: { archivedAt: new Date().toISOString() } },
    { projection: { _id: 0, owner: 1 } }
  )
  // Its files go at once: they are not review material (docs/architecture/agent-files.md). Nor is a paused script's
  // continuation, which no decision can resume once the thread is gone.
  if (archived) {
    await deleteConversationFiles(archived.owner, conversationId)
    await dropConversationScriptPauses([conversationId])
  }
  return !!archived
}

/** Delete a thread and everything hanging off it. Messages and runs are separate documents. */
export const purgeConversation = async (conversationId: string): Promise<{ messages: number, runs: number }> => {
  const conversation = await mongo.conversations.findOne({ id: conversationId }, { projection: { _id: 0, owner: 1 } })
  if (conversation) await deleteConversationFiles(conversation.owner, conversationId)
  const messages = await mongo.messages.deleteMany({ conversationId })
  const runs = await mongo.runs.deleteMany({ conversationId })
  // What a paused script's calls returned is the thread's content too (api/src/code-mode/pauses.ts).
  await dropConversationScriptPauses([conversationId])
  await mongo.conversations.deleteOne({ id: conversationId })
  return { messages: messages.deletedCount, runs: runs.deletedCount }
}

/**
 * Who is asking: a signed-in person, or an anonymous visitor known only by the per-IP key their usage
 * is charged to. The visitor has no session, so their ownership of the thread is the socket's (only
 * the socket that created it may prompt into it) and their role is `anonymous` by definition.
 */
export type TurnCaller =
  | { kind: 'person', session: SessionStateAuthenticated }
  | { kind: 'anonymous', usageUserId: string }

/**
 * Why this person may NOT talk to this agent on this account, or undefined when they may. The ONE rule
 * behind the agent picker, the history and a new thread: the picker offers what can be started, the
 * history lists what can be resumed, and a thread starts only where both would agree.
 *
 * The two kinds of agent ask genuinely different questions.
 *
 * A CONFIGURED agent lends its own identity: instructing it means borrowing an NHI's permissions, so
 * the gate is `canInstruct` — an account admin, or someone explicitly listed as an instructor.
 *
 * The PERSONAL assistant lends nothing. It acts as the person, through their own session, so the only
 * question is whether that person may use this account's models at all — which is the role-quota
 * gate every model call already answered. Applying `canInstruct` to it was a real regression and the
 * narrowest kind: a plain member of an organization could not use the assistant embedded in their own
 * application, because they are not an admin of the org and nobody had listed them as an instructor
 * of an agent that does not exist as a document.
 *
 * A configured agent must also exist and be enabled: a disabled one keeps its configuration but must not
 * run (the executor's kill switch still refuses a turn of a thread started before it was disabled).
 */
export const talkRefusal = (
  agentId: string,
  agent: (InstructableAgent & { enabled?: boolean }) | null | undefined,
  owner: AccountKeys,
  session: SessionStateAuthenticated,
  settings: { quotas?: Parameters<typeof assertCanUseModel>[2] }
): string | undefined => {
  if (isPersonalAgentId(agentId)) {
    try {
      assertCanUseModel(session, owner, settings.quotas ?? {})
    } catch (err) {
      return err instanceof Error ? err.message : String(err)
    }
    return undefined
  }
  if (!agent) return 'unknown autonomous agent'
  if (agent.enabled === false) return 'this autonomous agent is disabled'
  if (!canInstruct(agent, session)) return 'you are not allowed to instruct this autonomous agent'
}

/**
 * The checks a new thread passes: may this caller start a conversation with this agent on this
 * account. Run when a socket names the agent (so a refusal shows when the chat opens), again when
 * its first prompt creates the thread, and on every later prompt of it (startSessionTurn), since a grant
 * can be withdrawn while the thread lives. Returns the account the thread is stored under.
 *
 * A configured agent stays organization-only (`assertCanOwnAgent`); an anonymous visitor may only talk
 * to the personal assistant, on an account whose quotas let anonymous visitors in.
 */
export const assertMayStartConversation = async (owner: AccountKeys, agentId: string, caller: TurnCaller): Promise<AccountKeys> => {
  if (caller.kind === 'anonymous') {
    if (!isPersonalAgentId(agentId)) throw httpError(403, 'an anonymous visitor can only talk to the personal assistant')
    assertRoleQuota('anonymous', (await getSettings(owner)).quotas ?? {})
    return owner
  }
  assertCanOwnAgent(owner, agentId)
  const autonomousAgent = await requireAutonomousAgent(owner, agentId)
  const refusal = talkRefusal(agentId, autonomousAgent, owner, caller.session, await getSettings(owner))
  if (refusal) throw httpError(403, refusal)
  return autonomousAgent.owner
}

/**
 * Create a thread: the ONE way a conversation starts, called by the socket when the first prompt of a
 * connection bound to nothing arrives (see the `hello` frame).
 *
 * A person's thread belongs to them (`userId`) on the ACCOUNT that pays for it (`owner`); an anonymous
 * visitor's to the per-IP key their usage is charged to, and it lives as long as their socket.
 */
export const createConversation = async (
  owner: AccountKeys,
  agentId: string,
  caller: TurnCaller,
  title?: string,
  siteUrl?: string
): Promise<Conversation> => {
  const threadOwner = await assertMayStartConversation(owner, agentId, caller)
  const conversation: Conversation = {
    id: nanoid(),
    agentId,
    owner: threadOwner,
    ...(caller.kind === 'person'
      ? {
          userId: caller.session.user.id,
          ...(caller.session.user.name ? { userName: caller.session.user.name } : {}),
          title: title?.trim() || 'New conversation'
        }
      : { userId: caller.usageUserId, userName: 'Anonymous', anonymous: true, title: 'Anonymous conversation' }),
    ...(siteUrl ? { siteUrl } : {}),
    createdAt: new Date().toISOString(),
    // starts at 0: the first message takes 1
    messageSeq: 0,
    credits: 0
  }
  await mongo.conversations.insertOne({ ...conversation })
  return conversation
}

/** How long an anonymous thread survives the socket that created it, when its close never ran. */
export const ANONYMOUS_ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000

/**
 * Purge anonymous threads left behind by a socket whose close handler never ran — a crash, a kill.
 *
 * Keyed on `updatedAt`, which every new message and every turn's close writes, so a thread in use is
 * not swept from under its socket. Not done at boot by "every anonymous thread": with several API
 * instances, one booting would delete the threads another is serving.
 */
export const purgeAbandonedAnonymous = async (now = new Date()): Promise<number> => {
  const cutoff = new Date(now.getTime() - ANONYMOUS_ABANDONED_AFTER_MS).toISOString()
  const abandoned = await mongo.conversations
    .find({ anonymous: true, $or: [{ updatedAt: { $lt: cutoff } }, { updatedAt: { $exists: false }, createdAt: { $lt: cutoff } }] }, { projection: { _id: 0, id: 1 } })
    .toArray()
  for (const conversation of abandoned) await purgeConversation(conversation.id)
  if (abandoned.length) debug('purged %d abandoned anonymous conversation(s)', abandoned.length)
  return abandoned.length
}

/**
 * Purge archived threads whose review window has closed.
 *
 * A sweep rather than a mongo TTL index, and deliberately: a TTL deletes the document it indexes and
 * nothing else, so it would leave this conversation's messages and runs orphaned in their own
 * collections — still readable by id, which for data that was supposed to expire is the whole
 * failure. Run at boot and daily, beside the usage cleanup.
 *
 * Keyed on `lastMessageAt`, not on `archivedAt`: the window is 30 days from when the exchange
 * happened, so deleting a thread cannot extend how long it stays visible.
 */
export const purgeExpiredArchives = async (now = new Date(), scope: Record<string, unknown> = {}): Promise<number> => {
  const expired = await mongo.conversations
    .find({ ...expiredArchiveFilter(now), ...scope }, { projection: { _id: 0, id: 1 } })
    .toArray()
  for (const conversation of expired) await purgeConversation(conversation.id)
  if (expired.length) debug('purged %d archived conversation(s) past the review window', expired.length)
  return expired.length
}

/**
 * Append a message and allocate its sequence in one step.
 *
 * The seq comes from a findOneAndUpdate $inc on the conversation rather than a read
 * followed by a write: two people posting at the same moment on a shared timeline must
 * not be handed the same number. The unique { conversationId, seq } index is the backstop.
 */
export const appendMessage = async (
  conversation: Conversation,
  message: Omit<StoredMessage, 'id' | 'seq' | 'createdAt' | 'conversationId' | 'agentId' | 'owner'>
): Promise<StoredMessage> => {
  const updated = await mongo.conversations.findOneAndUpdate(
    { id: conversation.id },
    { $inc: { messageSeq: 1 }, $set: { lastMessageAt: new Date().toISOString(), updatedAt: new Date().toISOString() } },
    { returnDocument: 'after', projection: { _id: 0 } }
  )
  if (!updated) throw httpError(404, 'unknown conversation')
  const doc: StoredMessage = {
    ...message,
    id: nanoid(),
    conversationId: conversation.id,
    agentId: conversation.agentId,
    owner: conversation.owner,
    seq: updated.messageSeq,
    createdAt: new Date().toISOString()
  }
  await mongo.messages.insertOne({ ...doc })
  return doc
}

/** Patch a message in place, for the executor's incremental writes. */
export const updateMessage = async (conversationId: string, seq: number, patch: Partial<StoredMessage>) => {
  await mongo.messages.updateOne(
    { conversationId, seq },
    { $set: { ...patch, updatedAt: new Date().toISOString() } }
  )
}

/**
 * Settle a call on the message that MADE it, when its result arrives in a later turn — an approved call
 * the SDK executes on the next run's replay. Left on the earlier message without a result, the next
 * replay would see an approved call with nothing after it and execute it again.
 *
 * Only a part still `approval-responded` is settled: that is the one state a later turn completes, and
 * restricting to it means a result can never overwrite a call that already has one.
 */
export const settleStoredToolPart = async (
  conversationId: string,
  toolCallId: string,
  settled: { state: 'output-available', output: unknown, truncated?: { totalChars: number } } | { state: 'output-error', errorText: string, tripwire?: TripRecord } | { state: 'output-denied' }
): Promise<StoredMessage | null> => {
  const awaiting = { toolCallId, state: 'approval-responded' }
  const found = await mongo.messages.findOne({ conversationId, parts: { $elemMatch: awaiting } }, { projection: { _id: 0, 'parts.$': 1 } })
  if (!found) return null
  // A paused script's call the person rejected ran on (the rejection thrown inside the script) and settles with a
  // result: the AI SDK replays such a part only with a granted approval, or none. The rejection is kept where the
  // decision is recorded (toolMetadata.decision); left in `approval`, the conversation's next turn fails to replay.
  const rejectedThenRun = settled.state !== 'output-denied' &&
    (found.parts?.[0] as { approval?: { approved?: boolean } } | undefined)?.approval?.approved === false
  // `truncated` is metadata, beside the decision in `toolMetadata`, as on a call settled in its own turn:
  // an approved call is precisely the audited write, and a review must be able to tell its result was cut.
  // So is a withheld result's trip record (api/src/tripwire), as the loop merges it on a call of its own turn.
  const { truncated, tripwire, ...fields } = settled as typeof settled & { truncated?: { totalChars: number }, tripwire?: TripRecord }
  const set: Record<string, unknown> = Object.fromEntries(Object.entries(fields).map(([key, value]) => [`parts.$[p].${key}`, value]))
  if (truncated) set['parts.$[p].toolMetadata.truncated'] = { totalChars: truncated.totalChars }
  if (tripwire) set['parts.$[p].toolMetadata.tripwire'] = tripwire
  return await mongo.messages.findOneAndUpdate(
    { conversationId, parts: { $elemMatch: awaiting } },
    { $set: { ...set, updatedAt: new Date().toISOString() }, ...(rejectedThenRun ? { $unset: { 'parts.$[p].approval': '' } } : {}) },
    { arrayFilters: [{ 'p.toolCallId': toolCallId, 'p.state': 'approval-responded' }], returnDocument: 'after', projection: { _id: 0 } }
  )
}

/**
 * A RESUMED SCRIPT THAT PAUSED AGAIN (api/src/code-mode, a loop of calls that each need a person): its code_mode
 * part, still `approval-responded` from the decision just resumed, asks again — a new approval id, the call it now
 * stopped at, that call's review. Only from `approval-responded`, as settleStoredToolPart: a call cannot be asked
 * about again once it has a result.
 */
export const repauseStoredScript = async (
  conversationId: string,
  toolCallId: string,
  ask: { approvalId: string, toolMetadata: Record<string, unknown> }
): Promise<StoredMessage | null> => {
  const awaiting = { toolCallId, state: 'approval-responded' }
  return await mongo.messages.findOneAndUpdate(
    { conversationId, parts: { $elemMatch: awaiting } },
    { $set: { 'parts.$[p].state': 'approval-requested', 'parts.$[p].approval': { id: ask.approvalId }, 'parts.$[p].toolMetadata': ask.toolMetadata, updatedAt: new Date().toISOString() } },
    { arrayFilters: [{ 'p.toolCallId': toolCallId, 'p.state': 'approval-responded' }], returnDocument: 'after', projection: { _id: 0 } }
  )
}

/**
 * A resumed script's whole trace, onto the message of its code_mode call: the calls before the pause, then those after
 * it, under the one chip. Replaces that call's `data-trace` part, or adds one when the script paused on its first call.
 */
export const storeEarlierScriptTrace = async (conversationId: string, parentToolCallId: string, parts: MessagePart[]): Promise<StoredMessage | null> => {
  const updatedAt = new Date().toISOString()
  const replaced = await mongo.messages.findOneAndUpdate(
    { conversationId, parts: { $elemMatch: { type: 'data-trace', 'data.parentToolCallId': parentToolCallId } } },
    { $set: { 'parts.$[t].data.parts': parts, updatedAt } },
    { arrayFilters: [{ 't.type': 'data-trace', 't.data.parentToolCallId': parentToolCallId }], returnDocument: 'after', projection: { _id: 0 } }
  )
  if (replaced) return replaced
  const trace = { type: 'data-trace', data: { parentToolCallId, name: 'code_mode', parts } } as unknown as MessagePart
  return await mongo.messages.findOneAndUpdate(
    { conversationId, parts: { $elemMatch: { type: 'dynamic-tool', toolCallId: parentToolCallId } } },
    { $push: { parts: trace }, $set: { updatedAt } },
    { returnDocument: 'after', projection: { _id: 0 } }
  )
}

/** Where a closed turn's record is stored: a conversation's messages, or a task run's own parts. */
export type StoredResultPlace = { conversationId: string } | { runId: string }

/**
 * Withhold a result already stored, when the tripwire judged it suspected after it had passed (a late verdict,
 * api/src/tripwire/service.ts): the part becomes the placeholder error a withheld result is in its own turn, its
 * trip record beside it, so later turns, a reload and a transcript no longer carry the text.
 *
 * Unlike settleStoredToolPart it matches the part by `toolCallId` alone, whatever its state: the call has its
 * result already, and this replaces it. Idempotent, a `$set` of fixed values.
 *
 * A webhook payload (webhookIndexOf) has no part: its block in the run's prompt becomes the placeholder, on
 * time or late, since read_conversation serves a task run's prompt back to the agent.
 */
export const withholdStoredResult = async (where: StoredResultPlace, toolCallId: string, tripwire: TripRecord): Promise<void> => {
  const payloadIndex = webhookIndexOf(toolCallId)
  if (payloadIndex !== undefined) {
    if ('runId' in where) await withholdWebhookPayload(where.runId, payloadIndex, !!tripwire.late)
    return
  }
  const update = {
    $set: {
      'parts.$[p].state': 'output-error',
      'parts.$[p].errorText': withheldErrorText(tripwire.source, !!tripwire.late),
      'parts.$[p].toolMetadata.tripwire': tripwire
    },
    $unset: { 'parts.$[p].output': true as const }
  }
  const arrayFilters = [{ 'p.type': 'dynamic-tool', 'p.toolCallId': toolCallId }]
  if ('runId' in where) {
    await mongo.runs.updateOne({ id: where.runId, 'parts.toolCallId': toolCallId }, update, { arrayFilters })
    return
  }
  const message = await mongo.messages.findOneAndUpdate(
    { conversationId: where.conversationId, 'parts.toolCallId': toolCallId },
    { ...update, $set: { ...update.$set, updatedAt: new Date().toISOString() } },
    { arrayFilters, returnDocument: 'after', projection: { _id: 0 } }
  )
  if (message) notifyMessage(where.conversationId, message)
}

/**
 * Read, replaced, written only if the prompt is still the one read: two payloads of a run withheld at once
 * (their verdicts settle in parallel) must both be replaced. Retried a few times, then given up loudly.
 */
const withholdWebhookPayload = async (runId: string, index: number, late: boolean): Promise<void> => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const run = await mongo.runs.findOne({ id: runId }, { projection: { _id: 0, prompt: 1 } })
    if (typeof run?.prompt !== 'string') return
    const prompt = replaceWebhookPayload(run.prompt, index, late ? WITHHELD_LATE_RESULT : WITHHELD_RESULT)
    if (prompt === run.prompt) return
    const { matchedCount } = await mongo.runs.updateOne({ id: runId, prompt: run.prompt }, { $set: { prompt } })
    if (matchedCount) return
  }
  throw new Error(`the prompt of run ${runId} kept changing: webhook payload ${index} not withheld`)
}

/**
 * What an approval run's approved calls that never reported are settled as, when the run ends (finishRun):
 * `no` when it is certain they never executed, `unknown` when one may have done its work.
 */
export interface ApprovedCallsEnd { ran: 'no' | 'unknown', detail: string }

export const approvedCallError = ({ ran, detail }: ApprovedCallsEnd) => ran === 'no'
  ? `Approved, but it did not run: ${detail.replace(/\.$/, '')}.`
  : `Approved, but its outcome is unknown: the turn ended before it reported (${detail}).`

/**
 * Settle, as an error, every approved call an approval run leaves without a result.
 *
 * Only that run could execute those calls (the SDK does it from the last message on replay), so once
 * it is over, a call still `approval-responded` never will be. Left as it is, every later replay would
 * carry an approved call with no result after it, which providers reject.
 *
 * Called by finishRun BEFORE the run's own message is closed: while it is pending no decision on it is
 * accepted (decideApproval, 'still-finishing'), so every call found here belongs to an earlier message.
 */
const settleApprovedWithoutResult = async (conversationId: string, errorText: string) => {
  const messages = await mongo.messages
    .find({ conversationId, 'parts.state': 'approval-responded' }, { projection: { _id: 0, parts: 1 } })
    .toArray()
  for (const message of messages) {
    // A step with a call undecided again (a resumed script that paused once more, api/src/code-mode) is not over:
    // its approved calls wait for the continuation of that decision, as before every call of a step is decided.
    if ((message.parts as MessagePart[]).some(part => part.type === 'dynamic-tool' && part.state === 'approval-requested')) continue
    for (const part of message.parts as MessagePart[]) {
      if (part.type !== 'dynamic-tool' || part.state !== 'approval-responded') continue
      // A paused script's call the person REJECTED (only those stay `approval-responded` once rejected) keeps its
      // rejection: the script stopped there, nothing after it ran. Its continuation goes either way: nothing resumes it.
      const pausedScript = !!(part.toolMetadata as { nested?: unknown } | undefined)?.nested
      const rejected = (part as { approval?: { approved?: boolean } }).approval?.approved === false
      const settled = await settleStoredToolPart(conversationId, part.toolCallId, rejected ? { state: 'output-denied' } : { state: 'output-error', errorText })
      if (pausedScript) await dropScriptPause(conversationId, part.toolCallId)
      if (settled) notifyMessage(conversationId, settled)
    }
  }
}

/**
 * Record a decision on a pending approval, atomically: only a part still `approval-requested` flips, so
 * two decisions racing (two tabs, a double click) settle it once. Null when nothing was pending under
 * that id — already decided, or never asked.
 *
 * `'still-finishing'` when the message asking is still being written (`pending`). The SDK emits the
 * approval request before the step's other calls have returned, so the card can show while the run
 * that asked still owns the message's parts in memory — and its next write (a slow call of the same
 * step settling, then the turn's own close) puts the WHOLE array back, restoring `approval-requested`
 * over the decision and erasing who made it. Refused rather than merged: the run closes the message
 * moments later, and the page is told the card is decidable when it does.
 */
export const decideApproval = async (
  conversationId: string,
  approvalId: string,
  decision: { approved: boolean, by: { userId: string, userName?: string } }
): Promise<StoredMessage | 'still-finishing' | null> => {
  const at = new Date().toISOString()
  const pending = { 'approval.id': approvalId, state: 'approval-requested' }
  const asking = await mongo.messages.findOne({ conversationId, parts: { $elemMatch: pending } }, { projection: { _id: 0, pending: 1, 'parts.$': 1 } })
  if (!asking) return null
  if (asking.pending) return 'still-finishing'
  // A script paused on the call (api/src/code-mode): resumed whatever the decision, a rejected call throwing inside it.
  const pausedScript = !!(asking.parts?.[0] as { toolMetadata?: { nested?: unknown } } | undefined)?.toolMetadata?.nested
  return await mongo.messages.findOneAndUpdate(
    // `pending` again, in the write itself: the check above is only the reason given.
    { conversationId, pending: { $ne: true }, parts: { $elemMatch: pending } },
    {
      $set: {
        // Approved: `approval-responded`, which the SDK executes on replay. Rejected: `output-denied`,
        // which replays as a refusal, so the model is told and can react. A paused script's
        // call is `approval-responded` either way: the continuation resumes it (model-loop.ts, resumeScripts).
        'parts.$[p].state': decision.approved || pausedScript ? 'approval-responded' : 'output-denied',
        'parts.$[p].approval.approved': decision.approved,
        'parts.$[p].toolMetadata.decision': { ...decision.by, approved: decision.approved, at },
        updatedAt: at
      }
    },
    { arrayFilters: [{ 'p.approval.id': approvalId, 'p.state': 'approval-requested' }], returnDocument: 'after', projection: { _id: 0 } }
  )
}

// Shared with the chat, which shows such a rejection as a cancellation rather than a refusal.
export { PENDING_APPROVAL_SUPERSEDED, PENDING_APPROVAL_ACTED }

/**
 * The result a pending wait is settled with when the person decided on an approval stopped in the same
 * step instead of acting on the page: the decision is their move, and the turn continues from it.
 */
export const WAIT_SUPERSEDED_BY_DECISION = 'The person did not act on the page: they decided on the approval request instead.'

/** APPROVED_STEP_SUPERSEDED's counterpart, when it was an action on the page that moved on. */
export const APPROVED_STEP_ACTED = 'Approved, but the person acted on the page before every call of the step was decided, so it did not run.'

/**
 * The error an APPROVED call is settled with when the person wrote before deciding the rest of its step.
 * No run was started for that step (one starts only once every call of it is decided), and the SDK
 * executes approvals only from the last message, which is now the person's.
 */
export const APPROVED_STEP_SUPERSEDED = 'Approved, but the person sent a new message before every call of the step was decided, so it did not run.'

/**
 * Reject every pending approval of a conversation — what a new message from the person does. Keeps a
 * pending approval the conversation's latest step, so no undecided call can be compacted away or
 * approved out of order. Returns how many messages held one (a step's parallel calls share a message).
 *
 * The calls of the same step already APPROVED are settled too, as errors: they were waiting for the
 * rest of the step, which is now refused, so nothing will ever run them. Only in a message that still
 * has an undecided call — a fully decided step has its continuation run, which settles its own.
 *
 * `undecidedOnly` leaves those approved calls alone: the post-time callers use it, because a call
 * already approved may be executing in an `approval` run right now, and only the run-start rejection,
 * under the conversation lock, may settle it.
 */
export const rejectPendingApprovals = async (
  conversationId: string,
  reason: string = PENDING_APPROVAL_SUPERSEDED,
  approvedError: string = APPROVED_STEP_SUPERSEDED,
  opts?: { undecidedOnly?: boolean }
): Promise<number> => {
  // A message still holding an undecided call. Unless `undecidedOnly`, also one whose undecided calls an
  // earlier post-time rejection already refused (with this same reason) while approved calls remain: those
  // are what the run-start rejection must still settle.
  const filter = opts?.undecidedOnly
    ? { conversationId, 'parts.state': 'approval-requested' }
    : {
        conversationId,
        $or: [
          { 'parts.state': 'approval-requested' },
          { 'parts.state': 'approval-responded', parts: { $elemMatch: { state: 'output-denied', 'approval.reason': reason } } }
        ]
      }
  // The messages it will change, by seq, so the watching page can be sent exactly those afterwards.
  const affected = await mongo.messages.find(filter, { projection: { _id: 0, seq: 1, parts: 1 } }).toArray()
  const seqs = affected.map(m => m.seq)
  if (!seqs.length) return 0
  // A paused script whose card is refused here never resumes: its continuation (what its calls returned) goes now. So
  // does one already decided whose step is settled below: it waited for the rest of the step, now refused.
  for (const message of affected) {
    for (const part of (message.parts ?? []) as MessagePart[]) {
      const settledHere = part.type === 'dynamic-tool' && (part.state === 'approval-requested' || (!opts?.undecidedOnly && part.state === 'approval-responded'))
      if (settledHere && (part.toolMetadata as { nested?: unknown } | undefined)?.nested) {
        await dropScriptPause(conversationId, part.toolCallId)
      }
    }
  }
  // Only the messages read just above: one that starts matching in between is left for the next
  // rejection rather than changed without the watcher being sent it.
  const result = await mongo.messages.updateMany(
    { ...filter, seq: { $in: seqs } },
    {
      $set: {
        'parts.$[p].state': 'output-denied',
        'parts.$[p].approval.approved': false,
        'parts.$[p].approval.reason': reason,
        // Approved calls of the step: an error saying they did not run. A paused script's call the person rejected
        // (still `approval-responded`, to resume the script) keeps its rejection instead.
        ...(opts?.undecidedOnly ? {} : { 'parts.$[q].state': 'output-error', 'parts.$[q].errorText': approvedError, 'parts.$[r].state': 'output-denied' }),
        updatedAt: new Date().toISOString()
      }
    },
    {
      arrayFilters: opts?.undecidedOnly
        ? [{ 'p.state': 'approval-requested' }]
        : [{ 'p.state': 'approval-requested' }, { 'q.state': 'approval-responded', 'q.approval.approved': { $ne: false } }, { 'r.state': 'approval-responded', 'r.approval.approved': false }]
    }
  )
  // The watching page is shown the refusal and loses the "awaiting approval" label, as for a decision.
  if (sessionFor(conversationId) && result.modifiedCount) {
    const rejected = await mongo.messages.find({ conversationId, seq: { $in: seqs } }, { projection: { _id: 0, seq: 1, parts: 1 } }).sort({ seq: 1 }).toArray()
    for (const message of rejected) notifyMessage(conversationId, message)
    notifyActivity(conversationId, null)
  }
  return result.modifiedCount
}

/**
 * Record a run, of either kind: a conversation's turn, or a task's run (`kind: 'task'`), whose content
 * lives on the run itself. Created `running`, or already `skipped` for a task slot that did not run.
 */
export const createRun = async <R extends Omit<ConversationRun, 'id'>>(run: R): Promise<R & { id: string }> => {
  const doc = { ...run, id: nanoid() }
  await mongo.runs.insertOne({ ...doc })
  return doc
}

/**
 * Record whether this thread may be read by an admin of the account.
 *
 * One flag on the conversation, which is what the privacy model describes: the thread is stored
 * either way so the person can return to it and is not admin-visible; this is what makes it visible.
 */
export const setReviewConsent = async (conversationId: string, consented: boolean) => {
  await mongo.conversations.updateOne({ id: conversationId }, { $set: { consentedToReview: consented } })
}

/**
 * Append one model call's telemetry to the run.
 *
 * `$push` rather than a read-modify-write: several calls of one turn settle independently (the
 * summarizer finishes while the assistant is still streaming), and a read-modify-write would lose
 * whichever landed second.
 */
export const appendRunCall = async (id: string, call: NonNullable<ConversationRun['calls']>[number]) => {
  const buffer = runBuffers.get(id)
  if (buffer) { buffer.calls.push(call); return }
  await mongo.runs.updateOne({ id }, { $push: { calls: call } })
}

export const setRunInputs = async (id: string, inputs: RunInputs) => {
  const buffer = runBuffers.get(id)
  if (buffer) { buffer.inputs = mergeRunInputs(buffer.inputs, inputs); return }
  await mongo.runs.updateOne({ id }, { $set: inputs })
}

/** Add one step's spend to a run, as it happens ($inc: a turn abandoned at its deadline keeps spending). */
export const incrementRunSpend = async (id: string, credits: number, steps: number) => {
  const buffer = runBuffers.get(id)
  if (buffer) { buffer.credits += credits; buffer.steps += steps; return }
  // Unbuffered: a turn abandoned at its deadline, still spending after its run was closed. The run
  // and the conversation's total are both kept true, at two writes — rare enough not to matter.
  const run = await mongo.runs.findOneAndUpdate({ id }, { $inc: { credits, steps } }, { projection: { _id: 0, conversationId: 1 } })
  // A task run has no conversation to add to.
  if (run?.conversationId && credits) await mongo.conversations.updateOne({ id: run.conversationId }, { $inc: { credits } })
}

/**
 * A live run's telemetry and spend, held until it closes instead of written as they happen.
 *
 * A turn wrote its system prompt, then a call record and a spend increment PER STEP, each a write of
 * its own — for data only read after the turn (review, the export, the cost). The executor's budget is
 * tracked in memory, so nothing reads them mid-turn. `finishRun` folds them into the write
 * that closes the run; after that the buffer is gone and a late writer (a turn abandoned at its
 * deadline, still spending) writes directly. The price: a process dying mid-turn loses that turn's
 * telemetry. Its spend is not lost — the usage ledger is written per call, separately.
 */
interface RunBuffer { calls: NonNullable<ConversationRun['calls']>, credits: number, steps: number, inputs?: RunInputs }
const runBuffers = new Map<string, RunBuffer>()

export const bufferRunWrites = (runId: string) => {
  if (!runBuffers.has(runId)) runBuffers.set(runId, { calls: [], credits: 0, steps: 0 })
}

/** The run update that applies a drained buffer, and its spend. */
const drainRunBuffer = (runId: string) => {
  const buffer = runBuffers.get(runId)
  runBuffers.delete(runId)
  if (!buffer) return { set: {}, update: {}, credits: 0 }
  return {
    set: buffer.inputs ?? {},
    update: {
      ...(buffer.calls.length ? { $push: { calls: { $each: buffer.calls } } } : {}),
      ...(buffer.credits || buffer.steps ? { $inc: { credits: buffer.credits, steps: buffer.steps } } : {})
    },
    credits: buffer.credits
  }
}

/**
 * What a conversation has cost so far, in credits: the sum of its runs.
 *
 * Kept as a running total on the conversation, added to by the write that closes each run, so reading
 * it is the conversation's own document rather than an aggregate over its runs on every attach and
 * every turn. Absent until the first run closes, which is a cost of zero.
 */
export const conversationCost = async (conversationId: string, known?: { credits?: number }): Promise<number> => {
  const conversation = known ?? await mongo.conversations.findOne({ id: conversationId }, { projection: { _id: 0, credits: 1 } })
  return conversation?.credits ?? 0
}

/**
 * Close a run, of either kind: once, while it is still `running`, so two writers cannot both decide how
 * it ended — the boot sweep of another instance racing the instance that is actually executing it, for
 * example. The run's buffered telemetry and spend are folded into its closing write.
 *
 * A conversation's turn also closes on its conversation: the turn's spend is added to the conversation's
 * running total (returned), with whatever the turn leaves there (a handover's `pendingWait`), so a reader
 * never sees the turn closed without the wait it is waiting on; then its final message, if any, is
 * written — both BEFORE the run's close, which is what every reader and the boot sweep key on. The
 * message is written only while still pending, so two writers closing the same turn append once.
 *
 * An `approval` run first settles the approved calls it leaves without a result, as `approvedCalls`
 * says, or as of unknown outcome when the caller cannot say (see settleApprovedWithoutResult).
 */
export const finishRun = async (
  run: { id: string, conversationId?: string, trigger?: ConversationRun['trigger'] },
  patch: Partial<ConversationRun>,
  turn: { message?: { seq: number, patch: Partial<StoredMessage> }, conversation?: Partial<Conversation>, approvedCalls?: ApprovedCallsEnd } = {}
): Promise<{ closed: boolean, conversationCredits?: number }> => {
  const buffered = drainRunBuffer(run.id)
  const now = new Date().toISOString()
  let conversationCredits: number | undefined
  // Only while the run is still running: a run closed already (a racer, a recovery finding it finished)
  // must not settle calls decided since, which belong to the next continuation. Caught: the run must
  // still close, and the replay's own safety net (settleStrandedApproval) keeps such a call from
  // reaching a provider bare.
  if (run.conversationId && run.trigger === 'approval' && await mongo.runs.countDocuments({ id: run.id, status: 'running' }, { limit: 1 })) {
    await settleApprovedWithoutResult(run.conversationId, approvedCallError(turn.approvedCalls ?? { ran: 'unknown', detail: patch.error ?? 'the turn ended' }))
      .catch(err => log.error('approved calls could not be settled', { code: 'approved-calls-settle', err }))
  }
  if (run.conversationId) {
    const updated = await mongo.conversations.findOneAndUpdate(
      { id: run.conversationId },
      { ...(buffered.credits ? { $inc: { credits: buffered.credits } } : {}), $set: { ...turn.conversation, updatedAt: now } },
      { returnDocument: 'after', projection: { _id: 0, credits: 1 } }
    )
    conversationCredits = updated?.credits
    if (turn.message) {
      // CAUGHT: whatever failed this write (a mongo blip, a shutdown) is likely to fail the next one
      // too, and a run left `running` is worse than a message left without its notice — the run is what
      // every reader and the boot sweep key on. So the close below still runs.
      await mongo.messages.updateOne(
        { conversationId: run.conversationId, seq: turn.message.seq, pending: true },
        { $set: { ...turn.message.patch, updatedAt: now } }
      ).catch(err => log.error('autonomous agent message could not be finalised', { code: 'message-finalise', err }))
    }
  }
  const updated = await mongo.runs.updateOne(
    { id: run.id, status: 'running' },
    { $set: { ...patch, ...buffered.set, endedAt: now }, ...buffered.update }
  )
  // A losing racer still owes the run what it buffered: the spend happened either way.
  if (!updated.modifiedCount && (Object.keys(buffered.update).length || Object.keys(buffered.set).length)) {
    await mongo.runs.updateOne({ id: run.id }, { ...(Object.keys(buffered.set).length ? { $set: buffered.set } : {}), ...buffered.update })
  }
  return { closed: updated.modifiedCount > 0, conversationCredits }
}

/**
 * Persist the compaction recap for a conversation.
 *
 * A CACHE, deliberately kept on the conversation rather than in the message log: the log is the
 * conversation of record and a compaction must never rewrite it.
 */
export const saveCompaction = async (
  conversationId: string,
  compaction: { summary: string, generation: number, coversUpToSeq: number, runId: string }
) => {
  await mongo.conversations.updateOne(
    { id: conversationId },
    { $set: { compaction: { ...compaction, createdAt: new Date().toISOString() } } }
  )
}

/**
 * Keep what the turn's last request sent for the next turn (the conversation's `toolContext`): a CACHE of what the
 * model was sent, like the compaction recap, never the record.
 */
export const saveToolContext = async (conversationId: string, toolContext: { hash?: string, cleared: string[] }) => {
  await mongo.conversations.updateOne({ id: conversationId }, { $set: { toolContext } })
}

/**
 * Continue a task run as the person's own conversation: its two messages (the task's prompt, what the agent
 * produced) seed a thread the person then talks in. One conversation per run and person: a second call answers
 * the same one. The caller has checked the person is an organization admin of the owner.
 *
 * `fromRunId` is written LAST: the unique { fromRunId, userId } index then makes a concurrent call lose after
 * seeding its own copy, which it removes, and the winner is never seen half-seeded.
 */
export const continueRun = async (
  owner: AccountKeys,
  runId: string,
  session: SessionStateAuthenticated,
  siteUrl?: string
): Promise<{ conversation: Conversation, created: boolean }> => {
  const run = await mongo.runs.findOne({ id: runId, kind: 'task', 'owner.type': owner.type, 'owner.id': owner.id }, { projection: { _id: 0 } })
  if (!run) throw httpError(404, 'unknown run')
  // A running run has only partial parts, and would stay an open follow-up once it ends needing attention.
  if (run.status === 'running') throw httpError(409, 'the run is still running')
  const handledBy = { id: session.user.id, name: session.user.name }
  const existing = async () => mongo.conversations.findOne({ fromRunId: run.id, userId: session.user.id, archivedAt: { $exists: false } }, { projection: { _id: 0 } })
  const found = await existing()
  if (found) {
    // Idempotent, and only effective on an open follow-up: closes the case of a crash between seeding and marking.
    await markRunHandled(run.id, 'continued', handledBy)
    return { conversation: found, created: false }
  }

  const conversation = await createConversation(owner, run.agentId, { kind: 'person', session }, run.taskTitle, siteUrl)
  for (const message of runAsMessages(run)) {
    await appendMessage(conversation, { role: message.role, parts: message.parts, ...(message.runId ? { runId: message.runId } : {}) })
  }
  try {
    await mongo.conversations.updateOne({ id: conversation.id }, { $set: { fromRunId: run.id } })
  } catch (err: any) {
    if (err?.code !== 11000) throw err
    await purgeConversation(conversation.id)
    const winner = await existing()
    if (!winner) throw err
    return { conversation: winner, created: false }
  }
  await markRunHandled(run.id, 'continued', handledBy)
  return { conversation: await requireConversation(owner, conversation.id), created: true }
}
