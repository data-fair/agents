/**
 * Drive a conversation's turns the way the chat does: over the agent-session socket.
 *
 * There is no HTTP route that starts a turn or decides an approval, because two ways to do each thing
 * is two places for the ownership check and the run record to drift. Tests that need a turn as the
 * thing under test, or as a side effect, therefore go through the same
 * door as the UI, using the client in ./agent-session-client.ts. In dev/ rather than tests/ because the
 * seed uses it, and a dev script does not depend on the test suite.
 *
 * What these helpers add is only the part a test would otherwise repeat: bind the socket to the
 * conversation, send the frame, find the run it caused (the socket's frames do not carry a run id, the
 * run is read back from the conversation's runs), and turn an `error` frame into a thrown error with
 * the frame's `status`, so `assert.rejects(..., { status })` reads as it does for an HTTP route.
 */

import type { AxiosInstance } from 'axios'
import { openAgentSession, newThreadHello, type AgentSessionClient } from './agent-session-client.ts'
import { readConsent } from '../ui/src/review/review-consent.ts'

const directoryUrl = `http://${process.env.DEV_HOST}:${process.env.NGINX_PORT}/simple-directory`

type Ax = AxiosInstance & { cookieJar?: any }

/**
 * Which conversation a turn goes to: an existing one by id, or a fresh one with this agent, which the
 * prompt creates — the only way a conversation starts.
 */
export type ConversationTarget = string | { agentId: string, title?: string }

export interface SocketTurnOptions {
  /** Open the socket through this host (default: DEV_HOST:NGINX_PORT). */
  host?: string
  /** What the page reports on the socket before it sends the decision (decideOverSocket). */
  hostState?: Record<string, string | null>
  /** The account path the conversation lives under. Default `organization/test_agents_org1`. */
  owner?: string
  /** Per-frame wait. Generous: a turn against the mock provider streams, and some tests stall one on purpose. */
  timeoutMs?: number
  hiddenContext?: string
}

/** An `error` frame as a thrown error. `data` is the text, where a caller used to read the response body. */
const refusal = (frame: { status?: number, message?: string }): Error & { status?: number, data?: string } =>
  Object.assign(new Error(frame.message), { status: frame.status, data: frame.message })

const base = (owner: string, conversationId: string) => `/api/conversations/${owner}/${conversationId}`

export const runsOf = async (ax: Ax, owner: string, conversationId: string): Promise<any[]> =>
  (await ax.get(`${base(owner, conversationId)}/runs`)).data.results

/**
 * One run of a conversation, as its owner reads it: through the conversation's runs, the only route a
 * conversation run has (a task run is read through its agent's `GET …/runs/:runId`).
 */
export const runOf = async (ax: Ax, conversationId: string, runId: string, owner = 'organization/test_agents_org1'): Promise<any> => {
  const run = (await runsOf(ax, owner, conversationId)).find(r => r.id === runId)
  if (!run) throw new Error(`no run ${runId} in conversation ${conversationId}`)
  return run
}

/**
 * Open a socket as `ax`, past its `attached` frame: bound to the conversation, or ready to start a fresh
 * one with the agent.
 *
 * The consent cookie is read out of the jar and said in the hello, as the chat does with its own
 * cookie: the server never reads it.
 */
const attach = async (ax: Ax, target: ConversationTarget, owner: string, timeoutMs: number, host?: string) => {
  const cookie = await ax.cookieJar.getCookieString(directoryUrl)
  const socket = await openAgentSession(cookie, host)
  const consent = readConsent(cookie)
  const reviewConsent = consent ? { reviewConsent: consent === 'yes' } : {}
  if (typeof target !== 'string') {
    // A refusal of the agent follows `attached` as an error frame, and is read as the prompt's.
    socket.send(newThreadHello(owner, { agentId: target.agentId, ...reviewConsent }))
    const frame = await socket.next(timeoutMs)
    if (frame.type !== 'attached') { socket.close(); throw refusal(frame.type === 'error' ? frame : { message: `unexpected ${frame.type} frame` }) }
    return { socket, history: [frame] }
  }
  socket.send({ type: 'hello', tools: [], conversationId: target, ...reviewConsent })
  const history: any[] = []
  // `attached` is sent synchronously by the hello; a refusal to bind (not your conversation) follows it.
  // Otherwise the stored transcript follows, closed by a `cost` frame: read past it, so that history is
  // never mistaken for what the next frame caused.
  for (let attached = false; ;) {
    const frame = await socket.next(timeoutMs)
    history.push(frame)
    if (frame.type === 'error') { socket.close(); throw refusal(frame) }
    if (frame.type === 'attached') attached = true
    else if (attached && frame.type === 'cost') break
  }
  return { socket, history }
}

export interface StartedSocketTurn {
  runId: string
  /** The conversation the turn is in — the one it created, for a fresh thread. */
  conversationId: string
  socket: AgentSessionClient
  /** Every frame since the prompt, once the turn has ended; rejects if the prompt was refused. */
  done: Promise<any[]>
  /** The chat's Stop. */
  abort: () => void
}

/**
 * Prompt a conversation — or start one — and return as soon as the run exists, leaving the turn
 * running — for tests that act while it does (stop it, speak again, read it mid-flight). `done` settles
 * at `turn-end`, and the socket is closed then.
 */
export const startTurnOverSocket = async (
  ax: Ax,
  target: ConversationTarget,
  content: string,
  opts: SocketTurnOptions = {}
): Promise<StartedSocketTurn> => {
  const owner = opts.owner ?? 'organization/test_agents_org1'
  const timeoutMs = opts.timeoutMs ?? 60_000
  const known = new Set(typeof target === 'string' ? (await runsOf(ax, owner, target).catch(() => [])).map(r => r.id) : [])
  const { socket, history } = await attach(ax, target, owner, timeoutMs, opts.host)
  // A fresh thread's title travels with the prompt that creates it.
  const title = typeof target !== 'string' && target.title ? { title: target.title } : {}
  socket.send({ type: 'prompt', content, ...(opts.hiddenContext ? { hiddenContext: opts.hiddenContext } : {}), ...title })
  // A fresh thread is named by the `attached` frame its creation sends, ahead of the turn's frames.
  if (typeof target !== 'string') {
    for (;;) {
      const frame = await socket.next(timeoutMs)
      history.push(frame)
      if (frame.type === 'error') { socket.close(); throw refusal(frame) }
      if (frame.type === 'attached' && frame.conversationId) break
    }
  }
  const conversationId = typeof target === 'string' ? target : socket.conversationId()!

  let failure: Error | undefined
  let ended = false
  let runSeen = false
  const done = (async () => {
    const frames = [...history]
    try {
      for (;;) {
        const frame = await socket.next(timeoutMs)
        frames.push(frame)
        if (frame.type === 'error') throw refusal(frame)
        if (frame.type === 'turn-end') {
          // On a conversation that already had a turn running, a turn-end seen before OUR run exists can be
          // that turn's: this prompt took it back (stop reason `aborted`, "the person spoke"). It used to
          // end after ours began, but AI SDK 7 aborts an in-flight tool at once, so it now ends first.
          const takenBack = typeof target === 'string' && !runSeen && frame.stopReason === 'aborted' && /person spoke/.test(String(frame.detail ?? ''))
          if (!takenBack) return frames
        }
      }
    } catch (err: any) {
      failure = err
      throw err
    } finally {
      ended = true
      socket.close()
    }
  })()
  done.catch(() => {})

  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (failure) throw failure
    const created = (await runsOf(ax, owner, conversationId)).find(r => !known.has(r.id))
    if (created) runSeen = true
    if (created) return { runId: created.id, conversationId, socket, done, abort: () => socket.send({ type: 'abort' }) }
    // A turn that ended before its run was seen cannot be located; surface the real reason.
    if (ended) { await done; throw new Error('the turn ended without a run being created') }
    if (Date.now() > deadline) throw new Error('no run was created by the prompt')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

export interface SocketTurnResult {
  runId: string
  conversationId: string
  /** The run that answered, read once the turn has ended. */
  run: any
  messages: any[]
  /** The last assistant message. */
  assistant: any
  frames: any[]
}

/** Prompt a conversation — or start one — and wait for the turn to end. Throws on a refusal. */
export const turnOverSocket = async (
  ax: Ax,
  target: ConversationTarget,
  content: string,
  opts: SocketTurnOptions = {}
): Promise<SocketTurnResult> => {
  const owner = opts.owner ?? 'organization/test_agents_org1'
  const started = await startTurnOverSocket(ax, target, content, opts)
  const { conversationId } = started
  const frames = await started.done
  const run = await runOf(ax, conversationId, started.runId, owner)
  const messages: any[] = (await ax.get(`/api/test-env/conversations/${owner}/${conversationId}/messages`)).data.results
  const assistant = [...messages].reverse().find(m => m.role === 'assistant')
  return { runId: started.runId, conversationId, run, messages, assistant, frames }
}

/**
 * Decide on a call the approval gate stopped, over the chat's `approval` frame.
 *
 * Answers what the route answered: `{ runId }` once the continuing run exists, `{ pending }` while calls
 * of the same step are still undecided, and a thrown error with the refusal's `status` (409 already
 * decided, 403 not yours). The run is NOT waited for — follow it with `runId`, as before.
 */
export const decideOverSocket = async (
  ax: Ax,
  conversationId: string,
  approvalId: string,
  decision: { approved: boolean },
  opts: SocketTurnOptions = {}
): Promise<{ runId: string } | { pending: number }> => {
  const owner = opts.owner ?? 'organization/test_agents_org1'
  const timeoutMs = opts.timeoutMs ?? 60_000
  const known = new Set((await runsOf(ax, owner, conversationId)).map(r => r.id))
  const { socket } = await attach(ax, conversationId, owner, timeoutMs, opts.host)
  if (opts.hostState) socket.send({ type: 'host-state', state: opts.hostState })
  socket.send({ type: 'approval', approvalId, approved: decision.approved })
  // The socket stays open until the continuation ends, so its frames are still delivered to whoever
  // reads the record; closed in the background so the caller is not held for the whole run.
  const closeWhenDone = () => {
    ;(async () => {
      try {
        for (;;) if ((await socket.next(timeoutMs)).type === 'turn-end') break
      } catch { /* closed below */ }
      socket.close()
    })().catch(() => {})
  }
  try {
    for (;;) {
      const frame = await socket.next(timeoutMs)
      if (frame.type === 'error') throw refusal(frame)
      // The page shows the decision at once: this frame is the decided message, and it is how a
      // decision that leaves other calls undecided is told apart from the one that continues the turn.
      // Recognised by the call it decided being in the decided state, not by being an assistant
      // message: a socket bound while an earlier continuation still runs also receives that run's
      // frames, including the asking message again once the call's result is settled on it — taken
      // for the answer, it hid the refusal that followed and left this waiting for a run that never
      // came.
      const decided = frame.type === 'message' && (frame.parts ?? []).some((p: any) =>
        p.type === 'dynamic-tool' && p.approval?.id === approvalId &&
        // A paused script's call is resumed whatever the decision (api/src/code-mode): responded either way.
        p.state === (decision.approved || p.toolMetadata?.nested ? 'approval-responded' : 'output-denied'))
      if (decided) {
        const undecided = (frame.parts ?? []).filter((p: any) => p.type === 'dynamic-tool' && p.state === 'approval-requested').length
        if (undecided) { socket.close(); return { pending: undecided } }
        break
      }
    }
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const created = (await runsOf(ax, owner, conversationId)).find(r => !known.has(r.id))
      if (created) { closeWhenDone(); return { runId: created.id } }
      if (Date.now() > deadline) throw new Error('no run was created by the decision')
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  } catch (err) {
    socket.close()
    throw err
  }
}

/** `decideOverSocket` for a decision that is expected to continue the turn: the run's id, or a failure. */
export const decideOverSocketToRun = async (
  ...args: Parameters<typeof decideOverSocket>
): Promise<{ runId: string }> => {
  const decided = await decideOverSocket(...args)
  if (!('runId' in decided)) throw new Error(`the decision left ${decided.pending} call(s) undecided: no run continues the turn`)
  return decided
}
