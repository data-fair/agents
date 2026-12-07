/**
 * The change preview of a call, as the review reads it: the marker a tool carries, the preview a server
 * answers, and its bounding. What a preview says is the server's own computation of the call's effect; here it
 * is only validated and bounded, never recomputed.
 */
import type { Change, ChangePreview, ReviewChange } from '@agents/shared/review-change'

export type { Change, ChangePreview, ReviewChange }

/** The whole list of changes, re-bounded on receipt (the server bounds it too: 6000). */
export const REVIEW_CHANGE_MAX_CHARS = 6000
/** One change, or one string of it. */
const CHANGE_MAX_CHARS = 1500
/** How long a preview is waited for: a failed or late one neither blocks nor allows the call. */
export const PREVIEW_TIMEOUT_MS = 5000

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const IDENTIFIER = /^[A-Za-z0-9_-]{1,64}$/

/** The tool a tool's `_meta["data-fair/preview"]` marker names, when it is an identifier. */
export const previewToolNameOf = (meta: unknown): string | undefined => {
  const name = isObject(meta) && isObject(meta['data-fair/preview']) ? meta['data-fair/preview'].tool : undefined
  return typeof name === 'string' && IDENTIFIER.test(name) ? name : undefined
}

/** A string kept within the bound; `cut` tells it was shortened. */
const boundString = (s: string, state: { cut: boolean }): string => {
  if (s.length <= CHANGE_MAX_CHARS) return s
  state.cut = true
  return s.slice(0, CHANGE_MAX_CHARS)
}

/** Any JSON value within the bound: a value too large is kept as the start of its JSON text. */
const boundValue = (v: unknown, state: { cut: boolean }): unknown => {
  if (typeof v === 'string') return boundString(v, state)
  let json: string | undefined
  try { json = JSON.stringify(v) } catch { json = undefined }
  if (json === undefined) return null
  if (json.length <= CHANGE_MAX_CHARS) return v
  state.cut = true
  return json.slice(0, CHANGE_MAX_CHARS)
}

const parseOneChange = (raw: unknown): Change | undefined => {
  if (!isObject(raw) || typeof raw.path !== 'string') return undefined
  const state = { cut: raw.cut === true }
  const head = { path: boundString(raw.path, state), ...(typeof raw.title === 'string' ? { title: boundString(raw.title, state) } : {}) }
  let change: Change
  if (raw.kind === 'text') {
    if (!Array.isArray(raw.lines) || !isCount(raw.unchanged)) return undefined
    const lines: { op: '+' | '-', text: string }[] = []
    for (const line of raw.lines) {
      if (!isObject(line) || (line.op !== '+' && line.op !== '-') || typeof line.text !== 'string') return undefined
      lines.push({ op: line.op, text: boundString(line.text, state) })
    }
    change = { ...head, kind: 'text', lines, unchanged: raw.unchanged }
  } else if (raw.kind === 'value') {
    change = {
      ...head,
      kind: 'value',
      ...(Object.hasOwn(raw, 'before') ? { before: boundValue(raw.before, state) } : {}),
      ...(Object.hasOwn(raw, 'after') ? { after: boundValue(raw.after, state) } : {})
    }
  } else if (raw.kind === 'items') {
    if (!Array.isArray(raw.added) || !Array.isArray(raw.removed) || !isCount(raw.unchanged)) return undefined
    change = {
      ...head,
      kind: 'items',
      added: raw.added.map(v => boundValue(v, state)),
      removed: raw.removed.map(v => boundValue(v, state)),
      unchanged: raw.unchanged
    }
  } else {
    return undefined
  }
  if (state.cut) change.cut = true
  return change
}

/**
 * What a server answered, as a review change: a value that is not a well-formed ChangePreview is `unavailable`;
 * strings are bounded, and the list is cut from the end to REVIEW_CHANGE_MAX_CHARS (`cut` set).
 */
export const parseChange = (structured: unknown, now: string): ReviewChange => {
  const unavailable = { unavailable: true as const, at: now }
  if (!isObject(structured)) return unavailable
  const { target, summary, changes } = structured
  if (!isObject(target) || !isObject(summary) || !Array.isArray(changes)) return unavailable
  const { fields, lines } = summary
  if (!isObject(fields) || !isCount(fields.changed) || !isCount(fields.added) || !isCount(fields.removed)) return unavailable
  if (!isObject(lines) || !isCount(lines.added) || !isCount(lines.removed) || !isCount(lines.unchanged)) return unavailable
  if (typeof summary.noChange !== 'boolean') return unavailable
  const state = { cut: structured.cut === true }
  const kept: Change[] = []
  for (const raw of changes) {
    const change = parseOneChange(raw)
    if (!change) return unavailable
    if (change.cut) state.cut = true
    kept.push(change)
  }
  while (kept.length && JSON.stringify(kept).length > REVIEW_CHANGE_MAX_CHARS) {
    kept.pop()
    state.cut = true
  }
  return {
    target: {
      ...(typeof target.title === 'string' ? { title: boundString(target.title, state) } : {}),
      ...(typeof target.label === 'string' ? { label: boundString(target.label, state) } : {}),
      ...(typeof target.draft === 'boolean' ? { draft: target.draft } : {})
    },
    summary: {
      fields: { changed: fields.changed, added: fields.added, removed: fields.removed },
      lines: { added: lines.added, removed: lines.removed, unchanged: lines.unchanged },
      noChange: summary.noChange,
      ...(typeof summary.equalsLive === 'boolean' ? { equalsLive: summary.equalsLive } : {}),
      ...(typeof summary.unsavedIncluded === 'boolean' ? { unsavedIncluded: summary.unsavedIncluded } : {})
    },
    changes: kept,
    cut: state.cut,
    at: now
  }
}

/**
 * From a server's listing: which preview tool each marked tool names (only when the server lists it), and the
 * set of those tools, which are not offered to the model.
 */
export const previewToolsOf = <T extends { name: string, _meta?: unknown }>(listed: T[]) => {
  const names = new Set(listed.map(t => t.name))
  const previewOf = (t: T): string | undefined => {
    const name = previewToolNameOf(t._meta)
    return name && names.has(name) && name !== t.name ? name : undefined
  }
  const hidden = new Set(listed.flatMap(t => previewOf(t) ?? []))
  return { previewOf, hidden }
}

/** The result of a call of the preview tool, as far as this reads it. */
export interface RawCallResult { isError?: boolean, structuredContent?: unknown }

/**
 * The `preview` function of a tool: calls the server's preview tool with `{ tool, arguments }`. It never
 * throws: an error result, a failure, a malformed answer or a late one is `unavailable`.
 */
export const makePreview = (
  toolName: string,
  previewTool: string,
  call: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<RawCallResult>,
  now: () => string = () => new Date().toISOString(),
  timeoutMs: number = PREVIEW_TIMEOUT_MS
) => async (input: unknown, signal?: AbortSignal): Promise<ReviewChange> => {
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort)
  const timer = setTimeout(abort, timeoutMs)
  try {
    if (signal?.aborted) abort()
    const result = await Promise.race([
      call(previewTool, { tool: toolName, arguments: input ?? {} }, controller.signal),
      new Promise<never>((_resolve, reject) => controller.signal.addEventListener('abort', () => reject(new Error('preview aborted'))))
    ])
    if (result.isError) return { unavailable: true, at: now() }
    return parseChange(result.structuredContent, now())
  } catch {
    return { unavailable: true, at: now() }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}
