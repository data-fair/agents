/**
 * operations-style module: pure, no #mongo / #config.
 *
 * CODE MODE (spec §6, docs/architecture/code-mode.md): the model writes one JavaScript script that
 * transforms text/JSON and calls the agent's own tools as async functions, so intermediate results never
 * enter its context. The sandbox is @ai-sdk/code-mode on vercel-labs `run` (QuickJS-ng in WASM workers);
 * this module holds what is ours around it: the limits, the console prelude, how a result and a failure
 * read to the model, and which tools a script may call.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { WAIT_TOOL_NAME } from '@agents/shared/agent-activity'
import { truncatedToolResultText } from '../conversations/compaction-policy.ts'
import { isUntrustedRole } from '../usage/operations.ts'

export const CODE_MODE_TOOL_NAME = 'code_mode'

/**
 * Whether a turn started by someone with this role is offered code_mode. Not to an anonymous visitor nor
 * to someone outside the account: scripts run on a small worker pool every tenant of the process shares
 * (./tool.ts), a few scripts that only wait could hold it for everyone, and orchestrating tools is not
 * what a visitor needs. A task run has no person and keeps it.
 */
export const codeModeOfferedTo = (role: string | undefined): boolean => !role || !isUntrustedRole(role)
/** The source a stored code_mode call names, and the server its result's envelope attributes it to. */
export const CODE_MODE_SERVER_ID = 'code-mode'
/** A script may call writing tools; what it can do is what those tools can do (each keeps its own annotations). */
export const CODE_MODE_ANNOTATIONS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }

const MiB = 1024 * 1024
/**
 * The script's bounds (plan 4, decision 5). `timeoutMs` is WALL clock, tool waits included: a catalog query
 * and a download do not fit in the 10 s the spec set before scripts could call tools. CPU is bounded
 * separately by `run` (10 s, not exposed by the package). Tool input/output ≥ the 10 MB file bound plus JSON
 * escaping. `maxBridgeRequests` = the step limit: a script cannot make more calls than a turn could steps.
 */
export const CODE_MODE_POLICY = {
  timeoutMs: 120_000,
  memoryLimitBytes: 64 * MiB,
  maxStackSizeBytes: 2 * MiB,
  maxSourceBytes: 64 * 1024,
  maxResultBytes: MiB,
  maxConsoleOutputBytes: 64 * 1024,
  maxToolInputBytes: 16 * MiB,
  maxToolOutputBytes: 16 * MiB,
  maxBridgeRequests: 100,
  maxInFlightBridgeRequests: 8
}
/** `cpuTimeoutMs`: the package's guest-time limit, left at its default; a spec on a loaded machine raises it. */
export type CodeModePolicy = typeof CODE_MODE_POLICY & { cpuTimeoutMs?: number }

/**
 * The most tool calls the scripts of one turn may make together. A script is bounded (maxBridgeRequests), but a
 * turn could run one per step: about 10,000 calls into the catalog's servers in a turn. Three full scripts.
 */
export const CODE_MODE_TURN_CALLS = 3 * CODE_MODE_POLICY.maxBridgeRequests
export const turnCallsExceededMessage = (max: number) => `This call was not made: this turn's scripts have made ${max} tool calls, the most one turn may make. Finish with what you have, or call the tools you still need directly.`

/**
 * What one script may move through its tools, inputs and results together. `run` keeps every call's input and
 * result until the script ends — the record it replays a paused script from — and fails the script past 32 MiB
 * (`maxContinuationBytes`, which the package does not let us set) with a protocol error the model cannot act on.
 * Counted as `run` counts it (bridgedBytes), with room left for each entry's own fields.
 */
export const SCRIPT_TRANSFER_BYTES = 24 * MiB
/** A value's weight in `run`'s record: its JSON, kept as a string inside the entry's own JSON — escaped twice. */
export const bridgedBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(JSON.stringify(value ?? null)))
const transferLimit = `${SCRIPT_TRANSFER_BYTES / MiB} MiB`
export const transferRefusedMessage = `This call was not made: its input would bring the data this script passed to and from its tools past ${transferLimit}, the most one script may move. Move less in one script (smaller files, fewer rows), or split the work across scripts.`
export const transferExceededMessage = `This call ran, but its result would bring the data this script passed to and from its tools past ${transferLimit}, the most one script may move, so the script cannot have it. Move less in one script (smaller files, fewer rows), or split the work across scripts.`

/** What the model reads of a script's return value, and of its console. */
export const SCRIPT_RESULT_CHARS = 20_000
export const SCRIPT_LOG_CHARS = 5_000

/**
 * The console, captured. The package writes `console.*` to the worker's stdout — the SERVER's logs — and
 * returns only the value, so a script's own diagnostics would leak into logs and never reach the model.
 * This prelude shadows `console` inside the script, and overwrites the methods of `globalThis.console` too
 * (a read-only global, but its methods are not): the shadow alone left it reaching the server's stdout. It
 * returns `{ value, logs }`. All on the script's FIRST
 * line, so a syntax error or a stack names the line the model wrote.
 */
const PRELUDE = 'const __agentLogs = []; const __agentShow = (v) => { if (typeof v === "string") return v; try { return String(JSON.stringify(v)) } catch (e) { return String(v) } }; const __agentLog = (...values) => { __agentLogs.push(values.map(__agentShow).join(" ")) }; const console = { log: __agentLog, info: __agentLog, warn: __agentLog, error: __agentLog, debug: __agentLog }; Object.assign(globalThis.console, console); '
/**
 * The `tools` a script reads: the package's is a Proxy answering every name (an unknown one with a function that
 * fails when called), so `typeof tools.x`, `'x' in tools` and `Object.keys(tools)` lied about what the turn offers,
 * and a model checking before calling concluded the wrong thing either way. Shadowed by a frozen object holding the
 * script's tools only, as a parameter of a wrapper function, so a script may still declare its own `tools`.
 */
const toolsBinding = (names: string[]) => `const __agentTools = Object.freeze(Object.assign(Object.create(null), Object.fromEntries(${JSON.stringify(names)}.map((n) => [n, tools[n]])))); `
const SCRIPT_START = 'return { value: await ((tools) => (async () => {'
const SCRIPT_END = '\n})())(__agentTools), logs: __agentLogs }'

/**
 * THE ONE LIBRARY a script gets: papaparse, as `Papa`, for CSV — data-fair's own export format, and the one other
 * formats converge to once data-fair has parsed them, so a script reading one must not hand-split quoted fields.
 * It is the only one on purpose: every library is source added to the scripts that use it, so another needs a case
 * as strong (docs/architecture/code-mode.md, "One library"). Exact-pinned; loaded only by a script naming `Papa`,
 * as a function declared BELOW the script (hoisted), so the script's line numbers stay the model's.
 */
export const PAPAPARSE_VERSION = '5.7.0'
const PAPAPARSE = readFileSync(createRequire(import.meta.url).resolve('papaparse/papaparse.min.js'), 'utf8')
const usesPapa = (js: string) => /\bPapa\b/.test(js)
/** What wrapScript adds to a script at most, beyond the model's own source: the policy's source limit is the model's. */
export const WRAPPER_BYTES = Buffer.byteLength(PRELUDE + toolsBinding([]) + SCRIPT_START + SCRIPT_END) + Buffer.byteLength(PAPAPARSE) + 1024
/** What the names of a script's tools add to its wrapper (toolsBinding). */
export const toolNamesBytes = (names: string[]): number => Buffer.byteLength(JSON.stringify(names))

export const wrapScript = (js: string, toolNames: string[] = []): string => usesPapa(js)
  ? `${PRELUDE}${toolsBinding(toolNames)}const Papa = __agentPapa(); ${SCRIPT_START}${js}${SCRIPT_END}\nfunction __agentPapa () { const module = { exports: {} }; const exports = module.exports; ${PAPAPARSE}\nreturn module.exports }`
  : `${PRELUDE}${toolsBinding(toolNames)}${SCRIPT_START}${js}${SCRIPT_END}`

/** What the model reads: the value (JSON unless a string), cut like any large result, then the console. */
/**
 * How deep a script may nest brackets. `run` strips TypeScript with Node's own stripper on the API's thread, not
 * in the sandbox, and a few KB of nesting overflowed its WASM stack and left it broken for the whole process: every
 * later typed script failed, whoever wrote it. Real code stays far below; strings and comments are counted too,
 * which can only refuse more.
 */
export const MAX_BRACKET_DEPTH = 200
export const bracketDepthMessage = `The script nests brackets more than ${MAX_BRACKET_DEPTH} deep. Write flatter code.`

export const bracketDepth = (js: string): number => {
  let depth = 0
  let max = 0
  for (let i = 0; i < js.length; i++) {
    const c = js.charCodeAt(i)
    if (c === 40 || c === 91 || c === 123) { if (++depth > max) max = depth } else if ((c === 41 || c === 93 || c === 125) && depth > 0) depth--
  }
  return max
}

export const renderScriptResult = (output: unknown): string => {
  const { value, logs } = output && typeof output === 'object' && Array.isArray((output as { logs?: unknown }).logs)
    ? output as { value: unknown, logs: string[] }
    : { value: output, logs: [] as string[] }
  const text = value === undefined ? 'The script returned nothing.' : typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  const shown = text.length > SCRIPT_RESULT_CHARS ? truncatedToolResultText(text.slice(0, SCRIPT_RESULT_CHARS), text.length) : text
  if (!logs.length) return shown
  const log = logs.join('\n')
  return `${shown}\n\nConsole output:\n${log.length > SCRIPT_LOG_CHARS ? `${log.slice(0, SCRIPT_LOG_CHARS)}…` : log}`
}

/**
 * A failure in words the model can act on. The package's and `run`'s errors by name (their classes are not all
 * exported); anything else keeps its own name and message — a SyntaxError, the guest's own throw, a tool's
 * CodeModeToolError.
 */
export const scriptErrorMessage = (err: unknown, policy: CodeModePolicy = CODE_MODE_POLICY): string => {
  const e = err as { name?: string, code?: string, message?: string }
  switch (e?.name) {
    case 'RunCpuTimeoutError': return 'The script used more than 10 s of CPU time and was stopped. Do less work in one script: filter earlier, or split it.'
    // A nested call is aborted with the script, but one already sent may have completed on its server (docs/architecture/code-mode.md).
    case 'CodeModeTimeoutError': return `The script ran for more than ${policy.timeoutMs / 1000} s, tool calls included, and was stopped. A tool call it had already sent may still have completed: check before repeating a write.`
    // Two limits share the class; `run`'s details tell them apart. Either way the calls before it ran.
    case 'CodeModeBridgeLimitError': return (err as { details?: { maxInFlightBridgeRequests?: number } }).details?.maxInFlightBridgeRequests !== undefined
      ? `The script had more than ${policy.maxInFlightBridgeRequests} tool calls running at once, the most one script may, and was stopped. The calls it had started may have completed: check before repeating a write, and run at most ${policy.maxInFlightBridgeRequests} at once (Promise.all in batches).`
      : `The script made more than ${policy.maxBridgeRequests} tool calls, the most one script may make, and was stopped. The calls before it ran: check before repeating a write.`
    case 'CodeModeDetachedBridgeRequestError': return 'The script started a tool call it did not wait for. await every tool call (or Promise.all them) before returning.'
    case 'CodeModeConcurrencyError': return 'Too many scripts are running on this server right now. Try again in a moment, or call the tools directly.'
    case 'CodeModeSourceTooLargeError': return `The script is longer than ${policy.maxSourceBytes / 1024} KiB. Write a shorter one.`
  }
  // The backstop of SCRIPT_TRANSFER_BYTES: `run`'s own record limit, should a call's entry outweigh our count.
  if (e?.name === 'CodeModeProtocolError' && /Continuation state exceeds/.test(e.message ?? '')) return `The script moved more than ${transferLimit} through its tools, the most one script may move. Move less in one script (smaller files, fewer rows), or split the work across scripts.`
  if (e?.code === 'CODE_MODE_SERIALIZATION_ERROR') return `The script's result is larger than ${policy.maxResultBytes / (1024 * 1024)} MiB. Return less: write the data to a file with write_file and return its path.`
  const message = e?.message ?? String(err)
  return e?.name && !message.startsWith(e.name) ? `${e.name}: ${message}` : message
}

/**
 * The package's description without its examples block (one call per tool: it grows with the set), and our part:
 * the conventions of what a tool returns to a script, since most signatures cannot say (an MCP server rarely
 * declares an output schema), and what a script cannot call.
 */
/** The `js` argument's description: the package's promises "call examples", which describeScriptTool drops. */
export const SCRIPT_ARGUMENT_DESCRIPTION = 'The script: JavaScript calling your tools as the global `tools` API, as this tool\'s description explains. TypeScript syntax is stripped, not checked.'

/**
 * `Papa` in the API a script is written against: declared in TypeScript right after the tools, where a script's
 * author reads its API, rather than as a sentence in the prose — where scripts hand-rolled CSV parsers beside it.
 */
const PAPA_DECLARATION = [
  '```ts',
  `/** papaparse ${PAPAPARSE_VERSION}, preloaded: read and write CSV with it, never by splitting lines and commas (quoted fields break that). */`,
  'declare const Papa: {',
  '  /** rows as objects keyed by the header with { header: true }; check errors */',
  '  parse(text: string, config?: { header?: boolean; skipEmptyLines?: boolean | "greedy"; delimiter?: string }): { data: any[]; errors: { message: string; row?: number }[]; meta: { fields?: string[]; delimiter: string } };',
  '  /** objects (keys as the header) or arrays of values, to CSV text */',
  '  unparse(data: object[] | unknown[][], config?: { columns?: string[]; newline?: string }): string;',
  '};',
  '```'
].join('\n')

/**
 * R16: a reviewed call waits for the reviewer (seconds each) inside the script's wall clock, so said where the
 * script is written, only when the turn has a reviewer (a configured agent's).
 */
export const reviewedScriptNote = (timeoutMs: number) =>
  `Changes are checked by a reviewer before they run, a few seconds each, counted in the script's ${timeoutMs / 1000} s: make few reviewed writes in one script (one call writing many lines rather than one call per line), and do bulk work in a processing.`

/**
 * A CALL THAT NEEDS A PERSON PAUSES THE SCRIPT (docs/architecture/code-mode.md, "A call that needs a person"): in a
 * chat, the person decides on a card and the script resumes where it stopped. Model-facing texts of it.
 */
export const pausedScriptNote = 'A call that needs the person\'s approval pauses the script: the turn ends on an approval request, and once the person decides the script resumes where it stopped (the calls before it are not made again) and you get its result. A rejected call ends the script there: the calls before it ran, nothing after it runs.'
/** How long a paused script can wait for its decision: its continuation's age limit, then it can no longer resume. */
export const PAUSED_SCRIPT_MAX_AGE_MS = 24 * 60 * 60 * 1000
/** The code_mode call's error when its stored continuation is missing, expired, tampered or no longer matches. */
export const SCRIPT_RESUME_FAILED_MESSAGE = 'The script could not resume after the approval (expired or invalid); nothing after the paused call ran. Run the remaining steps again.'
/** The code_mode call's error when the state of a paused script is too large to keep while it waits. */
export const scriptPauseTooLargeMessage = (toolName: string) => `The script needed the person's approval to call ${toolName}, but what it had read so far is too large to keep while it waits: it stopped there, the calls before it ran, nothing after it ran. Call ${toolName} directly, or from a script that reads less.`
/**
 * What the model reads of a script whose paused call the person rejected: it is not resumed. A script that lost a step
 * no longer means what it says, and one written to catch the rejection would go on past it.
 */
export const rejectedScriptMessage = (toolName: string, reason?: string) => `${toolName} was not run: the person rejected it${reason ? ` (their reason: ${reason})` : ''}. The script stopped there: the calls before it ran, nothing after it ran. Do not try to reach the same outcome another way.`
/** What the nested call a person rejected throws inside the resumed script. */
export const rejectedCallMessage = (toolName: string, reason?: string) => `${toolName} was not run: the person rejected it${reason ? ` (their reason: ${reason})` : ''}. Do not try to reach the same outcome another way.`
/**
 * What the model reads, on replay, of a paused script whose card was cancelled or refused before it resumed: the
 * approval's own reason, after what happened to the script.
 */
export const pausedScriptDenialText = (toolName: string, reason?: string) => `The script was paused before its call to ${toolName}, waiting for the person's approval, and did not resume: the calls before it ran, nothing after it ran.${reason ? ` ${reason}` : ''}`

/** The name of the return type of an MCP tool that declares none (MCP_CODE_OUTPUT_SCHEMA), declared in the description. */
export const TOOL_RESULT_TYPE = 'ToolResult'

/**
 * THE DESCRIPTION LISTS NO TOOL (docs/architecture/code-mode.md, "Description cost"). Every tool a script can call is
 * one the model has in the same step, its input schema in its own definition: restated as TypeScript signatures they
 * were over a third of a request's tool definitions, and changed with the page's tools, so each navigation rewrote
 * code_mode too. The head is constant; `rendered` is the ToolResult union as the package renders a return type
 * (./tool.ts), the same every time.
 */
export const scriptToolsHead = (rendered: string): string => [
  'Run a JavaScript program in an isolated sandbox. Put the whole program in `js`; top-level `await` and `return` work. Return a JSON-serializable value: it is what you read.',
  'Call any tool you have as `await tools.<name>(input)`, its `input` exactly as that tool\'s own definition declares. Await each call, or Promise.all the independent ones. `fetch` is not available.',
  `A tool returns a ${TOOL_RESULT_TYPE} (an MCP tool with a structured result, its object):\n\`\`\`ts\ntype ${TOOL_RESULT_TYPE} = ${rendered.replace(/\n {2}/g, '\n')};\n\`\`\``
].join('\n\n')

/**
 * The package's `declare const tools: {…}` block, rendered over the tools whose script form differs from the model's
 * (SourcedTool.codeDescription: the file tools), or undefined when it lists none.
 */
export const scriptFormsBlock = (packageDescription: string): string | undefined => {
  const start = packageDescription.indexOf('```ts\ndeclare const tools')
  if (start === -1) return undefined
  const end = packageDescription.indexOf('```', start + 5)
  if (end === -1) return undefined
  return `For a script, these tools differ from your own definition of them:\n${packageDescription.slice(start, end + 3)}`
}

/**
 * What the turn offers that code_mode's description speaks of, so it names only what is there: the direct-only
 * tools of the turn (directOnlyNames), whether a tool asks the person (an approval), and whether it has files
 * (read_file). A personal assistant's turn has none of these, and its description says nothing of them.
 */
export interface ScriptToolOffer {
  approvals?: boolean
  files?: boolean
  directOnly?: string[]
}

/**
 * `head`: scriptToolsHead (./tool.ts passes it with the package's rendering of ToolResult); `scriptForms`:
 * scriptFormsBlock, when the turn has tools whose script form differs.
 */
export const describeScriptTool = (opts: { reviewed?: boolean, timeoutMs?: number, person?: boolean, head?: string, scriptForms?: string } & ScriptToolOffer = {}): string => {
  const head = opts.head ?? scriptToolsHead('string | Record<string, unknown>')
  const directOnly = [...(opts.approvals && !opts.person ? ['Tools that need approval'] : []), ...(opts.directOnly ?? [])]
  return [
    head,
    ...(opts.scriptForms ? [opts.scriptForms] : []),
    PAPA_DECLARATION,
    'console.log output is returned after the result. A tool failure is an exception carrying the tool\'s message.',
    opts.files
      ? 'What a tool returns: an MCP tool returns its structured result as an object when it has one, otherwise its text as a string (JSON.parse it if it is JSON). A tool whose result carries files returns { text, files: [{ file_path, mimeType, size, sha256, etag?, lastModified? }] }, where `text` only describes the files: read their content with read_file(files[0].file_path). read_file returns the whole text of the file.'
      : 'What a tool returns: an MCP tool returns its structured result as an object when it has one, otherwise its text as a string (JSON.parse it if it is JSON).',
    ...(opts.files ? ['Check what you got before writing or importing it: a parse that yields nothing should throw, not write an empty file.'] : []),
    opts.files
      ? 'Have the script read its data itself (call the tool, read_file the path it returned), never paste in what an earlier call showed you: the script must work on what is there when it runs.'
      : 'Have the script read its data itself (call the tool), never paste in what an earlier call showed you: the script must work on what is there when it runs.',
    opts.files
      ? `Everything a script passes to and gets from its tools counts toward ${transferLimit}; a larger file belongs in a tool that takes the file itself.`
      : `Everything a script passes to and gets from its tools counts toward ${transferLimit}.`,
    'Dates: a script\'s local time zone is the server\'s, not the task\'s. Work in UTC: a date-only string ("2026-10-21") is UTC midnight, so compare YYYY-MM-DD strings, or give every date-time a trailing Z; new Date("2026-10-14T00:00:00") without Z is the server\'s local midnight.',
    ...(directOnly.length ? [`${listOf(directOnly)} can only be called directly.`] : []),
    ...(opts.person && opts.approvals ? [pausedScriptNote] : []),
    ...(opts.reviewed ? [reviewedScriptNote(opts.timeoutMs ?? CODE_MODE_POLICY.timeoutMs)] : [])
  ].join('\n\n')
}

/** "a", "a and b", "a, b and c". */
const listOf = (items: string[]) => items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items[0]

/**
 * Tools a script may NOT call, whatever the turn offers (spec §6.3, plan 4 decision 4): the handover ends the
 * turn; the access and planning requests ask an administrator; read_skill is guidance for the model, which in a
 * script would be data nobody reads; load_tools changes the model's own tool list (a script's tools follow it);
 * and code_mode itself. Names restated, not imported, to keep this module pure
 * of the service tools' modules — a unit test pins them against the real constants.
 */
const DIRECT_ONLY = new Set([WAIT_TOOL_NAME, 'request_web_access', 'request_mcp_access', 'plan_task', 'update_task', 'delete_task', 'read_skill', 'load_tools', CODE_MODE_TOOL_NAME])

/**
 * The turn's tools a script cannot call, as code_mode's description names them: load_tools and code_mode itself go
 * without saying. Only those the turn offers — an assistant's turn has no planning nor access request to name.
 */
export const directOnlyNames = (names: string[]): string[] =>
  names.filter(name => DIRECT_ONLY.has(name) && name !== 'load_tools' && name !== CODE_MODE_TOOL_NAME)

/**
 * A script's tool input without the keys that pollute a prototype: `__proto__`, and a `constructor` carrying a
 * `prototype` (what secure-json-parse removes). The bridge hands a tool the script's JSON, where `__proto__` is
 * an ordinary own key, and a server that merges it into an object would have its prototype changed.
 */
export const withoutPrototypeKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutPrototypeKeys)
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (key === '__proto__') continue
    if (key === 'constructor' && item && typeof item === 'object' && 'prototype' in item) continue
    out[key] = withoutPrototypeKeys(item)
  }
  return out
}

/**
 * Whether a script may call this tool. One needing approval only where a person can decide (`person`, a chat turn):
 * there the call pauses the script until they do (./tool.ts, signed continuations); in a task run nobody can.
 */
export const codeCallable = (name: string, tool: { needsApproval?: unknown }, opts: { person?: boolean } = {}): boolean =>
  (!tool.needsApproval || !!opts.person) && !DIRECT_ONLY.has(name)
