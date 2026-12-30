import { NextResponse, after } from 'next/server'
import { requireEntitledClientApiUser } from '@/lib/client-entitlement-guard'
import { logApiDev } from '@/lib/api-dev-log'
import { seedPlannerCheckin } from '@/lib/ai/client-planner'
import { persistDraftGenerationStarted } from '@/lib/ai/draft-workflow-log'
import { generateWeeklyPlanDraft } from '@/lib/ai/weekly-plan-draft'
import { openAiBillingHoldUntil } from '@/lib/ai/openai-quota-guard'
import {
  fetchCapturedPlanSlug,
  offersSundayPlanChoice,
  shouldGenerateChosenWeeklyPlan,
} from '@/lib/plan-update-cadence'
import { shouldBypassCheckinScheduleServer } from '@/lib/config'
import {
  buildCheckinSummary,
  isWithinCheckinSubmissionWindow,
  isCheckinSubmissionWindowClosed,
  resolveCheckinSubmissionSlot,
  resolveLateWeeklyCheckin,
} from '@/lib/checkin-schedule'
import { formatMidWeekCheckinChatMessage } from '@/lib/checkin-chat'
import { postCheckinToCoachChat } from '@/lib/coach-chat'
import { computeAutoReplyAt } from '@/lib/checkin-auto-reply-schedule'
import {
  coachRequiresManualPlanDelivery,
  isAutoDeliveryCoach,
  shouldScheduleCheckinAutoReply,
} from '@/lib/coach-delivery-policy'
import { invalidateForEvent } from '@/lib/ai/prompt-cache'
import { sendNotification, NotificationTemplates } from '@/lib/notifications/dispatcher'
import { createAdminClient } from '@/lib/supabase/admin'
import { autoAssignCoachToClient } from '@/lib/coach-assignment'
import { parseAdherenceDays } from '@/lib/checkin-adherence-days'
import {
  deriveWorkoutDifficulty,
  normalizeCheckinSplitPreference,
  normalizeWorkoutDifficulty,
  normalizeWorkoutIntensity,
  normalizeWorkoutVolume,
} from '@/lib/ai/workout-split'
import { areProgressPhotosOptional } from '@/lib/checkin'
import {
  persistCardioTimePreference,
  republishActivePlanCardio,
} from '@/lib/cardio-time-update'
import { coachIdHasClientChat } from '@/lib/coach-service'
import type { CheckinType } from '@/types/database'

/** Allow long-running weekly draft generation after the response returns. */
export const maxDuration = 300

type MidWeekBody = {
  checkinType: 'mid_week'
  diet_adherence: number
  workout_adherence: number
  energy_level: number
  sleep_quality: number
  stress_level: number
  hunger_level: number
  adherence_wins?: string | null
  adherence_struggles?: string | null
  pain_injuries?: string | null
  questions_for_coach?: string | null
  additional_comments?: string | null
  days_followed_diet: number
  days_followed_workout: number
  days_followed_sleep: number
  days_followed_water: number
  days_followed_steps: number
}

type WeeklyBody = {
  checkinType: 'weekly'
  weight: number
  chest: number
  thigh: number
  navel: number
  diet_adherence: number
  workout_adherence: number
  energy_level: number
  sleep_quality: number
  stress_level: number
  hunger_level: number
  motivation_level: number
  progress_rating: number
  progress_notes?: string | null
  digestion?: string | null
  pain_injuries?: string | null
  cardio_completed?: string | null
  cardio_time?: string | null
  additional_notes?: string | null
  workout_split_preference?: string | null
  workout_difficulty?: string | null
  workout_intensity?: string | null
  workout_volume?: string | null
  wants_plan_update?: boolean | null
  progress_photo_front?: string | null
  progress_photo_side?: string | null
  progress_photo_back?: string | null
  extra_photos?: string[]
  plan_version?: number | null
  /** When the client opened the form. Only used for the short grace period after closing. */
  form_opened_at?: string | null
  days_followed_diet: number
  days_followed_workout: number
  days_followed_sleep: number
  days_followed_water: number
  days_followed_steps: number
}

type SubmitBody = MidWeekBody | WeeklyBody

function isScore(n: unknown): n is number {
  return typeof n === 'number' && n >= 1 && n <= 10
}

function validateBody(body: SubmitBody, options?: { gender?: string | null }): string | null {
  if (body.checkinType === 'mid_week') {
    if (!isScore(body.diet_adherence)) return 'Invalid diet adherence.'
    if (!isScore(body.workout_adherence)) return 'Invalid workout adherence.'
    if (!isScore(body.energy_level)) return 'Invalid energy level.'
    if (!isScore(body.sleep_quality)) return 'Invalid sleep quality.'
    if (!isScore(body.stress_level)) return 'Invalid stress level.'
    if (!isScore(body.hunger_level)) return 'Invalid hunger level.'
    const midDays = parseAdherenceDays(body, 3)
    if (midDays.error) return midDays.error
    if (!body.adherence_wins?.trim()) return 'Adherence wins are required.'
    if (!body.adherence_struggles?.trim()) return 'Adherence struggles are required.'
    return null
  }

  if (!body.weight || body.weight <= 0) return 'Invalid weight.'
  if (!body.chest || body.chest <= 0) return 'Invalid chest measurement.'
  if (!body.thigh || body.thigh <= 0) return 'Invalid thigh measurement.'
  if (!body.navel || body.navel <= 0) return 'Invalid belly (navel) measurement.'
  if (!isScore(body.diet_adherence)) return 'Invalid diet adherence.'
  if (!isScore(body.workout_adherence)) return 'Invalid workout adherence.'
  const weeklyDays = parseAdherenceDays(body, 7)
  if (weeklyDays.error) return weeklyDays.error
  if (!isScore(body.energy_level)) return 'Invalid energy level.'
  if (!isScore(body.sleep_quality)) return 'Invalid sleep quality.'
  if (!isScore(body.stress_level)) return 'Invalid stress level.'
  if (!isScore(body.hunger_level)) return 'Invalid hunger level.'
  if (!isScore(body.motivation_level)) return 'Invalid motivation level.'
  if (!isScore(body.progress_rating)) return 'Invalid progress rating.'
  if (!body.progress_notes?.trim()) return 'Progress notes are required.'
  if (!body.digestion?.trim()) return 'Digestion is required.'
  if (!body.pain_injuries?.trim()) return 'Pain or injuries are required.'
  if (!body.cardio_completed?.trim()) return 'Cardio completed is required.'
  if (!body.additional_notes?.trim()) return 'Additional notes are required.'
  if (!normalizeCheckinSplitPreference(body.workout_split_preference)) {
    return 'Choose whether to keep or change your workout split.'
  }
  if (body.workout_intensity != null && body.workout_intensity !== '' && !normalizeWorkoutIntensity(body.workout_intensity)) {
    return 'Choose how hard each set should feel, or leave it for us.'
  }
  if (body.workout_volume != null && body.workout_volume !== '' && !normalizeWorkoutVolume(body.workout_volume)) {
    return 'Choose how much work you want, or leave it for us.'
  }
  if (!areProgressPhotosOptional(options?.gender)) {
    if (!body.progress_photo_front || !body.progress_photo_side || !body.progress_photo_back) {
      return 'Progress photos are required.'
    }
  }
  return null
}

export async function POST(request: Request) {
  try {
    logApiDev('checkin_submit_started', {
      host: request.headers.get('host'),
      hasCookie: Boolean(request.headers.get('cookie')),
    })

    const auth = await requireEntitledClientApiUser({ mutation: true })
    if (!auth.ok) {
      logApiDev('checkin_submit_auth_failed', { sessionFound: false })
      return auth.response
    }

    const { supabase, user } = auth
    logApiDev('checkin_submit_auth_ok', { userId: user.id, sessionFound: true })

    let body: SubmitBody
    try {
      body = (await request.json()) as SubmitBody
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 })
    }

    if (body.checkinType !== 'mid_week' && body.checkinType !== 'weekly') {
      return NextResponse.json({ success: false, error: 'Invalid check-in type.' }, { status: 400 })
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select(
        'id, name, email, gender, coach_id, onboarding_complete, checkin_schedule_started_at, instant_gates_enabled, addon_tracker_entitled, addon_journey_entitled, addon_ai_chat_entitled, access_source'
      )
      .eq('id', user.id)
      .single()

    if (profileError || !profile) {
      return NextResponse.json({ success: false, error: 'Profile not found.' }, { status: 404 })
    }

    const { assertInstantFeatureAccess } = await import('@/lib/instant-feature-guard')
    const denied = await assertInstantFeatureAccess(user.id, profile, 'tracker')
    if (denied) return denied

    const validationError = validateBody(body, { gender: profile.gender })
    if (validationError) {
      return NextResponse.json({ success: false, error: validationError }, { status: 400 })
    }

    if (!profile.coach_id) {
      const assigned = await autoAssignCoachToClient(user.id)
      if (assigned.coachId) profile.coach_id = assigned.coachId
    }

    if (!profile.coach_id) {
      return NextResponse.json(
        { success: false, error: 'Check-in could not be opened just now. Try again in a minute.' },
        { status: 503 }
      )
    }

    if (!profile.onboarding_complete) {
      return NextResponse.json({ success: false, error: 'Complete onboarding first.' }, { status: 400 })
    }

    if (!profile.checkin_schedule_started_at) {
      return NextResponse.json(
        {
          success: false,
          error: 'Your check-in schedule starts when your first plan arrives.',
        },
        { status: 403 }
      )
    }

    const { data: existingCheckins } = await supabase
      .from('checkins')
      .select('id, checkin_type, coaching_week, coaching_day, reviewed')
      .eq('client_id', user.id)

    const priorCheckins = existingCheckins ?? []
    const today = new Date()
    const lateWeekly =
      body.checkinType === 'weekly'
        ? resolveLateWeeklyCheckin(profile.checkin_schedule_started_at, priorCheckins, today, {
            clientId: user.id,
            formOpenedAt: typeof body.form_opened_at === 'string' ? body.form_opened_at : null,
          })
        : null
    const scheduled =
      lateWeekly?.scheduled ??
      resolveCheckinSubmissionSlot(
        profile.checkin_schedule_started_at,
        body.checkinType as CheckinType,
        priorCheckins
      )

    if (!scheduled) {
      return NextResponse.json({ success: false, error: 'Check-in already submitted for this week.' }, { status: 409 })
    }

    if (!lateWeekly && !shouldBypassCheckinScheduleServer(request.headers.get('host'))) {
      if (isCheckinSubmissionWindowClosed(scheduled.dueDate, today, scheduled.type)) {
        return NextResponse.json(
          {
            success: false,
            error:
              'This check-in window has closed. Please wait for your next scheduled check-in.',
          },
          { status: 403 }
        )
      }
      if (!isWithinCheckinSubmissionWindow(scheduled.dueDate, today, scheduled.type)) {
        return NextResponse.json(
          { success: false, error: 'This check-in is not available yet.' },
          { status: 403 }
        )
      }
    }

    const { data: existing } = await supabase
      .from('checkins')
      .select('id')
      .eq('client_id', user.id)
      .eq('coaching_week', scheduled.coachingWeek)
      .eq('checkin_type', body.checkinType)
      .maybeSingle()

    if (existing) {
      return NextResponse.json({ success: false, error: 'Check-in already submitted for this week.' }, { status: 409 })
    }

    const dueDateStr = scheduled.dueDate.toISOString().slice(0, 10)
    const baseRow = {
      client_id: user.id,
      coach_id: profile.coach_id,
      checkin_type: body.checkinType,
      coaching_week: scheduled.coachingWeek,
      coaching_day: scheduled.coachingDay,
      due_date: dueDateStr,
      due_at: scheduled.dueDate.toISOString(),
      diet_adherence: body.diet_adherence,
      workout_adherence: body.workout_adherence,
      energy_level: body.energy_level,
      sleep_quality: body.sleep_quality,
      stress_level: body.stress_level,
      hunger_level: body.hunger_level,
      days_followed_diet: body.days_followed_diet,
      days_followed_workout: body.days_followed_workout,
      days_followed_sleep: body.days_followed_sleep,
      days_followed_water: body.days_followed_water,
      days_followed_steps: body.days_followed_steps,
      adherence_score: body.diet_adherence,
      training_performance: body.workout_adherence,
      pain_injuries: body.pain_injuries ?? null,
      reviewed: false,
      // Every client gets the weekly plan, or the short mid-week reply, on the same timer.
      auto_reply_at: shouldScheduleCheckinAutoReply(body.checkinType, profile.coach_id)
        ? computeAutoReplyAt(new Date()).toISOString()
        : null,
    }

    const planSlug = body.checkinType === 'weekly' ? await fetchCapturedPlanSlug(user.id) : null
    let weeklyPlanChoice: boolean | null = null
    if (body.checkinType === 'weekly' && offersSundayPlanChoice(planSlug)) {
      if (typeof body.wants_plan_update !== 'boolean') {
        return NextResponse.json(
          { success: false, error: 'Choose whether you want a new plan this week.' },
          { status: 400 }
        )
      }
      weeklyPlanChoice = body.wants_plan_update
    }

    // Persist cardio preference only — never republish the plan inline.
    // Full plan activation during submit was timing out browsers ("Failed to fetch").
    const weeklyCardioTier = body.checkinType === 'weekly' ? ('plenty' as const) : null
    if (weeklyCardioTier) {
      const cardioSave = await persistCardioTimePreference(
        createAdminClient(),
        user.id,
        weeklyCardioTier,
        { allowUpdate: true }
      )
      if (!cardioSave.ok) {
        return NextResponse.json({ success: false, error: cardioSave.error }, { status: 500 })
      }
    }

    let insertRow: Record<string, unknown>

    if (body.checkinType === 'mid_week') {
      insertRow = {
        ...baseRow,
        adherence_wins: body.adherence_wins ?? null,
        adherence_struggles: body.adherence_struggles ?? null,
        questions_for_coach: body.questions_for_coach ?? null,
        notes: body.additional_comments ?? null,
      }
    } else {
      insertRow = {
        ...baseRow,
        weight: body.weight,
        chest: body.chest,
        thigh: body.thigh,
        navel: body.navel,
        waist: body.navel,
        motivation_level: body.motivation_level,
        progress_rating: body.progress_rating,
        progress_notes: body.progress_notes ?? null,
        digestion: body.digestion ?? null,
        cardio_completed: body.cardio_completed ?? null,
        notes: body.additional_notes ?? null,
        workout_split_preference: normalizeCheckinSplitPreference(body.workout_split_preference),
        workout_intensity: normalizeWorkoutIntensity(body.workout_intensity) ?? 'decide',
        workout_volume: normalizeWorkoutVolume(body.workout_volume) ?? 'decide',
        workout_difficulty:
          (normalizeWorkoutIntensity(body.workout_intensity) ?? 'decide') !== 'decide' ||
          (normalizeWorkoutVolume(body.workout_volume) ?? 'decide') !== 'decide'
            ? deriveWorkoutDifficulty(body.workout_intensity, body.workout_volume)
            : normalizeWorkoutDifficulty(body.workout_difficulty) ?? 'keep',
        wants_plan_update: weeklyPlanChoice,
        progress_photo_front: body.progress_photo_front ?? null,
        progress_photo_side: body.progress_photo_side ?? null,
        progress_photo_back: body.progress_photo_back ?? null,
        extra_photos: body.extra_photos ?? [],
        plan_version: body.plan_version ?? null,
      }
    }

    // Validation above has run and client_id is the authenticated user. The row is written with the
    // service role, so clients need no direct insert policy on checkins.
    const { data: inserted, error: insertError } = await createAdminClient()
      .from('checkins')
      .insert(insertRow)
      .select('id')
      .single()

    if (insertError || !inserted) {
      logApiDev('checkin_submit_insert_failed', { userId: user.id, error: insertError?.message })
      return NextResponse.json(
        { success: false, error: insertError?.message ?? 'Failed to save check-in.' },
        { status: 500 }
      )
    }

    await supabase
      .from('profiles')
      .update(
        body.checkinType === 'weekly'
          ? { checkin_awaiting: true, checkin_overdue: false }
          : { checkin_overdue: false }
      )
      .eq('id', user.id)

    if (body.checkinType === 'weekly') {
      const summary = buildCheckinSummary({
        weight: body.weight,
        diet_adherence: body.diet_adherence,
        workout_adherence: body.workout_adherence,
        energy_level: body.energy_level,
        sleep_quality: body.sleep_quality,
        stress_level: body.stress_level,
        hunger_level: body.hunger_level,
        motivation_level: body.motivation_level,
        pain_injuries: body.pain_injuries ?? null,
        notes: body.additional_notes ?? null,
      })

      const { error: journeyError } = await supabase.from('journey_entries').insert({
        client_id: user.id,
        checkin_id: inserted.id,
        entry_date: new Date().toISOString(),
        weight: body.weight,
        photo_front: body.progress_photo_front ?? null,
        photo_side: body.progress_photo_side ?? null,
        photo_back: body.progress_photo_back ?? null,
        extra_photos: body.extra_photos ?? [],
        checkin_summary: summary,
        plan_version: body.plan_version ?? null,
      })

      if (journeyError) {
        logApiDev('checkin_submit_journey_failed', { userId: user.id, error: journeyError.message })
      }
    }

    const admin = createAdminClient()
    const { data: coach } = await admin
      .from('coaches')
      .select('user_id')
      .eq('id', profile.coach_id)
      .maybeSingle()

    const clientName = profile.name || profile.email || 'A client'
    if (coach?.user_id && !isAutoDeliveryCoach(profile.coach_id)) {
      const template = NotificationTemplates.checkinSubmitted(clientName, body.checkinType)
      await sendNotification({
        userId: coach.user_id,
        ...template,
        metadata: { checkinId: inserted.id, clientId: user.id, checkinType: body.checkinType },
        actionUrl: `/coach/checkin/${inserted.id}`,
      })
    }

    invalidateForEvent('checkin_submitted', user.id)
    invalidateForEvent('journey_updated', user.id)

    // Weekly check-ins must NEVER post into the shared client/coach chat.
    // They always go to the check-in review page + next-week AI draft instead.
    // Mid-week summaries still post to chat unless this client has no chat (Piyush).
    if (body.checkinType === 'mid_week') {
      if (coachIdHasClientChat(profile.coach_id)) {
        const chatMessage = formatMidWeekCheckinChatMessage({
          coachingWeek: scheduled.coachingWeek,
          dietAdherence: body.diet_adherence,
          workoutAdherence: body.workout_adherence,
          energyLevel: body.energy_level,
          sleepQuality: body.sleep_quality,
          stressLevel: body.stress_level,
          adherenceWins: body.adherence_wins,
          adherenceStruggles: body.adherence_struggles,
          painInjuries: body.pain_injuries,
          questionsForCoach: body.questions_for_coach,
        })

        void postCheckinToCoachChat(supabase, {
          clientId: user.id,
          coachId: profile.coach_id,
          message: chatMessage,
          checkinId: inserted.id,
          checkinType: 'mid_week',
        }).catch((err) => console.error('[checkin-submit] chat post failed:', err))
      }
    }

    let planUpdateScheduled = false
    if (body.checkinType === 'weekly') {
      const autoUpdate =
        shouldGenerateChosenWeeklyPlan({
          planSlug,
          coachingWeek: scheduled.coachingWeek,
          wantsPlanUpdate: weeklyPlanChoice,
        }) &&
        !coachRequiresManualPlanDelivery(profile.coach_id)
      planUpdateScheduled = autoUpdate

      if (weeklyCardioTier) {
        const cardioTier = weeklyCardioTier
        after(() =>
          republishActivePlanCardio(createAdminClient(), user.id, cardioTier).catch((err) =>
            console.error('[checkin-submit] cardio plan republish failed:', err)
          )
        )
      }

      if (profile.coach_id) {
        const admin = createAdminClient()
        after(() =>
          seedPlannerCheckin(admin, {
            clientId: user.id,
            coachId: profile.coach_id,
            checkinId: inserted.id,
          }).catch((err) => console.error('[checkin-submit] planner seed failed:', err))
        )
      }

      if (autoUpdate && !(await openAiBillingHoldUntil())) {
        void persistDraftGenerationStarted({
          clientId: user.id,
          coachId: profile.coach_id,
          checkinId: inserted.id,
          trigger: 'auto',
        }).catch((err) => console.error('[checkin-submit] draft start log failed:', err))

        after(() =>
          generateWeeklyPlanDraft({
            clientId: user.id,
            coachId: profile.coach_id,
            checkinId: inserted.id,
            coachingWeek: scheduled.coachingWeek,
            trigger: 'auto',
          }).catch((err) => console.error('[checkin-submit] auto draft failed:', err))
        )
      }

      after(() =>
        import('@/lib/client-reports/deliver-weekly-workbook')
          .then(({ deliverWeeklyCheckinWorkbook }) =>
            deliverWeeklyCheckinWorkbook({ clientId: user.id, checkinId: inserted.id })
          )
          .catch((err) => console.error('[checkin-submit] weekly workbook failed:', err))
      )
    }

    logApiDev('checkin_submit_success', {
      userId: user.id,
      coachId: profile.coach_id,
      checkinId: inserted.id,
      checkinType: body.checkinType,
      coachingWeek: scheduled.coachingWeek,
    })

    return NextResponse.json({
      success: true,
      checkinId: inserted.id,
      checkinType: body.checkinType,
      coachingWeek: scheduled.coachingWeek,
      planUpdateScheduled,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Check-in submission failed'
    logApiDev('checkin_submit_exception', { error: message })
    console.error('[checkin-submit] unhandled:', err)
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}
