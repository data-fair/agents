/**
 * Pure: the UI links a notification carries to an autonomous agent's page (ui/src/pages/[type]/[id]/agents/),
 * straight to the view they are about (`?view=…`, ui/src/utils/agent-page-view.ts). A run's view reads a task
 * run and sends the reader of a conversation run on to its conversation's review.
 */
import type { AccountKeys } from '@data-fair/lib-express'

export const agentPageUrl = (siteUrl: string, owner: Pick<AccountKeys, 'type' | 'id'>, agentId: string) =>
  `${siteUrl.replace(/\/+$/, '')}/agents/${owner.type}/${owner.id}/agents/${agentId}`

export const agentRunUrl = (siteUrl: string, owner: Pick<AccountKeys, 'type' | 'id'>, agentId: string, runId: string) =>
  `${agentPageUrl(siteUrl, owner, agentId)}?view=run&run=${encodeURIComponent(runId)}`

export const agentTasksUrl = (siteUrl: string, owner: Pick<AccountKeys, 'type' | 'id'>, agentId: string) =>
  `${agentPageUrl(siteUrl, owner, agentId)}?view=tasks`
