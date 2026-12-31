import { NextResponse } from 'next/server'
import { logDraftWorkflow } from '@/lib/ai/draft-workflow-log'
import { activatePlan } from '@/lib/plans'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'

type Body = {
  clientId?: string
  planId?: string
  checkinId?: string | null
  checkinWeek?: number | null
  /** Coach confirmed in the plan editor that this delivery ends or starts a workout pause. */
  resumeWorkout?: boolean
  newWorkoutPause?: boolean
}

/**
 * Publish an AI draft using the service-role client so deactivate/activate
 * cannot be blocked by coach-scoped RLS on orphaned active plans.
 */
export async function POST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  }

  const { data: coach } = await supabase.from('coaches').select('id').eq('user_id', user.id).maybeSingle()
  if (!coach?.id) {
    return NextResponse.json({ error: 'Coach access required' }, { status: 403 })
  }

  let body: Body
  try {
    body = (await request.json()) as Body
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const clientId = body.clientId?.trim()
  const planId = body.planId?.trim()
  if (!clientId || !planId) {
    return NextResponse.json({ error: 'clientId and planId are required' }, { status: 400 })
  }

  const { data: client } = await supabase
    .from('profiles')
    .select('id, coach_id')
    .eq('id', clientId)
    .eq('coach_id', coach.id)
    .maybeSingle()

  if (!client) {
    return NextResponse.json({ error: 'Client not found' }, { status: 404 })
  }

  const admin = createAdminClient()
  const { data: plan, error: planError } = await admin
    .from('plans')
    .select('id, client_id, coach_id, title, version, active')
    .eq('id', planId)
    .eq('client_id', clientId)
    .maybeSingle()

  if (planError) {
    return NextResponse.json({ error: planError.message }, { status: 500 })
  }
  if (!plan) {
    return NextResponse.json({ error: 'Draft plan not found' }, { status: 404 })
  }
  if (plan.coach_id !== coach.id) {
    return NextResponse.json(
      { error: 'Cannot publish: plan coach does not match your coach account.' },
      { status: 403 }
    )
  }
  if (plan.active) {
    return NextResponse.json({ success: true, alreadyActive: true, planId: plan.id })
  }

  const { data: priorDelivered } = await admin
    .from('plans')
    .select('id')
    .eq('client_id', clientId)
    .not('delivered_at', 'is', null)
    .neq('id', plan.id)
    .limit(1)
    .maybeSingle()

  const { error: activateError } = await activatePlan(
    admin,
    {
      id: plan.id,
      client_id: plan.client_id,
      coach_id: plan.coach_id,
    },
    // Explicit coach Deliver/Publish — do not block on the check-in human-touch wait.
    {
      skipReplyWait: true,
      resumeWorkout: body.resumeWorkout === true,
      newWorkoutPause: body.newWorkoutPause === true,
    }
  )

  if (activateError) {
    return NextResponse.json({ success: false, error: activateError }, { status: 422 })
  }

  // First coaching delivery for auto coaches: plan-ready note in chat (WhatsApp may be down).
  if (!priorDelivered) {
    try {
      const { isAutoDeliveryCoach } = await import('@/lib/coach-delivery-policy')
      if (isAutoDeliveryCoach(plan.coach_id)) {
        const { ensurePiyushInitialPlanChatMessage } = await import(
          '@/lib/piyush-initial-plan-chat'
        )
        const chat = await ensurePiyushInitialPlanChatMessage(admin, {
          clientId: plan.client_id,
          coachId: plan.coach_id,
        })
        if (chat.error) {
          console.error('[ai-draft/publish] initial plan chat message failed:', chat.error)
        }
      }
    } catch (err) {
      console.error('[ai-draft/publish] initial plan chat message failed:', err)
    }
  }

  // Belt-and-suspenders: body checkinId covers drafts whose META was already stripped.
  const checkinId = body.checkinId?.trim() || null
  if (checkinId) {
    const now = new Date().toISOString()
    const { error: checkinError } = await admin
      .from('checkins')
      .update({ reviewed: true, reviewed_at: now })
      .eq('id', checkinId)
      .eq('client_id', clientId)
      .eq('reviewed', false)
    if (checkinError) {
      console.error('[ai-draft/publish] mark check-in reviewed failed:', checkinError.message)
    } else {
      await admin.from('profiles').update({ checkin_awaiting: false }).eq('id', clientId)
    }
  }

  try {
    const { ensureWeeklyCallForClient } = await import('@/lib/weekly-call-schedule')
    await ensureWeeklyCallForClient(admin, plan.client_id, { actorUserId: user.id })
  } catch (err) {
    console.error('[ai-draft/publish] weekly call schedule failed', err)
  }

  logDraftWorkflow({
    event: 'publish_completed',
    clientId,
    coachId: coach.id,
    checkinId,
    checkinWeek: body.checkinWeek ?? null,
    planId: plan.id,
    planVersion: plan.version,
  })

  return NextResponse.json({
    success: true,
    planId: plan.id,
    planVersion: plan.version,
  })
}
