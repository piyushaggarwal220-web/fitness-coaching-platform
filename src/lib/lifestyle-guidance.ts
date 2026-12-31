import type { SupabaseClient } from '@supabase/supabase-js'
import { defaultDailyStepTarget, extractStepCount } from '@/lib/ai/cardio-steps'
import {
  buildCardioPlanText,
  cardioTierForPlan,
  ensureElevatedHeartRateCardio,
  hasElevatedCardioLine,
  hasCompulsoryWeeklyCardio,
  hasLowerLimbJointLimit,
  tierKeepsSteps,
} from '@/lib/ai/cardio-tiers'
import { encodePlanMeta, parsePlanMeta, stripPlanMeta } from '@/lib/plan-metadata'
import { buildPausedCardio, parseWorkoutPause } from '@/lib/workout-pause'

export const SLEEP_WATER_HEADER = 'Sleep and water'

export type LifestyleGuidanceProfile = {
  sleep_duration?: string | null
  injuries?: string | null
  medical_notes?: string | null
  onboarding_data?: {
    training?: {
      cardioTime?: string | null
    } | null
    lifestyle?: {
      dailySteps?: string | null
      waterIntake?: string | null
    } | null
  } | null
}

export type LifestyleGuidancePlan = {
  cardio_plan?: string | null
  coach_notes?: string | null
  nutrition_plan?: string | null
  workout_plan?: string | null
}

export function defaultWaterLiters(habit: string | null | undefined): number {
  const raw = String(habit ?? '').trim().toLowerCase()
  if (!raw) return 3
  if (raw === 'under_1l' || raw.includes('under_1') || raw.includes('under 1')) return 2
  if (raw === '1_2l' || raw.includes('1_2') || raw.includes('1–2') || raw.includes('1-2')) return 2.5
  if (raw === '2_3l' || raw.includes('2_3') || raw.includes('2–3') || raw.includes('2-3')) return 3
  if (raw === 'over_3l' || raw.includes('over_3') || raw.includes('3 l+') || raw.includes('3+')) return 3.5
  const liters = raw.match(/(\d+(?:\.\d+)?)\s*l/)
  if (liters) {
    const n = Number(liters[1])
    if (Number.isFinite(n) && n >= 1 && n <= 6) return Math.min(4, Math.max(2, n))
  }
  return 3
}

export function defaultSleepHours(value: string | null | undefined): number {
  const raw = String(value ?? '').trim().toLowerCase()
  if (!raw) return 8
  if (raw.includes('less_than_6') || raw.includes('less than 6')) return 7
  if (raw.includes('6_to_7') || raw.includes('6–7') || raw.includes('6-7')) return 7.5
  if (raw.includes('7_to_8') || raw.includes('7–8') || raw.includes('7-8')) return 8
  if (raw.includes('8_plus') || raw.includes('8+')) return 8
  const n = Number(raw.match(/(\d+(?:\.\d+)?)/)?.[1])
  if (Number.isFinite(n) && n >= 5 && n <= 10) return n
  return 8
}

export function formatSleepHours(hours: number): string {
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(1).replace(/\.0$/, '')
}

export function planHasStepGuidance(plan: LifestyleGuidancePlan): boolean {
  return extractStepCount(plan.cardio_plan) != null
}

export function textHasWaterGuidance(text: string | null | undefined): boolean {
  return /(\d+(?:\.\d+)?)\s*l(?:iters?)?\b|\d{3,5}\s*ml\b/i.test(text ?? '')
}

export function textHasSleepGuidance(text: string | null | undefined): boolean {
  const raw = text ?? ''
  return (
    /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?).{0,24}sleep/i.test(raw) ||
    /sleep.{0,24}(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)/i.test(raw) ||
    /bed(?:time)?\s*(?:by|at)/i.test(raw) ||
    /aim for \d/i.test(raw)
  )
}

export function buildSleepWaterGuidance(profile: LifestyleGuidanceProfile): string {
  const hours = formatSleepHours(defaultSleepHours(profile.sleep_duration))
  const liters = defaultWaterLiters(profile.onboarding_data?.lifestyle?.waterIntake)
  return [
    SLEEP_WATER_HEADER,
    `Sleep: get ${hours} hours. Keep a steady bedtime and wake time, and dim screens in the last hour before bed.`,
    `Water: drink ${liters} liters across the day. A glass with each meal and one between meals is enough.`,
  ].join('\n')
}

export function withSleepWaterGuidance(
  coachNotes: string | null | undefined,
  profile: LifestyleGuidanceProfile
): string {
  const visible = stripPlanMeta(coachNotes)
  if (textHasSleepGuidance(visible) && textHasWaterGuidance(visible)) {
    return (coachNotes ?? '').trim()
  }

  const block = buildSleepWaterGuidance(profile)
  const nextVisible = [visible, block].filter(Boolean).join('\n\n')

  const meta = parsePlanMeta({ title: '', coach_notes: coachNotes ?? '' })
  if (coachNotes?.includes('@@META')) {
    return encodePlanMeta(meta, nextVisible) ?? nextVisible
  }
  return nextVisible
}

export function applyLifestyleGuidance(
  plan: LifestyleGuidancePlan,
  profile: LifestyleGuidanceProfile
): {
  cardio_plan: string
  coach_notes: string
  addedSteps: boolean
  addedElevatedCardio: boolean
  addedSleepWater: boolean
} {
  const pause = parseWorkoutPause(plan.workout_plan)
  if (pause) {
    const notes = withSleepWaterGuidance(plan.coach_notes ?? '', profile)
    return {
      cardio_plan: buildPausedCardio(pause),
      coach_notes: notes,
      addedSteps: false,
      addedElevatedCardio: false,
      addedSleepWater: stripPlanMeta(notes) !== stripPlanMeta(plan.coach_notes ?? ''),
    }
  }

  const habit = profile.onboarding_data?.lifestyle?.dailySteps
  const existingSteps = extractStepCount(plan.cardio_plan)
  // Always a real tier: answered clients keep theirs, unanswered get the default elevated tier.
  const tier = cardioTierForPlan(profile)
  const keepsSteps = tierKeepsSteps(tier)
  const addedSteps = keepsSteps && existingSteps == null
  // Keep coach-edited elevated text when the steps line still matches the tier.
  // Rebuild when the elevated line is missing or the steps line does not match.
  const stepsMatchTier = keepsSteps ? existingSteps != null : existingSteps == null
  const keepExistingCardio = hasElevatedCardioLine(plan.cardio_plan) && stepsMatchTier
  const lowImpact = hasLowerLimbJointLimit(profile)
  const beforeCardio = plan.cardio_plan ?? ''
  const cardio_plan = keepExistingCardio
    ? beforeCardio
    : buildCardioPlanText(
        tier,
        keepsSteps ? (existingSteps ?? defaultDailyStepTarget(habit)) : null,
        lowImpact,
        profile
      )
  const withHeartRate = ensureElevatedHeartRateCardio(profile, cardio_plan)
  const addedElevatedCardio =
    !hasCompulsoryWeeklyCardio(beforeCardio) && hasCompulsoryWeeklyCardio(withHeartRate)

  const beforeNotes = plan.coach_notes ?? ''
  const coach_notes = withSleepWaterGuidance(beforeNotes, profile)
  const addedSleepWater = stripPlanMeta(coach_notes) !== stripPlanMeta(beforeNotes)

  return { cardio_plan: withHeartRate, coach_notes, addedSteps, addedElevatedCardio, addedSleepWater }
}

export async function persistLifestyleGuidance(
  admin: SupabaseClient,
  planId: string,
  plan: LifestyleGuidancePlan,
  profile: LifestyleGuidanceProfile
): Promise<{ addedSteps: boolean; addedElevatedCardio: boolean; addedSleepWater: boolean }> {
  const next = applyLifestyleGuidance(plan, profile)
  if (!next.addedSteps && !next.addedElevatedCardio && !next.addedSleepWater) {
    return { addedSteps: false, addedElevatedCardio: false, addedSleepWater: false }
  }
  const { error } = await admin
    .from('plans')
    .update({
      cardio_plan: next.cardio_plan,
      coach_notes: next.coach_notes || null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', planId)
  if (error) throw new Error(error.message)
  return {
    addedSteps: next.addedSteps,
    addedElevatedCardio: next.addedElevatedCardio,
    addedSleepWater: next.addedSleepWater,
  }
}
