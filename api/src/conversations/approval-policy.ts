/**
 * operations-style module: pure, no #mongo / #config.
 *
 * The approval routes of a configured autonomous agent: which of its catalog tools the reviewer judges
 * alone, and which it judges before a person decides (api/src/approval-review). Keyed on the class an MCP
 * tool declares through its annotations, so the rule keeps holding as the catalog grows — "never call
 * anything destructive without asking" is not expressible per tool name.
 */
import type { ToolSet } from './operations.ts'
import { routeFor, type ApprovalClass, type ApprovalRoutes, type ReviewRoute } from '@agents/shared/approval-policy'

export { routeFor, type ApprovalClass, type ApprovalRoutes, type ReviewRoute }

/** `destructiveHint` wins over a contradictory `readOnlyHint`; no annotation at all is a write. */
export const classifyTool = (annotations?: Record<string, unknown>): ApprovalClass => {
  if (annotations?.destructiveHint === true) return 'destructive'
  if (annotations?.readOnlyHint === true) return 'readOnly'
  return 'write'
}

/**
 * The tool set the model is offered under the routes: no tool is ever removed here. Every tool that is not
 * a read is marked `review` (the turn's review gate judges it before it runs); a `reviewer+person` one also
 * sets the AI SDK's `needsApproval`, so an unattended run and its scripts — where no person can decide — keep
 * excluding it (unattended, codeCallable); a chat's script pauses on it for the person. A read is left exactly as it was.
 */
export const applyApprovalPolicy = (tools: ToolSet, routes?: Partial<ApprovalRoutes>): ToolSet => {
  const gated: ToolSet = {}
  for (const [name, sourced] of Object.entries(tools)) {
    const cls = classifyTool(sourced.annotations)
    const route = routeFor(cls, routes)
    if (!route) {
      gated[name] = sourced
      continue
    }
    gated[name] = {
      ...sourced,
      // a call of it whose change its server states is destructive takes this route (a form save that publishes)
      review: { route, cls, kind: 'action', destructiveRoute: routeFor('destructive', routes)! },
      ...(route === 'reviewer+person' ? { tool: { ...sourced.tool, needsApproval: true } } : {})
    }
  }
  return gated
}

/** A WebMCP page tool editing a form (`form_` prefix): never part of the read-only MCP offer. */
export const isFormEditorTool = (name: string): boolean => name.startsWith('form_')

/**
 * The personal assistants' MCP tools: reads only, anonymous or not. The assistant never writes on its own
 * and no approval card exists for it: the person saves forms themselves. A tool is kept only when it is
 * annotated `readOnlyHint: true` without `destructiveHint` (destructive wins); a form editor tool is dropped.
 */
export const assistantReadOnlyTools = (tools: ToolSet): ToolSet =>
  Object.fromEntries(Object.entries(tools).filter(([name, sourced]) =>
    !isFormEditorTool(name) && classifyTool(sourced.annotations) === 'readOnly'))

/**
 * The tool set of an UNATTENDED turn (a planned task's run): every tool needing approval is dropped,
 * whatever made it so — the routes (applyApprovalPolicy) or the tool itself (a service tool's own
 * `needsApproval`). Nobody is there to decide, so a gated call could only end the turn on a card no one
 * will ever see. The reviewer-routed tools stay: the reviewer decides them alone.
 */
export const unattended = (tools: ToolSet): ToolSet =>
  Object.fromEntries(Object.entries(tools).filter(([, sourced]) => !sourced.tool.needsApproval))
