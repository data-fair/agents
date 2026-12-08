/**
 * What the page reports, told to the model by INCREMENTS that are stored with the turn.
 *
 * A turn tells the keys of the page's state that changed since the conversation last told them, the
 * events the person caused since, and the trailing reminders; nothing when there is none of these. The
 * increment is stored as the first part of the turn's record (`HOST_CONTEXT_PART`) and placed before the
 * turn on every later replay (host-placement.ts), so the history a turn is sent is the one the previous
 * turn was sent, byte for byte, and the provider's cached prefix holds.
 *
 * Why increments rather than the whole state each turn: only the current state interests the model, and
 * old snapshots kept in the history are noise (a stale location can be read as the current one). Old lines
 * read as moves; the latest line per key is the state now. A changed key is told again whole.
 *
 * Why in the person's turn and not the system prompt: the system prompt is the stable, cacheable prefix,
 * and state presented as a standing instruction reads to the model as a rule rather than as an observation.
 * Events are told once (drained): a model shown the same click in two turns will often act on it twice.
 *
 * Rendering is a pure function of the stored data — no clock, no session — so the same increment always
 * gives the same text.
 */
import type { AgentEvent } from '@data-fair/lib-vue-agents'
import { HIDDEN_CONTEXT_OPEN, HIDDEN_CONTEXT_CLOSE } from '@agents/shared/hidden-context'
import { formatHostEvents, HOST_STATE_OPEN, HOST_STATE_CLOSE, HOST_STATE_INTRO, type HostStateSnapshot } from './host-events.ts'

export const HOST_CONTEXT_PART = 'data-host-context'

export const HOST_CHANGES_HEADER = 'Changes the application reported since it last told you its state (not written by the user):'
export const NO_LONGER_REPORTED = '(no longer reported)'

export type HostIncrement = {
  /** Nothing was told before it (first turn, after a recap, after a clear): it says what the block is. */
  intro: boolean
  /** The keys new or changed since last told; `null` for a key told and no longer reported. */
  state: Record<string, string | null>
  /** The unkeyed events drained this turn: a keyed one is a state change, which `state` tells. */
  events: AgentEvent[]
  trailing: string[]
}

/** What the increments still sent to the model have told, in order: the latest value per key. */
export function foldTold (increments: HostIncrement[]): Record<string, string> {
  const told: Record<string, string> = {}
  for (const increment of increments) {
    for (const [key, value] of Object.entries(increment.state)) {
      if (value === null) delete told[key]
      else told[key] = value
    }
  }
  return told
}

/** This turn's increment against what was told, or null when it has nothing to tell. */
export function nextIncrement (
  told: Record<string, string>,
  snapshot: HostStateSnapshot | undefined,
  events: AgentEvent[],
  trailing: string[]
): HostIncrement | null {
  const state: Record<string, string | null> = {}
  const now = new Set<string>()
  for (const entry of snapshot?.state ?? []) {
    if (!entry.key) continue
    now.add(entry.key)
    const detail = entry.detail ?? ''
    if (told[entry.key] !== detail) state[entry.key] = detail
  }
  for (const key of Object.keys(told)) if (!now.has(key)) state[key] = null
  const unkeyed = events.filter(event => !event.key)
  if (!Object.keys(state).length && !unkeyed.length && !trailing.length) return null
  return { intro: !Object.keys(told).length, state, events: unkeyed, trailing }
}

/** The increment as the model reads it, inside the hidden-context wrapper the chat already splits out. */
export function renderIncrement (increment: HostIncrement): string {
  const entries = Object.entries(increment.state)
  const blocks = [
    entries.length
      ? [
          HOST_STATE_OPEN,
          increment.intro ? HOST_STATE_INTRO : HOST_CHANGES_HEADER,
          ...entries.map(([key, value]) => `- ${key}: ${value ?? NO_LONGER_REPORTED}`),
          HOST_STATE_CLOSE
        ].join('\n')
      : null,
    increment.events.length ? formatHostEvents(increment.events) : null,
    ...increment.trailing
  ].filter((block): block is string => !!block)
  return `${HIDDEN_CONTEXT_OPEN}\n${blocks.join('\n\n')}\n${HIDDEN_CONTEXT_CLOSE}`
}
