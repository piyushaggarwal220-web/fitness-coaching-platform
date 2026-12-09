import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getOrCreateConversation, sendChatMessage } from '@/lib/coach-chat'

export const PIYUSH_INITIAL_PLAN_DELIVERY_MESSAGE =
  'Hi, this is Piyush Aggarwal. Your initial plan is ready. This is not the final plan. If you want edits, tell me here. If you do not want any edits, start following the plan as soon as you can.'

/**
 * Post the initial plan-ready note into the client's coach chat (idempotent).
 * Used on every first coaching delivery so WhatsApp outages cannot hide the message.
 */
export async function ensurePiyushInitialPlanChatMessage(
  admin: SupabaseClient,
  input: { clientId: string; coachId: string }
): Promise<{ posted: boolean; error: string | null }> {
  const { data: coach } = await admin
    .from('coaches')
    .select('user_id')
    .eq('id', input.coachId)
    .maybeSingle()
  if (!coach?.user_id) {
    return { posted: false, error: 'Coach user missing for plan-ready chat message.' }
  }

  const { data: conversation, error: convError } = await getOrCreateConversation(
    admin,
    input.clientId
  )
  if (convError || !conversation) {
    return { posted: false, error: convError ?? 'Could not open conversation.' }
  }

  if (conversation.coach_id !== input.coachId) {
    await admin
      .from('coach_conversations')
      .update({ coach_id: input.coachId, updated_at: new Date().toISOString() })
      .eq('id', conversation.id)
  }

  const { data: existing } = await admin
    .from('conversation_messages')
    .select('id')
    .eq('conversation_id', conversation.id)
    .eq('sender_type', 'coach')
    .eq('content', PIYUSH_INITIAL_PLAN_DELIVERY_MESSAGE)
    .limit(1)
    .maybeSingle()

  if (existing) return { posted: false, error: null }

  const sent = await sendChatMessage(admin, {
    conversationId: conversation.id,
    senderType: 'coach',
    senderId: coach.user_id,
    content: PIYUSH_INITIAL_PLAN_DELIVERY_MESSAGE,
    notificationTitle: 'Your initial plan is ready',
  })
  if (sent.error) return { posted: false, error: sent.error }
  return { posted: true, error: null }
}
