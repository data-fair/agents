/**
 * Where the stored host increments (agent-session/host-increments.ts) go in the history sent to the model.
 *
 * The replay (storedTurnsToModelMessages) ignores data parts — `convertToModelMessages` is given no
 * `convertDataPart` — so an increment stored at the head of a turn's record is placed here, after
 * compaction, from the same data each time: before its turn, at the head of the person's message when the
 * turn follows one, else as a user message of its own (a wake turn, after the tool result that answered;
 * an approval turn tells nothing, turn-target.ts). The current turn's increment is placed the same way, so what a turn is sent is what the
 * next turn replays.
 */
import type { ModelMessage } from 'ai'
import { HOST_CONTEXT_PART, type HostIncrement } from '../agent-session/host-increments.ts'
import { KEEP_TOOL_RESULTS } from './compaction-policy.ts'
import type { HistoryContext } from './turn-history.ts'

export type StoredIncrement = { seq: number, increment: HostIncrement }

/** The increments stored at the head of the assistant records, in seq order. */
export function hostIncrementsOf (stored: Array<{ seq?: number, role: string, parts?: unknown[] }>): StoredIncrement[] {
  const found: StoredIncrement[] = []
  for (const turn of stored) {
    const head = turn.parts?.[0] as { type?: string, data?: HostIncrement } | undefined
    if (turn.role === 'assistant' && head?.type === HOST_CONTEXT_PART && head.data && turn.seq !== undefined) found.push({ seq: turn.seq, increment: head.data })
  }
  return found
}

/**
 * The increments the model is still sent: those after the recap, and after a tier 1 clear only the latest
 * `KEEP_TOOL_RESULTS`, as for tool results. No placeholder for the dropped ones: what they told that is
 * still true is told again by this turn's increment, folded from the kept ones.
 */
export function keptIncrements (entries: StoredIncrement[], context: HistoryContext): StoredIncrement[] {
  const covered = context.recap?.coversUpToSeq
  const afterRecap = covered === undefined ? entries : entries.filter(entry => entry.seq > covered)
  return context.cleared.length ? afterRecap.slice(-KEEP_TOOL_RESULTS) : afterRecap
}

/**
 * Each text before its turn: the first message whose seq is the turn's or later (the end of the list for
 * the current turn's). At the head of the message before it when that is the person's, else as a user
 * message of its own. `seqs` is aligned with `messages`. Never mutates its input.
 */
export function placeIncrements (messages: ModelMessage[], seqs: number[], placed: Array<{ seq: number, text: string }>): ModelMessage[] {
  const out = messages.slice()
  const outSeqs = seqs.slice()
  // NEWEST FIRST: two texts landing at one point (a turn that left no message, then the next one's)
  // are each prepended or inserted ahead of what is there, so the older ends up first — the latest line
  // per key is read last, as the current state.
  for (const { seq, text } of [...placed].sort((a, b) => b.seq - a.seq)) {
    let at = outSeqs.findIndex(s => s >= seq)
    if (at === -1) at = out.length
    const part = { type: 'text' as const, text }
    const before = out[at - 1]
    if (before?.role === 'user' && outSeqs[at - 1] < seq) {
      const content = typeof before.content === 'string' ? [{ type: 'text' as const, text: before.content }] : before.content
      out[at - 1] = { ...before, content: [part, ...content] }
    } else {
      out.splice(at, 0, { role: 'user', content: [part] })
      outSeqs.splice(at, 0, seq)
    }
  }
  return out
}
