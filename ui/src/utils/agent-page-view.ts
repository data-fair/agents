/**
 * The agent page's views, held in its query so that each is deep-linkable through the host's frame.
 */
export type AgentPageView = 'chat' | 'conversation' | 'conversations' | 'history' | 'history-conversation' |
  'tasks' | 'task' | 'runs' | 'run' | 'profile' | 'memory' | 'configure'

type Query = Record<string, unknown>

/**
 * Who is looking: an organization admin, and whether the rollout gate lets them configure. And whether the
 * agent's memory is on: off, it has no memory view (its configuration's Memory tab still shows the store).
 */
export type AgentPageViewer = { isAdmin: boolean, canConfigure: boolean, memory: boolean }

// The memory too: what the agent remembers is what it may repeat to anyone it talks with.
const INSTRUCTOR_VIEWS = ['conversation', 'conversations', 'profile', 'memory']
const ADMIN_VIEWS = ['history', 'tasks', 'task', 'runs', 'run', 'configure']

/**
 * The view the query asks for, as this person may see it: an admin view asked by someone who is not an
 * admin of the agent's organization is the chat, the view everyone who reaches the page has. The profile
 * and the configuration are one place seen two ways: whoever can configure gets the configuration, anyone
 * else the profile.
 */
export const resolveView = (query: Query, viewer: AgentPageViewer): AgentPageView => {
  const view = query.view
  if (typeof view !== 'string') return 'chat'
  if (!INSTRUCTOR_VIEWS.includes(view) && !(viewer.isAdmin && ADMIN_VIEWS.includes(view))) return 'chat'
  if (view === 'conversation' && typeof query.conversation !== 'string') return 'chat'
  if (view === 'memory' && !viewer.memory) return 'chat'
  if (view === 'history' && typeof query.conversation === 'string') return 'history-conversation'
  if (view === 'run' && typeof query.run !== 'string') return 'runs'
  // the task form (a new task without `task`): whoever cannot write one reads the list
  if (view === 'task' && !viewer.canConfigure) return 'tasks'
  if (view === 'profile' && viewer.canConfigure) return 'configure'
  if (view === 'configure' && !viewer.canConfigure) return 'profile'
  return view as AgentPageView
}
