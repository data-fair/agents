/**
 * The host's breadcrumbs for each view of an agent's page: `Agents › <agent> › <view> › <item>`, every level a
 * link but the last. They are HOST routes: data-fair frames the account page at /agents-activity and an agent's
 * page at /agents-activity/agents/<id>, a view adding its query.
 */
import type { AgentPageView } from './agent-page-view.ts'

export type Crumb = { text: string, to?: string }

export type CrumbLabels = {
  agents: string
  conversations: string
  history: string
  tasks: string
  runs: string
  profile: string
  memory: string
  configure: string
}

export const agentHostPath = (agentId: string) => `/agents-activity/agents/${encodeURIComponent(agentId)}`

/** The level each view hangs under, and the view a click on that level opens. */
const PARENT: Partial<Record<AgentPageView, { label: keyof CrumbLabels, view: string }>> = {
  conversation: { label: 'conversations', view: 'conversations' },
  'history-conversation': { label: 'history', view: 'history' },
  task: { label: 'tasks', view: 'tasks' },
  run: { label: 'runs', view: 'runs' }
}

export const agentPageCrumbs = (opts: {
  view: AgentPageView
  agentId: string
  agentTitle: string
  /** The Agents level links to the account page, which is for admins. */
  isAdmin: boolean
  labels: CrumbLabels
  /** The open item of a view that shows one (a conversation, a task, a run): its title, or its date. */
  item?: string
}): Crumb[] => {
  const { view, agentId, agentTitle, isAdmin, labels, item } = opts
  const base = agentHostPath(agentId)
  const crumbs: Crumb[] = [isAdmin ? { text: labels.agents, to: '/agents-activity' } : { text: labels.agents }]
  if (view === 'chat') return [...crumbs, { text: agentTitle }]
  crumbs.push({ text: agentTitle, to: base })
  const parent = PARENT[view]
  if (parent) {
    crumbs.push({ text: labels[parent.label], to: `${base}?view=${parent.view}` })
    // Until the item is read, its parent is the last level.
    if (!item) return crumbs.map((crumb, i) => i === crumbs.length - 1 ? { text: crumb.text } : crumb)
    return [...crumbs, { text: item }]
  }
  const label = view === 'configure' ? labels.configure : labels[view as keyof CrumbLabels]
  return [...crumbs, { text: label }]
}
