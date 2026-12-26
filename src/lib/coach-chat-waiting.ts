import type { SupabaseClient } from '@supabase/supabase-js'
import { WORK_QUEUE_CHAT_VISIBLE_FROM_ISO } from '@/lib/coach-chat-attention'
import { fetchAllRows } from '@/lib/supabase/fetch-all-rows'

/**
 * When each waiting client first wrote without being read, keyed by conversation id.
 * Attention lists sort on this so a follow-up message does not cost a client their place.
 *
 * Only affects order. On failure callers fall back to last_message_at, so no chat is hidden.
 */
export async function loadWaitingSinceByConversation(
  supabase: SupabaseClient,
  coachId: string
): Promise<Map<string, string>> {
  const waitingSince = new Map<string, string>()
  const { data, error } = await fetchAllRows((from, to) =>
    supabase
      .from('conversation_messages')
      .select('conversation_id, created_at, coach_conversations!inner(coach_id)')
      .eq('coach_conversations.coach_id', coachId)
      .gt('coach_conversations.unread_by_coach', 0)
      .gte('coach_conversations.last_message_at', WORK_QUEUE_CHAT_VISIBLE_FROM_ISO)
      .eq('sender_type', 'client')
      .is('read_at', null)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to)
  )
  if (error) {
    console.error('[coach-chat] waiting-since lookup failed; using last message time', error)
  }
  // Oldest first, so the first row seen per conversation is its oldest unread message.
  for (const row of data) {
    const id = row.conversation_id as string
    if (!waitingSince.has(id)) waitingSince.set(id, row.created_at as string)
  }
  return waitingSince
}
