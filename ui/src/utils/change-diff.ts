/**
 * The rows an approval card draws from the change a call would make (shared/review-change.ts), language free: the
 * component words the context rows ("N unchanged lines").
 */
import type { Change, ReviewChange } from '@agents/shared/review-change'

export interface Row {
  path: string
  title?: string
  /** `context`: `text` is the count of unchanged lines or items, `unit` says which. */
  kind: 'add' | 'remove' | 'context' | 'value'
  text: string
  unit?: 'lines' | 'items'
}

// A string is shown as it is (a cut one may be a truncated JSON text: never parsed); anything else as compact JSON.
const show = (value: unknown): string => typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value))

const rowsOf = (change: Change): Row[] => {
  const at = { path: change.path, ...(change.title ? { title: change.title } : {}) }
  if (change.kind === 'text') {
    return [
      ...change.lines.map(line => ({ ...at, kind: line.op === '+' ? 'add' as const : 'remove' as const, text: line.text })),
      ...(change.unchanged > 0 ? [{ ...at, kind: 'context' as const, text: String(change.unchanged), unit: 'lines' as const }] : [])
    ]
  }
  if (change.kind === 'items') {
    return [
      ...change.added.map(item => ({ ...at, kind: 'add' as const, text: show(item) })),
      ...change.removed.map(item => ({ ...at, kind: 'remove' as const, text: show(item) })),
      ...(change.unchanged > 0 ? [{ ...at, kind: 'context' as const, text: String(change.unchanged), unit: 'items' as const }] : [])
    ]
  }
  const hasBefore = 'before' in change
  const hasAfter = 'after' in change
  if (hasBefore && hasAfter) return [{ ...at, kind: 'value', text: `${show(change.before)} → ${show(change.after)}` }]
  if (hasAfter) return [{ ...at, kind: 'add', text: show(change.after) }]
  return [{ ...at, kind: 'remove', text: show(change.before) }]
}

export const changeRows = (change: ReviewChange, max = 200): { rows: Row[], hidden: number } => {
  if ('unavailable' in change) return { rows: [], hidden: 0 }
  const all = change.changes.flatMap(rowsOf)
  return { rows: all.slice(0, max), hidden: Math.max(0, all.length - max) }
}

/** The defaults a save stores for the first time, for the card's muted line: none when absent or zero. */
export const defaultsStoredOf = (change: ReviewChange): { count: number, paths: string } | undefined => {
  if ('unavailable' in change) return undefined
  const stored = change.summary.defaultsStored
  return stored?.count ? { count: stored.count, paths: stored.paths.join(', ') } : undefined
}

/**
 * Who describes the change, for the card's note: `external` when the tool's server is not the platform's own (its
 * own description of its write, which the reviewer does not rely on), with that server's id when known.
 */
export const changeSource = (change: ReviewChange, server?: string): { external: false } | { external: true, server?: string } =>
  change.external ? { external: true, ...(server ? { server } : {}) } : { external: false }

/**
 * Whether the card folds the call's arguments behind the change it shows: only for a change the platform's own
 * server stated. Another server's description of its own write stays beside the arguments, never in front of them.
 */
export const foldsArguments = (change: ReviewChange | undefined): boolean =>
  !!change && !('unavailable' in change) && !change.external
