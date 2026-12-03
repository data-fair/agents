/**
 * A run that needs follow-up: a task run that reported it needs attention, until an admin continues it in a
 * conversation or dismisses it (the API's open follow-up filter, api/src/tasks/service.ts).
 */
export const isOpenFollowUp = (run: any): boolean =>
  run?.kind === 'task' && run.outcome?.status === 'needs-attention' && !run.handled

/**
 * A reported outcome as people read it: a run needing attention is to follow up, then handled. Undefined
 * without an outcome.
 */
export const runOutcomeKey = (run: any): 'done' | 'nothing-to-do' | 'to-follow-up' | 'handled' | undefined => {
  const status = run?.outcome?.status
  if (!status) return undefined
  if (status === 'needs-attention') return run.handled ? 'handled' : 'to-follow-up'
  return status
}
