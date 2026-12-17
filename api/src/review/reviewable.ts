/**
 * Pure: which conversations of an account an admin may review.
 *
 * Two populations (docs/architecture/conversation-review.md):
 *  - threads with a configured autonomous agent: ALWAYS, for as long as they exist — they are never
 *    private (shared/agent-audit.ts);
 *  - threads with the personal assistant: only when the organization enabled review (`reviewPersonalAssistant`), the
 *    person consented, and the exchange is inside the retention window.
 */
import type { AccountKeys } from '@data-fair/lib-express'
import { PERSONAL_AGENT_IDS } from '@agents/shared/agent-audit'

export const reviewableFilter = (owner: AccountKeys, opts: { reviewPersonalAssistant: boolean, cutoff: string }) => ({
  'owner.type': owner.type,
  'owner.id': owner.id,
  $or: [
    { agentId: { $nin: PERSONAL_AGENT_IDS } },
    ...(opts.reviewPersonalAssistant
      ? [{ agentId: { $in: PERSONAL_AGENT_IDS }, consentedToReview: true, lastMessageAt: { $gte: opts.cutoff } }]
      : [])
  ]
})

/**
 * Pure: which conversations of EVERY account a superadmin may review, to trace a situation a client reports.
 *
 * The same two populations without the organization's setting: the person's consent is the permission, and
 * `reviewPersonalAssistant` only says whether the organization's own admins want to read consented threads.
 * The window still applies (it is what the person consented to), and an anonymous visitor's thread is never
 * consented. Optional filters narrow it to one account, one kind of agent, or one user (exact id, or a part
 * of their name).
 */
export const platformReviewFilter = (opts: { cutoff: string, owner?: AccountKeys, kind?: 'personal' | 'agent', user?: string }) => {
  const branches = {
    agent: { agentId: { $nin: PERSONAL_AGENT_IDS } },
    personal: { agentId: { $in: PERSONAL_AGENT_IDS }, consentedToReview: true, lastMessageAt: { $gte: opts.cutoff } }
  }
  const user = opts.user?.trim()
  return {
    ...(opts.owner ? { 'owner.type': opts.owner.type, 'owner.id': opts.owner.id } : {}),
    anonymous: { $ne: true },
    $or: opts.kind ? [branches[opts.kind]] : [branches.agent, branches.personal],
    ...(user
      ? { $and: [{ $or: [{ userId: user }, { userName: { $regex: user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } }] }] }
      : {})
  }
}
