/**
 * operations-style module: pure.
 *
 * CONTEXT BETWEEN THE STEPS OF A TURN (docs/architecture/context-management.md). The turn's history is
 * compacted once, before the first step (turn-history.ts); a turn of many steps — code mode, files, a task run
 * of tens of minutes — can outgrow the window on its own. Before each step:
 *
 * - tier 0: every tool result bounded to TOOL_RESULT_LIMIT, as the record already is (parts-recorder.ts), so the
 *   live model and a replay see the same thing;
 * - tier 1: when the step would exceed the budget, the oldest results replaced by placeholders
 *   (clearOldToolResults: keep 3, clear_at_least) — Anthropic's clear_tool_uses, LangChain's ClearToolUsesEdit;
 *   observation masking, which matches summarization at about half the cost (Lindenbauer et al., "The Complexity
 *   Trap", arXiv 2508.21433). No summarization mid-turn: a blocking, billed call, keyed on stored messages.
 *
 * STICKY: the loop guards rebuild each step from the full responses (loop-guards.ts), so a result cleared at
 * step N arrives whole at step N+1. The cleared ids are kept and re-applied with the same deterministic
 * placeholder (computed from the tier-0 bounded text both times), so the prefix is byte-identical from step to
 * step and the provider's cache of it survives. Nothing here touches the stored messages: what it removed is
 * reported to `onRemoved` (the step it first did, and why), for the run's `context.removed`.
 *
 * IMAGES first (./model-images.ts): only the most recent one is sent, and none to a model without `imageInput`;
 * the fill counts each image sent at its real cost.
 *
 * Only `{type:'text'}` outputs are BOUNDED (tier 0). `json`, `content` (media) and error variants are left as the
 * tools produced them (no honest string cut), but can still be
 * CLEARED by tier 1, and stay cleared, from the same text clearOldToolResults reads.
 */
import type { ModelMessage } from 'ai'
import { boundToolResult } from './operations.ts'
import { clearOldToolResults, clearedToolResultText, isClearedToolResultText, toolResultText, applyClearedIds } from './compaction-policy.ts'
import { estimateModelFill, limitModelImages } from './model-images.ts'

type ResultPart = { type: 'tool-result', toolCallId: string, toolName: string, output: { type: string, value?: unknown } }

const textOf = (output: ResultPart['output']) => output?.type === 'text' && typeof output.value === 'string' ? output.value : undefined

/** Each tool-result part through `rewrite` (copied, never mutated: the SDK's response messages are shared). */
const mapResults = (messages: ModelMessage[], rewrite: (part: ResultPart) => ResultPart): ModelMessage[] =>
  messages.map(message => {
    if (message.role !== 'tool' || !Array.isArray(message.content)) return message
    let changed = false
    const content = (message.content as unknown as ResultPart[]).map(part => {
      if (part?.type !== 'tool-result') return part
      const next = rewrite(part)
      if (next !== part) changed = true
      return next
    })
    return changed ? { ...message, content } as ModelMessage : message
  })

export type RemovedReason = 'cleared' | 'prefix-changed' | 'image-earlier' | 'image-unsupported'

/** What the next turn starts from (the conversation's toolContext): the last request's prefix hash and the ids cleared. */
export interface StepContextState { hash?: string, cleared: string[] }

/** As kept on the conversation: the step context's state, and the page's tool names of that last request. */
export interface ToolContext extends StepContextState { pageTools?: string }

/** The page's tool names as ToolContext keeps them: sorted, newline-joined. */
export const pageToolsKey = (tools: Array<{ name: string }>): string => tools.map(tool => tool.name).sort().join('\n')

/**
 * The turn's history as the previous turn's last request sent it, and, when the page's tools changed since (the person
 * navigated between turns), cleared there and then: before the turn's increment is folded from the history, so what
 * those results told of the page is told again (foldToldWithResults reads a placeholder as telling nothing). Cleared
 * at the first step instead, it would be lost for the turn. The first step's prefix then differs too, and clears
 * nothing more. `pageTools`: the page's tool names now, sorted, newline-joined; undefined without page tools.
 */
export const turnStartHistory = (messages: ModelMessage[], toolContext: ToolContext | undefined, pageTools: string | undefined, budget: number): { messages: ModelMessage[], prefixCleared: string[] } => {
  const carried = applyClearedIds(messages, toolContext?.cleared ?? [])
  if (toolContext?.pageTools === undefined || pageTools === undefined || toolContext.pageTools === pageTools) return { messages: carried, prefixCleared: [] }
  const decision = clearOldToolResults(carried, budget, { clearAtLeast: 0 })
  return decision.clear ? { messages: decision.history, prefixCleared: decision.clearedToolCallIds } : { messages: carried, prefixCleared: [] }
}

export interface StepContext {
  /**
   * `step`: the step these messages are for, from 1. `prefix`: the hash of what the request sends before them
   * (compaction-policy.ts `prefixHash`); a change from the previous request's clears the old tool results.
   */
  (messages: ModelMessage[], step?: number, prefix?: string): ModelMessage[]
  state: () => StepContextState
}

export const createStepContext = (
  budget: number,
  { imageInput, onRemoved, initial }: {
    imageInput: boolean
    onRemoved?: (toolCallId: string, reason: RemovedReason, step: number) => void
    /** The previous turn's state: its cleared ids are cleared again, so the history reads as the last request sent it. */
    initial?: StepContextState
  }
): StepContext => {
  const cleared = new Set<string>(initial?.cleared ?? [])
  let lastPrefix = initial?.hash
  let lastMessages: ModelMessage[] = []
  // The cleared ids re-applied to the tier-0 bounded messages; the placeholder depends on the bounded text only.
  const applyCleared = (bounded: ModelMessage[]) => cleared.size === 0
    ? bounded
    : mapResults(bounded, part => {
      if (!cleared.has(part.toolCallId)) return part
      // Any output shape: clearOldToolResults clears a json result too, from the same text.
      const text = toolResultText(part.output)
      // Already a placeholder: the turn's history wrote it (applyClearedIds); wrapped again, its size would change.
      if (isClearedToolResultText(text)) return part
      return { ...part, output: { type: 'text', value: clearedToolResultText(part.toolName, text.length, text) } }
    })
  // Each removal reported once, at the first step it applied: an image or a cleared result stays removed after.
  const reported = new Set<string>()
  const report = (toolCallId: string, reason: RemovedReason, step: number) => {
    const key = `${reason}:${toolCallId}`
    if (reported.has(key)) return
    reported.add(key)
    onRemoved?.(toolCallId, reason, step)
  }
  const context = (messages: ModelMessage[], step = 1, prefix?: string): ModelMessage[] => {
    const limited = limitModelImages(messages, { imageInput, onReplaced: (id, reason) => report(id, reason === 'earlier' ? 'image-earlier' : 'image-unsupported', step) })
    const bounded = mapResults(limited, part => {
      const text = textOf(part.output)
      if (text === undefined) return part
      const result = boundToolResult(text).result
      return result !== text ? { ...part, output: { type: 'text', value: result } } : part
    })
    // A PREFIX CHANGE sends the whole history uncached anyway: clearing then costs no cache write of its own, and
    // every later request reads a smaller prefix. All eligible results but the newest KEEP_TOOL_RESULTS, no minimum.
    if (prefix !== undefined) {
      const changed = lastPrefix !== undefined && prefix !== lastPrefix
      lastPrefix = prefix
      if (changed) {
        const decision = clearOldToolResults(applyCleared(bounded), budget, { clearAtLeast: 0 })
        if (decision.clear) for (const id of decision.clearedToolCallIds) { cleared.add(id); report(id, 'prefix-changed', step) }
      }
    }
    // Carried from the previous turn and not cleared again this turn: reported once, as cleared.
    for (const id of initial?.cleared ?? []) if (cleared.has(id) && hasResult(bounded, id)) report(id, 'cleared', step)
    const sticky = applyCleared(bounded)
    if (!budget) return sticky
    if (estimateModelFill(sticky) <= budget) return sticky
    // Decided on the UNCLEARED messages: clearing a placeholder again would rewrite its length.
    const decision = clearOldToolResults(bounded, budget)
    if (!decision.clear) return sticky
    for (const id of decision.clearedToolCallIds) { cleared.add(id); report(id, 'cleared', step) }
    return applyCleared(bounded)
  }
  // Only the ids still in the last request: one the recap now covers is gone for good, and the list stays bounded.
  const state = (): StepContextState => {
    const present = new Set(lastMessages.flatMap(message => message.role === 'tool' && Array.isArray(message.content)
      ? (message.content as unknown as ResultPart[]).filter(part => part?.type === 'tool-result').map(part => part.toolCallId)
      : []))
    return { ...(lastPrefix !== undefined ? { hash: lastPrefix } : {}), cleared: [...cleared].filter(id => present.has(id)) }
  }
  return Object.assign((messages: ModelMessage[], step?: number, prefix?: string) => { lastMessages = messages; return context(messages, step, prefix) }, { state })
}

const hasResult = (messages: ModelMessage[], toolCallId: string) => messages.some(message => message.role === 'tool' && Array.isArray(message.content) &&
  (message.content as unknown as ResultPart[]).some(part => part?.type === 'tool-result' && part.toolCallId === toolCallId))
