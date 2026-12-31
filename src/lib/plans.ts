import type { SupabaseClient } from '@supabase/supabase-js'
import { invalidateForEvent } from '@/lib/ai/prompt-cache'
import { assertCheckinReplyWaitElapsed } from '@/lib/checkin-reply-timing'
import { getNextCoachingDayStart } from '@/lib/checkin-schedule'
import { shouldBypassCheckinScheduleServer } from '@/lib/config'
import { assertClientCanReceivePlanChanges } from '@/lib/entitlements'
import { applyLifestyleGuidance } from '@/lib/lifestyle-guidance'
import {
  clientCoachNotes,
  fallbackPublishCoachNotes,
  formatPublishedPlanTitle,
  isAiDraftTitle,
  isUnfinishedCoachReviewDraftTitle,
  parsePlanMeta,
  prepareCoachNotesForPublish,
} from '@/lib/plan-metadata'
import {
  isPlaceholderWorkoutPlan,
  nutritionRevisionRejectReason,
  workoutRevisionRejectReason,
} from '@/lib/plan-body-kind'
import { isCardioPaused, isWorkoutPaused } from '@/lib/workout-pause'
import { trainingForPublish } from '@/lib/workout-pause-history'
import type { Plan, PlanFormData } from '@/types/database'

export const INITIAL_PLAN_FORM: PlanFormData = {
  client_id: '',
  title: 'Coaching Plan',
  phase: '',
  workout_plan: '',
  nutrition_plan: '',
  cardio_plan: '',
  supplement_plan: '',
  coach_notes: '',
}

export const AI_DRAFT_DELIVERY_STATE = {
  active: false,
  delivered_at: null,
} as const

export function hasAuthoritativeOnboardingCompletion(profile: {
  onboarding_complete?: boolean | null
} | null): boolean {
  return profile?.onboarding_complete === true
}

export function validatePlanForm(data: PlanFormData): string | null {
  if (!data.client_id) return 'Please select a client.'
  if (!data.title.trim()) return 'Plan title is required.'
  if (!data.workout_plan.trim() && !data.nutrition_plan.trim()) {
    return 'Add at least a workout or nutrition plan.'
  }
  return null
}

export function formatPlanDate(date: string | null | undefined): string {
  if (!date) return '—'
  return new Date(date).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

export async function getNextPlanVersion(
  supabase: SupabaseClient,
  clientId: string
): Promise<number> {
  const { data } = await supabase
    .from('plans')
    .select('version')
    .eq('client_id', clientId)
    .order('version', { ascending: false })
    .limit(1)
    .maybeSingle()

  return (data?.version ?? 0) + 1
}

export async function syncPlanDeliveredFlag(
  supabase: SupabaseClient,
  clientId: string
): Promise<{ error: string | null }> {
  const { count, error: countError } = await supabase
    .from('plans')
    .select('*', { count: 'exact', head: true })
    .eq('client_id', clientId)
    .eq('active', true)

  if (countError) return { error: countError.message }

  const { data: firstDeliveredPlan, error: deliveryError } = await supabase
    .from('plans')
    .select('delivered_at')
    .eq('client_id', clientId)
    .not('delivered_at', 'is', null)
    .order('delivered_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (deliveryError) return { error: deliveryError.message }

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('checkin_schedule_started_at')
    .eq('id', clientId)
    .maybeSingle()

  if (profileError) return { error: profileError.message }

  const firstDelivery = firstDeliveredPlan?.delivered_at ?? null
  const scheduleStartedAt = profile?.checkin_schedule_started_at ??
    (firstDelivery ? getNextCoachingDayStart(firstDelivery).toISOString() : null)
  const { error } = await supabase
    .from('profiles')
    .update({
      plan_delivered: (count ?? 0) > 0,
      checkin_schedule_started_at: scheduleStartedAt,
    })
    .eq('id', clientId)

  return { error: error?.message ?? null }
}

export async function activatePlan(
  supabase: SupabaseClient,
  plan: Pick<Plan, 'id' | 'client_id' | 'coach_id'>,
  options?: {
    skipReplyWait?: boolean
    digitalAutoPublish?: boolean
    /** Coach ended the workout pause. Every other publish keeps a live pause. */
    resumeWorkout?: boolean
    /** Coach asked for the pause on this plan just now. */
    newWorkoutPause?: boolean
  }
): Promise<{ error: string | null }> {
  const { data: client, error: clientError } = await supabase
    .from('profiles')
    .select('onboarding_complete, onboarding_completed_at, terms_accepted_at, coach_id, payment_confirmed, access_source, subscription_expires_at, sleep_duration, onboarding_data, injuries, medical_notes')
    .eq('id', plan.client_id)
    .maybeSingle()

  if (clientError) return { error: clientError.message }
  if (!client) {
    return { error: 'Cannot deliver plan: client profile could not be verified.' }
  }
  if (!options?.digitalAutoPublish) {
    if (!client.coach_id) {
      return { error: 'Cannot deliver plan: client has no assigned coach.' }
    }
    if (client.coach_id !== plan.coach_id) {
      return { error: 'Cannot deliver plan: plan coach does not match assigned coach.' }
    }
  } else if (client.coach_id && client.coach_id !== plan.coach_id) {
    return { error: 'Cannot deliver plan: plan coach does not match assigned coach.' }
  }

  const { data: fullPlan, error: planError } = await supabase
    .from('plans')
    .select('id, title, coach_notes, phase, nutrition_plan, workout_plan, cardio_plan')
    .eq('id', plan.id)
    .maybeSingle()

  if (planError) return { error: planError.message }
  if (!fullPlan) return { error: 'Plan not found.' }

  // Hard stop: never deliver a clarifying-question / incomplete chart as the client's diet.
  // Janhavi regression — chat publish saved "What would you like changed?" as nutrition_plan.
  const nutritionText = fullPlan.nutrition_plan?.trim() ?? ''
  if (nutritionText) {
    const badDiet = nutritionRevisionRejectReason(nutritionText)
    if (badDiet) {
      return {
        error:
          'Cannot deliver plan: the diet chart is a question or incomplete. Fix the full Day 1–7 meals before delivering.',
      }
    }
  }

  const { data: previousActive, error: previousError } = await supabase
    .from('plans')
    .select('nutrition_plan, workout_plan, cardio_plan')
    .eq('client_id', plan.client_id)
    .eq('active', true)
    .neq('id', plan.id)
    .limit(1)
    .maybeSingle()
  if (previousError) return { error: previousError.message }

  const incoming = {
    workout: fullPlan.workout_plan?.trim() ?? '',
    cardio: fullPlan.cardio_plan ?? '',
  }
  let training = incoming
  if (isWorkoutPaused(incoming.workout) || isWorkoutPaused(previousActive?.workout_plan) || isCardioPaused(incoming.cardio)) {
    try {
      training = await trainingForPublish(supabase, {
        clientId: plan.client_id,
        planId: plan.id,
        next: incoming,
        live: previousActive
          ? { workout: previousActive.workout_plan ?? '', cardio: previousActive.cardio_plan ?? '' }
          : null,
        resume: options?.resumeWorkout,
        newPause: options?.newWorkoutPause,
      })
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Could not check the workout pause.' }
    }
    if (options?.resumeWorkout && !training.workout) {
      return { error: 'No earlier workout was found to resume. Add a workout in the plan editor.' }
    }
  }
  const workoutText = training.workout
  const workoutChanged = workoutText !== incoming.workout
  if (workoutText && !isPlaceholderWorkoutPlan(workoutText) && !isWorkoutPaused(workoutText)) {
    const badWorkout = workoutRevisionRejectReason(workoutText)
    const { countParsedWorkoutExercises } = await import('@/lib/daily-tracker/parser')
    if (badWorkout || countParsedWorkoutExercises(workoutText) === 0) {
      return {
        error:
          'Cannot deliver plan: the workout has no training sessions. Restore a real training week before delivering.',
      }
    }
  }

  // Check-in-linked weekly drafts: same human-touch wait as check-in feedback.
  const meta = parsePlanMeta(fullPlan)
  if (meta.checkinId && !options?.skipReplyWait && !shouldBypassCheckinScheduleServer()) {
    const { data: sourceCheckin } = await supabase
      .from('checkins')
      .select('submitted_at')
      .eq('id', meta.checkinId)
      .maybeSingle()
    const wait = assertCheckinReplyWaitElapsed(sourceCheckin?.submitted_at)
    if (!wait.ok) return { error: wait.error }
  }

  const planWindow = assertClientCanReceivePlanChanges(client)
  if (!planWindow.ok) {
    return { error: planWindow.error }
  }

  const publishPrep = prepareCoachNotesForPublish(fullPlan.coach_notes, {
    fallbackMessage:
      options?.digitalAutoPublish ||
      isAiDraftTitle(fullPlan.title) ||
      isUnfinishedCoachReviewDraftTitle(fullPlan.title)
        ? options?.digitalAutoPublish
          ? 'Your customised plan is ready. Open it in the app anytime — follow My Plan for your diet and workout.'
          : fallbackPublishCoachNotes(fullPlan)
        : null,
  })
  if (publishPrep.error || !publishPrep.notes) {
    return { error: publishPrep.error ?? 'Cannot publish: Coach Notes must include a client-facing message.' }
  }
  const lifestyle = applyLifestyleGuidance(
    {
      cardio_plan: training === incoming ? fullPlan.cardio_plan : training.cardio,
      coach_notes: publishPrep.notes,
      nutrition_plan: fullPlan.nutrition_plan,
      workout_plan: workoutChanged ? workoutText : fullPlan.workout_plan,
    },
    client
  )
  const publishNotes = lifestyle.coach_notes

  const { count: activeCount, error: activeCountError } = await supabase
    .from('plans')
    .select('*', { count: 'exact', head: true })
    .eq('client_id', plan.client_id)
    .eq('active', true)
    .neq('id', plan.id)

  if (activeCountError) return { error: activeCountError.message }

  const isUpdate = (activeCount ?? 0) > 0
  // Always normalize draft-looking titles on deliver so bulk cleanups cannot
  // mistake a coach-published plan for an unfinished AI draft again.
  const publishedTitle = formatPublishedPlanTitle(fullPlan, isUpdate)

  const { data: lockedEdit } = await supabase
    .from('plan_change_requests')
    .select('id')
    .eq('draft_plan_id', plan.id)
    .in('status', ['generating', 'draft_ready', 'in_review'])
    .limit(1)
    .maybeSingle()

  const { error: deactivateError } = await supabase
    .from('plans')
    .update({ active: false, updated_at: new Date().toISOString() })
    .eq('client_id', plan.client_id)
    .neq('id', plan.id)

  if (deactivateError) return { error: deactivateError.message }

  // RLS can silently leave another coach's active plan untouched — detect before activate.
  const { data: stillActive, error: stillActiveError } = await supabase
    .from('plans')
    .select('id')
    .eq('client_id', plan.client_id)
    .eq('active', true)
    .neq('id', plan.id)
    .limit(1)

  if (stillActiveError) return { error: stillActiveError.message }
  if (stillActive && stillActive.length > 0) {
    return {
      error:
        'Cannot publish: another active plan could not be replaced. Re-assign the client or contact support.',
    }
  }

  const deliveredAt = new Date().toISOString()
  const { data: activated, error } = await supabase
    .from('plans')
    .update({
      active: true,
      title: publishedTitle,
      coach_notes: publishNotes,
      cardio_plan: lifestyle.cardio_plan,
      ...(workoutChanged ? { workout_plan: workoutText || null } : {}),
      delivered_at: deliveredAt,
      updated_at: deliveredAt,
    })
    .eq('id', plan.id)
    .select('id')
    .maybeSingle()

  if (error) return { error: error.message }
  if (!activated) {
    return {
      error: 'Cannot publish: draft could not be activated. Refresh and try again.',
    }
  }

  await supabase
    .from('plan_change_requests')
    .update({
      status: 'approved',
      resolved_at: deliveredAt,
      updated_at: deliveredAt,
    })
    .eq('draft_plan_id', plan.id)
    .in('status', ['generating', 'draft_ready', 'in_review'])

  // Delivering a check-in-linked weekly draft clears the check-in from the work queue.
  // Without this, coaches keep seeing "Review Weekly Check-in" after Publish.
  if (meta.checkinId) {
    const { error: checkinError } = await supabase
      .from('checkins')
      .update({
        reviewed: true,
        reviewed_at: deliveredAt,
      })
      .eq('id', meta.checkinId)
      .eq('client_id', plan.client_id)
      .eq('reviewed', false)

    if (checkinError) {
      console.error('[activatePlan] failed to mark source check-in reviewed:', checkinError.message)
    } else {
      await supabase
        .from('profiles')
        .update({ checkin_awaiting: false })
        .eq('id', plan.client_id)
    }
  }

  void invalidateForEvent('plan_activated', plan.client_id)

  // DB trigger sync_profile_plan_delivered already updates plan_delivered.
  // Treat client-side profile sync as best-effort so a profiles RLS hiccup
  // cannot surface as "publish failed" after the plan is already live.
  const delivered = await syncPlanDeliveredFlag(supabase, plan.client_id)
  if (delivered.error) {
    console.error('[activatePlan] syncPlanDeliveredFlag failed after activate:', delivered.error)
  }

  // Keep today's tracker in sync with the plan the client was just given.
  try {
    const [{ data: activePlan }, { data: profile }] = await Promise.all([
      supabase.from('plans').select('*').eq('id', plan.id).maybeSingle(),
      supabase.from('profiles').select('*').eq('id', plan.client_id).maybeSingle(),
    ])
    if (activePlan) {
      const { refreshTodayTrackerAfterPlanPublish } = await import('@/lib/daily-tracker/service')
      await refreshTodayTrackerAfterPlanPublish(
        supabase,
        plan.client_id,
        activePlan,
        profile
      )
    }
  } catch (err) {
    console.error('[activatePlan] tracker refresh failed', err)
  }

  if (isUpdate) {
    const { notifyDietCalorieShift } = await import('@/lib/ai/plan-publish-notice')
    await notifyDietCalorieShift(supabase, {
      clientId: plan.client_id,
      previousNutrition: previousActive?.nutrition_plan,
      nextNutrition: fullPlan.nutrition_plan,
      reason: lockedEdit ? 'plan_edit' : meta.checkinId ? 'checkin' : 'publish',
    })
  }

  // No client can book a coach call. Open requests are closed by the weekly-call job.
  // Initial plan-ready coach-chat note: do NOT post from here — plans.ts is imported
  // by client components. Server callers use ensurePiyushInitialPlanChatMessage.

  return { error: null }
}

export async function deactivatePlan(
  supabase: SupabaseClient,
  plan: Pick<Plan, 'id' | 'client_id'>
): Promise<{ error: string | null }> {
  const { error } = await supabase
    .from('plans')
    .update({ active: false, updated_at: new Date().toISOString() })
    .eq('id', plan.id)

  if (error) return { error: error.message }

  return syncPlanDeliveredFlag(supabase, plan.client_id)
}

export function invalidatePlanEdit(clientId: string): void {
  void invalidateForEvent('plan_edited', clientId)
}

export function planToForm(plan: Plan): PlanFormData {
  return {
    client_id: plan.client_id,
    title: plan.title,
    phase: plan.phase ?? '',
    workout_plan: plan.workout_plan ?? '',
    nutrition_plan: plan.nutrition_plan ?? '',
    cardio_plan: plan.cardio_plan ?? '',
    supplement_plan: plan.supplement_plan ?? '',
    coach_notes: clientCoachNotes(plan.coach_notes),
  }
}

/** Copy a plan into a new draft version without modifying the source. */
export async function restorePlanAsDraft(
  supabase: SupabaseClient,
  plan: Plan
): Promise<{ data: Plan | null; error: string | null }> {
  const version = await getNextPlanVersion(supabase, plan.client_id)
  const now = new Date().toISOString()

  const { data, error } = await supabase
    .from('plans')
    .insert({
      client_id: plan.client_id,
      coach_id: plan.coach_id,
      title: `${plan.title} (restored v${plan.version})`,
      phase: plan.phase,
      workout_plan: plan.workout_plan,
      nutrition_plan: plan.nutrition_plan,
      cardio_plan: plan.cardio_plan,
      supplement_plan: plan.supplement_plan,
      coach_notes: plan.coach_notes,
      version,
      ...AI_DRAFT_DELIVERY_STATE,
      created_at: now,
      updated_at: now,
    })
    .select()
    .single()

  if (error || !data) return { data: null, error: error?.message ?? 'Failed to restore plan' }
  return { data: data as Plan, error: null }
}

/**
 * Persist an AI-generated plan as an inactive server draft so refresh/timeout
 * does not lose completed LLM work sitting only in sessionStorage.
 */
export async function persistAiPlanDraft(
  supabase: SupabaseClient,
  input: {
    clientId: string
    coachId: string
    form: PlanFormData
    title?: string
  }
): Promise<{ data: Plan | null; error: string | null }> {
  const version = await getNextPlanVersion(supabase, input.clientId)
  const now = new Date().toISOString()
  const titleBase = input.title?.trim() || input.form.title.trim() || 'Initial Plan'
  const title = titleBase.startsWith('AI Draft') ? titleBase : `AI Draft · ${titleBase}`

  const { data, error } = await supabase
    .from('plans')
    .insert({
      client_id: input.clientId,
      coach_id: input.coachId,
      title,
      phase: input.form.phase.trim() || null,
      workout_plan: input.form.workout_plan.trim() || null,
      nutrition_plan: input.form.nutrition_plan.trim() || null,
      cardio_plan: input.form.cardio_plan.trim() || null,
      supplement_plan: input.form.supplement_plan.trim() || null,
      coach_notes: input.form.coach_notes.trim() || null,
      version,
      ...AI_DRAFT_DELIVERY_STATE,
      created_at: now,
      updated_at: now,
    })
    .select()
    .single()

  if (error || !data) return { data: null, error: error?.message ?? 'Failed to save AI draft' }
  return { data: data as Plan, error: null }
}

/** Update an existing inactive AI draft in place (used after early core persist). */
export async function updateAiPlanDraft(
  supabase: SupabaseClient,
  planId: string,
  form: Partial<PlanFormData>,
  title?: string
): Promise<{ data: Plan | null; error: string | null }> {
  const patch: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  }
  if (title?.trim()) patch.title = title.trim()
  else if (typeof form.title === 'string' && form.title.trim()) patch.title = form.title.trim()
  if (form.phase !== undefined) patch.phase = form.phase.trim() || null
  if (form.workout_plan !== undefined) patch.workout_plan = form.workout_plan.trim() || null
  if (form.nutrition_plan !== undefined) patch.nutrition_plan = form.nutrition_plan.trim() || null
  if (form.cardio_plan !== undefined) patch.cardio_plan = form.cardio_plan.trim() || null
  if (form.supplement_plan !== undefined) {
    patch.supplement_plan = form.supplement_plan.trim() || null
  }
  if (form.coach_notes !== undefined) patch.coach_notes = form.coach_notes.trim() || null

  const { data, error } = await supabase
    .from('plans')
    .update(patch)
    .eq('id', planId)
    .eq('active', false)
    .is('delivered_at', null)
    .select()
    .maybeSingle()

  if (error || !data) return { data: null, error: error?.message ?? 'Failed to update AI draft' }
  return { data: data as Plan, error: null }
}

