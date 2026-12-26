/**
 * Attention surfaces (work queue, dashboard chat cards) ignore older unread backlog.
 * 1 Dec 2026 00:00 IST.
 */
export const WORK_QUEUE_CHAT_VISIBLE_FROM_ISO = '2026-11-30T18:30:00.000Z'

export function isWorkQueueChatVisibleAt(lastMessageAt: string | null | undefined): boolean {
  if (!lastMessageAt) return false
  const at = Date.parse(lastMessageAt)
  if (!Number.isFinite(at)) return false
  return at >= Date.parse(WORK_QUEUE_CHAT_VISIBLE_FROM_ISO)
}

export function coachClientDisplayName(
  name?: string | null,
  email?: string | null
): string {
  const trimmedName = name?.trim()
  if (trimmedName) return trimmedName
  const trimmedEmail = email?.trim()
  if (trimmedEmail) return trimmedEmail
  return 'A client'
}

/** Coach alerts must name the client. A bare "New client message" hides who wrote. */
export function coachClientMessageNotificationTitle(
  clientName: string,
  messageType: string | null | undefined
): string {
  if (messageType === 'voice') return `${clientName} sent a voice message`
  if (messageType === 'image') return `${clientName} sent a photo`
  return `${clientName} sent a message`
}
