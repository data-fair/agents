/**
 * The shape the chat's history reads.
 *
 * Deliberately local to the UI rather than generated from the API's schemas: it is a projection of a
 * runtime response (`GET /conversations/:type/:id`), not a stored document, and the projection is the
 * contract — the UI never sees a conversation's full document through this route.
 */

/** One thread in the chat's history, newest first. */
export interface ConversationSummary {
  id: string
  agentId: string
  /** A date string for a thread the chat created; a caller-supplied title otherwise. */
  title?: string
  lastMessageAt?: string
  createdAt?: string
}
