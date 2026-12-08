/**
 * service.ts contains the stateful side of the approval reviewer: the model it runs on, its two stage calls
 * through the shared guard engine, their metering and telemetry. One reviewer per turn, created by the loop
 * and handed to the gate (./gate.ts). docs/architecture/moderation.md, "Approval reviewer"
 *
 * It never throws and never allows on a failure: no model, an error, a timeout or an unparseable answer is the
 * `review-failed` record, unsure (reviewOutcomeToRecord) — a card in a chat, a deny elsewhere.
 */
import type { LanguageModelUsage } from 'ai'
import mongo from '#mongo'
import config from '#config'
import log from '@data-fair/lib-node/log.js'
import type { AccountKeys } from '@data-fair/lib-express'
import type { ConversationRun, Settings } from '#types'
import { tokenCountsOf, type UsageIdentity } from '../usage/operations.ts'
import { resolveRoleModel, type ResolvedRoleModel } from '../models/service.ts'
import { chargeModelCall } from '../usage/charge.ts'
import { recordCall } from '../conversations/turn-telemetry.ts'
import { newNonce, meterGuardCall, classifyTwoStage } from '../guard/service.ts'
import {
  reviewOutcomeToRecord, isConfirmationOnly, reviewUnavailableEvent, REVIEW_CLEARED, REVIEW_STAGE2_TIMEOUT_MS,
  modelUnavailableRecord,
  type EarlierCall, type Exposure, type ProposedCall, type ReviewIntent, type ReviewRecord, type ReviewVerdict
} from './operations.ts'
import { reviewStage1, reviewStage2 } from './classifier.ts'
import { pushTaskEvent } from '../tasks/notifications.ts'

export type TurnReviewer = (call: ProposedCall, exposure: Exposure, earlierCalls: EarlierCall[]) => Promise<ReviewRecord>

export const createTurnReviewer = (ctx: {
  run: ConversationRun
  agent: { id: string, title?: string }
  owner: AccountKeys
  identity: UsageIdentity
  /** The account's settings, to resolve the moderator role model (moderator → summarizer → assistant). */
  settings: Settings | null
  abortSignal: AbortSignal
  /** Each reviewer call's credits, for the turn's budget. */
  onCredits: (credits: number) => void
  /** What the people asked, the agent's persona and instructions, a webhook run's events. */
  intent: ReviewIntent
}): TurnReviewer => {
  // A task run's failed review denies a change nobody is there to see: its admins are told, once per turn (R15).
  let notified = false
  const notifyOnce = (call: ProposedCall) => {
    if (notified || ctx.run.kind !== 'task') return
    notified = true
    mongo.autonomousAgents.findOne({ id: ctx.agent.id }, { projection: { _id: 0, 'nhi.siteUrl': 1 } })
      .then(agent => pushTaskEvent(reviewUnavailableEvent(ctx.agent, ctx.run, call.toolName, agent?.nhi?.siteUrl)))
      .catch(err => log.error('a review-failed notification failed', { code: 'review-failed-notify', err }))
  }
  const logFailure = (record: ReviewRecord, call: ProposedCall, model?: string) => {
    if (ctx.abortSignal.aborted) return
    // A static code, so df_logs counts it: a failing moderator model turns every review into a card or a deny.
    log.warn('an approval review failed: the call counts as unsure', {
      code: 'review-failed', runId: ctx.run.id, agentId: ctx.agent.id, toolName: call.toolName, ...(model ? { model } : {}), failure: record.failure
    })
    notifyOnce(call)
  }

  let resolved: ResolvedRoleModel
  try {
    resolved = resolveRoleModel(ctx.settings, 'moderator')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return async (call, exposure) => {
      // Not a stage that failed: no stage ran. The resolver's message says which model is missing.
      const record = modelUnavailableRecord(message, exposure.exposed, new Date().toISOString())
      logFailure(record, call)
      return record
    }
  }
  const { model, entry } = resolved

  // Metered as the tripwire's calls are: the usage ledger and the run's spend through chargeModelCall, the run's
  // telemetry entry here, noted as a review. An unparseable answer is charged too (meterGuardCall).
  const meter = async (generated: Promise<{ usage: LanguageModelUsage }>, startedAt: number) => {
    await meterGuardCall(generated, async usage => {
      const credits = await chargeModelCall({ owner: ctx.owner, identity: ctx.identity, modelRole: 'moderator', entry, usage, run: { run: ctx.run } })
      recordCall(ctx.run, {
        modelRole: 'moderator',
        entry,
        usage: tokenCountsOf(usage),
        credits: credits.total,
        creditBreakdown: { input: credits.input, cachedInput: credits.cachedInput, output: credits.output },
        durationMs: Date.now() - startedAt,
        note: 'review'
      })
      ctx.onCredits(credits.total)
    }).catch(err => {
      if (!ctx.abortSignal.aborted) log.error('an approval review call could not be metered', { code: 'review-charge', err })
    })
  }

  // The turn's abort reaches each stage call beside the engine's own timeout.
  const withTurn = (signal: AbortSignal) => AbortSignal.any([signal, ctx.abortSignal])

  return async (call, exposure, earlierCalls) => {
    const input = { intent: ctx.intent, earlierCalls, call, exposure, nonce: newNonce() }
    // A destructive call, a grant, a call whose arguments were cut and one whose change removes something always
    // reach stage 2: a stage-1 "no" may stand as an allow only for a write shown whole (isConfirmationOnly).
    const confirmationOnly = isConfirmationOnly(call)
    const outcome = await classifyTwoStage<ReviewVerdict>({
      ...(confirmationOnly ? {} : { stage1: (signal: AbortSignal) => reviewStage1(model, input, withTurn(signal)) }),
      stage2: signal => reviewStage2(model, input, withTurn(signal)),
      cleared: REVIEW_CLEARED,
      hardTimeoutMs: config.approvalReview.stage1TimeoutMs,
      stage2TimeoutMs: REVIEW_STAGE2_TIMEOUT_MS,
      meter
    })
    const record = reviewOutcomeToRecord(outcome, exposure.exposed, new Date().toISOString())
    if (record.code === 'review-failed') logFailure(record, call, entry.id)
    return record
  }
}
