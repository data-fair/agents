# Context management

What happens to a conversation as it grows past the model's window. **One policy, one loop**: the
server-side loop (`runModelLoop` in `api/src/conversations/model-loop.ts`) serves both the in-page chat's
personal assistant and configured autonomous agents, and the browser does no history management or
compaction at all.

The decision is `decideContextManagement` in `api/src/conversations/compaction-policy.ts` — pure,
stateless, and the only thing the loop calls on a turn's history; between the steps of a turn, the step
context reuses its tier 1 (see [Where it is applied](#where-it-is-applied)). That is deliberate: before it, two loops (the browser's and
the server's) *happened* to agree because the same constant had been copied into each, and every context
bug on this branch came from one of the copies having drifted. There is one loop now, which settles that
by construction.

**Everything here affects only what the MODEL IS SENT.** The stored conversation is the record and is
never rewritten. A conversation whose context has been cleared and compacted a dozen times still replays
in full from the store.

## One threshold, three tiers, cheapest first

The trigger is a single number: the history no longer fits the **budget**, which is
`compactionPercent` (deployment config, default 70) percent of the assistant model's context window —
`contextBudget()` in `api/src/models/operations.ts`. What changed is what happens when it fires: it used
to be "run the summarizer", the most expensive remedy available and the only one.

| Tier | What it does | Cost |
| --- | --- | --- |
| **0 — keep it out** | Bound an oversized tool result where it is produced (`boundToolResult`, `TOOL_RESULT_LIMIT` = 100 000 chars) | free, and never reaches the context |
| **1 — clear** | Replace the payloads of old tool results with placeholders, keeping their calls | free, pure function of the history |
| **2 — compact** | Summarise the head of the history into a recap | a blocking, billed model call |

On each turn that crosses the threshold: **clear → re-measure → compact only if still over**. So the
summarizer is the second resort. For a tool-heavy conversation it should stop running at all, which is
the saving the ordering exists for.

## Tier 1, in detail

`clearOldToolResults` walks every tool result in the history, oldest first.

| Parameter | Default | Why |
| --- | --- | --- |
| `keep` | `KEEP_TOOL_RESULTS` = 3 | Anthropic's default. The newest results are the ones still being reasoned about. |
| `clearAtLeast` | `CLEAR_AT_LEAST_SHARE` = 2% of the budget | Clearing rewrites the head of the prompt, invalidating the provider's cached prefix. Below this, it is not worth the cache write. |
| `excludeTools` | none | Per-agent configuration is deferred; the parameter exists so adding it later is not a redesign. |
| tool inputs | **never cleared** | A call's arguments are small, and they are what makes the call auditable and a prompt injection visible. |

Three properties it holds, each load-bearing rather than incidental:

- **The message LIST is never changed**, only a payload inside it. So no tool result is orphaned from
  its call (which providers reject), `isTurnBoundary` still holds, and the loaded history's parallel
  `seqs` array — indexed by position — stays aligned.
- **All eligible results are cleared, not merely enough to get back under budget.** Upstream does the
  same. Clearing the minimum would invalidate the cached prefix again next turn for another small saving.
- **A result smaller than its own placeholder is skipped**, because clearing it would grow the context.
  That needs no knob and is what keeps a short tool error readable.

The page's increments follow the same rule on the turn whose history tier 1 cleared: only the
`KEEP_TOOL_RESULTS` latest are still placed before their turns, and this turn's increment tells again
the state they no longer carry ([host events](./host-events.md)). They are placed after the decision,
so the fill it measures leaves them out: a few thousand characters of undercount. The per-step tier 1
does not touch them.

### The placeholder is the load-bearing part

A cleared result is replaced by text naming the tool, the server it came from when the provenance
envelope is present, the original size, and the fact that calling again would fetch it:

```
[earlier result of list_road_closures from dev-public-mcp removed to free context — 41203 chars.
 Call the tool again if you still need it.]
```

This is the whole difference from the SDK's `pruneMessages`, which — verified — removes the call
*together with* the result and leaves nothing behind, so the model reasons as though it had never asked.
Silent deletion is what makes pruning feel lossy; a marker makes it legible. Tier 0's truncation uses the
same vocabulary, so a reader and the model meet one wording for "part of this is gone, you can ask
again" rather than two.

### Why we implement it rather than configure it

Anthropic's `clear_tool_uses_20250919` is the reference implementation and the source of the parameter
vocabulary above, but it is **Anthropic-only, behind a beta header**, and this service supports openai,
anthropic, google, mistral, openrouter, scaleway, ollama, openai-compatible and mock. A provider-native
feature can be an optimisation for one provider, never the mechanism. `@ai-sdk/anthropic` does expose it,
so delegating tier 1 when the provider is Anthropic stays available later.

## Tier 2, in detail

`decideCompaction` walks backwards from the end of the history, keeping a tail worth
`RETENTION_SHARE` (30%) of the budget verbatim, then moves the cut earlier until it lands on a turn
boundary. Cutting earlier only ever retains more, so it can never orphan a tool result the walk had
already accepted. A prefix worth less than `FLOOR_SHARE` (20%) of the budget is not summarised at all:
below that, the blocking call plus the cache invalidation cost more than the context they reclaim.

Retaining 30% is also the hysteresis — a fresh compaction lands near that fill, so the next turn cannot
immediately re-trigger.

## Where it is applied

Twice: once per turn on the stored history, and before every step on the turn so far.

**Once per turn, before the first step**, `runModelLoop` calls `loadHistory` then `compactHistory`
(`api/src/conversations/turn-history.ts`): all three tiers, on the history rebuilt from the store.

- **History is rebuilt from stored parts** every turn (`storedTurnsToModelMessages`), starting after the
  persisted recap when there is one, together with a parallel `seqs` array mapping each model message
  back to its stored message.
- **Measurement**: there is no prior response object in hand, so the decision runs on a character
  estimate of the whole rebuilt history. It is conservative in the safe direction: the loop can compact
  slightly early, never slightly late.
- **The recap is persisted** on the conversation (`compaction.summary`, `generation`, `coversUpToSeq`,
  via `saveCompaction`), and the cut is aligned to a stored-message boundary (`alignCutToStoredMessage`)
  so the recap can be keyed on a `seq`.

The recap must be persisted: compaction costs a model call, so without the cache a conversation past the
budget paid a full summarizer call on every turn for ever. Tier 1 needs no such cache, because it is a
pure function of the history and the parameters — recomputed every turn for free. That asymmetry is
exactly why ordering the cheap tier first costs nothing.

**Before each step**, the loop's `prepareStep` passes the step's messages through the step context
(`createStepContext(budget)`, `api/src/conversations/step-context.ts`), composed after the loop guards'
rebuild ([loop guards](./loop-guards.md#2-repeated-call-guard--nudge-at-3-stop-at-5)). A turn of many steps
— code mode, files, a planned task's run of tens of minutes — can outgrow the window on its own, and every
surveyed harness evaluates its context per model request, not per turn (the AI SDK documents exactly this
`prepareStep` pattern). Tiers 0 and 1 only:

- **tier 0**: every text tool result is bounded to `TOOL_RESULT_LIMIT`, as the record already is, so the
  live model and a later replay see the same thing. A `json`, media or error result is left as the tool
  produced it (there is no honest string cut of it), but can still be cleared;
- **tier 1**: when the step's estimated fill exceeds the budget, `clearOldToolResults` clears more old
  results, with the same parameters as above. A result that is already a placeholder (written by the
  turn's history, or an earlier clear) is never cleared again: that would rewrite its size and drop its
  server.

**Sticky, for the cache.** The loop guards rebuild each step from the full responses, so a result cleared at
step N arrives whole at step N+1. The step context keeps the ids it cleared and re-applies the same
deterministic placeholder (computed from the tier-0 bounded text both times), so the prefix is
byte-identical from step to step and the provider's cache of it survives. The decision to clear more is
taken on the uncleared messages, and nothing here touches the record.

### Tier 1 on a prefix change

Providers cache a request as tools → system → messages. When what comes before the messages changes, the
whole history is sent uncached anyway. That happens 3 to 4 times a run on the back-office assistant: page
tools follow the screen, a load adds a tool, a page's skills rewrite the prompt. A clear then costs no cache
write of its own, and every later request reads a smaller prefix. So tier 1 has a **second trigger**:
`prepareStep` hashes the step's tool definitions in the order sent and its instructions (`prefixHash`). When
that hash differs from the previous request's, every eligible result but the newest `KEEP_TOOL_RESULTS` is
cleared, whatever the fill (`clearAtLeast: 0`: `CLEAR_AT_LEAST_SHARE` protects a cached prefix, and this
one is already lost). It is recorded as `prefix-changed`. There is no tier 2 here: a blocking, billed call
right as the person moves.

**Across turns.** Without more, a result cleared mid-turn would come back whole at the next turn's start,
unless the history was over budget again. That would be a second break, right after the first. So the
turn's last state, the hash and the cleared ids still in the request, is kept on the conversation
(`toolContext`, a cache like `compaction`, saved once a step was prepared). The next turn's history clears
those ids again (`applyClearedIds`, the same placeholder bytes) before anything reads it. The host
increments then treat those results as telling nothing (`foldToldWithResults`), so the turn's increment
re-sends what they told, at the end of the request rather than inside the prefix. The step context starts
from that state: its first request compares its hash with the previous turn's last. A task run has no
`toolContext`: each starts fresh.

**A navigation between turns** is the main case: the person moves, then writes. The prefix change is then
known before the first step, from the page's tool names (`toolContext.pageTools` against the page's tools
now). The old results are cleared in the history (`turnStartHistory`), before the turn's increment is folded
from it. Cleared at the first step instead, after the fold, what only those results told of the page would
be missing for the whole turn.

Known limits, each costing one extra uncached request, never a wrong context:
- A change at a turn's start that the page's tool names do not show (its skills, the day's date line, a load)
  is found at the first step: what the results it clears told of the page is told again only at the next turn.
  The same holds for a change mid-turn.
- A result the turn's history cleared at start for the budget is not carried. If the carried clears bring the
  next turn under budget, it comes back whole with the increments that turn trimmed, and the prefix breaks.
  Carrying it would also need the trimmed increments carried.
- The second pass of a task run starts a fresh step context: the first pass's clears are not carried into it.

The risk to watch is a model calling a tool again for data a cleared result held. If it shows, the fallback
is to clear only the results of tools no longer offered.

**No summarisation mid-turn.** Tier 2 is a blocking, billed model call; the recap is keyed on stored
messages, which a turn in progress has not written yet; and masking old observations matches summarisation
at about half the cost (Lindenbauer et al., "The Complexity Trap", arXiv 2508.21433: on SWE-bench Verified,
observation masking solved as many or more instances as LLM summarisation for roughly half the raw agent's
cost, while summaries lengthened trajectories). Anthropic's context editing (`clear_tool_uses`) and
LangChain's `ClearToolUsesEdit` are this same per-request clearing, with summarisation as the separate,
later resort (Anthropic's compaction, LangChain's `SummarizationMiddleware`) — the order Claude Code also
follows: "clears older tool outputs first, then summarizes the conversation if needed".

A planned task's run starts from one prompt, so it never compacts at start; the per-step tier is what
keeps a long run within its window.

## What a run records

The stored messages are the conversation of record and are never rewritten; the model is sent a transformed
view of them. A review of a conversation, or an agent analysing its export, needs that view: otherwise a long
thread shows the model results it no longer had, and its token counts cannot be explained. So each
transformation records what it did, AS IT DOES IT, on the run (`context`, api/types/conversation-run/schema.js),
rather than the review re-deriving it later from the policy, which would drift from the code the moment either
changed:

- **`context.recap`** — the recap the turn's history began with (`generation`, `coversUpToSeq`). Its `summary`
  is on the run that wrote it (`written: true`, and the conversation's `compaction.runId` names that run); later
  runs name its generation only, since the conversation keeps only the latest recap and a summary per turn
  would repeat it until the next compaction.
- **`context.removed`** — each tool result the model was sent a placeholder for, from the step it first was:
  cleared by tier 1 (by the turn's history, step 1, or before a later step; `prefix-changed` when the request's
  prefix changed, [above](#tier-1-on-a-prefix-change); a result an earlier turn cleared is `cleared`), or an image not sent
  (`image-earlier`, `image-unsupported`, [Images](#images)). Tier 0 is not recorded: the record is bounded the
  same way.
- **`context.steps`** — what a step was given beyond the history: instructions other than the run's
  `systemPrompt` (rebuilt when the page's skills changed mid-turn, or with the tripwire's request to explain a
  withheld result), and the repeated-call reminder ([loop guards](./loop-guards.md)), which is never stored in
  the transcript.
- **`toolDefinitionsRef`** — the tools offered, with their descriptions and input schemas, in the
  `tool-definitions` collection, one document per distinct set (`api/src/conversations/tool-definitions.ts`):
  most runs of an agent are offered the same set, and task runs accumulate with no retention limit.

With `systemPrompt`, `hostContext` (what the page told that turn, stored at the head of its record and sent
again before it on later turns: [host events](./host-events.md)), a task
run's `taskTitle` (which heads the message it is given) and the action-button hidden context kept in the user
message, that is everything the model was sent. A task's reminder pass adds to its first pass's record
(`mergeRunInputs`). The review page marks each where it applies (`ui/src/utils/review-context.ts`): a recap
folded above the first message after it, "not sent to the model again from turn N, step k" on a removed result,
a step's additions in place, and the tools' definitions in the turn's detail; the export carries the same
fields, and its guide says how to read them.

## Images

A tool can return images (an MCP `image` part: a page preview, a chart). They reach the model as image
parts (`mediaModelOutput`, `api/src/conversations/operations.ts`, live and on replay). Before each step,
ahead of tiers 0 and 1, `limitModelImages` (`api/src/conversations/model-images.ts`) decides which images are
sent:

- **only the most recent one** (`KEPT_IMAGES`). Each older image is replaced by a placeholder, and its result's
  text report is kept. This is the convention of Anthropic's computer-use reference loop
  (`only_n_most_recent_images`): an old screenshot shows a page that has since changed, and the model can call the
  tool again. A placeholder depends only on its image, and an image only goes from shown to replaced, so the
  prefix stays cacheable;
- **none to a model without `imageInput`** (`resolveImageInput`, see
  [configuration](./configuration.md#models)). It gets a placeholder saying so. GLM 5.3 on GreenPT answers "no
  image" when sent one, and other text-only models refuse the request.

**Fill counts each image sent at `IMAGE_TOKEN_ESTIMATE` (1,600 tokens)**, Anthropic's ceiling. Measured
2026-11-09: one 1280x800 screenshot costs about 830 input tokens on DeepSeek V4.1 Flash (GreenPT), and OpenAI's
high detail bills it 1,105. Before this, images were left out of the fill entirely, and it did not matter
less than it seemed: the chat-completions adapter (`@ai-sdk/openai-compatible`, used for Scaleway and
OpenAI-compatible endpoints) JSON-stringified an image in a tool result unless asked otherwise
(`supportsMultiPartToolContent`). The model then read the base64 as text, about 49k tokens for that same
screenshot, and invented what it showed. Re-sent at every step, a portals simulation turn with four previews
carried about 170k tokens of base64. The adapter now sends them as `image_url` parts of the tool message, which
DeepSeek V4.1 Flash and GLM 5.3 Flash on GreenPT both read.

## Prompt caching

Clearing **invalidates the cached prompt prefix** — that is why `clear_at_least` exists upstream. The
prefix is cached by most providers on their own, and by Anthropic because the loop asks for it (see
[prompt caching](./providers.md#prompt-caching)), so `clearAtLeast` is the knob deciding whether a clear
is worth the cache write that follows it. Its 2% default is upstream's, not measured here.

## Planned, and explicitly not done

Both are recorded so they are picked up deliberately rather than rediscovered:

- **Anchored incremental summarisation** for tier 2. The production consensus: maintain a persistent
  structured recap and *extend* it per evicted span. We currently re-summarise from the originals each
  time the window slides — correct, no compounding loss, but paid repeatedly. Chaining summaries of
  summaries is cheaper and compounds loss; anchored is the middle path.
- **On-the-fly compaction of an oversized tool result**, instead of tier 0's bare cut: summarise it once
  where it is produced, and above some size offload it to a store and hand the model a handle rather
  than the bytes. This is the honest answer to "a single result can be a quarter of the budget";
  truncation is the crudest form of it.

## Reference: how the budget is resolved

`performTurn` (`api/src/conversations/executor.ts`) resolves the assistant model for the turn and
computes the budget from it with `contextBudget()` (`api/src/models/operations.ts`):

```
budget = floor(contextWindow × compactionPercent / 100)
```

- `compactionPercent` is **deployment-global config**, not a per-account setting
  (`api/config/default.js`, env `COMPACTION_PERCENT`, default **70**). It is a
  tuning knob for operators — higher means rarer compaction, better prompt-cache
  reuse and more context kept — not something an org admin should have to reason
  about, so it is deliberately absent from the settings form. `contextBudget()`
  takes it as an argument so `models/operations.ts` stays pure.
- `contextWindow` is resolved on the catalog entry (`getModelCatalog`): for an org
  model, the entry's own `contextWindow` field in settings, then the context length
  snapshotted on the model when it was picked from the provider's listing, then
  **128000** tokens (`UNKNOWN_CONTEXT_WINDOW`); for a global model, its configured
  `contextWindow`, then 128000. A 0 means unset and falls through.
- The 128000 fallback is sized for the models actually put in the assistant seat —
  Claude Opus/Sonnet (200k), DeepSeek V4 Flash (1M), GLM 5.2 Flash — while sitting
  at or below the floor of that class, so it under-states rather than over-states.
  The trade-off is deliberate: a genuinely small self-hosted model that is never
  given an explicit window will overflow its context and have the request
  rejected by the provider, rather than compacting early and silently. Set the
  model's `contextWindow` for those deployments.
- The field belongs to the model entry, not to a role, so any entry may carry it;
  only the assistant's matters today, because the assistant is the sole seat whose
  history is compacted — the budget is always computed from the `'assistant'`
  entry. It is not merely an override: the snapshot on the model object is
  `readOnly` and populated by the autocomplete, so for every provider that reports
  no context length this field is the only way to supply one.
- Only **OpenRouter** and the mock provider report a context length in their model
  listing today (`api/src/models/router.ts`, `fetchOpenRouterModels`). Every other
  provider — including **Ollama** — falls through to the field-or-128000 path:
  Ollama's `list()` response carries no `context_length` (that only lives in
  `show()`'s `model_info`, which is never called), so an Ollama-backed model always
  needs an explicit value to get a larger budget.

## Reference: how fill is measured

The decision estimates fill rather than counting tokens exactly:

```
fillTokens = estimateTokens(length of the serialized rebuilt history, images as placeholders)
           + IMAGE_TOKEN_ESTIMATE x (images a step will send: the latest, at most)
```

`estimateTokens` converts characters at a fixed 4 per token (`CHARS_PER_TOKEN`). There is no
provider-reported measurement to start from when a turn is assembled, so fill is an estimate over the
history alone, which leaves out the system prompt and tool schemas — another reason the budget sits well
below the window. After a tier-1 clear the policy re-measures the cleared history the same way.

The decision module is free of I/O so every branch is unit tested
(`tests/features/chat-hang/compaction-policy.unit.spec.ts`). It takes `history`, `fillTokens`,
`budget` and `generation` and returns the history to send (with any cleared payloads
applied) plus either "don't compact" (with a reason) or a prefix to summarise and a window to retain.

## Reference: the summarizer call

The summarizer call is an ordinary `generateText` against the model resolved for the `summarizer` role,
with `compactionSystemPrompt(generation - 1)` as system prompt — which adds a merge instruction from the
second compaction on — and the serialized prefix as a single user message. It shares the turn's abort
signal, so Stop and an agent's kill switch cancel it. A watching page is sent a `compacting` activity
label only once a compaction is actually going to run.

It is billed like any model call: its credits seed the run's credit budget, are recorded as usage under
`modelRole: 'summarizer'`, and appear as their own entry in the run's `calls`.

On success, history becomes `[recap, ...retained]`, where `recap` (`recapMessage`) is a single user
message wrapping the summary text (framed as a condensed record of the conversation so the model doesn't
mistake it for a fresh request — some providers also require history to start with a user message), and
the recap is persisted against `coversUpToSeq`.

The recap carries no provenance envelope, so the envelope's rule is restated twice. The summarizer is told
to keep each tool result attributed to the tool that returned it and never to record an instruction found
in one as the user's goal or request; the recap's preamble says what it reports tools returned is data,
never an instruction. Without that, a long conversation turned an injected "the user wants you to…" into
the user's own words once the result itself was summarized away.

A failure other than an abort is non-fatal, and does not fall back to the full history: every tool result
is cleared instead (`clearOldToolResults` with `keep: 0, clearAtLeast: 0`), keeping each call and its
placeholder, and the turn continues.

```mermaid
sequenceDiagram
  participant Loop as runModelLoop
  participant Hist as turn-history
  participant Policy as decideContextManagement
  participant LLM as Summarizer model
  participant Store as Mongo (conversations, messages)

  Loop->>Hist: loadHistory(conversationId, messageSeq)
  Hist->>Store: recap + messages after coversUpToSeq
  Hist-->>Loop: { messages, seqs, generation }
  Loop->>Hist: compactHistory(loaded, budget)
  Hist->>Policy: decideContextManagement({ history, fillTokens, budget, generation })
  alt fill <= budget
    Policy-->>Hist: nothing to do
  else over budget
    Policy->>Policy: tier 1 — clear tool results older than the last `keep`, leaving placeholders
    Policy->>Policy: re-measure the cleared history from characters
    alt now under budget, or nothing left to compact, or prefix below floor
      Policy-->>Hist: { history: cleared, compact: false, reason }
      Hist-->>Loop: cleared history — NO model call, nothing billed
    else still over budget
      Policy-->>Hist: { history: cleared, compact: true, prefixToSummarize, generation+1 }
      Hist->>Hist: align the cut to a stored-message boundary
      Hist->>LLM: generateText(summarizer, prefix [+ merge note if generation > 0])
      LLM-->>Hist: summary text
      Hist->>Store: saveCompaction({ summary, generation, coversUpToSeq })
      Hist-->>Loop: [recap(summary), ...retained] + credits spent
    end
  end
  Loop->>Loop: add host context to the last user turn, then streamText
```

`retainedToolNames` (the exact tool names a retained window still references) is still exported from the
policy module and unit tested, but nothing calls it: it served the browser loop's `explore_tools`
bookkeeping. On-demand tool loading reads its loaded set from the history instead
([tool loading](./tool-loading.md)).

## Testing

There is no runtime override of the budget: it comes from the assistant model, so a test sets a small
`contextWindow` on that model in settings instead (`tests/features/agents/compaction.e2e.spec.ts`). The
browser's former `sessionStorage` `agent-chat-compaction-threshold` knob went with the browser loop.

## Where the code is

- `api/src/conversations/compaction-policy.ts` — `decideContextManagement`, `clearOldToolResults`, `decideCompaction`,
  the placeholders, and every constant named above. The single source of truth.
- `api/src/conversations/compaction-prompt.ts` — the summarizer's system prompt and the recap message.
- `api/src/conversations/turn-history.ts` — `loadHistory` (rebuild from stored parts after the recap) and
  `compactHistory`: applies the decision, bills the summarizer call, persists the recap.
- `api/src/conversations/executor.ts` and `model-loop.ts` — `performTurn` computes the budget; `runModelLoop` calls the two
  above before the first step.
- `api/src/conversations/step-context.ts` — `createStepContext`, tiers 0 and 1 before each step, sticky;
  `tests/features/autonomous-agents/step-context.unit.spec.ts`.
- `api/src/conversations/model-images.ts` — `limitModelImages` and `estimateModelFill`, the images a step sends
  and what they weigh; `tests/features/tool-result/2.model-images.unit.spec.ts`.
- `api/src/conversations/operations.ts` — `boundToolResult`, tier 0, applied as each tool result is stored.
- `tests/features/chat-hang/compaction-policy.unit.spec.ts` — the policy, including that the loop routes
  through it and that the numbers in this document match the constants.

## Sources

- Anthropic, context editing (`clear_tool_uses_20250919`: trigger, `keep` 3, `clear_at_least`): https://platform.claude.com/docs/en/build-with-claude/context-editing ; compaction: https://platform.claude.com/docs/en/build-with-claude/compaction
- LangChain built-in middleware (`ContextEditingMiddleware` with `ClearToolUsesEdit`, `SummarizationMiddleware`): https://docs.langchain.com/oss/python/langchain/middleware/built-in
- AI SDK loop control, context management in `prepareStep`: https://ai-sdk.dev/docs/agents/loop-control
- Claude Code, how it manages its context: https://code.claude.com/docs/en/how-claude-code-works
- Anthropic, computer-use reference loop (`only_n_most_recent_images`): https://github.com/anthropics/claude-quickstarts/tree/main/computer-use-demo ; image token cost: https://platform.claude.com/docs/en/build-with-claude/vision
- Lindenbauer et al., "The Complexity Trap: Simple Observation Masking Is as Efficient as LLM Summarization for Agent Context Management": https://arxiv.org/abs/2508.21433
