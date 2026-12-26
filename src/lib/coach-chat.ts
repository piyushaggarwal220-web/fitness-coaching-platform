import type { SupabaseClient } from '@supabase/supabase-js'
import { autoAssignCoachToClient } from '@/lib/coach-assignment'
import { isCheckinSystemMessage } from '@/lib/checkin-chat'
import { buildPlanSlugByClient } from '@/lib/client-plan-tier'
import type { AccessSource } from '@/lib/entitlements'
import {
  coachClientDisplayName,
  coachClientMessageNotificationTitle,
  isWorkQueueChatVisibleAt,
} from '@/lib/coach-chat-attention'
import { loadWaitingSinceByConversation } from '@/lib/coach-chat-waiting'
import { isTrialClientHiddenFromCoaches } from '@/lib/coach-roster-visibility'
import {
  formatNextCoachWorkingHours,
  getCoachWorkingHoursStatus,
} from '@/lib/coach-working-hours'
import { sendNotification } from '@/lib/notifications/dispatcher'
import { createAdminClient } from '@/lib/supabase/admin'
import { fetchAllRows } from '@/lib/supabase/fetch-all-rows'
import type {
  CoachConversation,
  ConversationMessage,
  ConversationStatus,
  MessageSender,
  MessageType,
} from '@/types/database'

async function loadClientDisplayName(clientId: string): Promise<string> {
  const admin = createAdminClient()
  const { data } = await admin
    .from('profiles')
    .select('name, email')
    .eq('id', clientId)
    .maybeSingle()
  return coachClientDisplayName(data?.name, data?.email)
}

function messagePreview(
  messageType: MessageType,
  content?: string | null
): string {
  if (messageType === 'voice') return 'Voice message'
  if (messageType === 'image') return 'Photo'
  if (messageType === 'system') return content?.slice(0, 120) ?? 'System message'
  return content?.slice(0, 120) ?? 'Message'
}

async function insertSystemMessage(
  conversationId: string,
  content: string,
  options?: { incrementCoachUnread?: boolean }
): Promise<void> {
  const admin = createAdminClient()
  const now = new Date().toISOString()
  const { data: conversation } = options?.incrementCoachUnread
    ? await admin
        .from('coach_conversations')
        .select('client_id')
        .eq('id', conversationId)
        .single()
    : { data: null }

  await admin.from('conversation_messages').insert({
    conversation_id: conversationId,
    sender_type: (options?.incrementCoachUnread ? 'client' : 'system') as MessageSender,
    sender_id: options?.incrementCoachUnread ? conversation?.client_id ?? null : null,
    message_type: 'system' as MessageType,
    content,
    created_at: now,
  })
}

async function syncConversationCoach(
  supabase: SupabaseClient,
  conversation: CoachConversation,
  clientId: string
): Promise<CoachConversation> {
  const { data: profile } = await supabase
    .from('profiles')
    .select('coach_id')
    .eq('id', clientId)
    .maybeSingle()

  const assignedCoachId = profile?.coach_id
  if (!assignedCoachId || assignedCoachId === conversation.coach_id) {
    return conversation
  }

  const { data: updated, error } = await supabase
    .from('coach_conversations')
    .update({
      coach_id: assignedCoachId,
      updated_at: new Date().toISOString(),
    })
    .eq('id', conversation.id)
    .select()
    .single()

  if (error || !updated) return conversation

  await insertSystemMessage(
    conversation.id,
    'Your conversation has been transferred to your assigned coach.'
  )

  return updated as CoachConversation
}

export type CoachConversationListItem = CoachConversation & {
  profiles: { name: string | null; email: string | null } | null
  /** Latest purchased plan slug, used to colour rows by commitment length. */
  plan_slug: string | null
  /** Distinguishes paying clients from enrollment-code seats. */
  access_source: AccessSource | null
  /** Oldest unread client message; null when nothing recent is unread. */
  waiting_since: string | null
}

/** Service-role list of open conversations for a coach (used by coach portal APIs). */
export async function listCoachConversations(
  coachId: string
): Promise<{ data: CoachConversationListItem[] | null; error: string | null }> {
  const admin = createAdminClient()
  const conversationsResult = await fetchAllRows((from, to) =>
    admin
      .from('coach_conversations')
      .select('*')
      .eq('coach_id', coachId)
      .neq('status', 'closed')
      .order('last_message_at', { ascending: false, nullsFirst: false })
      .order('id', { ascending: true })
      .range(from, to)
  )

  if (conversationsResult.error) {
    return { data: null, error: conversationsResult.error }
  }

  const rows = conversationsResult.data as CoachConversation[]
  if (rows.length === 0) {
    return { data: [], error: null }
  }

  // Do not put every client id into one `.in()` URL. That request is already
  // rejected for this roster, so the chat list fails and unread names never show.
  const [profilesResult, purchasesResult, waitingSinceByConversation] = await Promise.all([
    fetchAllRows((from, to) =>
      admin
        .from('profiles')
        .select('id, name, email, access_source')
        .eq('coach_id', coachId)
        .order('id', { ascending: true })
        .range(from, to)
    ),
    // Plan length lives on purchases; redemptions land as `redeemed` rows.
    fetchAllRows((from, to) =>
      admin
        .from('purchases')
        .select('user_id, plan_slug, status, created_at, profiles!inner(coach_id)')
        .eq('profiles.coach_id', coachId)
        .in('status', ['captured', 'redeemed'])
        .order('created_at', { ascending: false })
        .range(from, to)
    ),
    loadWaitingSinceByConversation(admin, coachId),
  ])

  const { data: profiles, error: profileError } = profilesResult
  if (profileError) {
    return { data: null, error: profileError }
  }

  const profileById = new Map(
    (profiles ?? []).map((profile) => [
      profile.id as string,
      {
        name: (profile.name as string | null) ?? null,
        email: (profile.email as string | null) ?? null,
        accessSource: (profile.access_source as AccessSource | null) ?? null,
      },
    ])
  )
  const planSlugByClient = buildPlanSlugByClient(purchasesResult.data)

  const listed = rows.flatMap((row) => {
    const profile = profileById.get(row.client_id) ?? null
    if (
      isTrialClientHiddenFromCoaches({
        email: profile?.email,
        access_source: profile?.accessSource,
      })
    ) {
      return []
    }
    return [
      {
        ...row,
        profiles: profile ? { name: profile.name, email: profile.email } : null,
        plan_slug: planSlugByClient.get(row.client_id) ?? null,
        access_source: profile?.accessSource ?? null,
        waiting_since: waitingSinceByConversation.get(row.id) ?? null,
      },
    ]
  })

  // Recent unread first; pre-cutoff unread is not treated as attention backlog.
  listed.sort((a, b) => {
    const aUnread =
      (a.unread_by_coach ?? 0) > 0 && isWorkQueueChatVisibleAt(a.last_message_at) ? 1 : 0
    const bUnread =
      (b.unread_by_coach ?? 0) > 0 && isWorkQueueChatVisibleAt(b.last_message_at) ? 1 : 0
    if (aUnread !== bUnread) return bUnread - aUnread
    const aTime = Date.parse(a.last_message_at ?? '') || 0
    const bTime = Date.parse(b.last_message_at ?? '') || 0
    return bTime - aTime
  })

  return { data: listed, error: null }
}

export async function getOrCreateConversation(
  supabase: SupabaseClient,
  clientId: string
): Promise<{ data: CoachConversation | null; error: string | null; isNew: boolean }> {
  const { data: existing, error: existingError } = await supabase
    .from('coach_conversations')
    .select('*')
    .eq('client_id', clientId)
    .neq('status', 'closed')
    .maybeSingle()

  if (existingError) {
    return { data: null, error: existingError.message, isNew: false }
  }

  if (existing) {
    const synced = await syncConversationCoach(
      supabase,
      existing as CoachConversation,
      clientId
    )
    return { data: synced, error: null, isNew: false }
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('coach_id')
    .eq('id', clientId)
    .maybeSingle()

  let coachId = profile?.coach_id ?? null

  if (!coachId) {
    const admin = createAdminClient()
    const assigned = await autoAssignCoachToClient(clientId, admin)
    if (assigned.error || !assigned.coachId) {
      return { data: null, error: assigned.error ?? 'No coach available.', isNew: false }
    }
    coachId = assigned.coachId
  }

  const now = new Date().toISOString()

  const { data: conversation, error } = await supabase
    .from('coach_conversations')
    .insert({
      client_id: clientId,
      coach_id: coachId,
      status: 'connecting' as ConversationStatus,
      created_at: now,
      updated_at: now,
    })
    .select()
    .single()

  if (error) {
    if (error.code === '23505') {
      const { data: raced } = await supabase
        .from('coach_conversations')
        .select('*')
        .eq('client_id', clientId)
        .neq('status', 'closed')
        .maybeSingle()
      if (raced) {
        return { data: raced as CoachConversation, error: null, isNew: false }
      }
    }
    return { data: null, error: error.message ?? 'Failed to start conversation.', isNew: false }
  }

  if (!conversation) {
    return { data: null, error: 'Failed to start conversation.', isNew: false }
  }

  await insertSystemMessage(conversation.id, 'Connecting you with your coach...')

  const { data: coach } = await supabase
    .from('coaches')
    .select('user_id, name')
    .eq('id', coachId)
    .maybeSingle()

  const coachName = coach?.name ?? 'Your coach'

  await supabase
    .from('coach_conversations')
    .update({
      status: 'active',
      last_message_preview: `${coachName} has joined the conversation.`,
      updated_at: new Date().toISOString(),
    })
    .eq('id', conversation.id)

  await insertSystemMessage(
    conversation.id,
    `${coachName} has joined the conversation.`
  )

  if (coach?.user_id) {
    const clientName = await loadClientDisplayName(clientId)
    await sendNotification({
      userId: coach.user_id,
      type: 'unread_chat',
      title: `${clientName} started a conversation`,
      body: `${clientName} has started a conversation with you.`,
      actionUrl: `/coach/chat/${conversation.id}`,
    })
  }

  const updated = {
    ...conversation,
    status: 'active' as ConversationStatus,
    last_message_preview: `${coachName} has joined the conversation.`,
  }
  return { data: updated as CoachConversation, error: null, isNew: true }
}

/**
 * Coach-initiated get-or-create: only for clients assigned to this coach.
 * Does not auto-assign a different coach.
 */
export async function getOrCreateConversationForCoach(
  supabase: SupabaseClient,
  coachId: string,
  clientId: string
): Promise<{ data: CoachConversation | null; error: string | null; isNew: boolean }> {
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('id, coach_id')
    .eq('id', clientId)
    .maybeSingle()

  if (profileError) {
    return { data: null, error: profileError.message, isNew: false }
  }
  if (!profile) {
    return { data: null, error: 'Client not found.', isNew: false }
  }
  if (profile.coach_id !== coachId) {
    return { data: null, error: 'Client is not assigned to you.', isNew: false }
  }

  const { data: existing, error: existingError } = await supabase
    .from('coach_conversations')
    .select('*')
    .eq('client_id', clientId)
    .neq('status', 'closed')
    .maybeSingle()

  if (existingError) {
    return { data: null, error: existingError.message, isNew: false }
  }

  if (existing) {
    const synced = await syncConversationCoach(
      supabase,
      existing as CoachConversation,
      clientId
    )
    if (synced.coach_id !== coachId) {
      return { data: null, error: 'Conversation belongs to another coach.', isNew: false }
    }
    return { data: synced, error: null, isNew: false }
  }

  const now = new Date().toISOString()
  const { data: conversation, error } = await supabase
    .from('coach_conversations')
    .insert({
      client_id: clientId,
      coach_id: coachId,
      status: 'connecting' as ConversationStatus,
      created_at: now,
      updated_at: now,
    })
    .select()
    .single()

  if (error) {
    if (error.code === '23505') {
      const { data: raced } = await supabase
        .from('coach_conversations')
        .select('*')
        .eq('client_id', clientId)
        .neq('status', 'closed')
        .maybeSingle()
      if (raced) {
        return { data: raced as CoachConversation, error: null, isNew: false }
      }
    }
    return { data: null, error: error.message ?? 'Failed to start conversation.', isNew: false }
  }

  if (!conversation) {
    return { data: null, error: 'Failed to start conversation.', isNew: false }
  }

  const { data: coach } = await supabase
    .from('coaches')
    .select('name')
    .eq('id', coachId)
    .maybeSingle()

  const coachName = coach?.name ?? 'Your coach'

  await supabase
    .from('coach_conversations')
    .update({
      status: 'active',
      last_message_preview: `${coachName} started this conversation.`,
      updated_at: new Date().toISOString(),
    })
    .eq('id', conversation.id)

  await insertSystemMessage(
    conversation.id,
    `${coachName} started this conversation.`
  )

  const updated = {
    ...conversation,
    status: 'active' as ConversationStatus,
    last_message_preview: `${coachName} started this conversation.`,
  }
  return { data: updated as CoachConversation, error: null, isNew: true }
}

export async function sendChatMessage(
  supabase: SupabaseClient,
  input: {
    conversationId: string
    senderType: 'client' | 'coach'
    senderId: string
    messageType?: MessageType
    content?: string
    mediaUrl?: string
    mediaDurationSeconds?: number
    notificationTitle?: string
  }
): Promise<{ data: ConversationMessage | null; error: string | null }> {
  const now = new Date().toISOString()
  const messageType = input.messageType ?? 'text'

  const { data, error } = await supabase
    .from('conversation_messages')
    .insert({
      conversation_id: input.conversationId,
      sender_type: input.senderType,
      sender_id: input.senderId,
      message_type: messageType,
      content: input.content ?? null,
      media_url: input.mediaUrl ?? null,
      media_duration_seconds: input.mediaDurationSeconds ?? null,
      created_at: now,
    })
    .select()
    .single()

  if (error || !data) return { data: null, error: error?.message ?? 'Failed to send message.' }

  const typingField = input.senderType === 'coach' ? 'coach_typing_at' : 'client_typing_at'
  await supabase
    .from('coach_conversations')
    .update({ [typingField]: null })
    .eq('id', input.conversationId)

  const preview = messagePreview(messageType, input.content)

  const { data: conv } = await supabase
    .from('coach_conversations')
    .select('client_id, coach_id, unread_by_client, unread_by_coach')
    .eq('id', input.conversationId)
    .single()

  if (conv) {
    try {
      if (input.senderType === 'coach') {
        const replyBody =
          messageType === 'voice' ? 'Sent a voice message' : (input.content?.slice(0, 100) ?? 'New message')
        await sendNotification({
          userId: conv.client_id,
          type: 'coach_replied',
          title: input.notificationTitle?.trim() || 'Your coach replied',
          body: replyBody,
          actionUrl: '/client/chat',
          metadata: { messageSnippet: replyBody, messageId: data.id, conversationId: input.conversationId },
          idempotencyKey: `chat-message:${data.id}:client`,
        })
      } else {
        const workingHours = getCoachWorkingHoursStatus(new Date(now))
        if (!workingHours.isOpen) {
          const nextWorkingHours = formatNextCoachWorkingHours(new Date(now))
          await sendNotification({
            userId: conv.client_id,
            type: 'unread_chat',
            title: 'Coach working hours',
            body: `Coaches are available from 9:00 AM to 6:00 PM. Please wait until ${nextWorkingHours}; your 2-hour response countdown will start or resume then.`,
            actionUrl: '/client/chat',
            metadata: {
              conversationId: input.conversationId,
              nextWorkingHoursAt: workingHours.nextOpensAt.toISOString(),
            },
            idempotencyKey: `coach-off-hours:${conv.client_id}:${input.conversationId}:${workingHours.nextOpensAt.toISOString()}`,
          })
        }

        const { data: coach } = await supabase
          .from('coaches')
          .select('user_id')
          .eq('id', conv.coach_id)
          .maybeSingle()

        if (coach?.user_id) {
          const clientName = await loadClientDisplayName(conv.client_id)
          await sendNotification({
            userId: coach.user_id,
            type: 'unread_chat',
            title: coachClientMessageNotificationTitle(clientName, messageType),
            body: preview,
            actionUrl: `/coach/chat/${input.conversationId}`,
            metadata: {
              messageId: data.id,
              conversationId: input.conversationId,
              clientId: conv.client_id,
              clientName,
            },
            idempotencyKey: `chat-message:${data.id}:coach`,
          })
        }
      }
    } catch (err) {
      // Message is already persisted; don't fail send if notifications can't run.
      console.error('[coach-chat] notification failed after send:', err)
    }
  }

  return { data: data as ConversationMessage, error: null }
}

export async function markConversationRead(
  supabase: SupabaseClient,
  conversationId: string,
  reader: 'client' | 'coach',
  readThrough: string | null
): Promise<{ error: { message: string } | null }> {
  if (!readThrough) return { error: null }
  const now = new Date().toISOString()
  const senderType = reader === 'client' ? 'coach' : 'client'
  const { error } = await supabase
    .from('conversation_messages')
    .update({ read_at: now })
    .eq('conversation_id', conversationId)
    .eq('sender_type', senderType)
    .lte('created_at', readThrough)
    .is('read_at', null)

  return { error: error ? { message: error.message } : null }
}

export async function setTypingIndicator(
  supabase: SupabaseClient,
  conversationId: string,
  typer: 'client' | 'coach'
): Promise<void> {
  const field = typer === 'client' ? 'client_typing_at' : 'coach_typing_at'
  await supabase
    .from('coach_conversations')
    .update({ [field]: new Date().toISOString() })
    .eq('id', conversationId)
}

/** Keep the typing flag fresh for `totalMs`, then return so the reply can be sent. */
export async function pulseCoachTyping(
  supabase: SupabaseClient,
  conversationId: string,
  totalMs: number
): Promise<void> {
  const end = Date.now() + Math.max(0, totalMs)
  do {
    await setTypingIndicator(supabase, conversationId, 'coach')
    const left = end - Date.now()
    if (left <= 0) break
    await new Promise((resolve) => setTimeout(resolve, Math.min(4_000, left)))
  } while (Date.now() < end)
}

export function formatConversationStatus(status: ConversationStatus): string {
  if (status === 'connecting') return 'Connecting...'
  if (status === 'active') return 'Active'
  return 'Closed'
}

export { formatMessageTime, formatRelativeActivity } from '@/lib/coach-chat-ui'

/**
 * Post a mid-week check-in summary into the client's persistent coach conversation.
 * Weekly check-ins are intentionally never posted here — they draft the next-week
 * AI plan on the coach check-in review page instead.
 * Uses admin client — safe for API routes after check-in submit.
 */
export async function postCheckinToCoachChat(
  supabase: SupabaseClient,
  input: {
    clientId: string
    coachId: string
    message: string
    checkinId: string
    checkinType: 'mid_week' | 'weekly'
  }
): Promise<{ error: string | null }> {
  if (input.checkinType === 'weekly') {
    return { error: null }
  }

  try {
    const { data: conversation, error: convError, isNew } = await getOrCreateConversation(
      supabase,
      input.clientId
    )

    if (convError || !conversation) {
      return { error: convError ?? 'Could not open conversation' }
    }

    if (conversation.coach_id !== input.coachId) {
      await supabase
        .from('coach_conversations')
        .update({ coach_id: input.coachId, updated_at: new Date().toISOString() })
        .eq('id', conversation.id)
    }

    await insertSystemMessage(conversation.id, input.message, { incrementCoachUnread: !isNew })

    const admin = createAdminClient()
    const { data: coach } = await admin
      .from('coaches')
      .select('user_id')
      .eq('id', input.coachId)
      .maybeSingle()

    if (coach?.user_id) {
      const clientName = await loadClientDisplayName(input.clientId)
      const label = input.checkinType === 'mid_week' ? 'Mid-week check-in' : 'Weekly check-in'
      await sendNotification({
        userId: coach.user_id,
        type: 'unread_chat',
        title: `${clientName}: ${label} in chat`,
        body: input.message.split('\n').slice(0, 3).join(' · '),
        actionUrl: `/coach/chat/${conversation.id}`,
        metadata: { checkinId: input.checkinId, clientId: input.clientId, clientName },
      })
    }

    return { error: null }
  } catch (err) {
    console.error('[checkin-chat]', err)
    return { error: err instanceof Error ? err.message : 'Failed to post check-in to chat' }
  }
}

export { isCheckinSystemMessage }

function formatCoachCheckinFeedbackMessage(input: {
  checkinType: 'mid_week' | 'weekly'
  coachingWeek: number | null
  feedback: string
  actionItems?: string | null
}): string {
  const label = input.checkinType === 'mid_week' ? 'Mid-week check-in' : 'Weekly check-in'
  const weekSuffix = input.coachingWeek != null ? ` · Week ${input.coachingWeek}` : ''
  const lines = [`${label} feedback${weekSuffix}`, '', input.feedback.trim()]
  if (input.actionItems?.trim()) {
    lines.push('', 'Action items', input.actionItems.trim())
  }
  return lines.join('\n')
}

/**
 * Post the coach's check-in review feedback as a coach text message in chat.
 * Uses admin client — safe for API routes after check-in review.
 */
export async function postCoachCheckinFeedbackToChat(input: {
  clientId: string
  coachId: string
  coachUserId: string
  checkinType: 'mid_week' | 'weekly'
  coachingWeek: number | null
  feedback: string
  actionItems?: string | null
}): Promise<{ conversationId: string | null; error: string | null }> {
  try {
    const admin = createAdminClient()
    const { data: conversation, error: convError } = await getOrCreateConversation(
      admin,
      input.clientId
    )

    if (convError || !conversation) {
      return { conversationId: null, error: convError ?? 'Could not open conversation' }
    }

    if (conversation.coach_id !== input.coachId) {
      await admin
        .from('coach_conversations')
        .update({ coach_id: input.coachId, updated_at: new Date().toISOString() })
        .eq('id', conversation.id)
    }

    const content = formatCoachCheckinFeedbackMessage({
      checkinType: input.checkinType,
      coachingWeek: input.coachingWeek,
      feedback: input.feedback,
      actionItems: input.actionItems,
    })

    const { error: sendError } = await sendChatMessage(admin, {
      conversationId: conversation.id,
      senderType: 'coach',
      senderId: input.coachUserId,
      content,
    })

    if (sendError) {
      return { conversationId: conversation.id, error: sendError }
    }

    return { conversationId: conversation.id, error: null }
  } catch (err) {
    console.error('[coach-chat] check-in feedback post failed:', err)
    return {
      conversationId: null,
      error: err instanceof Error ? err.message : 'Failed to post check-in feedback to chat',
    }
  }
}
