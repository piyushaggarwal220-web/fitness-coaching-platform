import type { SupabaseClient } from '@supabase/supabase-js'
import type { AppRouterInstance } from 'next/dist/shared/lib/app-router-context.shared-runtime'
import {
  ensureAuthSession,
  fetchClientProfile,
  getRoleHomePath,
  isDefinitivelyOnboardingIncomplete,
  isOnboardingComplete,
  redirectToLogin,
  restoreSession,
  seedAuthenticatedClientSession,
} from '@/lib/session-restore'
import { shouldBypassPaymentGuardClient } from '@/lib/dev-mode'
import { getClientPaymentGatePath, hasClientEntitlement } from '@/lib/entitlements'
import { inferFitnessGoal } from '@/lib/ai/goal-inference'
import { invalidateForEvent } from '@/lib/ai/prompt-cache'
import { evaluateComplexityInputs } from '@/lib/complexity/input-guards'
import { parseHeightCm, validateHeightCm } from '@/lib/height'
import { parseCardioTier } from '@/lib/ai/cardio-tiers'
import {
  ALL_PLAN_GOAL_OPTIONS,
  deriveCoachingCategory,
  formatSelectedGoals,
  validateSelectedPlanGoals,
} from '@/lib/plan-goals'
import { validateCoachPersonalities } from '@/lib/coach-personality'
import type {
  OnboardingData,
  OnboardingFormData,
  OnboardingProfile,
} from '@/types/database'
import { importWithChunkRetry } from '@/lib/chunk-load-recovery'
import {
  ONBOARDING_SPLIT_PREFERENCE_OPTIONS,
  WORKOUT_INTENSITY_OPTIONS,
  WORKOUT_VOLUME_OPTIONS,
  onboardingSplitPreferenceLabel,
  workoutIntensityLabel,
  workoutVolumeLabel,
} from '@/lib/ai/workout-split'

export {
  ONBOARDING_SPLIT_PREFERENCE_OPTIONS,
  WORKOUT_INTENSITY_OPTIONS,
  WORKOUT_VOLUME_OPTIONS,
  onboardingSplitPreferenceLabel,
  workoutIntensityLabel,
  workoutVolumeLabel,
}

export const ONBOARDING_PHOTO_BUCKET = 'onboarding-photos'

/** Survives mobile camera app-switches that remount the onboarding page. */
const ONBOARDING_WIZARD_DRAFT_KEY = 'onboarding_wizard_draft_v2'
const ONBOARDING_WIZARD_DRAFT_TTL_MS = 6 * 60 * 60 * 1000

type OnboardingWizardDraft = {
  userId: string
  step: number
  questionId?: string
  savedAt: number
  /** Keeps uploaded photo paths across camera remounts / chunk reloads. */
  photoUrls?: SavedPhotoUrls | null
}

export type OnboardingWizardDraftState = {
  step: number
  questionId: string | null
  photoUrls: SavedPhotoUrls | null
}

export function emptySavedPhotoUrls(): SavedPhotoUrls {
  return { front: null, side: null, back: null }
}

export function mergeSavedPhotoUrls(
  base: SavedPhotoUrls | null | undefined,
  patch?: Partial<SavedPhotoUrls> | null
): SavedPhotoUrls {
  return {
    front: patch?.front || base?.front || null,
    side: patch?.side || base?.side || null,
    back: patch?.back || base?.back || null,
  }
}

function normalizeDraftPhotoUrls(value: unknown): SavedPhotoUrls | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Partial<SavedPhotoUrls>
  const merged = mergeSavedPhotoUrls(emptySavedPhotoUrls(), {
    front: typeof record.front === 'string' ? record.front : null,
    side: typeof record.side === 'string' ? record.side : null,
    back: typeof record.back === 'string' ? record.back : null,
  })
  if (!merged.front && !merged.side && !merged.back) return null
  return merged
}

export function saveOnboardingWizardDraft(
  userId: string,
  step: number,
  photoUrls?: SavedPhotoUrls | null,
  questionId?: string | null
): void {
  if (typeof window === 'undefined' || !userId) return
  try {
    const payload: OnboardingWizardDraft = {
      userId,
      step,
      questionId: questionId || undefined,
      savedAt: Date.now(),
      photoUrls: photoUrls ? mergeSavedPhotoUrls(photoUrls) : undefined,
    }
    sessionStorage.setItem(ONBOARDING_WIZARD_DRAFT_KEY, JSON.stringify(payload))
  } catch {
    // ignore quota / private mode
  }
}

export function loadOnboardingWizardDraft(userId: string): OnboardingWizardDraftState | null {
  if (typeof window === 'undefined' || !userId) return null
  try {
    const raw =
      sessionStorage.getItem(ONBOARDING_WIZARD_DRAFT_KEY) ??
      // Migrate older drafts that only stored the step.
      sessionStorage.getItem('onboarding_wizard_draft_v1')
    if (!raw) return null
    const parsed = JSON.parse(raw) as OnboardingWizardDraft
    if (parsed.userId !== userId) return null
    if (typeof parsed.step !== 'number' || !Number.isFinite(parsed.step)) return null
    if (Date.now() - parsed.savedAt > ONBOARDING_WIZARD_DRAFT_TTL_MS) return null
    return {
      step: parsed.step,
      questionId: typeof parsed.questionId === 'string' ? parsed.questionId : null,
      photoUrls: normalizeDraftPhotoUrls(parsed.photoUrls),
    }
  } catch {
    return null
  }
}

export function clearOnboardingWizardDraft(): void {
  if (typeof window === 'undefined') return
  try {
    sessionStorage.removeItem(ONBOARDING_WIZARD_DRAFT_KEY)
    sessionStorage.removeItem('onboarding_wizard_draft_v1')
  } catch {
    // ignore
  }
}

export const ONBOARDING_SCREEN_COUNT = 23

/**
 * Day-1 wizard content steps (must-haves for coaching).
 * One screen can still hold several fields until the one-question flow renders them alone.
 * Gym stations (9), food likes, and supplements (20) are always asked.
 */
export const ONBOARDING_DAY1_CORE_STEPS = [
  0, // Basic info
  1, // About you
  2, // Goals
  3, // Goal timeline
  4, // Daily life + night shift
  5, // Steps + sleep
  6, // Stress, water, flux
  7, // Training setup
  8, // Training schedule + cardio time
  9, // Gym stations / home equipment
  10, // Movement comfort + recent program
  11, // Medical background
  12, // Pain + medications
  13, // Diet type
  14, // Protein sources
  15, // Allergies, dislikes, fruits, vegetables, oats, dairy
  16, // Budget & cooking
  17, // Breakfast, lunch, staple, who cooks
  18, // Dinner, snacks, morning drink
  19, // Meal timings
  20, // Supplements
  21, // Progress photos
  22, // Review / terms
] as const

export const YES_NO_OPTIONS = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
] as const

export const YES_NO_SOMETIMES_OPTIONS = [
  { value: 'yes', label: 'Yes' },
  { value: 'sometimes', label: 'Sometimes' },
  { value: 'no', label: 'No' },
] as const

export function getOnboardingWizardSteps(
  _form: Pick<OnboardingFormData, 'training_location'>
): number[] {
  return [...ONBOARDING_DAY1_CORE_STEPS]
}

export function getWizardIndexForStep(step: number, wizardSteps: number[]): number {
  const idx = wizardSteps.indexOf(step)
  return idx >= 0 ? idx : 0
}

export const ONBOARDING_SECTIONS = [
  'Basic',
  'Goals',
  'Lifestyle',
  'Training',
  'Medical',
  'Diet',
  'Eating',
  'Photos',
  'Review',
] as const

export const GENDER_OPTIONS = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'non_binary', label: 'Non-binary' },
  { value: 'prefer_not_to_say', label: 'Prefer not to say' },
] as const

/** @deprecated Prefer ALL_PLAN_GOAL_OPTIONS / plan-tiered selection in onboarding. */
export const FITNESS_GOAL_OPTIONS = [
  ...ALL_PLAN_GOAL_OPTIONS.map((goal) => ({ value: goal.value, label: goal.label })),
  { value: 'ai_decide', label: "I'm not sure yet (Help me decide)" },
] as const

export const ACNE_OPTIONS = [
  { value: 'never', label: 'Never had acne' },
  { value: 'previously', label: 'Had acne previously' },
  { value: 'currently', label: 'Currently have acne' },
  { value: 'not_sure', label: "I don't know / not sure" },
] as const

export const HAIR_LOSS_OPTIONS = [
  { value: 'never', label: 'Never experienced hair loss' },
  { value: 'previously', label: 'Had hair loss previously' },
  { value: 'currently', label: 'Currently experiencing hair loss' },
  { value: 'not_sure', label: "I don't know / not sure" },
] as const

export const SEXUAL_HEALTH_OPTIONS = [
  { value: 'no_issues', label: 'No issues' },
  { value: 'previously', label: 'Previously experienced sexual issues' },
  { value: 'currently', label: 'Currently experiencing sexual issues' },
  { value: 'prefer_not_to_say', label: 'Prefer not to answer' },
] as const

export const GOAL_DEADLINE_OPTIONS = [
  { value: '8_weeks', label: '8 weeks' },
  { value: '12_weeks', label: '12 weeks' },
  { value: '16_weeks', label: '16 weeks' },
  { value: '24_weeks', label: '24 weeks' },
  { value: 'flexible', label: 'Flexible / no fixed date' },
] as const

export const STRUGGLE_OPTIONS = [
  { value: 'consistency', label: 'Staying consistent' },
  { value: 'nutrition', label: 'Nutrition & cravings' },
  { value: 'time', label: 'Limited time' },
  { value: 'motivation', label: 'Motivation' },
  { value: 'injury', label: 'Injuries or pain' },
  { value: 'sleep_stress', label: 'Sleep or stress' },
  { value: 'other', label: 'Something else' },
] as const

export const OCCUPATION_OPTIONS = [
  { value: 'desk_job', label: 'Desk / office job' },
  { value: 'standing_job', label: 'Standing / retail' },
  { value: 'physical_job', label: 'Physical / labour' },
  { value: 'shift_work', label: 'Shift work' },
  { value: 'student', label: 'Student' },
  { value: 'homemaker', label: 'Homemaker' },
  { value: 'other', label: 'Other' },
] as const

export const NIGHT_SHIFT_OPTIONS = [
  { value: 'no', label: 'No' },
  { value: 'yes', label: 'Yes, I work nights' },
  { value: 'rotating', label: 'Some nights, it rotates' },
] as const

/** Plan-writer line for a night-shift answer. Null when the question was never asked. */
export function nightShiftHardConstraint(
  lifestyle?: { nightShift?: string | null; nightShiftHours?: string | null } | null
): string | null {
  const shift = lifestyle?.nightShift
  const hours = lifestyle?.nightShiftHours?.trim()
  const when = hours ? ` (${hours})` : ''
  if (shift === 'yes') {
    return `- NIGHT SHIFT (HARD): this client works nights${when}. They sleep during the day. Do not schedule breakfast, training, or a morning routine while they are asleep. Put meals and workouts in the awake hours around this shift.`
  }
  if (shift === 'rotating') {
    return `- NIGHT SHIFT (HARD): this client rotates onto nights${when}. On night-shift days, meals and training follow the awake hours they wrote, not a normal morning.`
  }
  if (shift === 'no') return '- Night shift: no. Plan a normal daytime schedule.'
  return null
}

export const TRAINING_OPTIONS = [
  { value: 'beginner', label: 'Beginner' },
  { value: 'intermediate', label: 'Intermediate' },
  { value: 'advanced', label: 'Advanced' },
] as const

export const TRAINING_DURATION_OPTIONS = [
  { value: 'never', label: 'Never trained consistently' },
  { value: 'under_6_months', label: 'Under 6 months' },
  { value: '6_to_12_months', label: '6–12 months' },
  { value: '1_to_2_years', label: '1–2 years' },
  { value: '2_to_5_years', label: '2–5 years' },
  { value: 'over_5_years', label: 'Over 5 years' },
] as const


export const ACTIVITY_OPTIONS = [
  { value: 'sedentary', label: 'Sedentary' },
  { value: 'lightly_active', label: 'Lightly Active' },
  { value: 'moderately_active', label: 'Moderately Active' },
  { value: 'very_active', label: 'Very Active' },
] as const

export const STEPS_OPTIONS = [
  { value: 'under_3000', label: 'Under 3,000' },
  { value: '3000_6000', label: '3,000 – 6,000' },
  { value: '6000_10000', label: '6,000 – 10,000' },
  { value: 'over_10000', label: '10,000+' },
] as const

export const DIET_OPTIONS = [
  { value: 'vegetarian', label: 'Vegetarian' },
  { value: 'eggetarian', label: 'Eggetarian' },
  { value: 'non_vegetarian', label: 'Non-Vegetarian' },
  { value: 'vegan', label: 'Vegan' },
] as const

export const SLEEP_OPTIONS = [
  { value: 'less_than_6', label: 'Less than 6 hours' },
  { value: '6_to_7', label: '6–7 hours' },
  { value: '7_to_8', label: '7–8 hours' },
  { value: '8_plus', label: '8+ hours' },
] as const

export const STRESS_OPTIONS = [
  { value: 'low', label: 'Low' },
  { value: 'moderate', label: 'Moderate' },
  { value: 'high', label: 'High' },
  { value: 'very_high', label: 'Very high' },
] as const

export const WATER_OPTIONS = [
  { value: 'under_1L', label: 'Under 1 L' },
  { value: '1_2L', label: '1–2 L' },
  { value: '2_3L', label: '2–3 L' },
  { value: 'over_3L', label: '3 L+' },
] as const

/**
 * How hard to push higher food intake + higher training/steps together (metabolic flux).
 * Used to scale calorie targets and output without one-sided crash cuts.
 */
export const FLUX_CAPACITY_OPTIONS = [
  {
    value: 'steady',
    label: 'Steady — keep food and training comfortable',
  },
  {
    value: 'build_up',
    label: 'Build up — eat more and move more as I adapt',
  },
  {
    value: 'high_flux',
    label: 'High flux — push harder on both food and training',
  },
] as const

/** How much meal variety the client wants across the week. */
export const DIET_VARIETY_OPTIONS = [
  {
    value: 'same_daily',
    label: 'Same every day — repeat meals I can stick to',
  },
  {
    value: 'fifty_fifty',
    label: '50/50 — some repeat days, some variety',
  },
  {
    value: 'different_daily',
    label: 'Different every day — more variety across the week',
  },
] as const

export const TRAINING_LOCATION_OPTIONS = [
  { value: 'gym', label: 'Gym' },
  { value: 'home', label: 'Home' },
  { value: 'both', label: 'Both' },
] as const

export const DAYS_PER_WEEK_OPTIONS = [
  { value: '2', label: '2 days' },
  { value: '3', label: '3 days' },
  { value: '4', label: '4 days' },
  { value: '5', label: '5 days' },
  { value: '6', label: '6 days' },
  { value: '7', label: '7 days' },
] as const

export const WORKOUT_DURATION_OPTIONS = [
  { value: '30', label: '30 min' },
  { value: '45', label: '45 min' },
  { value: '60', label: '60 min' },
  { value: '75', label: '75 min' },
  { value: '90', label: '90+ min' },
] as const

export const WORKOUT_TIME_OPTIONS = [
  { value: 'early_morning', label: 'Early morning' },
  { value: 'morning', label: 'Morning' },
  { value: 'afternoon', label: 'Afternoon' },
  { value: 'evening', label: 'Evening' },
  { value: 'flexible', label: 'Flexible' },
] as const

/**
 * Gym / both only: 30 minutes of cardio after the gym.
 * Values still match `CardioTier` in `cardio-tiers.ts` (plenty | limited | none).
 * Home-only clients skip this question and default to plenty.
 */
export const CARDIO_TIME_OPTIONS = [
  { value: 'plenty', label: 'Yes — 30 minutes after the gym' },
  { value: 'limited', label: 'Sometimes — when I have time' },
  { value: 'none', label: 'No — I cannot stay after the gym' },
] as const

export const EQUIPMENT_OPTIONS = [
  { value: 'full_gym', label: 'Full gym access' },
  { value: 'dumbbells', label: 'Dumbbells' },
  { value: 'barbell', label: 'Barbell & rack' },
  { value: 'resistance_bands', label: 'Resistance bands' },
  { value: 'pull_up_bar', label: 'Pull-up bar' },
  { value: 'bench', label: 'Bench' },
  { value: 'cardio_machines', label: 'Cardio machines' },
  { value: 'bodyweight_only', label: 'Bodyweight only' },
] as const

/** Chosen when the client cannot confirm which machines are in the gym. */
export const GYM_STATIONS_UNSURE = 'not_sure'

/** Stations that change a gym program. Bodyweight is always allowed. */
export const GYM_STATION_OPTIONS = [
  { value: GYM_STATIONS_UNSURE, label: "I'm not sure yet" },
  { value: 'squat_rack', label: 'Squat rack' },
  { value: 'smith_machine', label: 'Smith machine' },
  { value: 'leg_press', label: 'Leg press' },
  { value: 'hack_squat', label: 'Hack squat' },
  { value: 'cable_station', label: 'Cable station' },
  { value: 'lat_pulldown', label: 'Lat pulldown' },
  { value: 'dumbbells', label: 'Dumbbells' },
  { value: 'flat_bench', label: 'Flat bench' },
  { value: 'pull_up_bar', label: 'Pull-up bar' },
  { value: 'treadmill', label: 'Treadmill' },
  { value: 'stationary_bike', label: 'Stationary bike' },
  { value: 'elliptical', label: 'Elliptical' },
] as const

export const STAPLE_OPTIONS = [
  { value: 'roti', label: 'Roti' },
  { value: 'rice', label: 'Rice' },
  { value: 'both', label: 'Both roti and rice' },
] as const

export const WHO_COOKS_OPTIONS = [
  { value: 'self', label: 'I cook' },
  { value: 'family', label: 'Family cooks' },
  { value: 'tiffin', label: 'Tiffin or canteen some days' },
  { value: 'eating_out', label: 'Mostly eating out' },
  { value: 'mix', label: 'A mix' },
] as const

export const FAMILY_DINNER_OPTIONS = [
  { value: 'yes', label: 'Yes, shared family plate' },
  { value: 'sometimes', label: 'Sometimes' },
  { value: 'no', label: 'No, I plate my own dinner' },
] as const

/** @deprecated Hostel/fixed path removed from new intakes. */
export const MEAL_CONTROL_OPTIONS = [
  { value: 'flexible', label: 'I can change what I eat' },
] as const

export function mealsAreFixed(_value: string | null | undefined): boolean {
  return false
}

export const EAT_OUT_DAY_OPTIONS = [
  { value: '0', label: '0 days' },
  { value: '1', label: '1' },
  { value: '2', label: '2' },
  { value: '3', label: '3' },
  { value: '4', label: '4' },
  { value: '5', label: '5' },
  { value: '6', label: '6' },
  { value: '7', label: '7 days' },
] as const

export function trainsAtGym(location: string | null | undefined): boolean {
  return location === 'gym' || location === 'both'
}

/** Blank is allowed. A filled value must be a real pair weight so the plan can cap it. */
export function optionalDumbbellMaxError(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? ''
  if (!trimmed) return null
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(trimmed)) {
    return 'Enter the heaviest dumbbell pair in kg, or leave it blank if you are not sure.'
  }
  const kg = Number(trimmed)
  if (!Number.isFinite(kg) || kg <= 0 || kg > 100) {
    return 'Enter the heaviest dumbbell pair in kg, or leave it blank if you are not sure.'
  }
  return null
}

export function formatGymStations(stations: string[] | null | undefined): string {
  if (!stations || stations.length === 0) return 'Not set'
  return stations
    .map((value) => GYM_STATION_OPTIONS.find((option) => option.value === value)?.label ?? value)
    .join(', ')
}

export function splitGymStationSelection(stations: string[] | null | undefined): {
  confirmed: string[]
  unsure: boolean
} {
  const values = (stations ?? []).filter((value): value is string => typeof value === 'string' && value.length > 0)
  return {
    confirmed: values.filter((value) => value !== GYM_STATIONS_UNSURE),
    unsure: values.includes(GYM_STATIONS_UNSURE),
  }
}

/** Plan lines for a gym. An unconfirmed gym must not be treated as every machine. */
export function gymEquipmentConstraintLines(input: {
  stations?: string[] | null
  dumbbellMaxKg?: string | null
  gymLimits?: string | null
  gymUnnamedNote?: string | null
}): string[] {
  const { confirmed, unsure } = splitGymStationSelection(input.stations)
  const lines: string[] = []
  if (confirmed.length > 0) {
    lines.push(
      `- GYM STATIONS (HARD): program ONLY these stations plus bodyweight: ${formatGymStations(confirmed)}. Do not prescribe a squat rack, Smith machine, leg press, hack squat, cable, lat pulldown, dumbbell, bench, pull-up bar, treadmill, bike, or elliptical unless it is in that list.`
    )
    if (unsure) {
      lines.push(
        '- The client was not sure this list is complete. Do not add machines that are not in that list.'
      )
    }
    if (
      confirmed.includes('dumbbells') &&
      input.dumbbellMaxKg?.trim() &&
      optionalDumbbellMaxError(input.dumbbellMaxKg) === null
    ) {
      lines.push(
        `- Dumbbells: heaviest pair they use is ${input.dumbbellMaxKg.trim()} kg. Do not write a heavier dumbbell.`
      )
    }
    if (input.gymLimits?.trim()) {
      lines.push(`- Do NOT program these machines: ${input.gymLimits.trim()}`)
    }
    if (input.gymUnnamedNote?.trim()) {
      lines.push(
        `- Unnamed station they described: ${input.gymUnnamedNote.trim()}. Use it only if the description is a clear movement. Do not invent a commercial machine they did not name.`
      )
    }
    return lines
  }
  if (unsure) {
    lines.push(
      '- GYM EQUIPMENT UNCONFIRMED: the client does not know which machines are in the gym. Program bodyweight, dumbbells, a flat bench, and a cable station only. Do not prescribe a squat rack, Smith machine, leg press, hack squat, lat pulldown, pull-up bar, treadmill, bike, or elliptical.'
    )
    return lines
  }
  lines.push('- GYM: Full commercial gym equipment is available unless client listed limitations.')
  return lines
}

export const PROTEIN_DAYS_OPTIONS = [
  { value: '0', label: '0 days' },
  { value: '1', label: '1 day' },
  { value: '2', label: '2 days' },
  { value: '3', label: '3 days' },
  { value: '4', label: '4 days' },
  { value: '5', label: '5 days' },
  { value: '6', label: '6 days' },
  { value: '7', label: '7 days' },
  /** Legacy — do not show for new answers. Prefer explicit 0 days. */
  { value: 'na', label: 'N/A' },
] as const

export function dietAllowsEggs(preference: string | null | undefined): boolean {
  return preference === 'eggetarian' || preference === 'non_vegetarian'
}

export function dietAllowsMeat(preference: string | null | undefined): boolean {
  return preference === 'non_vegetarian'
}

export function dietAllowsDairyQuestion(preference: string | null | undefined): boolean {
  return preference !== 'vegan'
}

/**
 * Day-count chips for animal protein. Never offer N/A — that used to confuse
 * vegetarian clients and produced "Eggs na days/week" planner prompts.
 * Eggetarian must pick 1–7 (not 0). Non-veg may pick 0 for a protein they skip.
 */
export function proteinDayCountOptions(kind: 'eggs_eggetarian' | 'eggs_non_veg' | 'meat'): {
  value: string
  label: string
}[] {
  return PROTEIN_DAYS_OPTIONS.filter((option) => {
    if (option.value === 'na') return false
    if (kind === 'eggs_eggetarian' && option.value === '0') return false
    return true
  }).map((option) => ({ value: option.value, label: option.label }))
}

export const WEEKDAY_OPTIONS = [
  { value: 'monday', label: 'Mon' },
  { value: 'tuesday', label: 'Tue' },
  { value: 'wednesday', label: 'Wed' },
  { value: 'thursday', label: 'Thu' },
  { value: 'friday', label: 'Fri' },
  { value: 'saturday', label: 'Sat' },
  { value: 'sunday', label: 'Sun' },
] as const

const WEEKDAY_ORDER: string[] = WEEKDAY_OPTIONS.map((o) => o.value)
const WEEKDAY_LABELS: Record<string, string> = Object.fromEntries(
  WEEKDAY_OPTIONS.map((o) => [o.value, o.label])
)

/** True when the client should pick specific weekdays for that protein. */
export function proteinDaysNeedWeekdays(daysPerWeek: string): boolean {
  return Boolean(daysPerWeek && daysPerWeek !== '0' && daysPerWeek !== 'na')
}

/** True when the client should pick which weekdays they can train. */
export function trainingDaysNeedWeekdays(daysPerWeek: string): boolean {
  return Boolean(daysPerWeek && DAYS_PER_WEEK_OPTIONS.some((o) => o.value === daysPerWeek))
}

export function parseTrainingDaysPerWeek(daysPerWeek: string): number | null {
  const n = Number.parseInt(daysPerWeek, 10)
  if (!Number.isFinite(n) || n < 2 || n > 7) return null
  return n
}

export function allWeekdayValues(): string[] {
  return WEEKDAY_OPTIONS.map((o) => o.value)
}

export function formatWeekdays(days: string[] | null | undefined): string {
  if (!days || days.length === 0) return 'Not set'
  return [...days]
    .sort((a, b) => WEEKDAY_ORDER.indexOf(a) - WEEKDAY_ORDER.indexOf(b))
    .map((d) => WEEKDAY_LABELS[d] ?? d)
    .join(', ')
}

export function formatProteinWeekdays(days: string[] | null | undefined): string {
  return formatWeekdays(days)
}

function normalizeWeekdayList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const allowed = new Set<string>(WEEKDAY_ORDER)
  return raw.filter((d): d is string => typeof d === 'string' && allowed.has(d))
}

export const WHEY_OPTIONS = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
  { value: 'sometimes', label: 'Sometimes' },
] as const

export const BUDGET_OPTIONS = [
  { value: 'under_5000', label: 'Under ₹5,000' },
  { value: '5000_8000', label: '₹5,000 – ₹8,000' },
  { value: '8000_12000', label: '₹8,000 – ₹12,000' },
  { value: 'over_12000', label: '₹12,000+' },
] as const

export const COOKING_OPTIONS = [
  { value: 'minimal', label: 'Minimal / mostly eating out' },
  { value: 'basic', label: 'Basic meals' },
  { value: 'comfortable', label: 'Comfortable cooking' },
  { value: 'advanced', label: 'Enjoy cooking' },
] as const

export const MEAL_TIMING_OPTIONS = [
  { value: 'breakfast', label: 'Breakfast' },
  { value: 'lunch', label: 'Lunch' },
  { value: 'dinner', label: 'Dinner' },
  { value: 'snacks', label: 'Snacks' },
] as const

export const PAIN_OPTIONS = [
  { value: 'none', label: 'No pain' },
  { value: 'yes', label: 'Yes, during some exercises' },
] as const

/** Tickable medical conditions for intake. Stored as labels in medical_notes. */
export const MEDICAL_CONDITION_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'not_sure', label: "Not sure / I don't know" },
  { value: 'high_bp', label: 'High blood pressure (BP)' },
  { value: 'low_bp', label: 'Low blood pressure' },
  { value: 'elevated_heart_rate', label: 'Elevated heart rate / arrhythmia' },
  { value: 'heart', label: 'Heart condition' },
  { value: 'asthma', label: 'Asthma / breathing issues' },
  { value: 'diabetes_type2', label: 'Diabetes (Type 2)' },
  { value: 'diabetes_type1', label: 'Diabetes (Type 1)' },
  { value: 'prediabetes', label: 'Prediabetes / insulin resistance' },
  { value: 'thyroid', label: 'Thyroid (hypo / hyper)' },
  { value: 'pcos', label: 'PCOS / PCOD' },
  { value: 'irregular_periods', label: 'Irregular periods' },
  { value: 'endometriosis', label: 'Endometriosis' },
  { value: 'menopause', label: 'Menopause / perimenopause' },
  { value: 'pregnancy_breastfeeding', label: 'Pregnancy / breastfeeding' },
  { value: 'cholesterol', label: 'High cholesterol' },
  { value: 'fatty_liver', label: 'Fatty liver (NAFLD)' },
  { value: 'gout', label: 'Gout / high uric acid' },
  { value: 'kidney', label: 'Kidney issues' },
  { value: 'liver', label: 'Liver issues' },
  { value: 'acid_reflux', label: 'Acid reflux / GERD' },
  { value: 'ibs', label: 'IBS / gut issues' },
  { value: 'crohns_colitis', label: "Crohn's / ulcerative colitis" },
  { value: 'celiac_gluten', label: 'Celiac / gluten intolerance' },
  { value: 'lactose_intolerance', label: 'Lactose intolerance' },
  { value: 'gallstones', label: 'Gallstones / gallbladder issues' },
  { value: 'constipation', label: 'Chronic constipation' },
  { value: 'anemia', label: 'Anemia / low iron' },
  { value: 'b12_deficiency', label: 'Vitamin B12 deficiency' },
  { value: 'vitamin_d', label: 'Vitamin D deficiency' },
  { value: 'osteoporosis', label: 'Osteoporosis / low bone density' },
  { value: 'arthritis', label: 'Arthritis / joint pain' },
  { value: 'sciatica', label: 'Sciatica' },
  { value: 'back_pain', label: 'Chronic back pain' },
  { value: 'knee_pain', label: 'Chronic knee pain' },
  { value: 'herniated_disc', label: 'Herniated / slipped disc' },
  { value: 'scoliosis', label: 'Scoliosis' },
  { value: 'eczema_psoriasis', label: 'Eczema / psoriasis' },
  { value: 'acne_skin', label: 'Acne (skin)' },
  { value: 'hair_fall', label: 'Hair fall / hair thinning' },
  { value: 'migraine', label: 'Migraine / chronic headaches' },
  { value: 'sleep_apnea', label: 'Sleep apnea' },
  { value: 'insomnia', label: 'Insomnia / sleep disorder' },
  { value: 'anxiety', label: 'Anxiety' },
  { value: 'depression', label: 'Depression' },
  { value: 'eating_disorder_history', label: 'Eating disorder history' },
  { value: 'autoimmune', label: 'Autoimmune condition' },
  { value: 'other', label: 'Other (describe below)' },
] as const

const MEDICAL_CONDITION_VALUE_SET = new Set<string>(
  MEDICAL_CONDITION_OPTIONS.map((option) => option.value)
)

export function medicalConditionLabel(value: string): string {
  return MEDICAL_CONDITION_OPTIONS.find((option) => option.value === value)?.label ?? value
}

/** Parse stored medical_notes back into chip values + free text. */
export function parseMedicalConditionNotes(notes: string): {
  selected: string[]
  other: string
} {
  const raw = notes.trim()
  if (!raw) return { selected: [], other: '' }
  if (/^none$/i.test(raw)) return { selected: ['none'], other: '' }
  if (/^not sure(?:\s*\/\s*i don't know)?$/i.test(raw)) {
    return { selected: ['not_sure'], other: '' }
  }

  const parts = raw
    .split(/\s*;\s*|\s*\|\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length === 0) return { selected: [], other: raw }

  const selected: string[] = []
  const leftover: string[] = []
  for (const part of parts) {
    const byValue = MEDICAL_CONDITION_OPTIONS.find(
      (option) => option.value === part || option.label.toLowerCase() === part.toLowerCase()
    )
    if (byValue) {
      if (!selected.includes(byValue.value)) selected.push(byValue.value)
      continue
    }
    const otherMatch = part.match(/^other:\s*(.+)$/i)
    if (otherMatch?.[1]) {
      if (!selected.includes('other')) selected.push('other')
      leftover.push(otherMatch[1].trim())
      continue
    }
    leftover.push(part)
  }

  if (selected.length === 0 && leftover.length > 0) {
    return { selected: ['other'], other: leftover.join('; ') }
  }
  return { selected, other: leftover.join('; ') }
}

export function formatMedicalConditionNotes(selected: string[], other: string): string {
  const unique = [...new Set(selected.filter((value) => MEDICAL_CONDITION_VALUE_SET.has(value)))]
  const detail = other.trim()
  if (unique.includes('none') || unique.length === 0) {
    if (unique.includes('none') && !detail) return 'None'
    if (detail) return `Other: ${detail}`
    return ''
  }
  const labels = unique
    .filter((value) => value !== 'none' && value !== 'other')
    .map((value) => medicalConditionLabel(value))
  if (unique.includes('other') || detail) {
    labels.push(detail ? `Other: ${detail}` : 'Other')
  }
  return labels.join('; ')
}

export function toggleMedicalConditionSelection(
  current: string[],
  nextValue: string
): string[] {
  if (nextValue === 'none') {
    return current.includes('none') ? [] : ['none']
  }
  // "Not sure" can stand alone, or sit with suspected conditions. It never pairs with None.
  const withoutNone = current.filter((value) => value !== 'none')
  if (withoutNone.includes(nextValue)) {
    return withoutNone.filter((value) => value !== nextValue)
  }
  return [...withoutNone, nextValue]
}

/** Comfort performing foundational bodyweight / gym patterns. */
export const MOVEMENT_COMFORT_OPTIONS = [
  { value: 'yes', label: 'Yes, comfortably' },
  { value: 'with_modification', label: 'With modifications' },
  { value: 'no', label: 'No / not comfortably' },
] as const

/** Unbroken rep capacity when they said yes / with modifications. */
export const MOVEMENT_REP_OPTIONS = [
  { value: '1_5', label: '1–5 unbroken' },
  { value: '6_10', label: '6–10 unbroken' },
  { value: '11_20', label: '11–20 unbroken' },
  { value: '21_30', label: '21–30 unbroken' },
  { value: '30_plus', label: '30+ unbroken' },
] as const

export function movementNeedsRepCount(value: string): boolean {
  return value === 'yes' || value === 'with_modification'
}

export const CARDIO_MODE_OPTIONS = [
  { value: 'incline_walk', label: 'Incline walk / treadmill walk' },
  { value: 'running', label: 'Running / jogging' },
  { value: 'skipping', label: 'Skipping rope' },
  { value: 'cycling', label: 'Cycling / stationary bike' },
  { value: 'rowing', label: 'Rowing machine' },
  { value: 'stair_climber', label: 'Stair climber' },
  { value: 'elliptical', label: 'Elliptical' },
  { value: 'none', label: 'None of these yet' },
] as const

export const INCLINE_WALK_AFTER_GYM_OPTIONS = [
  { value: 'yes', label: 'Yes, after lifting' },
  { value: 'sometimes', label: 'Sometimes' },
  { value: 'no', label: 'No' },
] as const

export const SMARTWATCH_OPTIONS = [
  { value: 'yes', label: 'Yes — I can track heart rate' },
  { value: 'no', label: 'No smartwatch / HR monitor' },
] as const

export function toggleCardioModeSelection(current: string[], nextValue: string): string[] {
  if (nextValue === 'none') {
    return current.includes('none') ? [] : ['none']
  }
  const withoutNone = current.filter((value) => value !== 'none')
  if (withoutNone.includes(nextValue)) {
    return withoutNone.filter((value) => value !== nextValue)
  }
  return [...withoutNone, nextValue]
}

export const ONBOARDING_LABELS: Record<string, Record<string, string>> = {
  gender: Object.fromEntries(GENDER_OPTIONS.map((o) => [o.value, o.label])),
  fitness_goal: {
    ...Object.fromEntries(ALL_PLAN_GOAL_OPTIONS.map((o) => [o.value, o.label])),
    ai_decide: "I'm not sure yet (Help me decide)",
    recomposition: 'Recomposition',
    strength: 'Strength',
    athletic_performance: 'Athletic Performance',
  },
  training_experience: Object.fromEntries(TRAINING_OPTIONS.map((o) => [o.value, o.label])),
  training_duration: Object.fromEntries(TRAINING_DURATION_OPTIONS.map((o) => [o.value, o.label])),
  activity_level: Object.fromEntries(ACTIVITY_OPTIONS.map((o) => [o.value, o.label])),
  diet_preference: Object.fromEntries(DIET_OPTIONS.map((o) => [o.value, o.label])),
  sleep_duration: Object.fromEntries(SLEEP_OPTIONS.map((o) => [o.value, o.label])),
  goal_deadline: Object.fromEntries(GOAL_DEADLINE_OPTIONS.map((o) => [o.value, o.label])),
  occupation: Object.fromEntries(OCCUPATION_OPTIONS.map((o) => [o.value, o.label])),
  night_shift: Object.fromEntries(NIGHT_SHIFT_OPTIONS.map((o) => [o.value, o.label])),
  daily_steps: Object.fromEntries(STEPS_OPTIONS.map((o) => [o.value, o.label])),
  stress_level: Object.fromEntries(STRESS_OPTIONS.map((o) => [o.value, o.label])),
  water_intake: Object.fromEntries(WATER_OPTIONS.map((o) => [o.value, o.label])),
  flux_capacity: Object.fromEntries(FLUX_CAPACITY_OPTIONS.map((o) => [o.value, o.label])),
  diet_variety: Object.fromEntries(DIET_VARIETY_OPTIONS.map((o) => [o.value, o.label])),
  training_location: Object.fromEntries(TRAINING_LOCATION_OPTIONS.map((o) => [o.value, o.label])),
  workout_duration: Object.fromEntries(WORKOUT_DURATION_OPTIONS.map((o) => [o.value, o.label])),
  preferred_workout_time: Object.fromEntries(WORKOUT_TIME_OPTIONS.map((o) => [o.value, o.label])),
  cardio_time: Object.fromEntries(CARDIO_TIME_OPTIONS.map((o) => [o.value, o.label])),
  cardio_modes: Object.fromEntries(CARDIO_MODE_OPTIONS.map((o) => [o.value, o.label])),
  incline_walk_after_gym: Object.fromEntries(
    INCLINE_WALK_AFTER_GYM_OPTIONS.map((o) => [o.value, o.label])
  ),
  has_smartwatch: Object.fromEntries(SMARTWATCH_OPTIONS.map((o) => [o.value, o.label])),
  can_squat: Object.fromEntries(MOVEMENT_COMFORT_OPTIONS.map((o) => [o.value, o.label])),
  can_pushup: Object.fromEntries(MOVEMENT_COMFORT_OPTIONS.map((o) => [o.value, o.label])),
  can_pullup: Object.fromEntries(MOVEMENT_COMFORT_OPTIONS.map((o) => [o.value, o.label])),
  squat_reps: Object.fromEntries(MOVEMENT_REP_OPTIONS.map((o) => [o.value, o.label])),
  pushup_reps: Object.fromEntries(MOVEMENT_REP_OPTIONS.map((o) => [o.value, o.label])),
  pullup_reps: Object.fromEntries(MOVEMENT_REP_OPTIONS.map((o) => [o.value, o.label])),
  whey_protein: Object.fromEntries(WHEY_OPTIONS.map((o) => [o.value, o.label])),
  oats_ok: Object.fromEntries(YES_NO_SOMETIMES_OPTIONS.map((o) => [o.value, o.label])),
  dairy_ok: Object.fromEntries(YES_NO_SOMETIMES_OPTIONS.map((o) => [o.value, o.label])),
  takes_supplements: Object.fromEntries(YES_NO_OPTIONS.map((o) => [o.value, o.label])),
  monthly_food_budget: Object.fromEntries(BUDGET_OPTIONS.map((o) => [o.value, o.label])),
  cooking_ability: Object.fromEntries(COOKING_OPTIONS.map((o) => [o.value, o.label])),
  staple: Object.fromEntries(STAPLE_OPTIONS.map((o) => [o.value, o.label])),
  who_cooks: Object.fromEntries(WHO_COOKS_OPTIONS.map((o) => [o.value, o.label])),
  family_dinner: Object.fromEntries(FAMILY_DINNER_OPTIONS.map((o) => [o.value, o.label])),
}

export function getOnboardingLabel(field: string, value: string | null | undefined): string {
  if (!value) return 'Not set'
  return ONBOARDING_LABELS[field]?.[value] ?? value.replace(/_/g, ' ')
}

export const INITIAL_ONBOARDING_FORM: OnboardingFormData = {
  name: '',
  age: '',
  gender: '',
  height: '',
  weight: '',
  chest: '',
  thigh: '',
  navel: '',
  left_bicep: '',
  right_bicep: '',
  fitness_goal: '',
  starting_body_type: '',
  selected_goals: [],
  coach_personalities: [],
  target_weight: '',
  goal_deadline: '',
  biggest_struggle: '',
  goal_details: '',
  occupation: '',
  work_school_schedule: '',
  night_shift: '',
  night_shift_hours: '',
  activity_level: '',
  daily_steps: '',
  sleep_duration: '',
  stress_level: '',
  water_intake: '',
  flux_capacity: '',
  diet_variety: '',
  training_location: '',
  training_experience: '',
  training_duration: '',
  training_days_per_week: '',
  training_available_days: [],
  workout_duration: '',
  preferred_workout_time: '',
  cardio_time: '',
  cardio_modes: [],
  incline_walk_after_gym: '',
  has_smartwatch: '',
  equipment_available: [],
  gym_stations: [],
  dumbbell_max_kg: '',
  gym_limits: '',
  gym_unnamed_note: '',
  gym_machine_photo_1: '',
  gym_machine_photo_2: '',
  favorite_exercises: '',
  exercises_disliked: '',
  can_squat: '',
  squat_reps: '',
  can_pushup: '',
  pushup_reps: '',
  can_pullup: '',
  pullup_reps: '',
  recent_program: '',
  workout_split_preference: 'system_decide',
  workout_intensity: 'decide',
  workout_volume: 'decide',
  injuries: '',
  medical_notes: '',
  pain_during_exercise: '',
  medications: '',
  acne_status: '',
  hair_loss_status: '',
  sexual_health_status: '',
  diet_preference: '',
  egg_days: '',
  chicken_days: '',
  fish_days: '',
  egg_allowed_days: [],
  chicken_allowed_days: [],
  fish_allowed_days: [],
  whey_protein: '',
  food_allergies: '',
  foods_disliked: '',
  previous_diets_failed: '',
  favorite_foods: '',
  fruits_liked: '',
  fruits_disliked: '',
  vegetables_liked: '',
  vegetables_disliked: '',
  oats_ok: '',
  dairy_ok: '',
  diet_custom_notes: '',
  monthly_food_budget: '',
  cooking_ability: '',
  breakfast: '',
  lunch: '',
  dinner: '',
  snacks: '',
  staple: '',
  who_cooks: '',
  meal_control: '',
  eat_out_days: '',
  eat_out_weekdays: [],
  morning_drink: '',
  family_dinner: '',
  food_place_id: '',
  food_place_label: '',
  food_setting: '',
  confirmed_foods: [],
  thali_photo: '',
  timing_breakfast: '',
  timing_lunch: '',
  timing_dinner: '',
  timing_snacks: '',
  takes_supplements: '',
  current_supplements: '',
  terms_accepted: false,
}

export type SavedPhotoUrls = {
  front: string | null
  side: string | null
  back: string | null
}

export type ProgressPhotoBucket = typeof ONBOARDING_PHOTO_BUCKET | 'avatars'

export type ProgressPhotoRef = {
  path: string
  bucket: ProgressPhotoBucket
  label: 'front' | 'side' | 'back'
}

function galleryPathsFromProfile(
  profile: Pick<OnboardingProfile, 'profile_gallery_paths'>
): string[] {
  const raw = profile.profile_gallery_paths
  if (!Array.isArray(raw)) return []
  return raw.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).map((p) => p.trim())
}

/**
 * Prefer dedicated onboarding progress columns; if missing, use profile gallery
 * uploads (avatars bucket) in order as front / side / back.
 * Some clients finish onboarding via gallery photos instead of the photo step.
 */
export function resolveProgressPhotoRefs(
  profile: Pick<
    OnboardingProfile,
    'progress_photo_front' | 'progress_photo_side' | 'progress_photo_back' | 'profile_gallery_paths'
  >
): { front: ProgressPhotoRef | null; side: ProgressPhotoRef | null; back: ProgressPhotoRef | null } {
  const fromColumn = (
    path: string | null | undefined,
    label: 'front' | 'side' | 'back'
  ): ProgressPhotoRef | null => {
    const trimmed = path?.trim()
    if (!trimmed) return null
    return { path: trimmed, bucket: ONBOARDING_PHOTO_BUCKET, label }
  }

  let front = fromColumn(profile.progress_photo_front, 'front')
  let side = fromColumn(profile.progress_photo_side, 'side')
  let back = fromColumn(profile.progress_photo_back, 'back')

  const unused = galleryPathsFromProfile(profile).filter(
    (path) => path !== front?.path && path !== side?.path && path !== back?.path
  )
  if (!front && unused.length > 0) {
    front = { path: unused.shift()!, bucket: 'avatars', label: 'front' }
  }
  if (!side && unused.length > 0) {
    side = { path: unused.shift()!, bucket: 'avatars', label: 'side' }
  }
  if (!back && unused.length > 0) {
    back = { path: unused.shift()!, bucket: 'avatars', label: 'back' }
  }

  return { front, side, back }
}

export function savedPhotoUrlsFromProfile(
  profile: Pick<
    OnboardingProfile,
    'progress_photo_front' | 'progress_photo_side' | 'progress_photo_back' | 'profile_gallery_paths'
  >
): SavedPhotoUrls {
  const refs = resolveProgressPhotoRefs(profile)
  return {
    front: refs.front?.path ?? null,
    side: refs.side?.path ?? null,
    back: refs.back?.path ?? null,
  }
}

export type OnboardingPhotoFiles = {
  front: File | null
  side: File | null
  back: File | null
}

function parseOnboardingData(raw: unknown): OnboardingData | null {
  if (!raw || typeof raw !== 'object') return null
  return raw as OnboardingData
}

export function formFromProfile(profile: OnboardingProfile): OnboardingFormData {
  const data = parseOnboardingData(profile.onboarding_data) ?? { version: 1, resumeStep: 0 }

  return {
    ...INITIAL_ONBOARDING_FORM,
    name: profile.name ?? '',
    age: profile.age != null ? String(profile.age) : '',
    gender: profile.gender ?? '',
    height: profile.height != null ? String(profile.height) : '',
    weight: profile.weight != null ? String(profile.weight) : '',
    fitness_goal: profile.fitness_goal ?? '',
    starting_body_type:
      typeof data.goals?.startingBodyType === 'string' ? data.goals.startingBodyType : '',
    selected_goals: Array.isArray(data.goals?.selectedGoals)
      ? data.goals.selectedGoals.filter((value): value is string => typeof value === 'string')
      : [],
    coach_personalities: Array.isArray(data.goals?.coachPersonalities)
      ? data.goals.coachPersonalities.filter((value): value is string => typeof value === 'string')
      : [],
    training_experience: profile.training_experience ?? '',
    activity_level: profile.activity_level ?? '',
    diet_preference: profile.diet_preference ?? '',
    injuries: profile.injuries ?? '',
    medical_notes: data.medical?.conditions ?? profile.medical_notes ?? '',
    sleep_duration: profile.sleep_duration ?? '',
    terms_accepted: Boolean(profile.terms_accepted_at),
    target_weight: data.goals?.targetWeight != null ? String(data.goals.targetWeight) : '',
    goal_deadline: data.goals?.deadline ?? '',
    biggest_struggle: data.goals?.biggestStruggle ?? '',
    goal_details:
      profile.client_goal_details?.trim() ||
      (typeof data.goals?.goalDetails === 'string' ? data.goals.goalDetails : ''),
    occupation: data.lifestyle?.occupation ?? '',
    work_school_schedule: data.lifestyle?.workSchoolSchedule ?? '',
    night_shift: data.lifestyle?.nightShift ?? '',
    night_shift_hours: data.lifestyle?.nightShiftHours ?? '',
    daily_steps: data.lifestyle?.dailySteps ?? '',
    stress_level: data.lifestyle?.stressLevel ?? '',
    water_intake: data.lifestyle?.waterIntake ?? '',
    flux_capacity: data.lifestyle?.fluxCapacity ?? '',
    diet_variety: data.lifestyle?.dietVariety ?? '',
    chest: data.measurements?.chest ?? '',
    thigh: data.measurements?.thigh ?? '',
    navel: data.measurements?.navel ?? '',
    left_bicep: data.measurements?.leftBicep ?? '',
    right_bicep: data.measurements?.rightBicep ?? '',
    training_location: data.training?.location ?? '',
    training_duration: data.training?.trainingDuration ?? '',
    training_days_per_week: data.training?.daysPerWeek != null ? String(data.training.daysPerWeek) : '',
    training_available_days: normalizeWeekdayList(data.training?.availableDays),
    workout_duration: data.training?.durationMinutes ?? '',
    preferred_workout_time: data.training?.preferredTime ?? '',
    cardio_time: data.training?.cardioTime ?? '',
    cardio_modes: Array.isArray(data.training?.cardioModes)
      ? data.training.cardioModes.filter((value): value is string => typeof value === 'string')
      : [],
    incline_walk_after_gym: data.training?.inclineWalkAfterGym ?? '',
    has_smartwatch: data.training?.hasSmartwatch ?? '',
    equipment_available: data.training?.equipmentAvailable ?? [],
    gym_stations: Array.isArray(data.training?.gymStations)
      ? data.training.gymStations.filter((value): value is string => typeof value === 'string')
      : [],
    dumbbell_max_kg: data.training?.dumbbellMaxKg ?? '',
    gym_limits: data.training?.gymLimits ?? '',
    gym_unnamed_note: data.training?.gymUnnamedNote ?? '',
    gym_machine_photo_1: data.training?.gymMachinePhoto1 ?? '',
    gym_machine_photo_2: data.training?.gymMachinePhoto2 ?? '',
    favorite_exercises: data.training?.favoriteExercises ?? '',
    exercises_disliked: data.training?.exercisesDisliked ?? '',
    can_squat: data.training?.canSquat ?? '',
    squat_reps: data.training?.squatReps ?? '',
    can_pushup: data.training?.canPushup ?? '',
    pushup_reps: data.training?.pushupReps ?? '',
    can_pullup: data.training?.canPullup ?? '',
    pullup_reps: data.training?.pullupReps ?? '',
    recent_program: data.training?.recentProgram ?? '',
    workout_split_preference: data.training?.workoutSplitPreference ?? 'system_decide',
    workout_intensity: data.training?.workoutIntensity ?? 'decide',
    workout_volume: data.training?.workoutVolume ?? 'decide',
    pain_during_exercise: data.medical?.painDuringExercise ?? '',
    medications: data.medical?.medications ?? '',
    acne_status: data.medical?.acne ?? '',
    hair_loss_status: data.medical?.hairLoss ?? '',
    sexual_health_status: data.medical?.sexualHealth ?? '',
    egg_days: data.diet?.eggDaysPerWeek ?? '',
    chicken_days: data.diet?.chickenDaysPerWeek ?? '',
    fish_days: data.diet?.fishDaysPerWeek ?? '',
    egg_allowed_days: normalizeWeekdayList(data.diet?.eggAllowedDays),
    chicken_allowed_days: normalizeWeekdayList(data.diet?.chickenAllowedDays),
    fish_allowed_days: normalizeWeekdayList(data.diet?.fishAllowedDays),
    whey_protein: data.diet?.wheyProtein ?? '',
    food_allergies: data.diet?.allergies ?? '',
    foods_disliked: data.diet?.foodsDisliked ?? '',
    previous_diets_failed: data.diet?.previousDietsFailed ?? '',
    favorite_foods: data.diet?.favoriteFoods ?? '',
    fruits_liked: data.diet?.fruitsLiked ?? '',
    fruits_disliked: data.diet?.fruitsDisliked ?? '',
    vegetables_liked: data.diet?.vegetablesLiked ?? '',
    vegetables_disliked: data.diet?.vegetablesDisliked ?? '',
    oats_ok: data.diet?.oatsOk ?? '',
    dairy_ok: data.diet?.dairyOk ?? '',
    diet_custom_notes: data.diet?.customNotes ?? '',
    monthly_food_budget: data.diet?.monthlyFoodBudget ?? '',
    cooking_ability: data.diet?.cookingAbility ?? '',
    breakfast: data.eatingPattern?.breakfast ?? '',
    lunch: data.eatingPattern?.lunch ?? '',
    dinner: data.eatingPattern?.dinner ?? '',
    snacks: data.eatingPattern?.snacks ?? '',
    staple: data.eatingPattern?.staple ?? '',
    who_cooks:
      data.eatingPattern?.whoCooks === 'pg_hostel'
        ? 'mix'
        : data.eatingPattern?.whoCooks ?? '',
    // Hostel/fixed mess path removed — always treat as flexible so coach edits can change foods.
    meal_control: 'flexible',
    eat_out_days: data.eatingPattern?.eatOutDays ?? '',
    eat_out_weekdays: normalizeWeekdayList(data.eatingPattern?.eatOutWeekdays),
    morning_drink: data.eatingPattern?.morningDrink ?? '',
    family_dinner: data.eatingPattern?.familyDinner ?? '',
    food_place_id: data.eatingPattern?.foodPlaceId ?? '',
    food_place_label: data.eatingPattern?.foodPlaceLabel ?? '',
    food_setting: data.eatingPattern?.foodSetting ?? '',
    confirmed_foods: Array.isArray(data.eatingPattern?.confirmedFoods)
      ? data.eatingPattern.confirmedFoods.filter((id): id is string => typeof id === 'string')
      : [],
    thali_photo: data.eatingPattern?.thaliPhoto ?? '',
    timing_breakfast: data.eatingPattern?.timings?.breakfast ?? '',
    timing_lunch: data.eatingPattern?.timings?.lunch ?? '',
    timing_dinner: data.eatingPattern?.timings?.dinner ?? '',
    timing_snacks: data.eatingPattern?.timings?.snacks ?? '',
    takes_supplements:
      data.supplements?.takesSupplements ??
      (data.supplements?.current && !/^none$/i.test(data.supplements.current.trim()) ? 'yes' : ''),
    current_supplements: data.supplements?.current ?? '',
  }
}

const MEAL_TIMING_KEYS = ['breakfast', 'lunch', 'dinner', 'snacks'] as const

function mealTimingContextFromForm(
  form: OnboardingFormData,
  persistedMealsForTiming?: Array<'breakfast' | 'lunch' | 'dinner' | 'snacks'> | null
): {
  mealsForTiming: string[]
  confirmedMeals: string[]
} {
  const timingByMeal: Record<(typeof MEAL_TIMING_KEYS)[number], string> = {
    breakfast: form.timing_breakfast,
    lunch: form.timing_lunch,
    dinner: form.timing_dinner,
    snacks: form.timing_snacks,
  }

  let mealsForTiming: string[] = []
  if (persistedMealsForTiming && persistedMealsForTiming.length > 0) {
    mealsForTiming = persistedMealsForTiming.filter((meal) => MEAL_TIMING_KEYS.includes(meal))
  } else {
    // Prefer meals that already have a saved time so we never bounce a completed
    // client for a meal they intentionally deselected in the wizard.
    mealsForTiming = MEAL_TIMING_KEYS.filter((meal) => timingByMeal[meal].trim())
    if (mealsForTiming.length === 0) {
      mealsForTiming = ['breakfast', 'lunch', 'dinner']
      const snacks = form.snacks.trim().toLowerCase()
      if (snacks && snacks !== 'none') mealsForTiming.push('snacks')
    }
  }

  // Persisted timings count as confirmed when re-validating a saved profile.
  return { mealsForTiming, confirmedMeals: mealsForTiming }
}

export function getResumeStep(
  profile: OnboardingProfile | null,
  options?: { requireBodyMeasurements?: boolean }
): number {
  if (!profile) return 0

  if (profile.onboarding_complete && hasFinishedRequiredOnboardingAnswers(profile)) {
    return ONBOARDING_SCREEN_COUNT - 1
  }

  // Flag alone is not enough — resume at the first missing required answer.
  const form = formFromProfile(profile)
  const photoUrls = savedPhotoUrlsFromProfile(profile)
  const mealTimingContext = mealTimingContextFromForm(
    form,
    parseOnboardingData(profile.onboarding_data)?.eatingPattern?.mealsForTiming
  )
  const requireNewFields =
    options?.requireBodyMeasurements ?? shouldRequireOnboardingBodyMeasurements(profile)
  for (const step of getOnboardingWizardSteps(form)) {
    const error = validateOnboardingStep(step, form, undefined, photoUrls, mealTimingContext, {
      requireBodyMeasurements: requireNewFields,
      requireWorkSchoolSchedule: requireNewFields,
      requireFluxCapacity: requireNewFields,
      requireDietVariety: requireNewFields,
      requireMovementAssessment: requireNewFields,
      requireGymDetail: requireNewFields,
      requirePlateDetail: requireNewFields,
      requireMultiGoals: true,
    })
    if (error) return step
  }

  const step = profile.onboarding_data?.resumeStep
  if (typeof step === 'number' && step >= 0 && step < ONBOARDING_SCREEN_COUNT) {
    const wizard = getOnboardingWizardSteps(form)
    if (wizard.includes(step)) return step
    // Snap deferred resume points onto the next day-1 wizard screen.
    const next = wizard.find((s) => s >= step)
    return next ?? wizard[wizard.length - 1] ?? 0
  }
  return 0
}

export function buildOnboardingData(
  form: OnboardingFormData,
  resumeStep: number,
  options?: {
    inferredGoal?: string
    aiSelectedGoal?: boolean
    mealsForTiming?: Array<'breakfast' | 'lunch' | 'dinner' | 'snacks'>
  }
): OnboardingData {
  const userUnsure = form.fitness_goal === 'ai_decide'
  return {
    version: 1,
    resumeStep,
    lastSavedAt: new Date().toISOString(),
    goals: {
      targetWeight: form.target_weight.trim() || null,
      deadline: form.goal_deadline || null,
      biggestStruggle: form.biggest_struggle.trim() || null,
      goalDetails: form.goal_details.trim() || null,
      startingBodyType: form.starting_body_type.trim() || null,
      selectedGoals: form.selected_goals.length > 0 ? form.selected_goals : null,
      coachPersonalities:
        form.coach_personalities.length > 0 ? form.coach_personalities : null,
      goalSelectionMethod: userUnsure || options?.aiSelectedGoal ? 'ai' : 'user',
      aiSelectedGoal: userUnsure || options?.aiSelectedGoal ? true : undefined,
      userIndicatedUnsure: userUnsure ? true : undefined,
      inferredGoal: options?.inferredGoal ?? null,
    },
    lifestyle: {
      occupation: form.occupation || null,
      workSchoolSchedule: form.work_school_schedule.trim() || null,
      nightShift: form.night_shift || null,
      nightShiftHours:
        form.night_shift === 'yes' || form.night_shift === 'rotating'
          ? form.night_shift_hours.trim() || null
          : null,
      dailySteps: form.daily_steps || null,
      stressLevel: form.stress_level || null,
      waterIntake: form.water_intake || null,
      fluxCapacity: form.flux_capacity || null,
      dietVariety: form.diet_variety || null,
    },
    measurements: {
      chest: form.chest.trim() || null,
      thigh: form.thigh.trim() || null,
      navel: form.navel.trim() || null,
      leftBicep: form.left_bicep.trim() || null,
      rightBicep: form.right_bicep.trim() || null,
    },
    training: {
      location: form.training_location || null,
      trainingDuration: form.training_duration || null,
      daysPerWeek: form.training_days_per_week || null,
      availableDays:
        form.training_available_days.length > 0
          ? normalizeWeekdayList(form.training_available_days)
          : null,
      durationMinutes: form.workout_duration || null,
      preferredTime: form.preferred_workout_time || null,
      // Home-only clients are not asked; default to plenty so plans + dashboard stay unblocked.
      cardioTime:
        form.cardio_time ||
        (form.training_location === 'home' ? 'plenty' : null),
      cardioModes: form.cardio_modes.length > 0 ? form.cardio_modes : null,
      inclineWalkAfterGym: form.incline_walk_after_gym || null,
      hasSmartwatch: form.has_smartwatch || null,
      equipmentAvailable: form.equipment_available.length > 0 ? form.equipment_available : null,
      gymStations: form.gym_stations.length > 0 ? form.gym_stations : null,
      dumbbellMaxKg: form.dumbbell_max_kg.trim() || null,
      gymLimits: form.gym_limits.trim() || null,
      gymUnnamedNote: form.gym_unnamed_note.trim() || null,
      gymMachinePhoto1: form.gym_machine_photo_1.trim() || null,
      gymMachinePhoto2: form.gym_machine_photo_2.trim() || null,
      favoriteExercises: form.favorite_exercises.trim() || null,
      exercisesDisliked: form.exercises_disliked.trim() || null,
      canSquat: form.can_squat || null,
      squatReps: movementNeedsRepCount(form.can_squat) ? form.squat_reps || null : null,
      canPushup: form.can_pushup || null,
      pushupReps: movementNeedsRepCount(form.can_pushup) ? form.pushup_reps || null : null,
      canPullup: form.can_pullup || null,
      pullupReps: movementNeedsRepCount(form.can_pullup) ? form.pullup_reps || null : null,
      recentProgram: form.recent_program.trim() || null,
      workoutSplitPreference: form.workout_split_preference || 'system_decide',
      workoutIntensity: form.workout_intensity || 'decide',
      workoutVolume: form.workout_volume || 'decide',
    },
    medical: {
      conditions: form.medical_notes.trim() || null,
      painDuringExercise: form.pain_during_exercise || null,
      medications: form.medications.trim() || null,
      acne: form.acne_status || null,
      hairLoss: form.hair_loss_status || null,
      sexualHealth: form.sexual_health_status || null,
    },
    diet: (() => {
      const allowsEggs = dietAllowsEggs(form.diet_preference)
      const allowsMeat = dietAllowsMeat(form.diet_preference)
      return {
        eggDaysPerWeek: allowsEggs ? form.egg_days || null : null,
        chickenDaysPerWeek: allowsMeat ? form.chicken_days || null : null,
        fishDaysPerWeek: allowsMeat ? form.fish_days || null : null,
        eggAllowedDays:
          allowsEggs && form.egg_allowed_days.length > 0
            ? normalizeWeekdayList(form.egg_allowed_days)
            : null,
        chickenAllowedDays:
          allowsMeat && form.chicken_allowed_days.length > 0
            ? normalizeWeekdayList(form.chicken_allowed_days)
            : null,
        fishAllowedDays:
          allowsMeat && form.fish_allowed_days.length > 0
            ? normalizeWeekdayList(form.fish_allowed_days)
            : null,
        wheyProtein: form.whey_protein || null,
        allergies: form.food_allergies.trim() || null,
        foodsDisliked: form.foods_disliked.trim() || null,
        previousDietsFailed: form.previous_diets_failed.trim() || null,
        favoriteFoods: form.favorite_foods.trim() || null,
        fruitsLiked: form.fruits_liked.trim() || null,
        fruitsDisliked: form.fruits_disliked.trim() || null,
        vegetablesLiked: form.vegetables_liked.trim() || null,
        vegetablesDisliked: form.vegetables_disliked.trim() || null,
        oatsOk: form.oats_ok || null,
        dairyOk: form.diet_preference === 'vegan' ? 'no' : form.dairy_ok || null,
        customNotes: form.diet_custom_notes.trim() || null,
        monthlyFoodBudget: form.monthly_food_budget || null,
        cookingAbility: form.cooking_ability || null,
      }
    })(),
    eatingPattern: {
      breakfast: form.breakfast.trim() || null,
      lunch: form.lunch.trim() || null,
      dinner: form.dinner.trim() || null,
      snacks: form.snacks.trim() || null,
      staple: form.staple || null,
      mealControl: 'flexible',
      whoCooks: form.who_cooks || null,
      eatOutDays: form.eat_out_days || null,
      eatOutWeekdays:
        form.eat_out_weekdays.length > 0 ? normalizeWeekdayList(form.eat_out_weekdays) : null,
      morningDrink: form.morning_drink.trim() || null,
      familyDinner: form.family_dinner || null,
      foodPlaceId: null,
      foodPlaceLabel: null,
      foodSetting: null,
      confirmedFoods: [],
      thaliPhoto: form.thali_photo.trim() || null,
      mealsForTiming:
        options?.mealsForTiming && options.mealsForTiming.length > 0
          ? options.mealsForTiming
          : null,
      timings: {
        breakfast: form.timing_breakfast || null,
        lunch: form.timing_lunch || null,
        dinner: form.timing_dinner || null,
        snacks: form.timing_snacks || null,
      },
    },
    supplements: {
      takesSupplements: form.takes_supplements || null,
      current:
        form.takes_supplements === 'no'
          ? 'None'
          : form.current_supplements.trim() || null,
    },
  }
}

/** Combine health fields for the profile column the AI prompt already reads. */
export function buildMedicalNotesForProfile(form: OnboardingFormData): string | null {
  const parts: string[] = []
  if (form.medical_notes.trim()) parts.push(form.medical_notes.trim())
  if (form.medications.trim()) parts.push(`Medications: ${form.medications.trim()}`)
  if (form.pain_during_exercise && form.pain_during_exercise !== 'none') {
    parts.push(`Pain during exercise: ${form.pain_during_exercise === 'yes' ? 'Yes' : form.pain_during_exercise}`)
  }
  return parts.length > 0 ? parts.join('\n\n') : null
}

export function buildProfilePayload(
  form: OnboardingFormData,
  userId: string,
  options: {
    email?: string | null
    resumeStep: number
    complete?: boolean
    photoUrls?: SavedPhotoUrls
    mealsForTiming?: Array<'breakfast' | 'lunch' | 'dinner' | 'snacks'>
  }
): Record<string, unknown> {
  const now = new Date().toISOString()

  let resolvedGoal = form.fitness_goal || null
  let aiSelectedGoal = false
  let inferredGoal: string | undefined

  if (form.selected_goals.length > 0) {
    resolvedGoal = deriveCoachingCategory(form.selected_goals) ?? form.selected_goals[0] ?? null
  } else if (options.complete && form.fitness_goal === 'ai_decide') {
    const inference = inferFitnessGoal(form)
    resolvedGoal = inference.goal
    aiSelectedGoal = true
    inferredGoal = inference.goal
  }

  const onboardingDataOptions = {
    inferredGoal,
    aiSelectedGoal,
    mealsForTiming: options.mealsForTiming,
  }

  const payload: Record<string, unknown> = {
    id: userId,
    email: options.email ?? null,
    name: form.name.trim(),
    age: form.age ? Number(form.age) : null,
    gender: form.gender || null,
    height: parseHeightCm(form.height),
    weight: form.weight ? Number(form.weight) : null,
    fitness_goal: resolvedGoal,
    training_experience: form.training_experience || null,
    activity_level: form.activity_level || null,
    diet_preference: form.diet_preference || null,
    injuries: form.injuries.trim() || null,
    medical_notes: buildMedicalNotesForProfile(form),
    sleep_duration: form.sleep_duration || null,
    onboarding_data: buildOnboardingData(form, options.resumeStep, onboardingDataOptions),
    client_goal_details: form.goal_details.trim() || null,
    updated_at: now,
  }

  if (options.photoUrls?.front) payload.progress_photo_front = options.photoUrls.front
  if (options.photoUrls?.side) payload.progress_photo_side = options.photoUrls.side
  if (options.photoUrls?.back) payload.progress_photo_back = options.photoUrls.back

  if (options.complete) {
    payload.onboarding_complete = true
    payload.onboarding_completed_at = now
    payload.terms_accepted_at = now
    payload.onboarding_data = buildOnboardingData(form, ONBOARDING_SCREEN_COUNT - 1, onboardingDataOptions)
  }

  return payload
}

function formatStruggle(value: string): string {
  if (!value.trim()) return 'Not specified'
  const [chip, ...rest] = value.split('|')
  const chipLabel = STRUGGLE_OPTIONS.find((o) => o.value === chip)?.label
  const detail = rest.join('|').trim()
  if (chipLabel && detail) return `${chipLabel} — ${detail}`
  if (chipLabel) return chipLabel
  return value.replace(/\|/g, ' — ')
}

function needsTargetWeight(_goal: string): boolean {
  return false
}

/** Format HH:mm time string for display (24-hour clock). */
export function formatMealTime24(value: string): string {
  if (!value) return 'Not set'
  const match = value.match(/^(\d{1,2}):(\d{2})/)
  if (!match) return value
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (Number.isNaN(hours) || Number.isNaN(minutes)) return value
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

function needsEquipment(location: string): boolean {
  return location === 'home' || location === 'both' || location === 'gym'
}

export function validateOnboardingStep(
  step: number,
  data: OnboardingFormData,
  photos?: OnboardingPhotoFiles,
  savedPhotoUrls?: SavedPhotoUrls,
  mealTimingContext?: {
    mealsForTiming: string[]
    confirmedMeals: string[]
  },
  options?: {
    /** New clients only — existing delivered-plan clients log tape in weekly check-ins. */
    requireBodyMeasurements?: boolean
    /** New clients only — schedule field was added after many existing clients finished. */
    requireWorkSchoolSchedule?: boolean
    /** New clients only — night shift was added after many existing clients finished. */
    requireNightShift?: boolean
    /** New clients only — flux capacity was added after early clients finished. */
    requireFluxCapacity?: boolean
    /** New clients only — diet variety preference. */
    requireDietVariety?: boolean
    /** New clients only — squat/push-up/pull-up comfort + recent program. */
    requireMovementAssessment?: boolean
    /** New clients at a gym must name the stations they actually have. */
    requireGymDetail?: boolean
    /** New clients must describe the plate they eat now. */
    requirePlateDetail?: boolean
    /** Number wheels that the user has explicitly confirmed. */
    confirmedScrollers?: string[]
    /** Current coaching plan — gates which goals are selectable. */
    planSlug?: string | null
    /**
     * When true (onboarding wizard), require 2–4 selected goals.
     * When false, allow legacy single `fitness_goal` profiles.
     */
    requireMultiGoals?: boolean
    /** New clients only — coaching style was added after many clients finished. */
    requireCoachPersonalities?: boolean
  }
): string | null {
  const confirmedScrollers = new Set(options?.confirmedScrollers ?? [])
  switch (step) {
    case 0: {
      if (!data.name.trim()) return 'Please enter your name.'
      const age = Number(data.age)
      if (!data.age || Number.isNaN(age) || age < 13 || age > 100) {
        return 'Scroll to select your age (13–100).'
      }
      if (options?.confirmedScrollers != null && !confirmedScrollers.has('age')) {
        return 'Confirm your age after scrolling to your number.'
      }
      return null
    }
    case 1: {
      if (!data.gender) return 'Please select your gender.'
      const heightError = validateHeightCm(data.height)
      if (heightError) return heightError
      if (options?.confirmedScrollers != null && !confirmedScrollers.has('height')) {
        return 'Confirm your height after scrolling to your number.'
      }
      if (!data.weight || Number(data.weight) <= 0) return 'Scroll to select your weight.'
      if (options?.confirmedScrollers != null && !confirmedScrollers.has('weight')) {
        return 'Confirm your weight after scrolling to your number.'
      }
      // Catch impossible BMI / out-of-range metrics before intake completes.
      // Auto plan generation hard-blocks on the same rules.
      const metricsGuard = evaluateComplexityInputs({
        age: data.age,
        height: data.height,
        weight: data.weight,
      })
      if (!metricsGuard.ok) {
        return metricsGuard.reasons[0] ?? 'Please re-check height, weight, and age.'
      }
      if (options?.requireBodyMeasurements !== false) {
        if (!data.chest || Number(data.chest) <= 0) return 'Scroll to select your chest measurement.'
        if (options?.confirmedScrollers != null && !confirmedScrollers.has('chest')) {
          return 'Confirm your chest measurement after scrolling.'
        }
        if (!data.thigh || Number(data.thigh) <= 0) return 'Scroll to select your thigh measurement.'
        if (options?.confirmedScrollers != null && !confirmedScrollers.has('thigh')) {
          return 'Confirm your thigh measurement after scrolling.'
        }
        if (!data.navel || Number(data.navel) <= 0) {
          return 'Scroll to select your belly (navel) measurement.'
        }
        if (options?.confirmedScrollers != null && !confirmedScrollers.has('navel')) {
          return 'Confirm your belly measurement after scrolling.'
        }
        if (!data.left_bicep || Number(data.left_bicep) <= 0) {
          return 'Scroll to select your left bicep (flexed) measurement.'
        }
        if (options?.confirmedScrollers != null && !confirmedScrollers.has('left_bicep')) {
          return 'Confirm your left bicep measurement after scrolling.'
        }
        if (!data.right_bicep || Number(data.right_bicep) <= 0) {
          return 'Scroll to select your right bicep (flexed) measurement.'
        }
        if (options?.confirmedScrollers != null && !confirmedScrollers.has('right_bicep')) {
          return 'Confirm your right bicep measurement after scrolling.'
        }
      }
      return null
    }
    case 2: {
      const requireMultiGoals = options?.requireMultiGoals !== false
      if (requireMultiGoals || data.selected_goals.length > 0) {
        const goalError = validateSelectedPlanGoals(data.selected_goals, options?.planSlug, {
          gender: data.gender,
          bodyType: data.starting_body_type,
          requireBodyType: requireMultiGoals,
        })
        if (goalError) return goalError
      } else if (!data.fitness_goal || data.fitness_goal === 'ai_decide') {
        return 'Please select your goals.'
      }
      if (options?.requireCoachPersonalities !== false) {
        const personalityError = validateCoachPersonalities(data.coach_personalities)
        if (personalityError) return personalityError
      }
      if (needsTargetWeight(data.fitness_goal)) {
        if (!data.target_weight || Number(data.target_weight) <= 0) return 'Enter a valid target weight.'
      }
      const details = data.goal_details.trim()
      if (details.length > 0 && details.length < 15) {
        return 'Goal description is too short — add a bit more detail (at least 15 characters) or leave blank for now.'
      }
      return null
    }
    case 3: {
      if (!data.goal_deadline) return 'Please select a goal deadline.'
      const struggle = data.biggest_struggle.trim()
      if (!struggle) return 'Please share your biggest struggle.'
      const chip = struggle.split('|')[0]
      if (!STRUGGLE_OPTIONS.some((o) => o.value === chip) && struggle.length < 3) {
        return 'Please select a struggle or describe it briefly.'
      }
      return null
    }
    case 4: {
      if (!data.occupation) return 'Please select your occupation.'
      if (options?.requireWorkSchoolSchedule !== false && !data.work_school_schedule.trim()) {
        return 'Please describe your work, school, or college schedule.'
      }
      if (options?.requireNightShift !== false && !data.night_shift) {
        return 'Please say whether you work a night shift.'
      }
      if (
        (data.night_shift === 'yes' || data.night_shift === 'rotating') &&
        data.night_shift_hours.trim().length < 3
      ) {
        return 'Please write your night shift hours, including when you sleep.'
      }
      if (!data.activity_level) return 'Please select your activity level.'
      return null
    }
    case 5: {
      if (!data.daily_steps) return 'Please estimate your daily steps.'
      if (!data.sleep_duration) return 'Please select your sleep duration.'
      return null
    }
    case 6: {
      if (!data.stress_level) return 'Please select your stress level.'
      if (!data.water_intake) return 'Please select your water intake.'
      if (options?.requireFluxCapacity !== false && !data.flux_capacity) {
        return 'Please choose how hard we should push food and training together.'
      }
      return null
    }
    case 7: {
      if (!data.training_location) return 'Please select where you train.'
      if (!data.training_experience) return 'Please select your training experience.'
      if (!data.training_duration) return 'Please select how long you have been training.'
      if (!data.activity_level) return 'Please select your daily activity level.'
      return null
    }
    case 8: {
      if (!data.training_days_per_week) return 'Please select training days per week.'
      if (trainingDaysNeedWeekdays(data.training_days_per_week)) {
        const expected = parseTrainingDaysPerWeek(data.training_days_per_week)
        const selected = data.training_available_days ?? []
        if (!expected || selected.length === 0) {
          return 'Select which days of the week you can train.'
        }
        if (selected.length !== expected) {
          return `Select exactly ${expected} day${expected === 1 ? '' : 's'} you can train.`
        }
      }
      if (!data.workout_duration) return 'Please select workout duration.'
      if (!data.preferred_workout_time) return 'Please select preferred workout time.'
      if (trainsAtGym(data.training_location) && !parseCardioTier(data.cardio_time)) {
        return 'Please say whether you have 30 minutes for cardio after the gym.'
      }
      if (!data.has_smartwatch) {
        return 'Please say whether you have a smartwatch or heart-rate monitor.'
      }
      if (!data.workout_split_preference) {
        return 'Please choose a workout split preference (or Decide for me).'
      }
      return null
    }
    case 9:
      // Gym stations, home equipment, dumbbell weight, and machine photos are all optional.
      return null
    case 10: {
      if (options?.requireMovementAssessment !== false) {
        if (!data.can_squat) return 'Please answer whether you can comfortably perform squats.'
        if (movementNeedsRepCount(data.can_squat) && !data.squat_reps) {
          return 'How many unbroken squats can you do?'
        }
        if (!data.can_pushup) return 'Please answer whether you can comfortably perform push-ups.'
        if (movementNeedsRepCount(data.can_pushup) && !data.pushup_reps) {
          return 'How many unbroken push-ups can you do?'
        }
        if (!data.can_pullup) return 'Please answer whether you can comfortably perform pull-ups.'
        if (movementNeedsRepCount(data.can_pullup) && !data.pullup_reps) {
          return 'How many unbroken pull-ups can you do?'
        }
        if (!data.recent_program.trim()) {
          return 'Describe any recent workout program, or write "None".'
        }
      }
      return null
    }
    case 11: {
      if (!data.injuries.trim()) return 'List current or past injuries, or write None.'
      if (!data.acne_status) return 'Please answer the acne question.'
      if (!data.hair_loss_status) return 'Please answer the hair loss question.'
      if (!data.sexual_health_status) return 'Please answer the sexual health question.'
      return null
    }
    case 12: {
      if (!data.pain_during_exercise) return 'Please indicate if you experience pain during exercise.'
      return null
    }
    case 13: {
      if (!data.diet_preference) return 'Please select your diet type.'
      if (options?.requireDietVariety !== false && !data.diet_variety) {
        return 'Please choose how much meal variety you want across the week.'
      }
      return null
    }
    case 14: {
      if (!data.whey_protein) return 'Please indicate whey protein usage.'
      if (dietAllowsEggs(data.diet_preference)) {
        if (data.diet_preference === 'eggetarian') {
          if (!data.egg_days || data.egg_days === 'na' || data.egg_days === '0') {
            return 'Choose how many days per week you can eat eggs.'
          }
        } else if (!data.egg_days || data.egg_days === 'na') {
          return 'Choose how many days per week you can eat eggs (use 0 if none).'
        }
        if (proteinDaysNeedWeekdays(data.egg_days) && data.egg_allowed_days.length === 0) {
          return 'Select which days of the week you can eat eggs.'
        }
      }
      if (dietAllowsMeat(data.diet_preference)) {
        if (!data.chicken_days || data.chicken_days === 'na') {
          return 'Choose how many days per week you can eat chicken (use 0 if none).'
        }
        if (!data.fish_days || data.fish_days === 'na') {
          return 'Choose how many days per week you can eat fish (use 0 if none).'
        }
        if (proteinDaysNeedWeekdays(data.chicken_days) && data.chicken_allowed_days.length === 0) {
          return 'Select which days of the week you can eat chicken.'
        }
        if (proteinDaysNeedWeekdays(data.fish_days) && data.fish_allowed_days.length === 0) {
          return 'Select which days of the week you can eat fish.'
        }
      }
      return null
    }
    case 15: {
      if (!data.fruits_liked.trim()) return 'List the fruits you like, or write "None".'
      if (!data.fruits_disliked.trim()) return 'List fruits you do not want, or write "None".'
      if (!data.vegetables_liked.trim()) return 'List the vegetables you like, or write "None".'
      if (!data.vegetables_disliked.trim()) return 'List vegetables you do not want, or write "None".'
      if (!data.oats_ok) return 'Please say whether you eat oats.'
      if (dietAllowsDairyQuestion(data.diet_preference) && !data.dairy_ok) {
        return 'Please say whether you take dairy.'
      }
      return null
    }
    case 16: {
      if (!data.monthly_food_budget.trim()) return 'Scroll to select your monthly food budget.'
      if (options?.confirmedScrollers != null && !confirmedScrollers.has('monthly_food_budget')) {
        return 'Confirm your monthly food budget after scrolling.'
      }
      if (!data.cooking_ability) return 'Please select your cooking ability.'
      return null
    }
    case 17: {
      if (!data.breakfast.trim()) {
        return 'Please describe your typical breakfast, including the usual amount.'
      }
      if (!data.lunch.trim()) {
        return 'Please describe your typical lunch, including the usual amount.'
      }
      if (options?.requirePlateDetail !== false) {
        if (!data.staple) return 'Please choose whether you usually eat roti, rice, or both.'
        if (!data.who_cooks) return 'Please say who cooks your meals.'
        if (!data.eat_out_days) {
          return 'Please say how many days you eat out, from a tiffin, or at a canteen.'
        }
        const away = Number(data.eat_out_days)
        if (Number.isFinite(away) && away > 0 && (data.eat_out_weekdays ?? []).length !== away) {
          return `Select the ${away} day${away === 1 ? '' : 's'} you eat out, from a tiffin, or at a canteen.`
        }
      }
      return null
    }
    case 18: {
      if (!data.dinner.trim()) return 'Please describe your typical dinner, including the usual amount.'
      if (!data.snacks.trim()) return 'Please describe your snacks (or write "None").'
      if (options?.requirePlateDetail !== false) {
        if (!data.morning_drink.trim()) return 'Describe your morning drink, or write "None".'
        if (!data.family_dinner) {
          return 'Please say whether dinner is a shared family plate.'
        }
      }
      return null
    }
    case 19: {
      const meals = mealTimingContext?.mealsForTiming ?? ['breakfast', 'lunch', 'dinner']
      const confirmed = new Set(mealTimingContext?.confirmedMeals ?? [])

      if (meals.length === 0) return 'Please select at least one meal to set a time for.'

      const timingFields: Record<string, keyof OnboardingFormData> = {
        breakfast: 'timing_breakfast',
        lunch: 'timing_lunch',
        dinner: 'timing_dinner',
        snacks: 'timing_snacks',
      }

      for (const meal of meals) {
        const field = timingFields[meal]
        const value = field ? String(data[field] ?? '') : ''
        if (!value) {
          const label = MEAL_TIMING_OPTIONS.find((o) => o.value === meal)?.label ?? meal
          return `Please set your ${label.toLowerCase()} time.`
        }
        if (!confirmed.has(meal)) {
          const label = MEAL_TIMING_OPTIONS.find((o) => o.value === meal)?.label ?? meal
          return `Please confirm your ${label.toLowerCase()} time.`
        }
      }
      return null
    }
    case 20: {
      if (!data.takes_supplements) return 'Please say whether you take any supplements.'
      if (data.takes_supplements === 'yes' && data.current_supplements.trim().length < 2) {
        return 'List the supplements you take.'
      }
      return null
    }
    case 21: {
      if (data.gender === 'female') return null
      const hasFront = photos?.front || savedPhotoUrls?.front
      const hasSide = photos?.side || savedPhotoUrls?.side
      const hasBack = photos?.back || savedPhotoUrls?.back
      if (!hasFront) return 'Front progress photo is required.'
      if (!hasSide) return 'Side progress photo is required.'
      if (!hasBack) return 'Back progress photo is required.'
      return null
    }
    case 22: {
      if (!data.terms_accepted) return 'You must accept the terms to complete onboarding.'
      return null
    }
    default:
      return null
  }
}

export function getSectionForStep(step: number): (typeof ONBOARDING_SECTIONS)[number] {
  if (step <= 1) return 'Basic'
  if (step <= 3) return 'Goals'
  if (step <= 6) return 'Lifestyle'
  if (step <= 10) return 'Training'
  if (step <= 12) return 'Medical'
  if (step <= 16 || step === 20) return 'Diet'
  if (step <= 19) return 'Eating'
  if (step === 21) return 'Photos'
  return 'Review'
}

export type ReviewSection = {
  title: string
  items: { label: string; value: string }[]
}

export function buildReviewSections(
  form: OnboardingFormData,
  photoUrls: SavedPhotoUrls
): ReviewSection[] {
  const equipment =
    form.equipment_available.length > 0
      ? form.equipment_available
          .map((v) => EQUIPMENT_OPTIONS.find((o) => o.value === v)?.label ?? v.replace(/_/g, ' '))
          .join(', ')
      : 'Not specified'

  return [
    {
      title: 'Basic Information',
      items: [
        { label: 'Name', value: form.name },
        { label: 'Age', value: form.age },
        { label: 'Gender', value: getOnboardingLabel('gender', form.gender) },
        { label: 'Height', value: form.height ? `${form.height} cm` : 'Not set' },
        { label: 'Weight', value: form.weight ? `${form.weight} kg` : 'Not set' },
        { label: 'Chest', value: form.chest ? `${form.chest} cm` : 'Not set' },
        { label: 'Thigh', value: form.thigh ? `${form.thigh} cm` : 'Not set' },
        { label: 'Belly (navel)', value: form.navel ? `${form.navel} cm` : 'Not set' },
        { label: 'Left bicep (flexed)', value: form.left_bicep ? `${form.left_bicep} cm` : 'Not set' },
        { label: 'Right bicep (flexed)', value: form.right_bicep ? `${form.right_bicep} cm` : 'Not set' },
      ],
    },
    {
      title: 'Goals',
      items: [
        {
          label: 'Goals',
          value:
            form.selected_goals.length > 0
              ? formatSelectedGoals(form.selected_goals)
              : getOnboardingLabel('fitness_goal', form.fitness_goal),
        },
        {
          label: 'Starting body type',
          value: getOnboardingLabel('starting_body_type', form.starting_body_type) || 'Not set',
        },
        { label: 'Target weight', value: form.target_weight ? `${form.target_weight} kg` : 'Not set' },
        { label: 'Deadline', value: form.goal_deadline.trim() || 'Not set' },
        { label: 'Biggest struggle', value: form.biggest_struggle.trim() || 'Not set' },
        { label: 'Goal details', value: form.goal_details.trim() || 'Not set' },
      ],
    },
    {
      title: 'Lifestyle',
      items: [
        { label: 'Occupation', value: getOnboardingLabel('occupation', form.occupation) || 'Not set' },
        { label: 'Work / school schedule', value: form.work_school_schedule.trim() || 'Not set' },
        {
          label: 'Night shift',
          value: form.night_shift
            ? [
                getOnboardingLabel('night_shift', form.night_shift),
                form.night_shift_hours.trim(),
              ]
                .filter(Boolean)
                .join(' — ')
            : 'Not set',
        },
        {
          label: 'Activity level',
          value: getOnboardingLabel('activity_level', form.activity_level) || 'Not set',
        },
        { label: 'Daily steps', value: getOnboardingLabel('daily_steps', form.daily_steps) || 'Not set' },
        {
          label: 'Sleep',
          value: getOnboardingLabel('sleep_duration', form.sleep_duration) || 'Not set',
        },
        { label: 'Stress', value: getOnboardingLabel('stress_level', form.stress_level) || 'Not set' },
        { label: 'Water intake', value: getOnboardingLabel('water_intake', form.water_intake) || 'Not set' },
        {
          label: 'Training + diet push',
          value: getOnboardingLabel('flux_capacity', form.flux_capacity) || 'Not set',
        },
      ],
    },
    {
      title: 'Training',
      items: [
        { label: 'Location', value: getOnboardingLabel('training_location', form.training_location) },
        { label: 'Experience', value: getOnboardingLabel('training_experience', form.training_experience) },
        {
          label: 'Training duration',
          value: getOnboardingLabel('training_duration', form.training_duration),
        },
        { label: 'Days per week', value: form.training_days_per_week || 'Not set' },
        { label: 'Training days', value: formatWeekdays(form.training_available_days) },
        { label: 'Duration', value: getOnboardingLabel('workout_duration', form.workout_duration) },
        { label: 'Preferred time', value: getOnboardingLabel('preferred_workout_time', form.preferred_workout_time) },
        {
          label: trainsAtGym(form.training_location) ? 'Cardio after gym' : 'Cardio plan',
          value: trainsAtGym(form.training_location)
            ? getOnboardingLabel('cardio_time', form.cardio_time) || 'Not set'
            : 'Home cardio (30 min, 5 days a week)',
        },
        {
          label: 'Smartwatch / HR monitor',
          value: getOnboardingLabel('has_smartwatch', form.has_smartwatch) || 'Not set',
        },
        { label: 'Workout split', value: onboardingSplitPreferenceLabel(form.workout_split_preference) },
        { label: 'How hard each set feels', value: workoutIntensityLabel(form.workout_intensity) },
        { label: 'How much work', value: workoutVolumeLabel(form.workout_volume) },
        { label: 'Equipment', value: equipment },
        { label: 'Gym stations', value: formatGymStations(form.gym_stations) },
        {
          label: 'Heaviest dumbbells',
          value: form.dumbbell_max_kg.trim() ? `${form.dumbbell_max_kg.trim()} kg` : 'Not set',
        },
        { label: 'Machines to avoid', value: form.gym_limits.trim() || 'None' },
        { label: 'Unnamed gym equipment', value: form.gym_unnamed_note.trim() || 'None' },
        { label: 'Favorite exercises', value: form.favorite_exercises.trim() || 'Not set' },
        { label: 'Exercises disliked', value: form.exercises_disliked.trim() || 'Not set' },
        {
          label: 'Squats',
          value: [
            getOnboardingLabel('can_squat', form.can_squat),
            movementNeedsRepCount(form.can_squat)
              ? getOnboardingLabel('squat_reps', form.squat_reps)
              : null,
          ]
            .filter(Boolean)
            .join(' · ') || 'Not set',
        },
        {
          label: 'Push-ups',
          value: [
            getOnboardingLabel('can_pushup', form.can_pushup),
            movementNeedsRepCount(form.can_pushup)
              ? getOnboardingLabel('pushup_reps', form.pushup_reps)
              : null,
          ]
            .filter(Boolean)
            .join(' · ') || 'Not set',
        },
        {
          label: 'Pull-ups',
          value: [
            getOnboardingLabel('can_pullup', form.can_pullup),
            movementNeedsRepCount(form.can_pullup)
              ? getOnboardingLabel('pullup_reps', form.pullup_reps)
              : null,
          ]
            .filter(Boolean)
            .join(' · ') || 'Not set',
        },
        { label: 'Recent program', value: form.recent_program.trim() || 'Not set' },
      ],
    },
    {
      title: 'Medical',
      items: [
        { label: 'Injuries', value: form.injuries || 'None' },
        { label: 'Medical conditions', value: form.medical_notes || 'None' },
        { label: 'Pain during exercise', value: form.pain_during_exercise.trim() || 'None' },
        { label: 'Medications', value: form.medications.trim() || 'None' },
        { label: 'Acne', value: ACNE_OPTIONS.find((o) => o.value === form.acne_status)?.label ?? 'Not set' },
        { label: 'Hair loss', value: HAIR_LOSS_OPTIONS.find((o) => o.value === form.hair_loss_status)?.label ?? 'Not set' },
        { label: 'Sexual health', value: SEXUAL_HEALTH_OPTIONS.find((o) => o.value === form.sexual_health_status)?.label ?? 'Not set' },
      ],
    },
    {
      title: 'Diet',
      items: [
        { label: 'Diet type', value: getOnboardingLabel('diet_preference', form.diet_preference) },
        { label: 'Meal variety', value: getOnboardingLabel('diet_variety', form.diet_variety) },
        ...(dietAllowsEggs(form.diet_preference)
          ? [
              { label: 'Egg days/week', value: form.egg_days || 'Not set' },
              { label: 'Egg days', value: formatProteinWeekdays(form.egg_allowed_days) },
            ]
          : []),
        ...(dietAllowsMeat(form.diet_preference)
          ? [
              { label: 'Chicken days/week', value: form.chicken_days || 'Not set' },
              { label: 'Chicken days', value: formatProteinWeekdays(form.chicken_allowed_days) },
              { label: 'Fish days/week', value: form.fish_days || 'Not set' },
              { label: 'Fish days', value: formatProteinWeekdays(form.fish_allowed_days) },
            ]
          : []),
        { label: 'Whey protein', value: getOnboardingLabel('whey_protein', form.whey_protein) },
        { label: 'Food allergies', value: form.food_allergies.trim() || 'None' },
        { label: 'Foods disliked', value: form.foods_disliked.trim() || 'None' },
        { label: 'Fruits liked', value: form.fruits_liked.trim() || 'Not set' },
        { label: 'Fruits disliked', value: form.fruits_disliked.trim() || 'Not set' },
        { label: 'Vegetables liked', value: form.vegetables_liked.trim() || 'Not set' },
        { label: 'Vegetables disliked', value: form.vegetables_disliked.trim() || 'Not set' },
        { label: 'Oats', value: getOnboardingLabel('oats_ok', form.oats_ok) || 'Not set' },
        {
          label: 'Dairy',
          value: dietAllowsDairyQuestion(form.diet_preference)
            ? getOnboardingLabel('dairy_ok', form.dairy_ok) || 'Not set'
            : 'No (vegan)',
        },
        { label: 'Favorite foods', value: form.favorite_foods.trim() || 'Not set' },
        { label: 'Previous diets that failed', value: form.previous_diets_failed.trim() || 'Not set' },
        { label: 'Monthly food budget', value: getOnboardingLabel('monthly_food_budget', form.monthly_food_budget) },
        {
          label: 'Cooking ability',
          value: getOnboardingLabel('cooking_ability', form.cooking_ability) || 'Not set',
        },
        { label: 'Diet notes / exceptions', value: form.diet_custom_notes.trim() || 'None' },
      ],
    },
    {
      title: 'Eating pattern',
      items: [
        { label: 'Breakfast', value: form.breakfast.trim() || 'Not set' },
        { label: 'Lunch', value: form.lunch.trim() || 'Not set' },
        { label: 'Dinner', value: form.dinner.trim() || 'Not set' },
        { label: 'Snacks', value: form.snacks.trim() || 'Not set' },
        { label: 'Staple', value: getOnboardingLabel('staple', form.staple) || 'Not set' },
        { label: 'Who cooks', value: getOnboardingLabel('who_cooks', form.who_cooks) || 'Not set' },
        { label: 'Eat out / tiffin days', value: form.eat_out_days ? `${form.eat_out_days} days` : 'Not set' },
        { label: 'Eat-out days', value: formatWeekdays(form.eat_out_weekdays) },
        { label: 'Morning drink', value: form.morning_drink.trim() || 'Not set' },
        {
          label: 'Shared family dinner',
          value: getOnboardingLabel('family_dinner', form.family_dinner) || 'Not set',
        },
        { label: 'Meal photo', value: form.thali_photo.trim() ? 'Uploaded' : 'Not added' },
      ],
    },
    {
      title: 'Meal timings',
      items: [
        { label: 'Breakfast time', value: formatMealTime24(form.timing_breakfast) },
        { label: 'Lunch time', value: formatMealTime24(form.timing_lunch) },
        { label: 'Dinner time', value: formatMealTime24(form.timing_dinner) },
        { label: 'Snack time', value: formatMealTime24(form.timing_snacks) },
      ],
    },
    {
      title: 'Supplements',
      items: [
        {
          label: 'Takes supplements',
          value: getOnboardingLabel('takes_supplements', form.takes_supplements) || 'Not set',
        },
        { label: 'Current supplements', value: form.current_supplements.trim() || 'None' },
      ],
    },
    {
      title: 'Progress Photos',
      items: [
        { label: 'Front', value: photoUrls.front ? 'Uploaded' : 'Missing' },
        { label: 'Side', value: photoUrls.side ? 'Uploaded' : 'Missing' },
        { label: 'Back', value: photoUrls.back ? 'Uploaded' : 'Missing' },
      ],
    },
  ]
}

/** Which intake screen actually asks each review label. Review hides labels whose step is not in the wizard. */
export const REVIEW_LABEL_STEP: Record<string, number> = {
  Name: 0,
  Age: 0,
  Gender: 1,
  Height: 1,
  Weight: 1,
  Chest: 1,
  Thigh: 1,
  'Belly (navel)': 1,
  'Left bicep (flexed)': 1,
  'Right bicep (flexed)': 1,
  Goals: 2,
  'Starting body type': 2,
  'Target weight': 3,
  Deadline: 3,
  'Biggest struggle': 3,
  'Goal details': 2,
  Occupation: 4,
  'Work / school schedule': 4,
  'Night shift': 4,
  'Activity level': 7,
  'Daily steps': 5,
  Sleep: 5,
  Stress: 6,
  'Water intake': 6,
  'Training + diet push': 6,
  Location: 7,
  Experience: 7,
  'Training duration': 7,
  'Days per week': 8,
  'Training days': 8,
  'Workout split': 8,
  'How hard each set feels': 8,
  'How much work': 8,
  Duration: 8,
  'Preferred time': 8,
  'Cardio after gym': 8,
  'Cardio plan': 8,
  Equipment: 9,
  'Gym stations': 9,
  'Heaviest dumbbells': 9,
  'Machines to avoid': 9,
  'Unnamed gym equipment': 9,
  'Favorite exercises': 10,
  'Exercises disliked': 10,
  Squats: 10,
  'Push-ups': 10,
  'Pull-ups': 10,
  'Recent program': 10,
  Injuries: 11,
  'Medical conditions': 11,
  'Pain during exercise': 12,
  Medications: 12,
  Acne: 11,
  'Hair loss': 11,
  'Sexual health': 11,
  'Diet type': 13,
  'Meal variety': 13,
  'Egg days/week': 14,
  'Egg days': 14,
  'Chicken days/week': 14,
  'Chicken days': 14,
  'Fish days/week': 14,
  'Fish days': 14,
  'Whey protein': 14,
  'Food allergies': 15,
  'Foods disliked': 15,
  'Fruits liked': 15,
  'Fruits disliked': 15,
  'Vegetables liked': 15,
  'Vegetables disliked': 15,
  Oats: 15,
  Dairy: 15,
  'Favorite foods': 16,
  'Previous diets that failed': 15,
  'Monthly food budget': 16,
  'Cooking ability': 16,
  'Diet notes / exceptions': 14,
  Breakfast: 17,
  Lunch: 17,
  Dinner: 18,
  Snacks: 18,
  Staple: 17,
  'Who cooks': 17,
  'Eat out / tiffin days': 17,
  'Eat-out days': 17,
  'Morning drink': 18,
  'Shared family dinner': 18,
  'Meal photo': 18,
  'Breakfast time': 19,
  'Lunch time': 19,
  'Dinner time': 19,
  'Snack time': 19,
  'Takes supplements': 20,
  'Current supplements': 20,
  Front: 21,
  Side: 21,
  Back: 21,
}

/** Review rows the client was actually asked. Unasked rows stay off the screen. */
export function askedReviewSections(
  form: OnboardingFormData,
  photoUrls: SavedPhotoUrls
): ReviewSection[] {
  const asked = new Set(getOnboardingWizardSteps(form))
  return buildReviewSections(form, photoUrls)
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => {
        const step = REVIEW_LABEL_STEP[item.label]
        return step !== undefined && asked.has(step)
      }),
    }))
    .filter((section) => section.items.length > 0)
}

export function reviewEditStep(items: { label: string }[]): number {
  const steps = items
    .map((item) => REVIEW_LABEL_STEP[item.label])
    .filter((step): step is number => step !== undefined)
  return steps.length > 0 ? Math.min(...steps) : 0
}

async function uploadOnboardingPhotoViaApi(file: File, label: string): Promise<string> {
  const body = new FormData()
  body.append('file', file, file.name || `${label}.jpg`)
  body.append('label', label)

  const res = await fetch('/api/onboarding/upload-photo', {
    method: 'POST',
    body,
    credentials: 'include',
  })

  const data = (await res.json().catch(() => ({}))) as { path?: string; error?: string }
  if (!res.ok || !data.path) {
    throw new Error(data.error || `Photo upload failed (${label}): server upload failed.`)
  }
  return data.path
}

export async function uploadOnboardingPhoto(
  supabase: SupabaseClient,
  clientId: string,
  file: File,
  label: 'front' | 'side' | 'back' | 'machine1' | 'machine2' | 'thali'
): Promise<string> {
  // Keep these dynamic so other onboarding consumers stay lean, but retry once
  // when a mid-flow deploy leaves the browser holding stale chunk hashes.
  const { isHeicLike, isVisionSafeMediaType, validatePhotoFile } = await importWithChunkRetry(
    () => import('@/lib/photo')
  )
  const validationError = validatePhotoFile(file)
  if (validationError) throw new Error(validationError)
  const { compressImageFile, uploadPhotoWithRetry } = await importWithChunkRetry(
    () => import('@/lib/checkin')
  )
  const { isNetworkPhotoUploadError } = await importWithChunkRetry(() => import('@/lib/photo-upload'))
  const compressed = typeof window !== 'undefined' ? await compressImageFile(file) : file
  if (!isVisionSafeMediaType(compressed.type) && isHeicLike(compressed)) {
    throw new Error(
      `Photo upload failed (${label}): iPhone HEIC photos must be converted first. Use “Take photo now” or pick a JPEG/PNG.`
    )
  }
  const ext = compressed.name.split('.').pop() || 'jpg'
  const path = `${clientId}/${Date.now()}_${label}.${ext}`

  try {
    await uploadPhotoWithRetry(supabase, ONBOARDING_PHOTO_BUCKET, path, compressed, label)
    // Store object path; display via signed URLs (bucket is private).
    return path
  } catch (error) {
    // Mobile networks often fail browser→Supabase Storage; same-origin API is more reliable.
    if (typeof window !== 'undefined' && isNetworkPhotoUploadError(error)) {
      return uploadOnboardingPhotoViaApi(compressed, label)
    }
    throw error
  }
}

export async function saveOnboardingProgress(
  supabase: SupabaseClient,
  userId: string,
  form: OnboardingFormData,
  options: {
    email?: string | null
    step: number
    photoUrls?: SavedPhotoUrls
    complete?: boolean
    mealsForTiming?: Array<'breakfast' | 'lunch' | 'dinner' | 'snacks'>
  }
): Promise<void> {
  // Always persist answer updates — even if onboarding was already marked complete.
  // New required fields (schedule, tape) must be writable when clients return to finish.
  const payload = buildProfilePayload(form, userId, {
    email: options.email,
    resumeStep: options.complete ? ONBOARDING_SCREEN_COUNT - 1 : options.step,
    complete: options.complete,
    photoUrls: options.photoUrls,
    mealsForTiming: options.mealsForTiming,
  })

  // Never clear an existing completion flag from a mid-flow autosave.
  if (!options.complete) {
    delete payload.onboarding_complete
    delete payload.onboarding_completed_at
    delete payload.terms_accepted_at
  }

  // Update the existing row. Upsert can send omitted columns as NULL and trip
  // NOT NULL on payment_confirmed (and would also try to insert a second row).
  const { data: existing, error: existingError } = await supabase
    .from('profiles')
    .select('id')
    .eq('id', userId)
    .maybeSingle()
  if (existingError) throw new Error(existingError.message)

  if (existing) {
    const { id: _profileId, ...updatePayload } = payload
    const { error } = await supabase.from('profiles').update(updatePayload).eq('id', userId)
    if (error) throw new Error(error.message)
  } else {
    const { error } = await supabase.from('profiles').insert({
      ...payload,
      payment_confirmed: false,
      onboarding_complete: payload.onboarding_complete ?? false,
    })
    if (error) throw new Error(error.message)
  }

  if (options.complete) {
    invalidateForEvent('onboarding_submitted', userId)
  }
}

export { ensureAuthSession, fetchClientProfile, isOnboardingComplete } from '@/lib/session-restore'

export function hasCompletedOnboarding(
  profile: Pick<OnboardingProfile, 'onboarding_complete' | 'onboarding_completed_at'> | null
): boolean {
  return isOnboardingComplete(profile)
}

/**
 * New intake fields are optional once the client has already finished onboarding
 * or has a delivered plan. A measurement added later must not block the first plan.
 */
export function shouldRequireNewOnboardingFields(
  profile: Pick<OnboardingProfile, 'plan_delivered' | 'onboarding_complete'> | null | undefined
): boolean {
  if (profile?.plan_delivered === true) return false
  if (profile?.onboarding_complete === true) return false
  return true
}

/** Tape measurements are for first-time onboarding or weekly check-ins — not existing delivered clients. */
export function shouldRequireOnboardingBodyMeasurements(
  profile: Pick<OnboardingProfile, 'plan_delivered'> | null | undefined
): boolean {
  return shouldRequireNewOnboardingFields(profile)
}

/** Find the first onboarding step that still fails validation. */
export function findFirstIncompleteOnboardingStep(
  form: OnboardingFormData,
  photoUrls?: SavedPhotoUrls,
  mealTimingContext?: {
    mealsForTiming: string[]
    confirmedMeals: string[]
  },
  options?: {
    requireBodyMeasurements?: boolean
    requireWorkSchoolSchedule?: boolean
    requireNightShift?: boolean
    requireFluxCapacity?: boolean
    requireDietVariety?: boolean
    requireMovementAssessment?: boolean
    requireGymDetail?: boolean
    requirePlateDetail?: boolean
    confirmedScrollers?: string[]
    planSlug?: string | null
    requireMultiGoals?: boolean
  }
): { step: number; error: string } | null {
  const meals = mealTimingContext ?? mealTimingContextFromForm(form)
  for (const step of getOnboardingWizardSteps(form)) {
    const error = validateOnboardingStep(step, form, undefined, photoUrls, meals, options)
    if (error) return { step, error }
  }
  return null
}

/** Validates every required onboarding step against persisted profile answers. */
export function validateOnboardingAnswersForProfile(
  profile: OnboardingProfile,
  options?: {
    termsAccepted?: boolean
    requireBodyMeasurements?: boolean
    requireWorkSchoolSchedule?: boolean
    requireNightShift?: boolean
    requireFluxCapacity?: boolean
    requireDietVariety?: boolean
    requireMovementAssessment?: boolean
  }
): string | null {
  const form = formFromProfile(profile)
  if (options?.termsAccepted || profile.terms_accepted_at) form.terms_accepted = true
  const photoUrls = savedPhotoUrlsFromProfile(profile)
  const meals = mealTimingContextFromForm(
    form,
    parseOnboardingData(profile.onboarding_data)?.eatingPattern?.mealsForTiming
  )
  const requireNewFields = shouldRequireNewOnboardingFields(profile)
  // A finished intake was already accepted. Later questions (weekday picker,
  // coaching style, tape, gym stations) must not fail first-plan generation.
  if (!requireNewFields) return null
  const requireBodyMeasurements = options?.requireBodyMeasurements ?? requireNewFields
  const requireWorkSchoolSchedule = options?.requireWorkSchoolSchedule ?? requireNewFields
  const requireNightShift = options?.requireNightShift ?? requireNewFields
  const requireFluxCapacity = options?.requireFluxCapacity ?? requireNewFields
  const requireDietVariety = options?.requireDietVariety ?? requireNewFields
  const requireMovementAssessment = options?.requireMovementAssessment ?? requireNewFields
  const requireGymDetail = requireNewFields
  const requirePlateDetail = requireNewFields

  for (const step of getOnboardingWizardSteps(form)) {
    const error = validateOnboardingStep(step, form, undefined, photoUrls, meals, {
      requireBodyMeasurements,
      requireWorkSchoolSchedule,
      requireNightShift,
      requireFluxCapacity,
      requireDietVariety,
      requireMovementAssessment,
      requireGymDetail,
      requirePlateDetail,
      // Completed / generation checks must accept legacy single-goal profiles.
      requireMultiGoals: false,
      requireCoachPersonalities: requireNewFields,
    })
    if (error) return error
  }
  return null
}

/**
 * True when the server completion flag is set and every required answer still
 * validates. Used for plan generation / intake quality — not for route guards.
 * Route access must trust {@link isOnboardingComplete} so a fresh completion
 * is never bounced by a stale re-read or meal-timing asymmetry.
 */
export function hasFinishedRequiredOnboardingAnswers(profile: OnboardingProfile): boolean {
  if (profile.onboarding_complete !== true) return false
  return validateOnboardingAnswersForProfile(profile, {
    termsAccepted: Boolean(profile.terms_accepted_at),
  }) === null
}

/** Poll until the browser can see the server-written completion flag. */
export async function waitForOnboardingCompletion(
  supabase: SupabaseClient,
  userId: string,
  options?: { attempts?: number; delayMs?: number }
): Promise<OnboardingProfile | null> {
  const attempts = options?.attempts ?? 8
  const delayMs = options?.delayMs ?? 250

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
    const { profile } = await fetchClientProfile(supabase, userId)
    if (profile && isOnboardingComplete(profile)) {
      return profile
    }
  }
  return null
}

const ONBOARDING_JUST_COMPLETED_KEY = 'onboarding_just_completed'

export function markOnboardingJustCompleted(): void {
  if (typeof window === 'undefined') return
  try {
    sessionStorage.setItem(ONBOARDING_JUST_COMPLETED_KEY, String(Date.now()))
  } catch {
    // ignore storage failures
  }
}

function consumeOnboardingJustCompleted(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const raw = sessionStorage.getItem(ONBOARDING_JUST_COMPLETED_KEY)
    if (!raw) return false
    sessionStorage.removeItem(ONBOARDING_JUST_COMPLETED_KEY)
    const stampedAt = Number(raw)
    if (!Number.isFinite(stampedAt)) return true
    // Only honour a recent handoff (2 minutes).
    return Date.now() - stampedAt < 2 * 60 * 1000
  } catch {
    return false
  }
}

export function isPaymentConfirmed(
  profile: Pick<OnboardingProfile, 'payment_confirmed' | 'access_source' | 'subscription_expires_at'> | null
): boolean {
  return hasClientEntitlement(profile)
}

/** Route paying clients to the correct next step after login. */
export function getClientPostAuthPath(
  profile: OnboardingProfile | null,
  profileError?: string
): string {
  if (profileError || !profile) {
    return '/dashboard'
  }

  if (!shouldBypassPaymentGuardClient() && !isPaymentConfirmed(profile)) {
    return getClientPaymentGatePath(profile)
  }

  // Trust the server completion flag for routing. Full answer re-validation is
  // for generation quality, not for bouncing clients who just finished intake.
  if (!isOnboardingComplete(profile)) {
    return '/onboarding'
  }

  return '/dashboard'
}

type AuthResult = {
  user: { id: string; email?: string }
  profile: OnboardingProfile | null
  profileError?: string
}

export async function authenticateClient(
  supabase: SupabaseClient,
  router: AppRouterInstance,
  options?: {
    requireOnboarding?: boolean
    redirectIfOnboarded?: boolean
    requirePayment?: boolean
    /** Onboarding stays on the questions and asks the client to sign in. */
    deferLoginRedirect?: boolean
    /** A captured purchase keeps a paid client on onboarding if the payment flag has not caught up. */
    keepPaidClients?: boolean
  }
): Promise<AuthResult | null> {
  const restored = await restoreSession(supabase)

  if (restored.status === 'unauthenticated') {
    if (options?.deferLoginRedirect) {
      return { user: { id: '' }, profile: null, profileError: 'signed_out' }
    }
    redirectToLogin(router, 'client', 'session_expired')
    return null
  }

  if (restored.role === 'coach') {
    router.push(getRoleHomePath('coach'))
    return null
  }

  if (restored.role === 'admin') {
    router.push(getRoleHomePath('admin'))
    return null
  }

  if (restored.status === 'profile_unavailable') {
    return {
      user: restored.user,
      profile: null,
      profileError: restored.profileError,
    }
  }

  const { user, profile } = restored

  if (
    options?.requirePayment &&
    profile &&
    !isPaymentConfirmed(profile) &&
    !shouldBypassPaymentGuardClient()
  ) {
    if (options.keepPaidClients) {
      const { data: capturedPurchase } = await supabase
        .from('purchases')
        .select('id')
        .eq('user_id', user.id)
        .eq('status', 'captured')
        .not('plan_slug', 'in', '(exercise_library,exercise_videos_monthly)')
        .limit(1)
        .maybeSingle()
      if (capturedPurchase) {
        return { user, profile }
      }
    }
    router.push(getClientPaymentGatePath(profile))
    return null
  }

  if (options?.redirectIfOnboarded && profile && isOnboardingComplete(profile)) {
    router.push('/dashboard')
    return null
  }

  if (options?.requireOnboarding && profile && isDefinitivelyOnboardingIncomplete(profile)) {
    // Right after submit, a stale read can still look incomplete. Re-poll briefly
    // when this navigation is the onboarding → dashboard handoff.
    if (consumeOnboardingJustCompleted()) {
      const confirmed = await waitForOnboardingCompletion(supabase, user.id, {
        attempts: 6,
        delayMs: 300,
      })
      if (confirmed) {
        seedAuthenticatedClientSession(user, confirmed)
        return { user, profile: confirmed }
      }
    } else {
      const { profile: refreshed } = await fetchClientProfile(supabase, user.id)
      if (refreshed && isOnboardingComplete(refreshed)) {
        seedAuthenticatedClientSession(user, refreshed)
        return { user, profile: refreshed }
      }
    }
    router.push('/onboarding')
    return null
  }

  return { user, profile }
}

/**
 * Merges onboarding_data into profile fields the prompt builder reads,
 * without changing prompt-builder or generate-plan code.
 * Call when loading profile for display; generate-plan select('*') already
 * returns onboarding_data on the row for future prompt expansion.
 */
export function profileWithAiFields(profile: OnboardingProfile): OnboardingProfile {
  return {
    ...profile,
    medical_notes: buildMedicalNotesForProfile(formFromProfile(profile)),
    injuries: profile.injuries,
  }
}
