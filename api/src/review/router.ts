/**
 * router.ts contains the HTTP layer logic and stateful logic
 * it should not be imported anywhere else than app.ts
 * it is tested by api integration tests
 *
 * Admin review of conversations.
 *
 * This replaces `api/src/traces/`, which kept a second copy of every exchange in its own collection
 * under a 30-day TTL. That copy was redundant from the moment the loop moved server-side and the
 * conversation became the record: a trace held the same content, plus per-call telemetry that now
 * lives on the run. So review is a READ of the conversation, authorized rather than duplicated.
 *
 * Conversations with a CONFIGURED autonomous agent are always reviewable (shared/agent-audit.ts). For
 * the personal assistant, TWO GATES, both required, and they are different questions:
 *  - `settings.reviewPersonalAssistant` — does this ORGANIZATION want review capability at all. Off by default.
 *  - `conversation.consentedToReview` — did THIS PERSON agree to this thread being read. Absent
 *    means no.
 *
 * The person's own access to their own thread is elsewhere (the runtime router), and is not this
 * gate: they may always read what they said.
 */

import mongo from '#mongo'
import { Router } from 'express'
import { type AccountKeys, assertAccountRole, httpError, reqAdminMode, reqSessionAuthenticated } from '@data-fair/lib-express'
import log from '@data-fair/lib-node/log.js'
import { ownerLogFields } from '../log-fields.ts'
import { getSettings } from '../settings/service.ts'
import { partsText } from '../conversations/operations.ts'
import { purgeConversation } from '../conversations/service.ts'
import { buildConversationExport, exportFilename } from './operations.ts'
import { retentionCutoff } from '../retention.ts'
import { reviewableFilter, platformReviewFilter } from './reviewable.ts'
import { PERSONAL_AGENT_IDS } from '@agents/shared/agent-audit'
import { personalAgentTitle } from '../agent-session/personal-agent.ts'
import { splitHiddenContext } from '@agents/shared/hidden-context'
import { readToolDefinitions } from '../conversations/tool-definitions.ts'
import { agentAvatarOwner, type AvatarOwner } from '../autonomous-agents/operations.ts'

const router = Router()
export default router

/**
 * The agents these conversations were with, by id: a personal assistant's built-in name, a configured agent's
 * title and, when it has an identity, the owner its avatar is drawn for. A deleted agent has none, and the id stands.
 */
const agentLabels = async (owner: AccountKeys, agentIds: Array<string | undefined>): Promise<Record<string, { title: string, avatarOwner?: AvatarOwner }>> => {
  const ids = [...new Set(agentIds.filter((id): id is string => !!id))]
  const labels: Record<string, { title: string, avatarOwner?: AvatarOwner }> = {}
  const configured: string[] = []
  for (const id of ids) {
    const title = personalAgentTitle(id)
    if (title) labels[id] = { title }
    else configured.push(id)
  }
  if (configured.length) {
    const agents = await mongo.autonomousAgents
      .find({ 'owner.type': owner.type, 'owner.id': owner.id, id: { $in: configured } }, { projection: { _id: 0, id: 1, title: 1, nhi: 1 } })
      .toArray()
    for (const agent of agents) {
      const avatarOwner = agentAvatarOwner(agent)
      labels[agent.id] = { title: agent.title, ...(avatarOwner ? { avatarOwner } : {}) }
    }
  }
  return labels
}

/** The fields a review row or payload carries about its agent. */
const agentFields = (label: { title: string, avatarOwner?: AvatarOwner } | undefined) =>
  label ? { agentTitle: label.title, ...(label.avatarOwner ? { avatarOwner: label.avatarOwner } : {}) } : {}

const ROW_PROJECTION = { _id: 0, id: 1, owner: 1, title: 1, userId: 1, userName: 1, createdAt: 1, lastMessageAt: 1, agentId: 1, archivedAt: 1 }

/**
 * One page of review rows for a conversation filter: the account's list and the superadmin's list of every
 * account read the same rows, the latter showing whose account each thread is in.
 */
const listRows = async (filter: Record<string, any>, page: number, size: number, withOwner = false) => {
  // A plain find on the conversations collection, where the old version aggregated and grouped the
  // trace collection to reconstitute one row per conversation. The rows ARE conversations now.
  const [results, count] = await Promise.all([
    mongo.conversations
      .find(filter, { projection: ROW_PROJECTION })
      .sort({ lastMessageAt: -1 })
      .skip((page - 1) * size)
      .limit(size)
      .toArray(),
    mongo.conversations.countDocuments(filter)
  ])

  // Agents are configured per account: their titles are looked up account by account.
  const owners = new Map<string, AccountKeys>()
  for (const conversation of results) owners.set(`${conversation.owner.type}:${conversation.owner.id}`, conversation.owner)
  const labels: Record<string, Record<string, { title: string, avatarOwner?: AvatarOwner }>> = {}
  await Promise.all([...owners].map(async ([key, owner]) => {
    labels[key] = await agentLabels(owner, results.filter(c => `${c.owner.type}:${c.owner.id}` === key).map(c => c.agentId))
  }))

  // The preview is the first thing the person said, read from the conversation rather than dug out
  // of a stored request body — which is why it is a real preview again.
  const previews = await Promise.all(results.map(async conversation => {
    const first = await mongo.messages.findOne(
      { conversationId: conversation.id, role: 'user' },
      { projection: { _id: 0, parts: 1 }, sort: { seq: 1 } }
    )
    // What the person asked: an action button's hidden context is the page's, not theirs.
    return splitHiddenContext(partsText((first?.parts ?? []) as any)).visible.slice(0, 150)
  }))

  return {
    count,
    results: results.map((conversation, i) => ({
      conversationId: conversation.id,
      ...(withOwner ? { owner: conversation.owner } : {}),
      title: conversation.title,
      startedAt: conversation.createdAt,
      lastMessageAt: conversation.lastMessageAt,
      userId: conversation.userId,
      userName: conversation.userName,
      agentId: conversation.agentId,
      ...agentFields(conversation.agentId ? labels[`${conversation.owner.type}:${conversation.owner.id}`]?.[conversation.agentId] : undefined),
      // Surfaced so an admin can see the person has deleted their side of it. An audited thread is
      // kept as the organization's record; a personal assistant's is purged when its review window
      // closes, which is worth knowing before relying on it still being there tomorrow.
      ...(conversation.archivedAt ? { archivedAt: conversation.archivedAt } : {}),
      preview: previews[i]
    }))
  }
}

const pagination = (query: any) => ({
  size: Math.min(Math.max(parseInt(String(query.size ?? '20'), 10) || 20, 1), 200),
  page: Math.max(parseInt(String(query.page ?? '1'), 10) || 1, 1)
})

const reqOwner = (req: any): AccountKeys => ({ type: req.params.type, id: req.params.id })

/**
 * Assert the caller may review this account's conversations, and return what the filter needs.
 *
 * The role is still required. The org setting no longer gates the route itself: conversations with
 * configured autonomous agents are reviewable whatever it says (shared/agent-audit.ts), so an account
 * that never enabled review still has something to review. The setting now only decides whether the
 * PERSONAL ASSISTANT's consented threads are part of it.
 */
const assertMayReview = async (req: any, owner: AccountKeys) => {
  const session = reqSessionAuthenticated(req)
  assertAccountRole(session, owner, 'admin')
  const settings = await getSettings(owner)
  return {
    reviewPersonalAssistant: settings.reviewPersonalAssistant === true,
    cutoff: retentionCutoff().toISOString(),
    // A superadmin in admin mode opens a thread under the platform's rule (platformReviewFilter), so a row
    // of their list of every account never opens on a 404. The account's LIST keeps the account's rule.
    superadmin: !!session.user.adminMode
  }
}

/**
 * The conversations of EVERY account, for a superadmin tracing a situation a client reports.
 *
 * The platform's rule (platformReviewFilter): the person's consent is the only gate on the personal
 * assistant's threads, the organization's setting is not read. Narrowed by `owner` (`<type>:<id>`), `kind`
 * (`personal` | `agent`) and `user` (an id, or part of a name). Agents are configured per account, so there is
 * no agent filter here: the account's own list has one.
 */
router.get('/', async (req, res, next) => {
  try {
    reqAdminMode(req)
    const { size, page } = pagination(req.query)
    const [ownerType, ownerId] = typeof req.query.owner === 'string' ? req.query.owner.split(':') : []
    const owner = ownerType && ownerId ? { type: ownerType, id: ownerId } as AccountKeys : undefined
    const kind = req.query.kind === 'personal' || req.query.kind === 'agent' ? req.query.kind : undefined
    const user = typeof req.query.user === 'string' ? req.query.user : undefined
    const filter = platformReviewFilter({ cutoff: retentionCutoff().toISOString(), owner, kind, user })
    res.json(await listRows(filter, page, size, true))
  } catch (err) { next(err) }
})

/**
 * Resolve a conversation by id alone, for a review link that does not carry the account.
 *
 * Deliberately NOT a way to read it: it answers only where the thread lives, so the client can go to
 * the account-scoped route and be authorized there.
 *
 * DECLARED FIRST, and that is load-bearing: `/conversation/<id>` has two segments, so `/:type/:id`
 * below would match it with type='conversation' and answer with a conversation list instead.
 */
router.get('/conversation/:conversationId', async (req, res, next) => {
  try {
    reqSessionAuthenticated(req)
    const conversation = await mongo.conversations.findOne(
      { id: req.params.conversationId, $or: [{ consentedToReview: true }, { agentId: { $nin: PERSONAL_AGENT_IDS } }] },
      { projection: { _id: 0, owner: 1 } }
    )
    if (!conversation) throw httpError(404, 'no reviewable conversation with this id')
    res.json({ owner: conversation.owner })
  } catch (err) { next(err) }
})

router.get('/:type/:id', async (req, res, next) => {
  try {
    const owner = reqOwner(req)
    const scope = await assertMayReview(req, owner)

    const { size, page } = pagination(req.query)
    // `agentId`: one agent's conversations, the Conversations tab of its page. Added to the reviewable
    // filter, never in place of it: a personal-assistant thread stays consent-gated when named.
    const agentId = typeof req.query.agentId === 'string' && req.query.agentId ? req.query.agentId : undefined
    const filter = { ...reviewableFilter(owner, scope), ...(agentId ? { agentId } : {}) }

    res.json({
      ...await listRows(filter, page, size),
      // Whether the personal assistant's consented threads are part of this list: without it, a list
      // missing them looks like nothing was recorded, when the threads exist and only the setting hides them.
      personalAssistantIncluded: scope.reviewPersonalAssistant
    })
  } catch (err) { next(err) }
})

/**
 * One conversation, for review: its messages and its runs.
 *
 * The runs carry what the conversation cannot — the system prompt the model was given and per-call
 * provider, model, tokens, cost and duration — which is the whole of what the trace collection held
 * beyond the content.
 *
 * Shared by the two routes below so the rendered page and the downloaded file are the SAME read,
 * under the same gate: a reviewer comparing them must not be shown two different things.
 */
const loadForReview = async (owner: AccountKeys, scope: { reviewPersonalAssistant: boolean, cutoff: string, superadmin: boolean }, conversationId: string) => {
  const filter = scope.superadmin ? platformReviewFilter({ cutoff: scope.cutoff, owner }) : reviewableFilter(owner, scope)
  const conversation = await mongo.conversations.findOne(
    { ...filter, id: conversationId },
    { projection: { _id: 0 } }
  )
  // 404 rather than 403 for a thread that exists but was not consented to: an admin has no
  // business learning which of their members declined.
  if (!conversation) throw httpError(404, 'no reviewable conversation with this id')

  const [messages, runs] = await Promise.all([
    mongo.messages
      .find({ conversationId: conversation.id }, { projection: { _id: 0 } })
      .sort({ seq: 1 })
      .toArray(),
    mongo.runs
      .find({ conversationId: conversation.id }, { projection: { _id: 0 } })
      .sort({ startedAt: 1 })
      .toArray()
  ])

  return { conversation, messages, runs, toolDefinitions: await readToolDefinitions(runs) }
}

router.get('/:type/:id/:conversationId', async (req, res, next) => {
  try {
    const owner = reqOwner(req)
    const scope = await assertMayReview(req, owner)
    const loaded = await loadForReview(owner, scope, req.params.conversationId)
    const agentId = loaded.conversation.agentId
    const label = agentId ? (await agentLabels(owner, [agentId]))[agentId] : undefined
    res.json({ ...loaded, ...agentFields(label) })
  } catch (err) { next(err) }
})

/**
 * The same conversation as a downloadable JSONL file, for analysis by a standalone coding agent.
 *
 * This is what replaced the trace evaluator — an in-browser agent with its own tools, model role and
 * source-exploration proxy, all of which existed to let someone ask questions about a recorded
 * conversation. A download plus a skill answers the same questions with none of that surface, and
 * with a far more capable agent than the one the platform could host. See ./operations.ts for why
 * the file is line-addressable JSONL, and the `guide` field of the export for how to read it.
 *
 * SUPERADMIN ONLY, and a tighter gate than the review page it is reached from — though not for what it
 * discloses: the page shows an account admin the same thing, every tool argument and result included.
 * The gate is the purpose: the analysis this file is for is a platform engineering task, not an account
 * administration one.
 */
router.get('/:type/:id/:conversationId/export', async (req, res, next) => {
  try {
    const owner = reqOwner(req)
    reqAdminMode(req)
    const scope = await assertMayReview(req, owner)
    const loaded = await loadForReview(owner, scope, req.params.conversationId)

    log.info('reviewed conversation exported', { code: 'agents.review.export', conversationId: req.params.conversationId, ...ownerLogFields(owner) })
    // `attachment` with the filename: the UI follows this link rather than fetching and assembling a
    // blob, so the browser's own download handles a file of any size.
    res.attachment(exportFilename(req.params.conversationId))
    res.type('application/jsonl').send(buildConversationExport(loaded))
  } catch (err) { next(err) }
})

/**
 * Per-user erasure, for a GDPR request: the one way an admin deletes stored conversations.
 *
 * There is no deleting one conversation. Review is the organization's record of what its agents did and
 * were asked: an admin able to remove a thread one click at a time could remove exactly the one that
 * mattered. A person's erasure request is the instruction that outranks that record, and it is logged.
 * Otherwise conversations leave by retention (../retention.ts) or with their agent.
 *
 * `userId` is required rather than optional, so a request meant to erase one person's history cannot
 * silently erase the account's.
 */
router.delete('/:type/:id', async (req, res, next) => {
  try {
    const owner = reqOwner(req)
    await assertMayReview(req, owner)
    const userId = typeof req.query.userId === 'string' ? req.query.userId : ''
    if (!userId) throw httpError(400, 'userId is required')
    await deleteConversations({ 'owner.type': owner.type, 'owner.id': owner.id, userId })
    log.info('conversations of a user erased', { code: 'agents.review.erase', erasedUserId: userId, ...ownerLogFields(owner) })
    res.status(204).send()
  } catch (err) { next(err) }
})

/**
 * Delete conversations and everything hanging off them.
 *
 * Messages and runs are separate documents, so deleting only the conversation would leave them
 * orphaned and still readable by id — which for an erasure request is the whole failure.
 */
const deleteConversations = async (filter: Record<string, unknown>) => {
  const conversations = await mongo.conversations
    .find(filter, { projection: { _id: 0, id: 1 } })
    .toArray()
  if (!conversations.length) return
  // Through the shared purge, one thread at a time: an admin erasure and the archive sweep must not
  // be able to differ about what "delete a conversation" removes.
  //
  // ARCHIVED THREADS INCLUDED, deliberately. The archive stops the PERSON from erasing review
  // material; it must not stop an admin acting on a GDPR request, which is the one instruction that
  // outranks retention.
  for (const conversation of conversations) await purgeConversation(conversation.id)
}
