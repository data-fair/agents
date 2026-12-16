/**
 * The conversation id in what a superadmin pastes to find a thread: a bare id, or a link a client sent — a
 * review page (`…/review/<id>`), an agent's page opened on a conversation (`…?conversation=<id>`, its
 * Conversations and History views) or a chat opened on one (`…?conversationId=<id>`). Undefined when there is
 * none, a malformed escape included: the caller says so rather than failing.
 */
export function conversationIdFromInput (input: string): string | undefined {
  const text = input.trim()
  if (!text) return undefined
  if (!/[/?=]/.test(text)) return text
  const found = /[?&]conversation(?:Id)?=([^&#]+)/.exec(text) ?? /\/review\/([^/?#]+)/.exec(text)
  if (!found) return undefined
  try {
    return decodeURIComponent(found[1])
  } catch {
    return undefined
  }
}
