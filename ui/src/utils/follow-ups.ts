/**
 * A run that needs follow-up: a task run that reported it needs attention, until an admin continues it in a
 * conversation or dismisses it (the API's open follow-up filter, api/src/tasks/service.ts).
 */
export const isOpenFollowUp = (run: any): boolean =>
  run?.kind === 'task' && run.outcome?.status === 'needs-attention' && !run.handled
