/**
 * Pure: the UI links a notification carries to an autonomous agent's page (ui/src/pages/[type]/[id]/agents/).
 * A run's link, `…/runs/<runId>`, is redirected by the agent page to its run view (`?view=run`), which
 * reads a task run and sends the reader of a conversation run on to its conversation's review. Links of
 * the earlier shape (`?tab=history&run=`) are redirected the same way.
 */
import type { AccountKeys } from '@data-fair/lib-express'

export const agentPageUrl = (siteUrl: string, owner: Pick<AccountKeys, 'type' | 'id'>, agentId: string) =>
  `${siteUrl.replace(/\/+$/, '')}/agents/${owner.type}/${owner.id}/agents/${agentId}`

export const agentRunUrl = (siteUrl: string, owner: Pick<AccountKeys, 'type' | 'id'>, agentId: string, runId: string) =>
  `${agentPageUrl(siteUrl, owner, agentId)}/runs/${runId}`
