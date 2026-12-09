/**
 * Building the model's context for a turn: loading the conversation, and bringing it back within
 * budget when it has outgrown it.
 *
 * Split out of the executor, which owned this as well as the gates, the telemetry and the model loop.
 * The two belong together and nowhere else: `loadHistory` reads the stored turns and the compaction
 * recap that covers their prefix, and `compactHistory` is what produces that recap.
 */

import mongo from '#mongo'
import { generateText, type ModelMessage } from 'ai'
import Debug from 'debug'
import type { Conversation } from '#types'
import type { UsageIdentity } from '../usage/operations.ts'
import { decideContextManagement, clearOldToolResults } from './compaction-policy.ts'
import { compactionSystemPrompt, recapMessage } from './compaction-prompt.ts'
import { storedTurnsToModelMessages, alignCutToStoredMessage, redactModelMedia, type ConversationTurnRun } from './operations.ts'
import { estimateModelFill, limitModelImages } from './model-images.ts'
import { storedPreviewRevisions } from '../approval-review/change.ts'
import { saveCompaction } from './service.ts'
import { resolveRoleModel } from '../models/service.ts'
import { chargeModelCall } from '../usage/charge.ts'
import { notifyActivity } from '../agent-session/registry.ts'
import type { getSettings } from '../settings/service.ts'
import { hostIncrementsOf, type StoredIncrement } from './host-placement.ts'

const debug = Debug('df-agents:turn-history')

/** The loaded window, plus the stored seq each model message came from. */
export interface LoadedHistory {
  messages: ModelMessage[]
  seqs: number[]
  generation: number
  /** The page's state as told by the loaded turns (host-placement.ts), placed back after compaction. */
  hostIncrements: StoredIncrement[]
  /** The persisted recap heading `messages`, when there is one. */
  recap?: NonNullable<Conversation['compaction']>
  /** The revision of the change each stored call was decided on (storedPreviewRevisions): a replayed approval sends it. */
  previewRevisions: Record<string, string>
}

/**
 * What the turn's history did to the stored messages before its first step, for the run's `context`
 * (docs/architecture/context-management.md, "What a run records"): the recap it began with, and the tool
 * results it cleared.
 */
export interface HistoryContext {
  recap?: { generation: number, coversUpToSeq: number, summary?: string, written?: boolean }
  cleared: string[]
}

/** The recap as the run records it: its summary only where no earlier run's record holds it. */
const recapRecord = (recap: NonNullable<Conversation['compaction']>): HistoryContext['recap'] => ({
  generation: recap.generation,
  coversUpToSeq: recap.coversUpToSeq,
  // A recap written before runs recorded it names no run: this run's record is the first to hold its summary.
  ...(recap.runId ? {} : { summary: recap.summary })
})

/**
 * The conversation so far, as model messages.
 *
 * A straight mapping, deliberately: the stored parts ARE the wire exchange, so reconstructing them
 * needs no inference and no second source. Completeness is structural rather than something this
 * function has to be careful about.
 *
 * It replaced a lossy flattening that stored tool calls without their RESULTS and dropped any turn
 * with no text — so a resumed conversation replayed `{role:'assistant',content:'done'}` for a turn
 * that had called a tool, and the model saw neither the result nor the fact that it had acted. See
 * storedTurnsToModelMessages for how a turn's steps are grouped back into assistant/tool pairs.
 */
export const loadHistory = async (
  conversationId: string,
  upToSeq: number,
  // The conversation as the turn read it, under the conversation's lock — so its recap is current and
  // need not be read a second time. Omitted, it is read here.
  known?: { compaction?: Conversation['compaction'] }
): Promise<LoadedHistory> => {
  const conversation = known ?? await mongo.conversations.findOne(
    { id: conversationId },
    { projection: { _id: 0, compaction: 1 } }
  )
  const recap = conversation?.compaction
  // Only what the recap does NOT already cover. The messages it covers stay in the store untouched —
  // this is a cache for the MODEL's context, not a trim of the conversation.
  const stored = await mongo.messages
    .find(
      { conversationId, seq: recap ? { $gt: recap.coversUpToSeq, $lt: upToSeq } : { $lt: upToSeq } },
      // Only what builds the model's context. The whole post-recap window is materialised for every
      // turn — bounded by compaction, but loaded in full — and `createdAt`, `updatedAt`,
      // `pending`, `runId` and `owner` were coming with it and reaching nothing. `id` and
      // `seq` stay: the replay reports which message it rejected, and `seqs` maps the compaction cut
      // back onto stored messages.
      { projection: { _id: 0, id: 1, role: 1, parts: 1, seq: 1 } }
    )
    .sort({ seq: 1 })
    .toArray()
  const { messages, seqs } = await storedTurnsToModelMessages(stored)
  const previewRevisions = storedPreviewRevisions(stored)
  const hostIncrements = hostIncrementsOf(stored)
  if (!recap) return { messages, seqs, generation: 0, hostIncrements, previewRevisions }
  // The recap is tagged with the last seq it covers, so alignCutToStoredMessage never tries to merge it
  // with the message after it (whose seq is strictly greater).
  return {
    messages: [recapMessage(recap.summary), ...messages],
    seqs: [recap.coversUpToSeq, ...seqs],
    generation: recap.generation,
    hostIncrements,
    recap,
    previewRevisions
  }
}

/**
 * Bring the history back within budget: clear old tool results, re-measure, then summarise if needed.
 *
 * The decision is `decideContextManagement` in ./compaction-policy.ts — a pure policy, kept apart so it
 * is unit tested. This is where it is APPLIED: it rebuilds from stored parts and persists a recap. See
 * docs/architecture/context-management.md.
 *
 * There is no provider-reported measurement of a previous turn to work from — there is no prior
 * response object in hand — so the decision runs on the character estimate of the whole history. That
 * is conservative in the safe direction: it can compact slightly early, never slightly late.
 *
 * A failure here is non-fatal. Continuing with the full history risks a context-overflow
 * error from the provider, which the caller turns into a message; losing the turn entirely
 * to a summarizer hiccup would be worse.
 */
export const compactHistory = async (
  run: ConversationTurnRun,
  identity: UsageIdentity,
  loaded: LoadedHistory,
  budget: number,
  settings: Awaited<ReturnType<typeof getSettings>>,
  abortSignal: AbortSignal,
  // Only so the compaction's own trace is gated exactly like the turn's — a summarizer call is a
  // model call on the person's conversation, so it is the same disclosure.
  tracing: { agentId: string }
): Promise<{ messages: ModelMessage[], seqs: number[], credits: number, context: HistoryContext }> => {
  const loadedContext: HistoryContext = { ...(loaded.recap ? { recap: recapRecord(loaded.recap) } : {}), cleared: [] }
  if (!budget) return { messages: loaded.messages, seqs: loaded.seqs, credits: 0, context: loadedContext }
  const { history, clearing, compaction: decision } = decideContextManagement({
    history: loaded.messages,
    // Images at their cost, and only the ones a step will send (model-images.ts: the latest, at most). Counted
    // as if the model read them: one image of overcount for a model that does not.
    fillTokens: estimateModelFill(limitModelImages(loaded.messages, { imageInput: true })),
    budget,
    // The REAL generation, read from the persisted recap. It was hardcoded to 0, which told the
    // summarizer every time that it was seeing raw exchanges — so a chained compaction was asked to
    // re-digest an existing recap instead of merging it, which is what compounds loss.
    generation: loaded.generation
  })
  // Clearing leaves the message LIST untouched — only payloads inside it — so `loaded.seqs` still lines
  // up with `history` and the cut alignment below is unaffected.
  const context: HistoryContext = { ...loadedContext, cleared: clearing.clear ? clearing.clearedToolCallIds : [] }
  if (clearing.clear) {
    debug('cleared %d old tool results, freeing ~%d tokens', clearing.clearedCount, clearing.freedTokens)
  }
  if (!decision.compact) {
    // The saving tier 1 exists for: over budget, brought back under it without a model call.
    debug('no compaction: %s', decision.reason)
    return { messages: history, seqs: loaded.seqs, credits: 0, context }
  }
  // The recap is cached against a STORED MESSAGE boundary, so the cut has to land on one.
  const cut = alignCutToStoredMessage(loaded.seqs, decision.prefixToSummarize.length)
  if (cut <= 0) {
    debug('no compaction: the cut aligned away to nothing')
    return { messages: history, seqs: loaded.seqs, credits: 0, context }
  }
  const prefixToSummarize = history.slice(0, cut)
  const retained = history.slice(cut)
  const coversUpToSeq = loaded.seqs[cut - 1]
  // Labelled only when a compaction is ACTUALLY going to happen — this point is past every reason not
  // to. An unconditional label before the decision would tell the person the assistant was compacting
  // on every turn, which is both wrong and the kind of thing nobody would notice was wrong.
  notifyActivity(run.conversationId, { kind: 'compacting' })
  try {
    const { model, entry } = resolveRoleModel(settings, 'summarizer')
    const startedAt = Date.now()
    const system = compactionSystemPrompt(decision.generation - 1)
    // Images as placeholders: the summarizer reads the history as text, where base64 is pure waste.
    const body = { messages: [{ role: 'user', content: JSON.stringify(redactModelMedia(prefixToSummarize)) }] }
    const generated = await generateText({
      model,
      instructions: system,
      messages: body.messages as any,
      abortSignal
    })
    const summary = generated.text

    // A compaction is a real model call, so it is BILLED like one: the executor talks to the provider
    // directly, so nothing else records the summarizer tokens in the run, the account credit cap or
    // the usage histogram. 0 steps: a compaction is not a step of the turn. Its telemetry entry makes
    // its cost attributable rather than unexplained spend on the turn beside it.
    const compactionCredits = await chargeModelCall({
      owner: run.owner,
      identity,
      modelRole: 'summarizer',
      entry,
      usage: generated.usage,
      finishReason: generated.finishReason,
      run: { run, durationMs: Date.now() - startedAt }
    })
    // PERSISTED, so the next turn does not re-summarise the same prefix. Without this, a conversation
    // past the budget paid a full summarizer call on every turn, for ever: nothing was stored, so the
    // next turn loaded everything again and was over budget again. Storing tool results made that bite
    // much sooner, since a single result can be a quarter of the budget.
    //
    // After this, the next turn's context is [recap, ...messages after coversUpToSeq], which is small —
    // so compaction stays quiet until the retained tail itself outgrows the budget.
    await saveCompaction(run.conversationId, {
      summary,
      generation: decision.generation,
      coversUpToSeq,
      runId: run.id
    })
    debug('compacted %d messages into a recap (generation %d, covers up to seq %d)', prefixToSummarize.length, decision.generation, coversUpToSeq)
    notifyActivity(run.conversationId, null)
    // The results cleared before the cut went into the summary; those after it were sent as placeholders.
    const retainedIds = new Set(retained.flatMap(message => message.role === 'tool' && Array.isArray(message.content)
      ? (message.content as Array<{ type?: string, toolCallId?: string }>).filter(part => part.type === 'tool-result').map(part => part.toolCallId as string)
      : []))
    return {
      messages: [recapMessage(summary), ...retained],
      seqs: [coversUpToSeq, ...loaded.seqs.slice(cut)],
      credits: compactionCredits.total,
      context: {
        recap: { generation: decision.generation, coversUpToSeq, summary, written: true },
        cleared: context.cleared.filter(id => retainedIds.has(id))
      }
    }
  } catch (err) {
    if (abortSignal.aborted) throw err
    // A failed compaction used to return the FULL history, which the comment above admits risks a
    // context-overflow error from the provider. Clear EVERY tool result instead — the same tier-1
    // mechanism, with `keep: 0` and no minimum, because in this branch the alternative is failing the
    // turn outright.
    //
    // This replaced `pruneMessages`, which removes each call together with its result and leaves nothing
    // in their place: the model then reasons as though it had never asked. Clearing keeps every call and
    // every placeholder, so it can see what it did and that the payload is re-fetchable. The store keeps
    // everything either way; this is only about what the model can still see.
    notifyActivity(run.conversationId, null)
    const fallback = clearOldToolResults(history, budget, { keep: 0, clearAtLeast: 0 })
    const cleared = fallback.clear ? fallback.history : history
    debug(
      'compaction failed, continuing with every tool result cleared (%d -> %d chars): %O',
      JSON.stringify(history).length,
      JSON.stringify(cleared).length,
      err
    )
    return { messages: cleared, seqs: loaded.seqs, credits: 0, context: { ...loadedContext, cleared: fallback.clear ? fallback.clearedToolCallIds : [] } }
  }
}
