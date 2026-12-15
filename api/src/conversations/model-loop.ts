/**
 * The model loop: one turn's streamText, its tools and guards, recorded as parts. It produces a turn and
 * knows nothing of what the turn is OF — the target (./turn-target.ts) reads the context and writes the
 * record, and the driver (./executor.ts, driveTurn) runs it to a terminal state.
 */

import config from '#config'
import Debug from 'debug'
import { streamText, isStepCount, convertToModelMessages, NoSuchToolError, type Tool } from 'ai'
// 'ai' does not re-export JSONObject; @ai-sdk/provider is where the library declares it.
import type { JSONObject } from '@ai-sdk/provider'
import { STEP_LIMIT, repeatedCallGuard, loopGuardPrepareStep, repeatedCallNudge, STREAM_IDLE_TIMEOUT_MS, createIdleWatchdog } from './loop-guards.ts'
import { toolDefinitionOf, saveToolDefinitions, type ToolDefinition } from './tool-definitions.ts'
import { prefixHash } from './compaction-policy.ts'
import type { AutonomousAgent, ConversationRun } from '#types'
import { withCallPath, describeFileArguments, type CallPathContext } from '../files/call-path.ts'
import { buildSystemPrompt, turnOffersApprovals, modelTools, type ToolSet, usageIdentityFor, partsText, withAppendedText, type RunStopReason, type MessagePart } from './operations.ts'
import type { TurnTarget, TurnResult } from './turn-target.ts'
import { recordCall } from './turn-telemetry.ts'
import { setRunInputs, withholdStoredResult } from './service.ts'
import { getSettings } from '../settings/service.ts'
import { resolveRoleModel } from '../models/service.ts'
import { CACHED_PREFIX_PROVIDER_OPTIONS } from '../models/operations.ts'
import { securityKey } from '../cipher/service.ts'
import { WAIT_TOOL_NAME, type ChatActivity } from '@agents/shared/agent-activity'
import { toolDescription } from '@agents/shared/tool-description'
import type { ToolSource } from '@agents/shared/tool-source'
import { denyGoneApprovedTools, TOOL_NO_LONGER_AVAILABLE } from './approved-calls.ts'
import { browserToolSet, rawBrowserToolSet } from '../agent-session/browser-tools.ts'
import { usesPageTools } from '../agent-session/personal-agent.ts'
import { createScriptTool } from '../code-mode/tool.ts'
import { codeFacingTools, createCodeTrace, createScriptPauses, type TurnCalls } from '../code-mode/code-tools.ts'
import type { CodeModeApprovalInterrupt } from '@ai-sdk/code-mode'
import { resumeDecidedScripts } from './script-resume.ts'
import { CODE_MODE_TOOL_NAME, CODE_MODE_SERVER_ID, CODE_MODE_ANNOTATIONS, codeModeOfferedTo, directOnlyNames } from '../code-mode/operations.ts'
import { waitHandover, repairWaitInput, WAIT_ACCEPTED } from '../agent-session/host-events.ts'
import { enforceQuotas } from '../usage/enforce.ts'
import { chargeModelCall } from '../usage/charge.ts'
import { createPartsRecorder, resultSettlement, errorSettlement, type CallSettlement } from './parts-recorder.ts'
import { tokenCountsOf, quotaStopText } from '../usage/operations.ts'
import type { MemoryDocument } from '../memory/operations.ts'
import { mayBePageTool, REPORT_OUTCOME_TOOL_NAME } from './service-tool-names.ts'
import { createStepContext, pageToolsKey } from './step-context.ts'
import { deferrableNames, definitionsTokens, shouldDefer, catalogEntries, createLoadTools, loadedToolNames, loadedInSteps, isHeldBack, toolOrderFor, notLoadedMessage, LOAD_TOOLS_TOOL_NAME } from './tool-loading.ts'
import { liveRuns } from './live-runs.ts'
import type { ServerGuide } from '../mcp-servers/guides.ts'
import { isBuiltInServerId } from '../mcp-servers/operations.ts'
import log from '@data-fair/lib-node/log.js'
import { createTurnTripwire } from '../tripwire/service.ts'
import { describeSource, withheldErrorText, webhookCallId, tripExplanationInstruction, LATE_TRIP_NOTICE, NOT_RUN_AFTER_TRIP, type TripRecord } from '../tripwire/operations.ts'
import { webhookPayloadsOf } from '../tasks/operations.ts'
import { createTurnReviewer } from '../approval-review/service.ts'
import { createReviewGate, type GateTool } from '../approval-review/gate.ts'
import { previewRevisionOf } from '../approval-review/change.ts'
import { earlierCallsOf, exposureOf, reviewerDenialText, type ReviewContext } from '../approval-review/operations.ts'

const debug = Debug('df-agents:autonomous-agent-executor')

/** Shown when the provider returns no text at all, so the turn never renders blank. */
const EMPTY_COMPLETION_MESSAGE = 'I was not able to produce a response for this turn. Please try rephrasing the request.'

/** Where a code_mode call comes from: its result's envelope and its stored call name this server. */
const CODE_MODE_SOURCE = { server: CODE_MODE_SERVER_ID, annotations: CODE_MODE_ANNOTATIONS }

export interface ModelLoopContext {
  run: ConversationRun
  abortSignal: AbortSignal
  model: ReturnType<typeof resolveRoleModel>['model']
  entry: ReturnType<typeof resolveRoleModel>['entry']
  /** The turn's fixed tools: the catalog's, then the service's. The page's are added live (see assembleTools). */
  tools: ToolSet
  /** Which of `tools` come from an MCP server, catalog or external; the others are the service's. Recorded with the run. */
  toolOrigins?: Record<string, 'platform' | 'catalog' | 'external'>
  settings: Awaited<ReturnType<typeof getSettings>>
  budget: number
  /** The agent's memory as of run start, when it has one; rendered into the system prompt. */
  memory?: MemoryDocument[]
  autonomousAgent: AutonomousAgent
  /** The host of the site the turn acts on anonymously, when it is not one of the agent's own. */
  anonymousOn?: string
  unconfirmedOn?: string
  /** Where the turn reads its context from and writes its record to (see ./turn-target.ts). */
  target: TurnTarget
  /** The turn's call path: its files, and how it opens links (api/src/files/call-path.ts). */
  callPath: CallPathContext
  /**
   * What the turn's tool servers say about their tools: rendered into the system prompt (api/src/mcp-servers/guides.ts).
   * Read live: the page's skills can change mid-turn, and the prompt follows them (prepareStep below).
   */
  guides?: () => ServerGuide[]
  /**
   * A second pass of the same turn (executor.ts performTurn): the first pass's parts, replayed to the model and
   * kept at the head of the record, then `note` as the next user message, recorded as a `data-outcome-reminder`
   * part. `credits` and `steps` are the first pass's: the run's ceiling counts both passes, each pass's
   * telemetry its own.
   */
  continuation?: { parts: MessagePart[], note: string, credits: number, steps: number }
  /**
   * What the approval reviewer judges each reviewed call against (executor.ts): set for a configured agent, whose
   * every write and destructive catalog call, and capability grant, is reviewed before it runs. The personal
   * assistant has none.
   */
  reviewContext?: ReviewContext
}

export const runModelLoop = async (ctx: ModelLoopContext): Promise<TurnResult> => {
  const { run, abortSignal, model, entry, tools, toolOrigins, settings, budget, autonomousAgent, target, memory, anonymousOn, unconfirmedOn, callPath, guides } = ctx
  // The page in front of the person as the turn started: its tools (below) and host events (folded into
  // the history by the target). Its tools only for an agent that works through its page (usesPageTools).
  const pageSession = usesPageTools(autonomousAgent.id) ? target.session : undefined
  /**
   * ON-DEMAND TOOL LOADING (./tool-loading.ts): when the turn's MCP tools weigh more than a share of the model's
   * context window, they are listed in the prompt's catalog and offered only once loaded by name (load_tools), the
   * others held back by each step's activeTools. Decided once, before the stream: the catalog is part of the prompt.
   * A page tool shadowing an MCP tool is the page's, never deferred.
   */
  const shadowed = new Set((pageSession?.tools() ?? []).map(descriptor => descriptor.name).filter(name => mayBePageTool(name)))
  const deferrableAll = deferrableNames(tools, toolOrigins, shadowed)
  const deferring = deferrableAll.length > 0 && shouldDefer(await definitionsTokens(tools, deferrableAll), entry.contextWindow, config.toolDeferralPercent)
  const deferrable: ReadonlySet<string> = new Set(deferring ? deferrableAll : [])
  const toolCatalog = deferring ? catalogEntries(tools, deferrableAll) : undefined
  // Whether anything of the turn can ask the person: the prompt and code_mode speak of approvals only then. Page tools
  // never ask, so the fixed tools say it for the whole turn.
  const approvals = turnOffersApprovals(tools)
  // Computed ONCE: the prompt the model gets and the prompt recorded on the run must be the same string.
  const promptFor = () => buildSystemPrompt(autonomousAgent, memory, target.surface, { anonymousOn, unconfirmedOn, guides: guides?.(), timeZone: target.timeZone, approvals, ...(toolCatalog ? { toolCatalog } : {}) })
  const systemPrompt = promptFor()
  // The page's skills as the prompt was built. When they change mid-turn (a tool call mounted a form), the
  // following steps get a prompt rebuilt with them; the run records the turn's first prompt.
  const pageSkillsKey = () => (pageSession?.skills() ?? []).map(skill => skill.uri).sort().join('\n')
  let promptSkills = pageSkillsKey()
  let stepInstructions: string | undefined
  const identity = usageIdentityFor(autonomousAgent, run)

  const loaded = await target.history({ identity, budget, settings, abortSignal, agentId: autonomousAgent.id })
  const { credits: compactionCredits, hostContext, context: historyContext } = loaded
  const continuation = ctx.continuation
  // A second pass sees the first as the model produced it, then the note: the same conversion a stored turn's
  // replay uses (data parts, such as the reminder itself, are left out of it by the SDK).
  const history = continuation
    ? [
        ...loaded.messages,
        ...await convertToModelMessages([{ role: 'assistant', parts: continuation.parts }], { ignoreIncompleteToolCalls: true }),
        { role: 'user' as const, content: continuation.note }
      ]
    : loaded.messages

  // The tools loaded so far: those the conversation loaded or called before, then this turn's loads (prepareStep).
  // Read from the history, so the next turn, a revived conversation or an approval run offers the same set.
  const historyLoaded = loadedToolNames(history)
  let loadedTools: ReadonlySet<string> = historyLoaded
  // Read live: pageNames is the page's current tools (assembleTools), which shadow a deferred MCP tool of the same name.
  const isActive = (name: string) => !isHeldBack(name, deferrable, loadedTools, pageNames)

  // Every tool offered on any step of the turn, with where it came from, for its telemetry (see the run
  // schema's `toolNames` and `toolSources`).
  const offeredTools = new Map<string, ToolSource>()
  // And each one as the model was given it (description, input schema), for the run's toolDefinitionsRef: the
  // tool as first offered, since the page's tools may be replaced between steps.
  const offeredDefinitions = new Map<string, Tool>()

  // WHAT THE MODEL READ THAT THE STORED MESSAGES DO NOT SAY, for the run's `context` (see its schema). Steps are
  // numbered from 1; a reminder pass numbers on from its first pass's steps.
  const stepOffset = continuation?.steps ?? 0
  const removed: NonNullable<NonNullable<ConversationRun['context']>['removed']> =
    [
      ...(historyContext?.cleared ?? []).map(toolCallId => ({ toolCallId, step: stepOffset + 1, reason: 'cleared' as const })),
      ...(loaded.prefixCleared ?? []).map(toolCallId => ({ toolCallId, step: stepOffset + 1, reason: 'prefix-changed' as const }))
    ]
  const stepRecords: NonNullable<NonNullable<ConversationRun['context']>['steps']> = []
  let lastInstructions = systemPrompt
  const noteStep = (step: number, instructions: string, injected: string | null) => {
    const changed = instructions !== lastInstructions
    lastInstructions = instructions
    if (changed || injected) stepRecords.push({ step, ...(changed ? { instructions } : {}), ...(injected ? { injected } : {}) })
  }

  // Credits spent so far this turn, accumulated per step so the budget can stop the loop
  // between steps rather than only reporting the overrun afterwards.
  //
  // SEEDED with what compaction just cost, so the per-run budget bounds everything the run spent
  // rather than only the assistant's steps. A compaction is charged to the account either way; this is
  // what makes it count against the ceiling too.
  let credits = compactionCredits
  // Why the loop stopped spending, when it did. The per-run budget and the ACCOUNT cap both stop the
  // turn, and a reader needs to know which: one is this turn being greedy, the other is the
  // organization being out of credit, and only the second is actionable by an admin.
  let stopDetail: string | undefined
  let budgetExceeded = false
  // Accumulated per token class so the turn's telemetry can show WHERE the cost went, which is the
  // only way to see that cache reads were priced at the cached rate.
  const creditBreakdown = { input: 0, cachedInput: 0, output: 0 }
  /**
   * After a step was billed: the quotas (when `readQuotas`), then the per-run budget. The quotas first, so
   * that when one step crosses both, the reader is told the one an admin can act on.
   *
   * ALL the quotas the turn's gate checked, not only the account cap: other runs spend the same shared
   * budgets meanwhile, and a person (or an anonymous visitor with many sockets) could otherwise start many
   * turns on a nearly spent quota, each running on to its own per-run budget.
   */
  const checkCeilings = async (readQuotas: boolean) => {
    const quota = readQuotas ? await enforceQuotas(run.owner, settings.quotas ?? {} as any, identity) : undefined
    if (quota) {
      budgetExceeded = true
      // Through the gate's own formatter: a shared budget's numbers only to an admin.
      stopDetail = quotaStopText(quota, identity.role === 'admin')
    } else if (credits + tripwireCredits + reviewCredits + (continuation?.credits ?? 0) >= config.turnCredits) {
      budgetExceeded = true
    }
  }
  const startedAt = Date.now()

  // THE TOOL-OUTPUT TRIPWIRE (api/src/tripwire): the results of tools that bring outside text are classified
  // before the model reads them; one that looks addressed to the agent is withheld and the turn stops after its
  // step. Its classifier calls count toward the run's budget, beside the assistant's, not inside its telemetry
  // entry (they have their own).
  let tripwireCredits = 0
  // Set once the turn's parts exist (below); a late verdict is applied to the stored part otherwise.
  const lateVerdicts: { withhold?: (toolCallId: string, record: TripRecord) => void } = {}
  let streamEnded = false
  const tripwire = createTurnTripwire({
    run,
    agent: { id: autonomousAgent.id, ...(autonomousAgent.title ? { title: autonomousAgent.title } : {}) },
    owner: run.owner,
    identity,
    settings,
    abortSignal,
    onCredits: spent => { tripwireCredits += spent },
    onLate: (toolCallId, record) => { lateVerdicts.withhold?.(toolCallId, record) }
  })
  // Handed to the driver, which closes it once the record is stored, whether the turn returns or throws
  // (executor.ts driveTurn). A task's reminder pass keeps the first pass's: offered report_outcome alone, which
  // is not scanned, its own screens nothing.
  const liveRun = liveRuns.get(run.id)
  if (tripwire && liveRun && !liveRun.tripwire) liveRun.tripwire = tripwire
  // THE APPROVAL REVIEWER (api/src/approval-review): a configured agent's reviewed calls are judged before they run.
  // Its calls count toward the run's budget as the tripwire's do. The gate deciding each call is built below, once
  // the live tool map exists.
  let reviewCredits = 0
  const reviewer = ctx.reviewContext && createTurnReviewer({
    run,
    agent: { id: autonomousAgent.id, ...(autonomousAgent.title ? { title: autonomousAgent.title } : {}) },
    owner: run.owner,
    identity,
    settings,
    abortSignal,
    onCredits: spent => { reviewCredits += spent },
    intent: ctx.reviewContext.intent
  })
  // The results the tripwire cut at its scan cap, by call: recorded as truncated with their original length, as
  // the recorder's own bound records a cut, so a reviewer still sees a result was cut and its real size.
  const scanCuts = new Map<string, { totalChars: number, scannedChars: number }>()
  const screen = tripwire && (async (call: Parameters<typeof tripwire.screen>[0]) => {
    const screened = await tripwire.screen(call)
    if (!screened.withheld && screened.truncated) scanCuts.set(call.toolCallId, { totalChars: screened.truncated.totalChars, scannedChars: screened.text.length })
    return screened
  })
  const withScanCut = (settled: CallSettlement, toolCallId: string): CallSettlement => {
    const cut = scanCuts.get(toolCallId)
    if (!cut || settled.state !== 'output-available') return settled
    // Measured as the recorder measures: the result as the model received it, envelope included — the stored
    // text is the envelope around the scanned text, so the original is the stored length with the scanned
    // text's replaced by the original's.
    const stored = typeof settled.output === 'string' ? settled.output : String(settled.output.text ?? '')
    const totalChars = stored.length - cut.scannedChars + cut.totalChars
    return { ...settled, truncated: { totalChars: Math.max(totalChars, settled.truncated?.totalChars ?? 0) } }
  }

  // A WEBHOOK'S PAYLOADS are outside text too, read by the model as the run's prompt: screened before its first
  // call. A trip stops the run there, with no model call at all; a task run cut short ends in error (task-target).
  // Once per turn: a task's reminder pass (continuation) has the same prompt, already screened by the first.
  // A withheld payload is replaced by the placeholder in the stored prompt, which read_conversation serves back
  // (a late verdict does the same, through closed()); before the run closes, so it never ends carrying it.
  if (tripwire && run.kind === 'task' && !continuation) {
    const payloads = webhookPayloadsOf(run.prompt ?? '')
    const screened = await Promise.all(payloads.map((text, i) => tripwire.screen({ toolCallId: webhookCallId(i), toolName: 'webhook', server: 'webhook', input: undefined, text })))
    const withheld = screened.find(result => result.withheld)
    if (withheld?.withheld) {
      for (const [i, result] of screened.entries()) {
        if (!result.withheld) continue
        await withholdStoredResult({ runId: run.id }, webhookCallId(i), result.record)
          .catch(err => log.error('a withheld webhook payload could not be replaced in the run\'s prompt', { code: 'tool-output-tripwire-webhook', runId: run.id, err }))
      }
      return { parts: [], steps: 0, credits: credits + tripwireCredits, stopReason: 'injection-suspected', stopDetail: describeSource(withheld.record.source) }
    }
  }

  // A resumed script's calls before its pause, by code_mode call id (./script-resume.ts): its trace frames carry them
  // first, and its final trace is stored on the earlier message that holds the call, not on this turn's.
  const earlierTraces = new Map<string, MessagePart[]>()
  let earlierTraceWrites: Promise<void> = Promise.resolve()
  /** A script's final trace, onto the lead's message: its results are already bounded as it records them. */
  const storeTrace = (trace: { parentToolCallId: string, name: string, parts: MessagePart[] }) => {
    const stored = { type: 'data-trace', data: { parentToolCallId: trace.parentToolCallId, name: trace.name, parts: trace.parts } } as MessagePart
    const at = parts.findIndex(part => part.type === 'data-trace' && (part as any).data?.parentToolCallId === trace.parentToolCallId)
    if (at === -1) parts.push(stored)
    else parts[at] = stored
  }
  // A script's nested calls, as a trace under its code_mode call (api/src/code-mode/code-tools.ts): streamed while
  // the script runs, stored on the message when it ends, left out of replay.
  const codeTrace = createCodeTrace(frame => {
    const earlier = earlierTraces.get(frame.parentToolCallId)
    const trace = earlier ? { ...frame, parts: [...earlier, ...frame.parts] } : frame
    if (!trace.pending) {
      if (!earlier || !target.scriptPauses) storeTrace(trace)
      else {
        const store = target.scriptPauses
        earlierTraceWrites = earlierTraceWrites
          .then(() => store.storeTrace(trace.parentToolCallId, trace.parts))
          .catch(err => log.error('a resumed script\'s trace could not be stored', { code: 'code-mode-resume-trace', runId: run.id, err }))
      }
    }
    target.frames.trace(trace)
  })

  // SCRIPTS PAUSED FOR A PERSON (api/src/code-mode): in a chat, a script's call needing a person pauses it, its
  // continuation kept by the target until the decision; the approval run then resumes it (resumeDecidedScripts).
  const scriptPauses = target.surface === 'chat' && target.scriptPauses
    ? createScriptPauses((toolCallId, interrupt, decisions, spent) => target.scriptPauses!.store(toolCallId, interrupt, decisions, spent))
    : undefined

  /**
   * THE TOOL SET IS LIVE FOR THE WHOLE TURN, not frozen when it starts.
   *
   * A page's tools change while a turn runs — the agent opens a panel, the panel mounts a component,
   * the component registers a tool — and the page reports it with `tools-changed`. The tool set is
   * re-read before every step, so the agent can call the tool it had just caused to exist in the SAME
   * turn. Built once, it could not: a real model would meet "tool set_display is not available" right
   * after opening a panel.
   *
   * It works because the AI SDK re-reads the `tools` object it was given on every step — AI SDK 7 builds
   * each step's advertised and executable tools from it AFTER `prepareStep` — so a map refreshed IN PLACE
   * between steps is the live set, with no second loop and no fork of the SDK. Replacing the object would
   * do nothing; mutating it is the mechanism (pinned by tests/features/autonomous-agents/live-tool-set.unit.spec.ts).
   *
   * Only the PAGE's part moves. The catalog's MCP tools and the loop-provided wait tool are fixed for
   * the turn, so they are set aside once and the page's current tools are laid over them, again
   * only when the page's tool NAMES changed.
   */
  const pageToolNames = () => (pageSession?.tools() ?? []).map(descriptor => descriptor.name).sort().join('\n')
  const fixedTools = modelTools(tools, sourced => withCallPath(sourced, callPath), screen)
  const liveTools: Record<string, Tool> = {}
  // The tool calls this turn's scripts have made, across the steps that rebuild the map (CODE_MODE_TURN_CALLS).
  const scriptCalls: TurnCalls = { count: 0 }
  // The page's tools in the current set: a page tool shadows a catalog tool of the same name.
  let pageNames = new Set<string>()
  const sourceOf = (name: string): ToolSource => {
    if (pageNames.has(name)) return { kind: 'page' }
    const server = tools[name]?.server
    return { kind: toolOrigins?.[name] ?? 'service', ...(server ? { server } : {}) }
  }
  // A LATE VERDICT stops the turn too (stopWhen, prepareStep below), but the model may already have asked for
  // calls in the step under way: none of them runs. report_outcome stays, for a task run's explanation step.
  let lateTripped: TripRecord | undefined
  /**
   * A SAVE STORES WHAT WAS REVIEWED: the revision of the preview a call's approval was decided on (this turn's, else
   * the change on the card a person approved), for a call of the platform's own server. Its execution sends it back
   * (PreviewRevisionOption, api/src/mcp-servers/client.ts) and the server refuses a storing call whose form session
   * moved since — the SDK settles every approval of a step before running any, so a draft edit of the same step
   * could otherwise land between a save's preview and the save. Sent whenever present: the server checks only storing calls.
   */
  const storedRevisions = loaded.previewRevisions ?? {}
  const revisionFor = (name: string, toolCallId: string): string | undefined => {
    const sourced = pageNames.has(name) ? undefined : tools[name]
    if (!sourced?.server || !isBuiltInServerId(sourced.server)) return undefined
    return previewRevisionOf(gate ? gate.changeOf(toolCallId) : undefined) ?? storedRevisions[toolCallId]
  }
  const afterTripGate = (name: string, tool: Tool): Tool => !tool.execute || name === REPORT_OUTCOME_TOOL_NAME
    ? tool
    : {
        ...tool,
        execute: async (args: any, opts: any) => {
          if (lateTripped) throw new Error(NOT_RUN_AFTER_TRIP)
          const previewRevision = opts?.toolCallId ? revisionFor(name, opts.toolCallId) : undefined
          return await tool.execute!(args, previewRevision ? { ...opts, previewRevision } : opts)
        }
      }
  const assembleTools = async () => {
    // The service's own tools are never page tools, even when a page registers one by that name
    // (./service-tool-names.ts): the page's would answer under the service's name.
    // Not screened by the tripwire: the page is one of ours (isScreened, api/src/tripwire/operations.ts).
    const pageTools = pageSession ? Object.fromEntries(Object.entries(browserToolSet(pageSession)).filter(([name]) => mayBePageTool(name))) : {}
    pageNames = new Set(Object.keys(pageTools))
    const mainTools: Record<string, Tool> = { ...fixedTools, ...pageTools }
    if (deferring) mainTools[LOAD_TOOLS_TOOL_NAME] = createLoadTools(deferrable)
    // CODE MODE (spec §6): rebuilt with the set, so a script reaches exactly what the model can reach this step —
    // page tools that appeared mid-turn included.
    // A page tool shadows a catalog tool of the same name for the model ({ ...fixedTools, ...page } above), so
    // it does for a script too. Not offered to an anonymous visitor nor an outsider (codeModeOfferedTo).
    if (codeModeOfferedTo(run.triggeredByRole)) {
      const page = pageSession ? Object.fromEntries(Object.entries(rawBrowserToolSet(pageSession, undefined, { drainEvents: false })).filter(([name]) => mayBePageTool(name))) : {}
      const scriptTool = createScriptTool(codeFacingTools({
        // Only the tools the model can call this step: a deferred tool reaches a script once loaded.
        names: Object.keys(mainTools).filter(isActive),
        fixed: Object.fromEntries(Object.entries(tools).filter(([name]) => !(name in page) && isActive(name))),
        page,
        callPath,
        trace: codeTrace,
        turnCalls: scriptCalls,
        // The gate is built below, once the map exists; a script runs only after both.
        ...(reviewer ? { review: { reviewNested: (...args) => gate!.reviewNested(...args), noteNested: name => gate!.noteNested(name), changeOf: id => gate!.changeOf(id) } } : {}),
        ...(scriptPauses ? { pauses: scriptPauses } : {}),
        previewRevisionOf: revisionFor
      }), {
        reviewed: !!reviewer,
        ...(scriptPauses ? { pauses: scriptPauses } : {}),
        // What its description speaks of, as this step offers it: no planning, access request or file for an assistant.
        offer: { approvals, directOnly: directOnlyNames(Object.keys(mainTools)) }
      })
      const runScript = scriptTool.execute!
      mainTools[CODE_MODE_TOOL_NAME] = modelTools({
        [CODE_MODE_TOOL_NAME]: {
          tool: { ...scriptTool, execute: async (input: any, options: any) => { try { return await runScript(input, options) } finally { codeTrace.finish(options.toolCallId) } } },
          ...CODE_MODE_SOURCE
        }
      }, undefined, screen)[CODE_MODE_TOOL_NAME]
    }
    for (const name of Object.keys(liveTools)) if (!(name in mainTools)) delete liveTools[name]
    Object.assign(liveTools, Object.fromEntries(Object.entries(mainTools).map(([name, tool]) => [name, afterTripGate(name, tool)])))
  }
  await assembleTools()
  // What the map was assembled from: the page's tool names, and the deferred tools loaded so far (code_mode follows both).
  const assemblyKey = () => `${pageToolNames()}\n--\n${[...loadedTools].filter(name => deferrable.has(name)).sort().join('\n')}`
  let assembledFrom = assemblyKey()

  /**
   * THE REVIEW GATE: the one `toolApproval` function of a configured agent's turn (api/src/approval-review/gate.ts).
   * It reads the live map: a reviewed tool by its route, any other by its own `needsApproval` (a function form
   * replaces the tools' own, the SDK consulting only one), and it denies an approved call whose tool is gone. A
   * page tool shadowing a catalog tool is the page's, not reviewed. The exposure is the step's messages, the
   * webhook payloads of a task run included.
   */
  const webhookPayloads = run.kind === 'task' && webhookPayloadsOf(run.prompt ?? '').length > 0
  const gateToolOf = (name: string, tool: Tool): GateTool => {
    const sourced = pageNames.has(name) ? undefined : tools[name]
    // The tool's display name: MCP's top-level `title`, folded into annotations.title by the client (mcp-servers/client.ts).
    const title = sourced?.annotations?.title
    return {
      ...(tool.needsApproval !== undefined ? { needsApproval: tool.needsApproval } : {}),
      ...(sourced?.server ? { server: sourced.server } : {}),
      ...(typeof title === 'string' && title ? { title } : {}),
      ...(sourced?.checkedArgs ? { checked: sourced.checkedArgs } : {}),
      ...(sourced?.annotations ? { annotations: sourced.annotations } : {}),
      ...(sourced?.review ? { review: sourced.review } : {}),
      // What the call would change, from its server's preview tool, cut short when the turn is aborted.
      ...(sourced?.preview ? { preview: (input: unknown) => sourced.preview!(input, abortSignal) } : {}),
      ...(sourced?.server && isBuiltInServerId(sourced.server) ? { ownServer: true } : {})
    }
  }
  const gate = reviewer && createReviewGate({
    tools: () => Object.fromEntries(Object.entries(liveTools).map(([name, tool]) => [name, gateToolOf(name, tool)])),
    history,
    surface: target.surface,
    review: reviewer,
    // A reminder pass (continuation) follows its first pass's calls, stored in its parts, not yet in a message.
    earlier: {
      calls: [...(ctx.reviewContext?.earlierCalls ?? []), ...earlierCallsOf(continuation?.parts ?? [], ctx.reviewContext?.intent.messages.length ?? 0)],
      afterMessage: ctx.reviewContext?.intent.messages.length ?? 0
    },
    // a script counts by the tools it called: an earlier turn's from its stored trace, this turn's as noted by the gate
    exposure: (messages, turnScripts) => exposureOf(messages, tools, { webhookPayloads, scriptCalls: id => ctx.reviewContext?.scriptCalls?.[id] ?? (turnScripts.has(id) ? [] : undefined) }),
    // Between steps the loop stops on budgetExceeded; within a script's step, what was spent so far, its reviews
    // included, is the per-run budget's own sum (checkCeilings).
    budgetSpent: () => budgetExceeded || credits + tripwireCredits + reviewCredits + (continuation?.credits ?? 0) >= config.turnCredits
  })

  /**
   * THE CARD OF A PAUSED SCRIPT: on its code_mode call, the call it stopped at — what the person decides on. Its
   * tool's title, description, server and file arguments, as a direct call's card has them, and the reviewer's record
   * when it judged the call first.
   */
  const scriptCardMetadata = async (interrupt: CodeModeApprovalInterrupt): Promise<Record<string, unknown>> => {
    const nestedName = interrupt.toolName
    const sourced = pageNames.has(nestedName) ? undefined : tools[nestedName]
    const title = sourced?.annotations?.title
    const description = toolDescription(liveTools[nestedName])
    const files = await describeFileArguments(sourced?.fileArgs, interrupt.input, callPath.files)
    const review = gate?.recordOf(interrupt.toolCallId)
    const change = gate?.changeOf(interrupt.toolCallId)
    return {
      // Its call id: the resumed call finds the revision of the change this card showed (storedPreviewRevisions).
      nested: { toolName: nestedName, toolCallId: interrupt.toolCallId, input: interrupt.input, ...(typeof title === 'string' ? { title } : {}), ...(sourced?.server ? { serverId: sourced.server } : {}) },
      ...(description ? { description } : {}),
      ...(files ? { files } : {}),
      ...(review ? { review } : {}),
      ...(change ? { change } : {})
    }
  }

  // AN APPROVAL RUN RESUMES THE SCRIPTS DECIDED ON FIRST (./script-resume.ts), before the SDK sees the history: their
  // calls settled there, the history patched to read them. One paused again ends the turn on its card, no model call.
  if (scriptPauses && target.scriptPauses && run.trigger === 'approval') {
    // The turn is at work from here, before any model step announces it: a chat left showing Send while the script
    // runs invites a message, and a message stops the run, cutting the script off with its writes' outcome unknown.
    target.frames.activity({ kind: 'tool', toolName: CODE_MODE_TOOL_NAME })
    const { repausedOn } = await resumeDecidedScripts({
      store: target.scriptPauses,
      pauses: scriptPauses,
      turnCalls: scriptCalls,
      ...(gate ? { noteNested: (toolName: string) => gate.noteNested(toolName), noteScript: (toolCallId: string, js: string) => gate.noteScript(toolCallId, js) } : {}),
      codeTool: () => liveTools[CODE_MODE_TOOL_NAME],
      history,
      abortSignal,
      earlierTraces,
      settlement: (toolCallId, settled) => {
        const scanned = withScanCut(settled, toolCallId)
        const tripped = tripwire?.recordOf(toolCallId)
        return scanned.state === 'output-error' && tripped ? { ...scanned, tripwire: tripped } : scanned
      },
      settle: (toolCallId, settled) => target.settleEarlierCall(toolCallId, settled),
      cardMetadata: scriptCardMetadata,
      traceWrites: () => earlierTraceWrites
    })
    if (repausedOn) {
      return {
        parts: [],
        steps: 0,
        credits: credits + tripwireCredits + reviewCredits,
        stopReason: 'awaiting-approval',
        awaitingApproval: true,
        approvalToolName: repausedOn
      }
    }
  }

  // A provider that accepted the request and then went quiet would otherwise hold the conversation's
  // lock until the run ceiling. Paused while a tool runs: that silence is the tool's, not the model's.
  const idleAbort = new AbortController()
  const idleWatchdog = createIdleWatchdog(STREAM_IDLE_TIMEOUT_MS, () => {
    idleAbort.abort(new Error(`the model stream went silent for ${STREAM_IDLE_TIMEOUT_MS / 1000}s`))
  })
  // Each tool's definition as sent, rendered once per tool object, for the request's prefix hash (prepareStep).
  const definitions = new Map<string, { tool: Tool, definition: Promise<ToolDefinition> }>()
  const definitionOf = (name: string, tool: Tool): Promise<ToolDefinition> => {
    const known = definitions.get(name)
    if (known?.tool === tool) return known.definition
    const definition = toolDefinitionOf(name, tool)
    definitions.set(name, { tool, definition })
    return definition
  }
  let stepsPrepared = false
  // Context between steps (./step-context.ts): composed AFTER the loop guards' rebuild, which owns `messages`.
  const stepContext = createStepContext(budget, {
    imageInput: entry.imageInput,
    ...(loaded.toolContext ? { initial: loaded.toolContext } : {}),
    onRemoved: (toolCallId, reason, step) => {
      // A result the turn's history already recorded as removed is not recorded again as merely carried ('cleared').
      if (!removed.some(known => known.toolCallId === toolCallId && (known.reason === reason || (reason === 'cleared' && known.reason !== 'image-earlier' && known.reason !== 'image-unsupported')))) removed.push({ toolCallId, step, reason })
    }
  })
  // The step a trip leaves the model to explain it (stopWhen, prepareStep), and whether it did: when it did, its
  // own words are the turn's explanation and the fixed notice is not appended.
  let tripExplaining = false
  let tripExplained = false
  const result = streamText({
    model,
    instructions: systemPrompt,
    messages: history,
    // Always the live map, even empty: `undefined` would freeze "no tools" for the whole turn, while an
    // empty object is "no tools for this step" and fills in when the page registers one.
    tools: liveTools,
    // Each step resends the turn so far, and the next turn the conversation: worth caching.
    providerOptions: CACHED_PREFIX_PROVIDER_OPTIONS,
    // Signs each approval request when it is issued and verifies it on replay, so a stored
    // `approved: true` that did not come through the decision route fails instead of executing.
    experimental_toolApprovalSecret: securityKey,
    // A configured agent's review gate, which also denies an approved call whose tool is gone. The personal
    // assistant's MCP tools are read-only: only the loop's own service tools can still ask, by their own
    // `needsApproval`, and only that denial is added: the SDK would otherwise skip such a call silently.
    toolApproval: gate ? gate.toolApproval : denyGoneApprovedTools(history, liveTools),
    stopWhen: [
      isStepCount(STEP_LIMIT),
      repeatedCallGuard(),
      // A HANDOVER ENDS THE TURN: the wait was accepted, so the next step is the person's. Read from the
      // step's own results rather than from state the stream loop below sets, which may not have
      // consumed that part yet when the SDK asks.
      ({ steps }) => steps[steps.length - 1]?.toolResults.some(result => result.toolName === WAIT_TOOL_NAME && result.output === WAIT_ACCEPTED) ?? false,
      // Appended to the guards, never replacing them: a turn can be stopped by any of the
      // three and each has its own stop reason.
      () => budgetExceeded,
      // A withheld result ends the turn after ONE more step, with no tool (report_outcome alone in a task run),
      // in which the model explains it to the person (tripExplanationInstruction): it has seen the placeholder,
      // never the flagged text, and it is given no step to act on anything.
      () => (tripwire?.tripped ?? lateTripped) !== undefined && tripExplaining,
      // THE REVIEWER'S CIRCUIT BREAKER: too many denials, in a row or in the turn, and the turn stops rather than
      // look for another way to the same outcome.
      () => gate?.tripped ?? false,
      // A SCRIPT PAUSED FOR A PERSON: the turn ends on its card, as on a direct call's.
      () => (scriptPauses?.paused.size ?? 0) > 0
    ],
    prepareStep: async options => {
      const step = stepOffset + options.stepNumber + 1
      if ((tripwire?.tripped ?? lateTripped) && !tripExplaining) {
        tripExplaining = true
        // A late verdict's result was read: the instruction says so, rather than that it was never seen.
        const late = !tripwire?.tripped
        const guarded = loopGuardPrepareStep(options)
        const reports = run.kind === 'task' && REPORT_OUTCOME_TOOL_NAME in liveTools
        const instructions = `${stepInstructions ?? systemPrompt}\n\n${tripExplanationInstruction(run.kind === 'task' ? 'task' : 'chat', late)}`
        noteStep(step, instructions, repeatedCallNudge(options.steps))
        return {
          ...guarded,
          messages: stepContext(guarded.messages, step),
          instructions,
          activeTools: reports ? [REPORT_OUTCOME_TOOL_NAME] : [],
          toolChoice: reports ? 'auto' : 'none'
        }
      }
      if (deferring) loadedTools = new Set([...historyLoaded, ...loadedInSteps(options.steps)])
      const current = assemblyKey()
      if (current !== assembledFrom) {
        assembledFrom = current
        await assembleTools()
        debug('tool set refreshed mid-turn: %d tool(s)', Object.keys(liveTools).length)
      }
      // The active tools, in the order they are sent: a load appends to the list (toolOrderFor), it does not insert, and
      // the page's tools come last. Sent on every turn: without a toolOrder the SDK sorts the tools alphabetically, and
      // a page tool then lands among the others, rewriting the list from there.
      const order = toolOrderFor(Object.keys(liveTools), deferrable, loadedTools, pageNames)
      const active = deferring ? order : undefined
      for (const [name, offered] of Object.entries(liveTools)) {
        if (!isActive(name)) continue
        if (!offeredTools.has(name)) offeredTools.set(name, sourceOf(name))
        if (!offeredDefinitions.has(name)) offeredDefinitions.set(name, offered as Tool)
      }
      const skills = pageSkillsKey()
      if (skills !== promptSkills) {
        promptSkills = skills
        stepInstructions = promptFor()
        debug('page skills changed mid-turn: prompt rebuilt')
      }
      // What this request sends before the messages: when it differs from the previous request's (this turn's, or the
      // last one of the previous turn), the old tool results are cleared (step-context.ts).
      const prefix = prefixHash(await Promise.all(order.map(name => definitionOf(name, liveTools[name] as Tool))), stepInstructions ?? systemPrompt)
      stepsPrepared = true
      const guarded = loopGuardPrepareStep(options)
      noteStep(step, stepInstructions ?? systemPrompt, repeatedCallNudge(options.steps))
      return { ...guarded, messages: stepContext(guarded.messages, step, prefix), ...(stepInstructions ? { instructions: stepInstructions } : {}), ...(active ? { activeTools: active } : {}), toolOrder: order }
    },
    // A call to a listed tool not loaded yet: it is not in the step's tools, so the SDK fails it as unknown; the
    // model reads how to load it instead of the list of every tool it has.
    repairToolCall: async ({ toolCall, error }) => {
      if (NoSuchToolError.isInstance(error) && isHeldBack(toolCall.toolName, deferrable, loadedTools, pageNames)) throw new Error(notLoadedMessage(toolCall.toolName))
      return null
    },
    // No SDK `timeout`: the run's deadline (driveTurn) bounds the whole turn, stream included, and its
    // abort reaches the stream through abortSignal. The IDLE bound is ours (idleWatchdog below), not the
    // SDK's `chunkMs`, which counted a running tool as silence.
    onStepEnd: async (step) => {
      if (tripExplaining && (step.text.trim() || step.toolCalls.some(call => call.toolName === REPORT_OUTCOME_TOOL_NAME))) tripExplained = true
      // Billed per step, not once per turn: a turn stopped by the budget or the clock must still bill
      // what it actually consumed. Its telemetry entry is the turn's, recorded once after the loop.
      const stepCredits = await chargeModelCall({
        owner: run.owner,
        identity,
        modelRole: 'assistant',
        entry,
        usage: step.usage,
        run: { run, steps: 1 }
      })
      credits += stepCredits.total
      creditBreakdown.input += stepCredits.input
      creditBreakdown.cachedInput += stepCredits.cachedInput
      creditBreakdown.output += stepCredits.output
      // The ACCOUNT cap, re-read after recording this step. enforceQuotas ran once before the loop, so
      // a turn that was under the cap when it started could spend its whole per-run budget past an
      // exhausted one — and since nothing caps concurrent runs, N conversations posted together each
      // overshot by that much. Checking between steps bounds the overshoot to about one step per run.
      //
      // Deliberately only the account cap, not all of enforceQuotas: the role and pool checks are about
      // the caller and cannot change mid-run, while this is the shared resource other runs are draining.
      //
      // Checked BEFORE the per-run budget so that when both ceilings are crossed by the same step, the
      // reader is told the one an admin can act on. Either way the turn stops.
      //
      // Only when another step is coming: after a step that answered rather than called a tool, the
      // turn ends anyway, and reading the cap to stop it is a query for nothing — which, for a plain
      // question, was every turn's second read of the same document the gate had just read.
      await checkCeilings(step.finishReason === 'tool-calls')
    },
    abortSignal: AbortSignal.any([abortSignal, idleAbort.signal])
  })

  // The turn's parts, in the order the model produced them. This IS the record: everything the model
  // saw has to end up here, or a revived conversation is a different conversation.
  const recorder = createPartsRecorder()
  const { parts, appendText } = recorder
  // A second pass's record continues the first's: what the model said, then what it was told.
  if (continuation) parts.push(...continuation.parts, { type: 'data-outcome-reminder', data: { text: continuation.note } } as MessagePart)
  // What the page told this turn heads its record, the place every later turn reads it from
  // (host-placement.ts). A second pass is a task run's, which has no page.
  if (loaded.hostPart) parts.unshift(loaded.hostPart)
  const live = liveRuns.get(run.id)
  if (live) live.parts = () => parts

  /**
   * Stream to the browser, if one is watching.
   *
   * The text is not persisted as it streams — the store gets it at the end, and a page attaching
   * mid-turn is served from ./live-runs.ts — so this is the only way it reaches anyone before then. The
   * session merges deltas only within `DELTA_FLUSH_MS`, below a display frame, so the person still
   * sees the answer arrive as it is produced. That is the thing the delta protocol this branch deleted
   * was trying to do over HTTP.
   *
   * Best-effort: send already checks the socket is open, and a person who closed the tab mid-turn must
   * not fail the turn — it finishes and is stored.
   */
  const stream = (kind: 'text' | 'reasoning', delta: string) => {
    target.frames.delta(kind, delta)
  }

  /**
   * What the assistant is doing, in the vocabulary the chat already renders.
   *
   * The server sees the step boundaries, the tool results and the compaction directly. `null` clears
   * the label.
   */
  const activity = (value: ChatActivity | null) => {
    labelShown = value !== null
    target.frames.activity(value)
  }
  // Whether this loop left a label on screen: any step's text clears it, not only the turn's first —
  // after a result, "Analyzing…" used to stay under the answer while it streamed.
  let labelShown = false
  // The calls of this turn still running, so a parallel step's first result does not say "analyzing"
  // while the others are still at work.
  const running = new Map<string, string>()
  const afterCall = (toolCallId: string) => {
    running.delete(toolCallId)
    const still = [...running.values()].at(-1)
    activity(still ? { kind: 'tool', toolName: still } : { kind: 'analyzing' })
  }

  // The wait this turn handed over on, if it did. The first accepted one; a second in the same step is
  // settled at once as redundant rather than left as a second open call nothing will answer.
  let handover: { toolCallId: string, expecting?: string } | undefined
  let awaitingApproval = false
  // The reviewer's own decisions, by call: the approval each was issued under, and a denial's reason.
  const automaticApprovals = new Map<string, { id: string, signature?: string }>()
  const deniedReasons = new Map<string, string | undefined>()

  /**
   * Push the turn's STRUCTURE to a watching page: the stored parts as they stand.
   *
   * One frame type rather than a parallel stream vocabulary. What a client renders is the conversation
   * of record, so the same mapper serves the live chat and a thread reopened later and there is no
   * second format to keep in step. `stream` stays for token-level smoothness; this carries tool calls
   * and their states, step boundaries and reasoning — which change per tool call, not per token, so it
   * rides the persist clock rather than the delta one.
   */
  const sendMessageFrame = () => {
    target.frames.message(parts)
  }

  /**
   * Persist the turn's structure NOW, when a call opens or settles — the only writes before the end.
   *
   * Two readers need it. A turn interrupted mid-call is settled from the STORED parts (runTurn's catch
   * path has nothing else), so a call not yet written would be invisible there and replay would drop
   * it — the model would never learn what it had been doing. And a page reloaded mid-turn has to show
   * the calls already made. Calls are few per turn, so this costs a write per call, not per token.
   */
  const persistStructure = async () => {
    await target.persist(parts)
  }

  /**
   * A LATE VERDICT (api/src/tripwire): a result that passed on a timeout was then judged suspected. The model
   * read it, and the turn goes on (spec: recorded only), but its part becomes the placeholder a withheld result
   * is, so the record no longer carries it. While the loop runs, on its own parts; once the stream is over the
   * target's close stores the parts, and the tripwire applies the record to the stored part itself (closed()).
   * Also called when a call settles, should its verdict have come before its result was recorded. A verdict
   * coming before this is set (the webhook screen's) has no part here: closed() applies it.
   */
  // The writes a late verdict starts, chained and awaited before the loop returns or throws: a conversation's
  // persist leaves its message pending, and must never land after the target's close.
  let latePersists: Promise<void> = Promise.resolve()
  lateVerdicts.withhold = (toolCallId, record) => {
    if (streamEnded) return
    // The turn is still running: it stops at the next step boundary, and no further call runs (afterTripGate). A
    // webhook payload's late verdict too, which has no part to switch.
    if (!lateTripped) lateTripped = record
    const call = parts.find(p => p.type === 'dynamic-tool' && p.toolCallId === toolCallId)
    if (!call || call.type !== 'dynamic-tool') return
    delete (call as { output?: unknown }).output
    Object.assign(call, { state: 'output-error', errorText: withheldErrorText(record.source, true) })
    call.toolMetadata = { ...call.toolMetadata, tripwire: record as unknown as JSONObject }
    sendMessageFrame()
    latePersists = latePersists
      .then(persistStructure)
      .catch(err => log.error('a late tripwire verdict could not be persisted', { code: 'tool-output-tripwire-late', runId: run.id, err }))
  }

  // THINKING, from the moment the turn is handed to the model until it says something.
  //
  // The label is cleared on the first token, so it must be set before: the gap before that token is the
  // only time it has anything to explain, and a slow provider would otherwise leave a still, silent chat.
  activity({ kind: 'thinking' })

  try {
    for await (const part of result.stream) {
      idleWatchdog.activity()
      if (part.type === 'tool-call') idleWatchdog.toolStarted(part.toolCallId)
      if (part.type === 'tool-result' || part.type === 'tool-error' || part.type === 'tool-output-denied') idleWatchdog.toolEnded(part.toolCallId)
      // 'error' parts do NOT throw — an unhandled one is how a conversation silently dropped
      // before. Turn it into a real failure so the caller reports it.
      if (part.type === 'error') throw part.error instanceof Error ? part.error : new Error(String(part.error))
      if (part.type === 'text-delta') {
      // Visible output means the label has nothing left to explain.
        if (labelShown) activity(null)
        appendText('text', part.text)
        stream('text', part.text)
      }
      if (part.type === 'reasoning-delta') {
        appendText('reasoning', part.text)
        stream('reasoning', part.text)
      }
      // A step boundary, recorded as a part. LOAD-BEARING, not decoration: it is what
      // `convertToModelMessages` splits the turn's assistant messages on, so without it text the model
      // produced AFTER a tool result is replayed inside the assistant message that made the call —
      // before the tool message answering it. A leading one is harmless; it emits no empty message.
      if (part.type === 'start-step') parts.push({ type: 'step-start' })
      if (part.type === 'tool-call') {
      // A WAIT HANDS THE TURN TO THE PERSON, and its `message` is what tells them what to do: it is
      // added to the step's own text, just before the call, unless the step already says it. Stored,
      // not only streamed, so a reloaded thread and a reviewed one show the same handover — and
      // before the call rather than after it, because text after a tool call is replayed to the model
      // as a separate message it never wrote.
        if (part.toolName === WAIT_TOOL_NAME) {
          const stepStart = parts.map(p => p.type).lastIndexOf('step-start')
          const stepText = partsText(parts.slice(stepStart + 1))
          const handover = waitHandover(stepText, part.input)
          if (handover) {
          // The step's text as main's builder left it: trailing whitespace dropped, so the separator
          // is exactly one blank line.
            const last = parts[parts.length - 1]
            if (last?.type === 'text') last.text = String(last.text ?? '').trimEnd()
            appendText('text', handover)
            stream('text', handover)
          // The activity is deliberately left alone. The wait may already have set "Waiting for …" by the
          // time this loop reads its call (AI SDK 7 runs a step's tools once the model call has finished,
          // not in step with this loop) — clearing the label here, as the first text-delta does, would
          // erase exactly that.
          }
        }
        // code_mode is built in assembleTools, not one of the fixed tools: its source is stated, not looked up.
        const source = part.toolName === CODE_MODE_TOOL_NAME ? CODE_MODE_SOURCE : tools[part.toolName]
        recorder.openCall({
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          input: part.input,
          // Built by spreading presence rather than assigning possibly-undefined values: the library
          // types this slot as a JSONObject, which has no room for `undefined`, and a browser tool has
          // no catalog server to name.
          toolMetadata: {
            ...(source?.server ? { serverId: source.server } : {}),
            ...(source?.annotations ? { annotations: source.annotations } : {})
          } as JSONObject
        })
        // Immediately, not on the persist clock: a tool chip appearing is what tells the person the
        // assistant is doing something, and a call can take seconds. Waiting for the next token would
        // show the chip after the work it describes.
        sendMessageFrame()
        await persistStructure()
        // A wait is the person's move, labelled when the turn hands over: not a call at work.
        if (part.toolName !== WAIT_TOOL_NAME) {
          running.set(part.toolCallId, part.toolName)
          activity({ kind: 'tool', toolName: part.toolName })
        }
      }
      // THE REVIEWER DECIDED A CALL ALONE (`isAutomatic`): approved, it runs and its result follows; denied, its
      // `tool-output-denied` follows (below). Either way not a card. The review is put on the call's part now, so
      // it is stored before the call settles.
      if (part.type === 'tool-approval-request' && part.isAutomatic) {
        automaticApprovals.set(part.toolCall.toolCallId, { id: part.approvalId, ...(part.signature ? { signature: part.signature } : {}) })
        const call = parts.find(p => p.type === 'dynamic-tool' && p.toolCallId === part.toolCall.toolCallId)
        const review = gate?.recordOf(part.toolCall.toolCallId)
        // What its server previewed it would change, beside the review: a later review reads it (earlierCallsOf).
        const change = gate?.changeOf(part.toolCall.toolCallId)
        if (call && call.type === 'dynamic-tool' && (review || change)) {
          call.toolMetadata = { ...call.toolMetadata, ...(review ? { review: review as unknown as JSONObject } : {}), ...(change ? { change: change as unknown as JSONObject } : {}) }
          sendMessageFrame()
          await persistStructure()
        }
        continue
      }
      if (part.type === 'tool-approval-response') {
        if (!part.approved) deniedReasons.set(part.toolCall.toolCallId, part.reason)
        continue
      }
      // THE GATE STOPPED A CALL. The SDK has not executed it and will not this turn; it ends the turn
      // itself (finishReason 'other'). The call part already exists (the 'tool-call' part came first):
      // it becomes `approval-requested`, carrying the id and the signature the decision must present.
      if (part.type === 'tool-approval-request') {
        // The turn awaits approval WHATEVER happens below: the SDK has stopped the call either way, and a
        // run recorded `completed` would tell the person there was nothing left to do.
        awaitingApproval = true
        const call = parts.find(p => p.type === 'dynamic-tool' && p.toolCallId === part.toolCall.toolCallId)
        if (call && call.type === 'dynamic-tool') {
          // The tool's own description, so the card can say what the call will do: the person deciding
          // reads it, and a reload or a reviewer reads the same words from the record. Gated calls only —
          // every other call would carry a copy of its tool's description for nobody.
          const description = toolDescription(liveTools[part.toolCall.toolName])
          // The files a gated call would send, as the person deciding reads them: path, type, size (spec §4.3).
          const files = await describeFileArguments(tools[part.toolCall.toolName]?.fileArgs, part.toolCall.input, callPath.files)
          // The reviewer's view, when it judged the call first: stored, so a reload shows the card with it.
          const review = gate?.recordOf(part.toolCall.toolCallId)
          // What its server previewed it would change, for the person deciding (a person-only call's too).
          const change = gate?.changeOf(part.toolCall.toolCallId)
          Object.assign(call, {
            state: 'approval-requested',
            approval: { id: part.approvalId, ...(part.reason ? { requestReason: part.reason } : {}), ...(part.signature ? { signature: part.signature } : {}) },
            ...(description || files || review || change
              ? { toolMetadata: { ...call.toolMetadata, ...(description ? { description } : {}), ...(files ? { files } : {}), ...(review ? { review: review as unknown as JSONObject } : {}), ...(change ? { change: change as unknown as JSONObject } : {}) } }
              : {})
          })
          sendMessageFrame()
          await persistStructure()
        } else {
          // Unreachable while the stream announces a call before asking about it — LOUD if that ever
          // changes, because the person then has nothing on screen to decide.
          log.error('an approval names a call this turn never announced', { code: 'approval-gate-unknown-call', runId: run.id, approvalId: part.approvalId, toolCallId: part.toolCall.toolCallId })
        }
        continue
      }
      if (part.type === 'tool-result' && part.toolName === WAIT_TOOL_NAME && (part as any).output === WAIT_ACCEPTED) {
        if (!handover) {
          // Left OPEN: the person's answer is its result, and it comes in a later turn (./waits.ts).
          const call = parts.find(p => p.type === 'dynamic-tool' && p.toolCallId === part.toolCallId)
          handover = { toolCallId: part.toolCallId, expecting: repairWaitInput(call?.type === 'dynamic-tool' ? call.input : undefined).expecting }
        } else {
          recorder.settleCall(part.toolCallId, { state: 'output-available', output: 'Already waiting for the user.' })
          sendMessageFrame()
          await persistStructure()
        }
        continue
      }
      // The RESULT, stored because the conversation is revivable: without it a later turn replays a
      // call with no answer, which providers reject — so the old shape had to drop the call too, and
      // the model resumed unable to see either the data or the fact that it had acted.
      //
      // Stored as the model received it, envelope included (withProvenance wraps before this point),
      // because the guarantee is that a revived conversation reproduces what the model saw.
      if (part.type === 'tool-result') {
        const settled = withScanCut(resultSettlement(part.output), part.toolCallId)
        if (!recorder.hasCall(part.toolCallId)) {
          await target.settleEarlierCall(part.toolCallId, settled)
          continue
        }
        recorder.settleCall(part.toolCallId, settled)
        const late = tripwire?.recordOf(part.toolCallId)
        if (late?.late) lateVerdicts.withhold?.(part.toolCallId, late)
        sendMessageFrame()
        await persistStructure()
        // The model now has a result to read, once the step's other calls are done too.
        afterCall(part.toolCallId)
      }
      // A SCRIPT PAUSED FOR A PERSON (scriptPauses): not a failure. Its code_mode call becomes the card of the call it
      // stopped at, its continuation already kept (createScriptTool); the turn ends after this step (stopWhen).
      const pausedOn = part.type === 'tool-error' ? scriptPauses?.paused.get(part.toolCallId) : undefined
      if (part.type === 'tool-error' && pausedOn && recorder.hasCall(part.toolCallId)) {
        awaitingApproval = true
        const call = parts.find(p => p.type === 'dynamic-tool' && p.toolCallId === part.toolCallId)
        if (call && call.type === 'dynamic-tool') {
          Object.assign(call, {
            state: 'approval-requested',
            approval: { id: pausedOn.interruptId },
            toolMetadata: { ...call.toolMetadata, ...await scriptCardMetadata(pausedOn) } as JSONObject
          })
        }
        sendMessageFrame()
        await persistStructure()
        afterCall(part.toolCallId)
        continue
      }
      // A tool that failed does not stop the turn — the model sees the error and usually keeps
      // talking — so without recording it a failed call reads exactly like a successful one.
      // That is not hypothetical: it hid a broken tool path for the whole of this plan.
      //
      // `output-error` is the library's own state for it, so the distinction survives every conversion:
      // the previous shape carried it as an extra `failed` flag on a result part, which
      // `convertToModelMessages` has no reason to look at.
      if (part.type === 'tool-error') {
        const settled = errorSettlement(part.error)
        // A result the tripwire withheld: what was flagged and where it came from, for the chat and a reviewer.
        const tripped = tripwire?.recordOf(part.toolCallId)
        if (!recorder.hasCall(part.toolCallId)) {
          // An approved call of an earlier turn, executed before this turn's first step: settled on its own part.
          await target.settleEarlierCall(part.toolCallId, settled.state === 'output-error' && tripped ? { ...settled, tripwire: tripped } : settled)
          continue
        }
        recorder.settleCall(part.toolCallId, settled)
        const call = tripped && parts.find(p => p.type === 'dynamic-tool' && p.toolCallId === part.toolCallId)
        if (call && call.type === 'dynamic-tool') call.toolMetadata = { ...call.toolMetadata, tripwire: tripped as unknown as JSONObject }
        sendMessageFrame()
        await persistStructure()
        debug('tool failed tool=%s error=%o', part.toolName, part.error)
        // The model reads the error as it reads a result.
        afterCall(part.toolCallId)
      }
      // AN APPROVED CALL WHOSE TOOL IS GONE (removed, denied since, or filtered out of an unattended run),
      // denied by name through `toolApproval` (./approved-calls.ts): a `tool-output-denied` part, not a throw
      // and not a `tool-error`. Stored as an error on the call's own part: left `approval-responded`, every
      // later replay would carry an approved call with no result after it. A call denied by the person never
      // comes through here, its stored `output-denied` already replays with its result. A call whose class was
      // relaxed to `allow` since the request is deliberately NOT denied: the person approved it and the policy
      // now requires less, so it runs.
      if (part.type === 'tool-output-denied' && !recorder.hasCall(part.toolCallId)) {
        await target.settleEarlierCall(part.toolCallId, { state: 'output-error', errorText: TOOL_NO_LONGER_AVAILABLE })
        continue
      }
      // A CALL OF THIS TURN THE REVIEWER DENIED: settled `output-denied` on its own part, the denial's text
      // (reviewerDenialText: the reason, and not to work around it) as the approval's — the shape a person's refusal leaves, so it replays as a refusal the model reads. Final:
      // no card, no person can override it. The model goes on, told the reason.
      if (part.type === 'tool-output-denied') {
        const call = parts.find(p => p.type === 'dynamic-tool' && p.toolCallId === part.toolCallId)
        const approval = automaticApprovals.get(part.toolCallId)
        const record = gate?.recordOf(part.toolCallId)
        const reason = deniedReasons.get(part.toolCallId) ?? (record ? reviewerDenialText(record.reason) : undefined)
        if (call && call.type === 'dynamic-tool' && approval) {
          Object.assign(call, { state: 'output-denied', approval: { ...approval, isAutomatic: true, approved: false, ...(reason ? { reason } : {}) } })
          sendMessageFrame()
          await persistStructure()
        }
        afterCall(part.toolCallId)
      }
    }
  } finally {
    idleWatchdog.stop()
    streamEnded = true
    await latePersists
    // What the last request sent, for the next turn's history (step-context.ts): kept once a step was prepared, also
    // when the turn failed after it, since the request went out.
    if (stepsPrepared && target.saveToolContext) {
      await target.saveToolContext({ ...stepContext.state(), ...(pageSession ? { pageTools: pageToolsKey(pageSession.tools()) } : {}) }).catch(err => log.error('could not keep the turn\'s tool context', { code: 'run-tool-context', runId: run.id, err }))
    }
  }

  const steps = (await result.steps).length
  const finishReason = await result.finishReason

  // The turn's own model call. `content` and the tool calls are NOT recorded here: they are the
  // assistant message, already persisted as the conversation. Recording them again is exactly the
  // duplication the `trace-requests` collection was.
  recordCall(run, {
    modelRole: 'assistant',
    entry,
    // The SDK's own sum of the steps' usage: the same reports each step was billed from.
    usage: tokenCountsOf(await result.usage),
    credits,
    creditBreakdown,
    durationMs: Date.now() - startedAt,
    finishReason,
    steps,
    messageCount: history.length,
    ...(target.messageSeq !== undefined ? { historyUpToSeq: target.messageSeq } : {}),
    toolNames: [...offeredTools.keys()].sort(),
    toolSources: Object.fromEntries(offeredTools),
    hostBlockChars: hostContext.length
  })
  // The instructions, the page's context, what context management changed and the tools offered, recorded ONCE per
  // run rather than on every call: what a reviewer needs that the conversation does not contain.
  let toolDefinitionsRef: string | undefined
  try {
    const definitions = await Promise.all([...offeredDefinitions].map(([name, offered]) => toolDefinitionOf(name, offered)))
    if (definitions.length) toolDefinitionsRef = await saveToolDefinitions(definitions)
  } catch (err) {
    log.error('could not record the tools offered', { code: 'run-tool-definitions-record', runId: run.id, err })
  }
  const recap = historyContext?.recap
  const context = {
    ...(recap && !continuation ? { recap } : {}),
    ...(removed.length ? { removed } : {}),
    ...(stepRecords.length ? { steps: stepRecords } : {})
  }
  setRunInputs(run.id, {
    systemPrompt,
    ...(hostContext ? { hostContext } : {}),
    ...(Object.keys(context).length ? { context } : {}),
    ...(toolDefinitionsRef ? { toolDefinitionsRef } : {})
  }).catch(err => log.error('could not record the run inputs', { code: 'run-inputs-record', runId: run.id, err }))
  // A guard-stopped turn is a truncation, not a provider error: the model still wanted to
  // call tools when a cap cut it off. The budget is checked first because it is the reason
  // that is not otherwise visible from the finish reason.
  // All three of budget/step-limit/repeated-calls mean the same thing — the model wanted to
  // keep going and was stopped — which is why they all hang off finishReason 'tool-calls'.
  // A turn that answered and finished is `completed` even if its last step happened to
  // cross the budget: reporting 'budget' there would tell a reader the answer was cut off
  // when it was not.
  // A handover first: it stops on a tool call by design, which the guards' reading below would take for
  // a turn cut off.
  // A trip comes next, whatever the finish reason: an approved call of an earlier turn runs before the first
  // step, which stopWhen never sees, so the model may have answered in text after it — the turn must still say
  // why a result is missing. A handover or an approval in the same step keeps precedence: its state has to stay
  // consistent (an open wait, a pending card), and it is safe, the flagged text being withheld either way.
  const stopReason: RunStopReason = handover
    ? 'waiting'
    : awaitingApproval
      ? 'awaiting-approval'
      : tripwire?.tripped || (lateTripped && tripExplaining)
        ? 'injection-suspected'
        : gate?.tripped
          ? 'review-denied'
          : finishReason === 'tool-calls'
            ? (budgetExceeded ? 'budget' : steps >= STEP_LIMIT ? 'step-limit' : 'repeated-calls')
            : 'completed'
  if (stopReason === 'injection-suspected') stopDetail = describeSource((tripwire?.tripped ?? lateTripped)!.source)

  // An empty completion is a known provider failure mode with its own mock seam. Without a
  // fallback the turn persists a blank message and a green run — the "conversation that simply stops" this module forbids.
  //
  // Only when the turn OTHERWISE COMPLETED, though: a turn cut off by a guard, a budget or
  // the clock has no text by nature (it was mid-tool-chain), and runTurn appends that stop
  // reason's notice as its content. Treating those as empty completions would relabel every
  // truncation as a provider error.
  const emptyCompletion = stopReason === 'completed' && partsText(parts).trim().length === 0
  // A late verdict that came after the turn's last step: the answer is given, and may rest on that result.
  const lateAfterAnswer = stopReason === 'completed' && lateTripped !== undefined && !tripExplaining
  const finalParts = emptyCompletion ? withAppendedText(parts, EMPTY_COMPLETION_MESSAGE) : lateAfterAnswer ? withAppendedText(parts, LATE_TRIP_NOTICE) : parts
  if (emptyCompletion) {
    // LOGGED, because it is a provider anomaly rather than a normal turn, and the person only ever
    // sees the generic fallback, so the operator's log is where it belongs. Ids only — no content, since
    // this line is for diagnosis, not for a second copy of the conversation.
    const of = run.kind === 'task' ? { taskId: run.taskId } : { conversationId: run.conversationId }
    log.warn(`empty completion treated as a bug: the ${run.kind} run produced no text in ${steps} step(s)`, { code: 'empty-completion', runId: run.id, ...of, model: entry.id })
  }
  // No settled frame from here: the target's close sends the one a turn gets, once the message is
  // closed in the store (see TurnFrames).
  return {
    parts: finalParts,
    // The turn's, both passes: what the run is charged and how far it went.
    steps: steps + (continuation?.steps ?? 0),
    credits: credits + tripwireCredits + reviewCredits + (continuation?.credits ?? 0),
    stopDetail,
    ...(handover ? { handover } : {}),
    ...(awaitingApproval ? { awaitingApproval: true as const } : {}),
    ...(idleAbort.signal.aborted ? { idleAborted: true as const } : {}),
    stopReason: emptyCompletion ? 'error' : stopReason,
    // The fallback above IS the explanation, and so is the model's own after a trip; a generic notice on top would
    // be a second one.
    ...(emptyCompletion || (stopReason === 'injection-suspected' && tripExplained) ? { selfExplained: true } : {})
  }
}
