/**
 * The agent page's views, held in its query so that each is deep-linkable through the host's frame.
 */
export type AgentPageView = 'chat' | 'conversation' | 'conversations' | 'tasks' | 'runs' | 'run' | 'profile' | 'configure'

type Query = Record<string, unknown>

const INSTRUCTOR_VIEWS = ['conversation', 'conversations', 'profile']
const ADMIN_VIEWS = ['tasks', 'runs', 'run', 'configure']

/**
 * The view the query asks for, as this person may see it: an admin view asked by someone who is not an
 * admin of the agent's organization is the chat, the view everyone who reaches the page has.
 */
export const resolveView = (query: Query, isAdmin: boolean): AgentPageView => {
  const view = query.view
  if (typeof view !== 'string') return 'chat'
  if (!INSTRUCTOR_VIEWS.includes(view) && !(isAdmin && ADMIN_VIEWS.includes(view))) return 'chat'
  if (view === 'conversation' && typeof query.conversation !== 'string') return 'chat'
  if (view === 'run' && typeof query.run !== 'string') return 'runs'
  return view as AgentPageView
}
