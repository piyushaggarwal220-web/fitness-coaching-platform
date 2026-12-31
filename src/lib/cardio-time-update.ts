import type { SupabaseClient } from '@supabase/supabase-js'
import {
  applyCardioTierToText,
  ensureElevatedHeartRateCardio,
  parseCardioTier,
  type CardioTier,
} from '@/lib/ai/cardio-tiers'
import { AI_DRAFT_DELIVERY_STATE, activatePlan, getNextPlanVersion } from '@/lib/plans'
import { recoverWorkoutPlanFromHistory } from '@/lib/recover-workout-plan'
import { isWorkoutPaused } from '@/lib/workout-pause'

type OnboardingData = {
  training?: Record<string, unknown> | null
  [key: string]: unknown
} | null

/** Cardio text for the active plan once the client has a tier answer. */
export function cardioTextForAnswer(
  data: OnboardingData,
  currentCardio: string | null | undefined,
  tier: CardioTier,
  limits: { injuries?: string | null; medical_notes?: string | null } = {}
): string {
  const merged = { ...(data ?? {}), training: { ...(data?.training ?? {}), cardioTime: tier } }
  return applyCardioTierToText(
    { injuries: limits.injuries, medical_notes: limits.medical_notes, onboarding_data: merged as never },
    currentCardio ?? ''
  )
}

export type CardioTimeSaveResult =
  | { ok: true; alreadyAnswered: boolean; republished: boolean; planId: string | null }
  | { ok: false; error: string }

export type CardioPreferenceSaveResult =
  | { ok: true; changed: boolean; previous: CardioTier | null }
  | { ok: false; error: string }

/**
 * Persist only the cardio-time answer on the profile.
 * Fast path for check-in submit — never republishes a plan here.
 */
export async function persistCardioTimePreference(
  admin: SupabaseClient,
  userId: string,
  tier: CardioTier,
  options?: { allowUpdate?: boolean }
): Promise<CardioPreferenceSaveResult> {
  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('onboarding_data')
    .eq('id', userId)
    .maybeSingle()
  if (profileError) return { ok: false, error: profileError.message }
  if (!profile) return { ok: false, error: 'Profile not found.' }

  const data = (profile.onboarding_data ?? null) as OnboardingData
  const existing = parseCardioTier((data?.training as { cardioTime?: string | null } | undefined)?.cardioTime)
  if (existing && !options?.allowUpdate) {
    return { ok: true, changed: false, previous: existing }
  }
  if (existing === tier) {
    return { ok: true, changed: false, previous: existing }
  }

  const merged = { ...(data ?? {}), training: { ...(data?.training ?? {}), cardioTime: tier } }
  const { error: saveError } = await admin
    .from('profiles')
    .update({ onboarding_data: merged, updated_at: new Date().toISOString() })
    .eq('id', userId)
  if (saveError) return { ok: false, error: saveError.message }

  return { ok: true, changed: true, previous: existing }
}

/**
 * Rewrite only the cardio section of the active plan for the saved tier.
 * Safe to run after the HTTP response (Vercel `after`).
 */
export async function republishActivePlanCardio(
  admin: SupabaseClient,
  userId: string,
  tier: CardioTier
): Promise<CardioTimeSaveResult> {
  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('onboarding_data, injuries, medical_notes')
    .eq('id', userId)
    .maybeSingle()
  if (profileError) return { ok: false, error: profileError.message }
  if (!profile) return { ok: false, error: 'Profile not found.' }

  const data = (profile.onboarding_data ?? null) as OnboardingData
  const { data: active, error: activeError } = await admin
    .from('plans')
    .select('id, client_id, coach_id, title, phase, workout_plan, nutrition_plan, cardio_plan, supplement_plan, coach_notes')
    .eq('client_id', userId)
    .eq('active', true)
    .order('version', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (activeError) return { ok: false, error: activeError.message }
  if (!active) return { ok: true, alreadyAnswered: false, republished: false, planId: null }

  // The saved answer is applied when the coach resumes the workout.
  if (isWorkoutPaused(active.workout_plan)) {
    return { ok: true, alreadyAnswered: false, republished: false, planId: active.id }
  }

  const nextCardio = ensureElevatedHeartRateCardio(
    {
      injuries: profile.injuries,
      medical_notes: profile.medical_notes,
      onboarding_data: {
        ...(data ?? {}),
        training: { ...(data?.training ?? {}), cardioTime: tier },
      } as never,
    },
    active.cardio_plan
  )
  if (nextCardio === (active.cardio_plan ?? '')) {
    return { ok: true, alreadyAnswered: false, republished: false, planId: active.id }
  }
  if (!active.coach_id) {
    return { ok: false, error: 'Your plan has no coach assigned, so the cardio update cannot be published yet.' }
  }

  const workoutPlan = await recoverWorkoutPlanFromHistory(admin, userId, active.workout_plan)
  const version = await getNextPlanVersion(admin, userId)
  const now = new Date().toISOString()
  const { data: draft, error: draftError } = await admin
    .from('plans')
    .insert({
      client_id: userId,
      coach_id: active.coach_id,
      title: active.title,
      phase: active.phase,
      workout_plan: workoutPlan,
      nutrition_plan: active.nutrition_plan,
      cardio_plan: nextCardio,
      supplement_plan: active.supplement_plan,
      coach_notes: active.coach_notes,
      version,
      ...AI_DRAFT_DELIVERY_STATE,
      created_at: now,
      updated_at: now,
    })
    .select('id')
    .single()
  if (draftError || !draft) return { ok: false, error: draftError?.message ?? 'Could not save the cardio update.' }

  const published = await activatePlan(
    admin,
    { id: draft.id, client_id: userId, coach_id: active.coach_id },
    { skipReplyWait: true }
  )
  if (published.error) return { ok: false, error: published.error }

  return { ok: true, alreadyAnswered: false, republished: true, planId: draft.id }
}

/**
 * Save the extra-cardio answer, then rewrite only the cardio section of the active plan.
 * Used by the dashboard prompt. Check-in submit must not call this inline — use
 * persistCardioTimePreference + after(republishActivePlanCardio) instead.
 */
export async function saveCardioTimeAnswer(
  admin: SupabaseClient,
  userId: string,
  tier: CardioTier,
  options?: { allowUpdate?: boolean }
): Promise<CardioTimeSaveResult> {
  const saved = await persistCardioTimePreference(admin, userId, tier, options)
  if (!saved.ok) return saved
  if (!saved.changed) {
    return { ok: true, alreadyAnswered: true, republished: false, planId: null }
  }
  return republishActivePlanCardio(admin, userId, tier)
}
