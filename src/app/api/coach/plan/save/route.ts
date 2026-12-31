import { NextResponse } from 'next/server'
import { nutritionRevisionRejectReason } from '@/lib/plan-body-kind'
import { refreshTodayTrackerAfterPlanPublish } from '@/lib/daily-tracker/service'
import { AI_DRAFT_DELIVERY_STATE, activatePlan, getNextPlanVersion } from '@/lib/plans'
import { liveWorkoutRejectReason } from '@/lib/recover-workout-plan'
import {
  buildPausedCardio,
  isCardioPaused,
  parseWorkoutPause,
  workoutPauseDateError,
} from '@/lib/workout-pause'
import { isResumableWorkout, loadTrainingBeforePause } from '@/lib/workout-pause-history'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import type { Plan } from '@/types/database'

type Body = {
  clientId?: string
  planId?: string
  title?: string
  phase?: string | null
  workout_plan?: string | null
  nutrition_plan?: string | null
  cardio_plan?: string | null
  supplement_plan?: string | null
  coach_notes?: string | null
}

/** Save a live plan through the same workout/diet gates used at delivery. */
export async function POST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })

  const { data: coach } = await supabase.from('coaches').select('id').eq('user_id', user.id).maybeSingle()
  if (!coach?.id) return NextResponse.json({ error: 'Coach access required' }, { status: 403 })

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

  const admin = createAdminClient()
  const { data: plan, error: planError } = await admin
    .from('plans')
    .select('*')
    .eq('id', planId)
    .eq('client_id', clientId)
    .maybeSingle()
  if (planError) return NextResponse.json({ error: planError.message }, { status: 500 })
  if (!plan) return NextResponse.json({ error: 'Plan not found' }, { status: 404 })
  if (plan.coach_id !== coach.id) {
    return NextResponse.json({ error: 'Cannot save: plan coach does not match your coach account.' }, { status: 403 })
  }

  const nutrition = body.nutrition_plan?.trim() ?? ''
  if (plan.active && nutrition) {
    const badDiet = nutritionRevisionRejectReason(nutrition)
    if (badDiet) {
      return NextResponse.json(
        { error: 'Cannot save live plan: the diet chart is a question or incomplete.' },
        { status: 422 }
      )
    }
  }

  const workout = body.workout_plan?.trim() ?? ''
  if (plan.active) {
    const clearingLiveWorkout =
      !workout && Boolean(plan.workout_plan?.trim()) && !liveWorkoutRejectReason(plan.workout_plan)
    const badWorkout = liveWorkoutRejectReason(workout)
    if (clearingLiveWorkout || badWorkout) {
      return NextResponse.json(
        { error: 'Cannot save live plan: the workout has no training sessions. Restore a real training week first.' },
        { status: 422 }
      )
    }
  }

  const now = new Date().toISOString()
  const wasPaused = parseWorkoutPause(plan.workout_plan)
  const pause = parseWorkoutPause(workout)
  let cardio = body.cardio_plan?.trim() || null

  if (pause) {
    cardio = buildPausedCardio(pause)
    if (pause.until !== wasPaused?.until) {
      const dateError = workoutPauseDateError(pause.until)
      if (dateError) return NextResponse.json({ error: dateError }, { status: 422 })
    }
    // Save the pause as a new version so the current workout is kept for resuming.
    if (plan.active && !wasPaused && isResumableWorkout(plan.workout_plan)) {
      const { data: created, error: insertError } = await admin
        .from('plans')
        .insert({
          client_id: clientId,
          coach_id: coach.id,
          title: body.title?.trim() || plan.title,
          phase: body.phase?.trim() || null,
          workout_plan: workout,
          nutrition_plan: nutrition || null,
          cardio_plan: cardio,
          supplement_plan: body.supplement_plan?.trim() || null,
          coach_notes: body.coach_notes?.trim() || plan.coach_notes || 'Your workout is paused for now.',
          version: await getNextPlanVersion(admin, clientId),
          ...AI_DRAFT_DELIVERY_STATE,
          created_at: now,
          updated_at: now,
        })
        .select('id')
        .single()
      if (insertError || !created) {
        return NextResponse.json({ error: insertError?.message ?? 'Could not save the plan.' }, { status: 500 })
      }
      const published = await activatePlan(
        admin,
        { id: created.id as string, client_id: clientId, coach_id: coach.id },
        { skipReplyWait: true, newWorkoutPause: true }
      )
      if (published.error) {
        await admin.from('plans').delete().eq('id', created.id)
        return NextResponse.json({ error: published.error }, { status: 422 })
      }
      return NextResponse.json({ success: true, planId: created.id, cardio_plan: cardio })
    }
  } else if (isCardioPaused(cardio)) {
    try {
      cardio = (await loadTrainingBeforePause(admin, clientId))?.cardio || null
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : 'Could not load the earlier cardio.' },
        { status: 500 }
      )
    }
  }

  const { data: saved, error: updateError } = await admin
    .from('plans')
    .update({
      title: body.title?.trim() || plan.title,
      phase: body.phase?.trim() || null,
      workout_plan: workout || null,
      nutrition_plan: nutrition || null,
      cardio_plan: cardio,
      supplement_plan: body.supplement_plan?.trim() || null,
      coach_notes: body.coach_notes?.trim() || null,
      updated_at: now,
    })
    .eq('id', planId)
    .select('*')
    .maybeSingle()
  if (updateError || !saved) {
    return NextResponse.json({ error: updateError?.message ?? 'Could not save the plan.' }, { status: 500 })
  }

  if (saved.active) {
    const { data: profile } = await admin.from('profiles').select('*').eq('id', clientId).maybeSingle()
    try {
      await refreshTodayTrackerAfterPlanPublish(admin, clientId, saved as Plan, profile)
    } catch (error) {
      console.error('[coach/plan/save] tracker refresh failed', error)
    }
  }

  return NextResponse.json({ success: true, planId: saved.id, cardio_plan: saved.cardio_plan })
}
