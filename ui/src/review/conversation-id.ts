/**
 * The conversation id in what a superadmin pastes to find a thread: a bare id, or a link a client sent — a
 * review page (`…/review/<id>`) or a chat opened on the conversation (`…?conversationId=<id>`).
 */
export function conversationIdFromInput (input: string): string | undefined {
  const text = input.trim()
  if (!text) return undefined
  if (!/[/?=]/.test(text)) return text
  const param = /[?&]conversationId=([^&#]+)/.exec(text)
  if (param) return decodeURIComponent(param[1])
  const review = /\/review\/([^/?#]+)/.exec(text)
  return review ? decodeURIComponent(review[1]) : undefined
}
