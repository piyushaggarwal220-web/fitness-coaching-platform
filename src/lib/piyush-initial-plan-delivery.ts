import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  isAutoDeliveryCoach,
  planRequiresCoachReviewBeforeAutoDeliver,
  shouldAutoJourneyAndDeliverInitialPlan,
} from '@/lib/coach-delivery-policy'
import { getOrCreateConversation, sendChatMessage } from '@/lib/coach-chat'
import { NotificationTemplates, sendNotification } from '@/lib/notifications/dispatcher'
import { readInstantPlanWindow } from '@/lib/plan-delivery-window-server'
import { draftHasRequiredCoreSections } from '@/lib/initial-plan-generation-policy'
import { activatePlan } from '@/lib/plans'

export const PIYUSH_INITIAL_PLAN_DELIVERY_MESSAGE =
  'Hi, this is Piyush Aggarwal. Your initial plan is ready. This is not the final plan. If you want edits, tell me here. If you do not want any edits, start following the plan as soon as you can.'

/** Deliver a ready initial draft to an auto-initial client and notify them. */
export async function deliverPiyushInitialPlan(
  admin: SupabaseClient,
  input: {
    clientId: string
    coachId: string
    planId: string
    createdAt?: string | null
  }
): Promise<{ error: string | null; heldForReview?: boolean; heldForWindow?: boolean; deliverAt?: string | null }> {
  if (!shouldAutoJourneyAndDeliverInitialPlan(input.coachId, input.createdAt)) {
    return { error: 'Auto-deliver is only enabled for eligible auto-initial coaching clients.' }
  }

  const window = await readInstantPlanWindow(admin, input.clientId)
  if (!window.open) {
    return { error: null, heldForWindow: true, deliverAt: window.deliverAt }
  }

  const { data: planRow } = await admin
    .from('plans')
    .select('id, coach_notes, nutrition_plan, workout_plan')
    .eq('id', input.planId)
    .maybeSingle()

  if (
    !draftHasRequiredCoreSections({
      nutritionPlan: planRow?.nutrition_plan,
      workoutPlan: planRow?.workout_plan,
      digitalSections: null,
    })
  ) {
    return {
      error:
        'Initial plan is missing diet or workout. Retry generation before delivering to the client.',
    }
  }

  // Auto-delivery coaches ship even when the model flagged a calorie floor —
  // the floor is already applied in the draft. Manual coaches still hold for review.
  if (!isAutoDeliveryCoach(input.coachId) && planRequiresCoachReviewBeforeAutoDeliver(planRow?.coach_notes)) {
    const { data: coach } = await admin
      .from('coaches')
      .select('user_id')
      .eq('id', input.coachId)
      .maybeSingle()
    if (coach?.user_id) {
      await sendNotification({
        userId: coach.user_id,
        type: 'initial_plan_draft_ready',
        title: 'Initial plan held for review',
        body: 'Calorie floor / review flag detected. Open the draft, adjust if needed, then Deliver to client.',
        actionUrl: `/coach/plan/${input.planId}`,
        metadata: {
          planId: input.planId,
          clientId: input.clientId,
          heldForReview: true,
        },
        idempotencyKey: `auto-initial-held-review:${input.planId}`,
      })
    }
    return { error: null, heldForReview: true }
  }

  const activated = await activatePlan(
    admin,
    { id: input.planId, client_id: input.clientId, coach_id: input.coachId },
    { skipReplyWait: true }
  )
  if (activated.error) return activated

  const deliveryBody = PIYUSH_INITIAL_PLAN_DELIVERY_MESSAGE
  const delivered = NotificationTemplates.planDelivered('Your initial plan is ready')
  await sendNotification({
    userId: input.clientId,
    ...delivered,
    body: deliveryBody,
    metadata: {
      ...delivered.metadata,
      planId: input.planId,
      piyushAutoDeliver: true,
      messageSnippet: deliveryBody,
    },
    idempotencyKey: `piyush-initial-plan-delivered:${input.planId}`,
  })

  // Always put the plan-ready note in coach chat so clients see it even when WhatsApp is down.
  try {
    const { data: coach } = await admin
      .from('coaches')
      .select('user_id')
      .eq('id', input.coachId)
      .maybeSingle()
    if (coach?.user_id) {
      const { data: conversation, error: convError } = await getOrCreateConversation(
        admin,
        input.clientId
      )
      if (!convError && conversation) {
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
          .eq('content', deliveryBody)
          .limit(1)
          .maybeSingle()
        if (!existing) {
          await sendChatMessage(admin, {
            conversationId: conversation.id,
            senderType: 'coach',
            senderId: coach.user_id,
            content: deliveryBody,
            notificationTitle: 'Your initial plan is ready',
          })
        }
      }
    }
  } catch (err) {
    console.error('[piyush-initial-plan] chat delivery message failed', err)
  }

  try {
    const { ensureWeeklyCallForClient } = await import('@/lib/weekly-call-schedule')
    await ensureWeeklyCallForClient(admin, input.clientId)
  } catch (err) {
    console.error('[piyush-initial-plan] weekly call schedule failed', err)
  }

  return { error: null }
}
