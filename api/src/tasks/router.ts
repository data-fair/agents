/**
 * router.ts contains the HTTP layer logic and stateful logic
 * it should not be imported anywhere else than app.ts
 * it is tested by api integration tests
 *
 * Mounted at /api/autonomous-agents BEFORE the autonomous agents router, though the `/tasks` segment
 * cannot be taken for an agent id by its param routes (they have no such depth) — keeping the order
 * explicit means a later `/:type/:id/:agentId/:something` route cannot shadow it silently.
 */

import express, { Router, type Request } from 'express'
import { httpError, reqSessionAuthenticated } from '@data-fair/lib-express'
import log from '@data-fair/lib-node/log.js'
import { ownerLogFields } from '../log-fields.ts'
import * as writeReqBody from '#doc/autonomous-agents/task-write-req/index.ts'
import { reqAgent, reqAgentOwner } from '../autonomous-agents/service.ts'
import mongo from '#mongo'
import { agentAvatarOwner } from '../autonomous-agents/operations.ts'
import { listTasks, getTask, listRuns, getRun, markRunHandled, countFollowUps, type RunFilters, createTask, updateTask, deleteTask } from './service.ts'
import { buildConversationExport } from '../review/operations.ts'
import { runAsMessages } from './run-messages.ts'
import { startTaskRun, isTaskRunning, PREVIOUS_RUN_STILL_RUNNING } from './execution.ts'
import { abortRun } from '../conversations/live-runs.ts'
import { assertAcceptingTurns } from '../conversations/shutdown.ts'
import { readWebhookKey, regenerateWebhookKey, acceptTrigger } from './webhook-triggers.ts'
import { renderWebhookPayload, WEBHOOK_LIMITS } from './operations.ts'
import { readToolDefinitions } from '../conversations/tool-definitions.ts'

const router = Router()
export default router

const actorOf = (req: Request) => {
  const session = reqSessionAuthenticated(req)
  return { userId: session.user.id, userName: session.user.name }
}

// Reads: whoever may instruct the agent may see what it is planned to do on its own.
router.get('/:type/:id/:agentId/tasks', async (req, res, next) => {
  try {
    const { owner, agent } = await reqAgent(req, 'instruct')
    const results = await listTasks(owner, agent.id)
    res.json({ results, count: results.length })
  } catch (err) { next(err) }
})

router.get('/:type/:id/:agentId/tasks/:taskId', async (req, res, next) => {
  try {
    const { owner, agent } = await reqAgent(req, 'instruct')
    res.json(await getTask(owner, agent.id, req.params.taskId))
  } catch (err) { next(err) }
})

// Runs of an agent, newest first, without their content (prompt, parts, calls): a list to scan, not to read.
router.get('/:type/:id/:agentId/runs', async (req, res, next) => {
  try {
    const { owner, agent } = await reqAgent(req, 'admin')
    const q = req.query
    const str = (key: string) => typeof q[key] === 'string' ? q[key] as string : undefined
    const results = await listRuns(owner, agent.id, {
      kind: q.kind as RunFilters['kind'],
      taskId: str('taskId'),
      status: str('status'),
      outcome: str('outcome'),
      since: str('since'),
      followUp: str('followUp')
    }, {
      page: Math.max(parseInt(String(q.page ?? '1'), 10) || 1, 1),
      size: parseInt(String(q.size ?? '20'), 10) || 20
    })
    res.json(results)
  } catch (err) { next(err) }
})

// The open follow-ups of the account (task runs that need attention and were not handled), for the dashboard's
// entry. Whole-account: an organization admin only, a department admin has no role on the root account.
// `size` asks for the per-agent rows as well (most follow-ups first); without it only the count is read.
// Declared here, in the router mounted first, so `follow-ups` is never taken for an `:agentId`.
router.get('/:type/:id/follow-ups', async (req, res, next) => {
  try {
    const { owner } = reqAgentOwner(req, 'admin')
    const size = Math.min(Math.max(parseInt(String(req.query.size ?? '0'), 10) || 0, 0), 100)
    const { count, results } = await countFollowUps(owner)
    if (!size) return res.json({ count, results: [] })
    const agents = await mongo.autonomousAgents.find({ 'owner.type': owner.type, 'owner.id': owner.id, id: { $in: results.map(r => r.agentId) } }, { projection: { _id: 0, id: 1, title: 1, nhi: 1 } }).toArray()
    const titles = new Map(agents.map(agent => [agent.id, agent.title]))
    const avatars = new Map(agents.map(agent => [agent.id, agentAvatarOwner(agent)]))
    res.json({ count, results: results.filter(r => titles.has(r.agentId)).slice(0, size).map(r => ({ agentId: r.agentId, title: titles.get(r.agentId), avatarOwner: avatars.get(r.agentId), count: r.count })) })
  } catch (err) { next(err) }
})

// An admin closes a follow-up without continuing it: it leaves the dashboard of every admin of the account.
router.post('/:type/:id/:agentId/runs/:runId/dismiss', async (req, res, next) => {
  try {
    const { owner, agent } = await reqAgent(req, 'admin')
    const run = await getRun(owner, agent.id, req.params.runId)
    const session = reqSessionAuthenticated(req)
    if (!await markRunHandled(run.id, 'dismissed', { id: session.user.id, name: session.user.name })) {
      throw httpError(400, 'this run is not an open follow-up')
    }
    log.info('follow-up dismissed', { code: 'agents.run.dismiss', runId: run.id, agentId: agent.id, ...ownerLogFields(owner) })
    res.json({ handled: (await getRun(owner, agent.id, run.id)).handled })
  } catch (err) { next(err) }
})

// One run WITH its content: a task run's content as the two `messages` the chat components render (and
// only so — its `prompt` and `parts` would carry it twice, as in the export); a conversation run's
// metadata, which points at its `conversationId` for the content.
router.get('/:type/:id/:agentId/runs/:runId', async (req, res, next) => {
  try {
    const { owner, agent } = await reqAgent(req, 'admin')
    const run = await getRun(owner, agent.id, req.params.runId)
    // A conversation run is metadata only here (its content is the conversation's, read elsewhere): without
    // the telemetry and system prompt, as in the list.
    if (run.kind === 'task') {
      const { prompt, parts, ...runWithoutContent } = run
      res.json({ ...runWithoutContent, messages: runAsMessages(run), toolDefinitions: await readToolDefinitions([run]) })
    } else {
      const { systemPrompt, calls, context, ...metadata } = run
      res.json(metadata)
    }
  } catch (err) { next(err) }
})

// A task run's JSONL, the same file as a conversation's export: its content presented as two messages.
router.get('/:type/:id/:agentId/runs/:runId/export', async (req, res, next) => {
  try {
    const { owner, agent } = await reqAgent(req, 'admin')
    const run = await getRun(owner, agent.id, req.params.runId)
    if (run.kind !== 'task') throw httpError(404, 'only a task run is exported here; a conversation is exported from its review page')
    const task = run.taskId ? await mongo.autonomousAgentTasks.findOne({ id: run.taskId }, { projection: { _id: 0, title: 1 } }) : null
    // The content travels as the two messages: left on the run record it would be written twice.
    const { prompt, parts, ...runWithoutContent } = run
    log.info('task run exported', { code: 'agents.task.run-export', runId: run.id, agentId: agent.id, ...ownerLogFields(owner) })
    res.attachment(`task-run-${run.id}.jsonl`)
    res.type('application/jsonl').send(buildConversationExport({
      conversation: { kind: 'task', id: run.id, taskId: run.taskId, agentId: agent.id, ...(task ? { title: task.title } : {}) },
      messages: runAsMessages(run),
      runs: [runWithoutContent],
      toolDefinitions: await readToolDefinitions([run])
    }))
  } catch (err) { next(err) }
})

// Stop a running task run. It has no socket, so this is its only stop. Reaches the run wherever it is
// held: aborted at once when this process holds it, and recorded on the run (`abortRequestedAt`) so the
// process that does hold it stops it within a few seconds. A conversation turn is stopped from its chat.
router.post('/:type/:id/:agentId/runs/:runId/abort', async (req, res, next) => {
  try {
    const { owner, agent } = await reqAgent(req, 'admin')
    const run = await getRun(owner, agent.id, req.params.runId)
    if (run.kind !== 'task') throw httpError(404, 'a conversation turn is stopped from its chat')
    // `aborted: true` when this process stopped the run or a stop was recorded on a still-running run
    // (another process holds it and stops it at its next poll); false for a run that has already ended.
    const aborted = await abortRun(run.id)
    log.info('abort requested for a task run', { code: 'agents.run.abort', runId: run.id, agentId: agent.id, ...ownerLogFields(owner) })
    res.json({ aborted })
  } catch (err) { next(err) }
})

// Writes: admin of the owning account, behind the progressive-rollout gate (last, see reqWriteSession).
router.post('/:type/:id/:agentId/tasks', async (req, res, next) => {
  try {
    const { owner, agent } = await reqAgent(req, 'write')
    const body = writeReqBody.returnValid(req.body, { name: 'body' })
    const task = await createTask(owner, agent, body, actorOf(req))
    res.status(201).json(task)
  } catch (err) { next(err) }
})

router.put('/:type/:id/:agentId/tasks/:taskId', async (req, res, next) => {
  try {
    const { owner, agent } = await reqAgent(req, 'write')
    const body = writeReqBody.returnValid(req.body, { name: 'body' })
    const task = await updateTask(owner, agent, req.params.taskId, body, actorOf(req))
    res.json(task)
  } catch (err) { next(err) }
})

// Run now: the same run a slot starts, triggered `manual`. Refused rather than queued or skipped while one
// is going — an admin pressing the button wants to know it did not run.
router.post('/:type/:id/:agentId/tasks/:taskId/run', async (req, res, next) => {
  try {
    const { owner, agent } = await reqAgent(req, 'write')
    const task = await getTask(owner, agent.id, req.params.taskId)
    if (await isTaskRunning(task.id)) throw httpError(409, PREVIOUS_RUN_STILL_RUNNING)
    assertAcceptingTurns()
    const started = await startTaskRun(task, 'manual', { by: actorOf(req) })
    if ('refused' in started) throw httpError(409, started.refused)
    // Skipped — the account's credit cap is exhausted, or another start won the lock: recorded, and
    // refused with the reason the run carries.
    if (started.run.status === 'skipped') throw httpError(409, started.run.error ?? PREVIOUS_RUN_STILL_RUNNING)
    log.info('planned task run now', { code: 'agents.task.run', taskId: task.id, runId: started.run.id, agentId: agent.id, ...ownerLogFields(owner) })
    res.status(202).json({ runId: started.run.id })
  } catch (err) { next(err) }
})

// The trigger URL's key: an admin reads it to build the URL, and regenerates it to revoke the old one.
router.get('/:type/:id/:agentId/tasks/:taskId/webhook-key', async (req, res, next) => {
  try {
    const { owner, agent } = await reqAgent(req, 'write')
    res.type('text/plain').send(await readWebhookKey(owner, agent.id, req.params.taskId))
  } catch (err) { next(err) }
})

router.delete('/:type/:id/:agentId/tasks/:taskId/webhook-key', async (req, res, next) => {
  try {
    const { owner, agent } = await reqAgent(req, 'write')
    res.type('text/plain').send(await regenerateWebhookKey(owner, agent.id, req.params.taskId))
  } catch (err) { next(err) }
})

// A task's trigger URL, called without a session (docs/architecture/planned-tasks.md, "Webhook triggers"). JSON
// is parsed by the app's global parser; any other body by this raw one, capped at 64 KB (a 413 beyond).
router.post('/:type/:id/:agentId/tasks/:taskId/_trigger', express.raw({ type: () => true, limit: WEBHOOK_LIMITS.bodyBytes }), async (req, res, next) => {
  try {
    const parsedJson = !Buffer.isBuffer(req.body) && req.body !== undefined
    if (parsedJson && JSON.stringify(req.body).length > WEBHOOK_LIMITS.bodyBytes) throw httpError(413, 'the payload is larger than 64 KB')
    const empty = Number(req.headers['content-length'] ?? 0) === 0 && !req.headers['transfer-encoding']
    // The header only: a key in the query string lands in every access log on the way.
    const key = req.get('x-webhook-key')
    const result = await acceptTrigger({
      owner: { type: req.params.type, id: req.params.id } as any,
      agentId: req.params.agentId,
      taskId: req.params.taskId,
      key,
      payload: () => renderWebhookPayload(req.body, req.get('content-type'), empty)
    })
    res.status(202).json(result)
  } catch (err) { next(err) }
})

router.delete('/:type/:id/:agentId/tasks/:taskId', async (req, res, next) => {
  try {
    const { owner, agent } = await reqAgent(req, 'write')
    await deleteTask(owner, agent.id, req.params.taskId)
    res.status(204).send()
  } catch (err) { next(err) }
})
