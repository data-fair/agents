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
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0
/** Entries read per change and changes read per preview: what exceeds is dropped, never parsed. */
const MAX_ENTRIES = 100
const MAX_CHANGES = 100
/** The target's title and label, which count in the budget. */
const TARGET_MAX_CHARS = 200
const IDENTIFIER = /^[A-Za-z0-9_-]{1,64}$/

/**
 * Where a call carries back the revision of the preview its approval was decided on: the server refuses a storing
 * call when its session moved since (a draft edit run between the save's preview and the save). Not an argument:
 * the model neither sees nor sets it.
 */
export const PREVIEW_REVISION_META = 'data-fair/preview-revision'
const REVISION_MAX_CHARS = 200
const revisionOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length <= REVISION_MAX_CHARS ? value : undefined

/** The revision of a change (received or stored), when it carries a well-formed one. */
export const previewRevisionOf = (change: unknown): string | undefined =>
  isObject(change) ? revisionOf(change.revision) : undefined

/**
 * The revision of the change each stored call was decided on, by call id: a call a person approved runs on a later
 * request with the revision its card showed. A paused script's card stands for its call (`nested.toolCallId`).
 */
export const storedPreviewRevisions = (messages: Array<{ parts?: unknown[] }>): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const message of messages) {
    for (const part of message.parts ?? []) {
      if (!isObject(part) || part.type !== 'dynamic-tool' || !isObject(part.toolMetadata)) continue
      const revision = previewRevisionOf(part.toolMetadata.change)
      if (!revision) continue
      const nested = part.toolMetadata.nested
      const id = isObject(nested) && typeof nested.toolCallId === 'string' ? nested.toolCallId : part.toolCallId
      if (typeof id === 'string') out[id] = revision
    }
  }
  return out
}

/** The tool a tool's `_meta["data-fair/preview"]` marker names, when it is an identifier. */
export const previewToolNameOf = (meta: unknown): string | undefined => {
  const name = isObject(meta) && isObject(meta['data-fair/preview']) ? meta['data-fair/preview'].tool : undefined
  return typeof name === 'string' && IDENTIFIER.test(name) ? name : undefined
}

/** A string kept within the bound; `cut` tells it was shortened. */
const boundString = (s: string, state: { cut: boolean }, max = CHANGE_MAX_CHARS): string => {
  if (s.length <= max) return s
  state.cut = true
  return s.slice(0, max)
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

const firstOf = (list: unknown[], state: { cut: boolean }): unknown[] => {
  if (list.length <= MAX_ENTRIES) return list
  state.cut = true
  return list.slice(0, MAX_ENTRIES)
}

const parseOneChange = (raw: unknown): Change | undefined => {
  if (!isObject(raw) || typeof raw.path !== 'string') return undefined
  const state = { cut: raw.cut === true }
  const head = { path: boundString(raw.path, state), ...(typeof raw.title === 'string' ? { title: boundString(raw.title, state) } : {}) }
  let change: Change
  if (raw.kind === 'text') {
    if (!Array.isArray(raw.lines) || !isCount(raw.unchanged)) return undefined
    const lines: { op: '+' | '-', text: string }[] = []
    if (raw.lines.length > MAX_ENTRIES) state.cut = true
    for (let i = 0; i < Math.min(raw.lines.length, MAX_ENTRIES); i++) {
      const line = raw.lines[i]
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
      added: firstOf(raw.added, state).map(v => boundValue(v, state)),
      removed: firstOf(raw.removed, state).map(v => boundValue(v, state)),
      unchanged: raw.unchanged
    }
  } else {
    return undefined
  }
  if (state.cut) change.cut = true
  return change
}

const DEFAULTS_MAX_PATHS = 10
const DEFAULTS_PATH_MAX_CHARS = 200
/** A server's `summary.defaultsStored`, when well formed: a count and at most 10 short paths. */
const defaultsStoredOf = (raw: unknown): { count: number, paths: string[] } | undefined => {
  if (!isObject(raw) || !isCount(raw.count) || !Array.isArray(raw.paths) || raw.paths.length > Math.min(DEFAULTS_MAX_PATHS, raw.count)) return undefined
  if (!raw.paths.every(p => typeof p === 'string' && p.length <= DEFAULTS_PATH_MAX_CHARS)) return undefined
  return { count: raw.count, paths: [...raw.paths as string[]] }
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
  const defaultsStored = defaultsStoredOf(summary.defaultsStored)
  if (!isObject(fields) || !isCount(fields.changed) || !isCount(fields.added) || !isCount(fields.removed)) return unavailable
  if (!isObject(lines) || !isCount(lines.added) || !isCount(lines.removed) || !isCount(lines.unchanged)) return unavailable
  if (typeof summary.noChange !== 'boolean') return unavailable
  // It lets a call run unreviewed (createReviewGate): a value that is not a boolean is no statement at all.
  if (summary.persists !== undefined && typeof summary.persists !== 'boolean') return unavailable
  const state = { cut: structured.cut === true }
  const parsedTarget = {
    ...(typeof target.title === 'string' ? { title: boundString(target.title, state, TARGET_MAX_CHARS) } : {}),
    ...(typeof target.label === 'string' ? { label: boundString(target.label, state, TARGET_MAX_CHARS) } : {}),
    ...(typeof target.draft === 'boolean' ? { draft: target.draft } : {})
  }
  // A running budget, the target's text included: parsing stops where it is spent, so the work is bounded by it.
  let budget = REVIEW_CHANGE_MAX_CHARS - JSON.stringify(parsedTarget).length
  const kept: Change[] = []
  for (let i = 0; i < changes.length; i++) {
    const change = parseOneChange(changes[i])
    if (!change) return unavailable
    const size = JSON.stringify(change).length + 1
    if (i >= MAX_CHANGES || size > budget) {
      state.cut = true
      break
    }
    budget -= size
    if (change.cut) state.cut = true
    kept.push(change)
  }
  return {
    target: parsedTarget,
    summary: {
      fields: { changed: fields.changed, added: fields.added, removed: fields.removed },
      lines: { added: lines.added, removed: lines.removed, unchanged: lines.unchanged },
      noChange: summary.noChange,
      ...(typeof summary.equalsLive === 'boolean' ? { equalsLive: summary.equalsLive } : {}),
      ...(typeof summary.unsavedIncluded === 'boolean' ? { unsavedIncluded: summary.unsavedIncluded } : {}),
      ...(typeof summary.persists === 'boolean' ? { persists: summary.persists } : {}),
      // Informative only: a malformed one is dropped, the change still stands.
      ...(defaultsStored ? { defaultsStored } : {})
    },
    changes: kept,
    cut: state.cut,
    // Sent back on the call, never shown to the reviewer; a malformed one is dropped, the change still stands.
    ...(revisionOf(structured.revision) ? { revision: structured.revision as string } : {}),
    at: now
  }
}

/**
 * From a server's listing: which preview tool each marked tool names (only when the server lists it), and the
 * set of those tools, which are not offered to the model.
 */
export const previewToolsOf = <T extends { name: string, _meta?: unknown, annotations?: unknown }>(listed: T[]) => {
  const byName = new Map(listed.map(t => [t.name, t]))
  // The named tool must be a read of the same server and no marked tool itself: a marker cannot point a call at a write.
  const previewOf = (t: T): string | undefined => {
    const name = previewToolNameOf(t._meta)
    const target = name ? byName.get(name) : undefined
    if (!name || !target || name === t.name) return undefined
    if ((target.annotations as { readOnlyHint?: unknown } | undefined)?.readOnlyHint !== true) return undefined
    if (previewToolNameOf(target._meta)) return undefined
    return name
  }
  const hidden = new Set(listed.flatMap(t => previewOf(t) ?? []))
  return { previewOf, hidden }
}

/**
 * The counts of a change, zero ones left out, the unit on the first of each group: only numbers, so they may stand
 * outside the reviewer's guarded blocks.
 */
const countsOf = (change: ChangePreview): string[] => {
  const group = (unit: string, entries: [number, string][]) => entries
    .filter(([n]) => n > 0)
    .map(([n, what], i) => `${n} ${i === 0 ? `${unit} ` : ''}${what}`)
    .join(', ')
  const { fields, lines } = change.summary
  // a moved line is counted once, as moved, not as removed and added
  const moved = movedLinesOf(change)
  return [
    group('field(s)', [[fields.changed, 'changed'], [fields.added, 'added'], [fields.removed, 'removed']]),
    group('line(s)', [[Math.max(0, lines.added - moved), 'added'], [Math.max(0, lines.removed - moved), 'removed'], [moved, 'moved'], [lines.unchanged, 'unchanged']])
  ].filter(Boolean)
}

/**
 * The lines of one text change that a line diff removes and adds again (a re-sorted list): per text, as many as both
 * sides hold. Returns, per text, how many of its removed occurrences are moves.
 */
const movesOf = (lines: { op: '+' | '-', text: string }[]): Map<string, number> => {
  const count = (op: '+' | '-') => {
    const out = new Map<string, number>()
    for (const l of lines) if (l.op === op) out.set(l.text, (out.get(l.text) ?? 0) + 1)
    return out
  }
  const added = count('+')
  const moves = new Map<string, number>()
  for (const [text, n] of count('-')) {
    const m = Math.min(n, added.get(text) ?? 0)
    if (m) moves.set(text, m)
  }
  return moves
}

/** How many lines of the change's texts are moved: removed and added again with the same text. */
export const movedLinesOf = (change: ChangePreview | ReviewChange): number => {
  if ('unavailable' in change) return 0
  let moved = 0
  for (const c of change.changes) if (c.kind === 'text') for (const n of movesOf(c.lines).values()) moved += n
  return moved
}

const SEGMENT = /^[A-Za-z0-9_-]{1,32}$/
const PATH_MAX_SEGMENTS = 8
/**
 * A short JSON pointer of short identifier segments: the only path quoted outside the guarded blocks. The bounds
 * keep a sentence from passing as a hyphenated identifier.
 */
const isIdentifierPath = (path: string): boolean => {
  if (!path.startsWith('/')) return false
  const segments = path.slice(1).split('/')
  return segments.length <= PATH_MAX_SEGMENTS && segments.every(s => SEGMENT.test(s))
}
const STATEMENT_MAX_PATHS = 5

/** A preview that says it changes nothing while listing changes is read by its list. */
const changesNothing = (change: ChangePreview): boolean => change.summary.noChange && change.changes.length === 0

/**
 * The service's own statement of a change, for a call whose server is the platform's own: counts, flags and
 * identifier-only paths, never a text written by people (a path with any other segment is only counted).
 */
export const changeStatement = (change: ReviewChange): string => {
  if ('unavailable' in change) return 'The server owning the target could not state what the operation would change.'
  if (changesNothing(change)) return ['The server owning the target states that the operation would change nothing.', ...defaultsSentence(change)].join(' ')
  const named = change.changes.map(c => c.path).filter(isIdentifierPath).slice(0, STATEMENT_MAX_PATHS)
  const others = change.changes.length - named.length
  const where = named.length
    ? `${named.join(', ')}${others ? ` and ${others} other place(s)` : ''}`
    : others ? `${others} other place(s)` : ''
  const parts = [...countsOf(change), ...(where ? [`in ${where}`] : [])]
  return [
    parts.length ? `The server owning the target states what the operation would change: ${parts.join('; ')}.` : 'The server owning the target states what the operation would change.',
    ...(change.summary.equalsLive === true ? ['The result equals the live version.'] : []),
    ...(change.summary.unsavedIncluded === true ? ['It includes earlier unsaved edits of the same form.'] : []),
    ...(change.cut ? ['The list of changes shown is cut.'] : []),
    ...defaultsSentence(change)
  ].join(' ')
}

/**
 * The defaults a save stores for the first time, neutrally: not the agent's edits, yet they may change how the target
 * displays (an absent spacing and a stored default can render apart). Identifier paths only, the others counted.
 */
const defaultsSentence = (change: ChangePreview): string[] => {
  const stored = change.summary.defaultsStored
  if (!stored?.count) return []
  const named = stored.paths.filter(isIdentifierPath).slice(0, STATEMENT_MAX_PATHS)
  const others = stored.count - named.length
  const where = named.length ? `: ${named.join(', ')}${others > 0 ? ` and ${others} other place(s)` : ''}` : ''
  return [`The save also stores ${stored.count} value(s) the form filled with its defaults where the target had none${where}. Any save of this form stores them; they do not come from the agent's arguments.`]
}

/** A change's counts for an earlier call's line: no path, no text. */
export const changeSummaryLine = (change: ReviewChange): string => {
  if ('unavailable' in change) return 'not stated'
  if (changesNothing(change)) return 'nothing'
  return [...countsOf(change), ...(change.changes.length ? [`in ${change.changes.length} place(s)`] : [])].join('; ') || 'not counted'
}

const shownValue = (value: unknown): string => JSON.stringify(value) ?? String(value)
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g
/** A raw text of the block on one line: a newline in it could forge the block's structure (a target, a "(no change)"). */
const oneLine = (text: string): string => text.replace(CONTROL, ' ')

/**
 * The text of the reviewer's guarded block: the target, then each change (old and new values, or the lines
 * added and removed), `(cut)` where the server or the review capped it. Written by people: it is only ever shown
 * inside its wrapper.
 */
export const renderChange = (change: ReviewChange): string => {
  if ('unavailable' in change) return '(the server could not state the change)'
  const { title, label, draft } = change.target
  const target = [title !== undefined ? shownValue(title) : '(unnamed)', ...(label !== undefined ? [`(${oneLine(label)})`] : [])].join(' ')
  const out = [`target: ${target}${draft ? ', draft' : ''}`]
  if (changesNothing(change)) out.push('(no change)')
  for (const c of change.changes) {
    const head = `${oneLine(c.path)}${c.title !== undefined ? ` ${shownValue(c.title)}` : ''}`
    if (c.kind === 'value') {
      const side = (has: boolean, v: unknown) => has ? shownValue(v) : '(absent)'
      out.push(`${head}: ${side(Object.hasOwn(c, 'before'), c.before)} → ${side(Object.hasOwn(c, 'after'), c.after)}`)
    } else if (c.kind === 'text') {
      // a line removed and added again (a re-sorted list) is shown once, as moved, where it was removed
      const removedLeft = movesOf(c.lines)
      const addedLeft = new Map(removedLeft)
      const shown: string[] = []
      for (const l of c.lines) {
        const left = l.op === '-' ? removedLeft : addedLeft
        const n = left.get(l.text) ?? 0
        if (n) {
          left.set(l.text, n - 1)
          if (l.op === '-') shown.push(`  ~ ${oneLine(l.text)} (moved)`)
        } else shown.push(`  ${l.op} ${oneLine(l.text)}`)
      }
      out.push(`${head}:`, ...shown, `  ${c.unchanged} unchanged`)
    } else {
      out.push(`${head}:`, ...c.added.map(v => `  + ${shownValue(v)}`), ...c.removed.map(v => `  - ${shownValue(v)}`), `  ${c.unchanged} unchanged`)
    }
    if (c.cut) out.push('  (cut)')
  }
  if (change.cut) out.push('(cut)')
  return out.join('\n')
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
  if (signal?.aborted) return { unavailable: true, at: now() }
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort)
  const timer = setTimeout(abort, timeoutMs)
  try {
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
