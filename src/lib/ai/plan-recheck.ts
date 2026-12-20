import 'server-only'
import { resolveClientCalorieTargets } from '@/lib/ai/calorie-targets'
import { MODELS } from '@/lib/ai/config'
import { generatePlan } from '@/lib/ai/generate-plan'
import {
  generatedDietFormData,
  generatedWorkoutFormData,
} from '@/lib/ai/plan-format'
import { callPlanProvider, getPlanProviderMode } from '@/lib/ai/plan-provider'
import {
  assessPlanCompleteness,
  resolveExpectedTrainingDays,
} from '@/lib/ai/plan-completeness'
import {
  workoutViolatesAvailableDays,
  workoutWithholdsTraining,
} from '@/lib/ai/medical-plan-constraints'
import { resolveWorkoutEnvironment } from '@/lib/ai/workout-prompt-selection'
import { countParsedWorkoutExercises } from '@/lib/daily-tracker/parser'
import { workoutRevisionRejectReason } from '@/lib/plan-body-kind'
import type { OnboardingProfile, PlanFormData } from '@/types/database'

export type PlanRecheckResult = {
  pass: boolean
  fixes: string[]
  raw?: string
}

export type InitialPlanRecheckRepairResult = {
  form: PlanFormData
  repaired: boolean
  recheck: PlanRecheckResult
  postRepairRecheck: PlanRecheckResult | null
}

const RECHECK_SYSTEM = [
  'You are a senior LURVOX coach doing a final quality gate before a client receives their FIRST plan.',
  'Review diet + workout against the HARD constraints only.',
  'Return ONLY valid JSON: {"pass":boolean,"fixes":string[]}',
  'pass=true when the plan is safe and complete enough to deliver.',
  'pass=false only for concrete, fixable failures. Each fixes[] item must be one short imperative instruction (what to change).',
  'Do not invent style preferences. Do not fail for tone. Do not fail for optional polish.',
].join(' ')

function extractJsonObject(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1))
      } catch {
        return null
      }
    }
    return null
  }
}

function parseRecheckResponse(text: string): PlanRecheckResult {
  const parsed = extractJsonObject(text)
  if (!parsed || typeof parsed !== 'object') {
    return {
      pass: false,
      fixes: ['Recheck returned unreadable JSON. Regenerate a complete diet and workout week.'],
      raw: text,
    }
  }
  const obj = parsed as { pass?: unknown; fixes?: unknown }
  const fixes = Array.isArray(obj.fixes)
    ? obj.fixes
        .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
        .map((f) => f.trim())
        .slice(0, 12)
    : []
  const pass = obj.pass === true && fixes.length === 0
  if (obj.pass === true && fixes.length > 0) {
    // Model said pass but listed fixes — treat as fail so we apply them.
    return { pass: false, fixes, raw: text }
  }
  if (obj.pass !== true && fixes.length === 0) {
    return {
      pass: false,
      fixes: ['Recheck failed without specifics. Ensure all 7 diet days and required workout days are complete and preference-safe.'],
      raw: text,
    }
  }
  return { pass, fixes, raw: text }
}

function buildHardConstraints(profile: OnboardingProfile): string {
  const targets = resolveClientCalorieTargets(profile)
  const env = resolveWorkoutEnvironment(profile)
  const availableDays = (profile.onboarding_data?.training?.availableDays ?? []).filter(Boolean)
  const trainingDays = resolveExpectedTrainingDays(
    profile.onboarding_data?.training?.daysPerWeek,
    env,
    availableDays
  )
  const lines = [
    `Diet preference: ${profile.diet_preference || 'not set'}`,
    `Allergies / medical: ${profile.medical_notes?.trim() || 'none noted'}`,
    `Injuries: ${profile.injuries?.trim() || 'none noted'}`,
    `Workout environment: ${env}`,
    `Expected training days/week: ${trainingDays}`,
    availableDays.length
      ? `Training weekdays only: ${availableDays.join(', ')} — all other days Rest`
      : null,
    `Fitness goal: ${profile.fitness_goal || 'not set'}`,
    'Medical conditions must NEVER cancel training days. Reject Rest-only / 0-session / medical-clearance weeks. Keep workouts and add breathing or joint cues instead.',
  ].filter(Boolean) as string[]
  if (targets) {
    lines.push(
      `Calorie target ~${targets.preferred} kcal (floor ${targets.floorKcal}, maintenance ~${targets.maintenance})`
    )
  }
  const variety = profile.onboarding_data?.lifestyle?.dietVariety
  if (variety) lines.push(`Diet variety preference: ${variety}`)
  return lines.join('\n')
}

/**
 * Second-pass AI coach review of diet + workout against hard constraints.
 * Mock provider always passes so tests/local mock runs stay deterministic.
 */
export async function recheckInitialPlan(input: {
  profile: OnboardingProfile
  nutritionPlan: string
  workoutPlan: string
}): Promise<PlanRecheckResult> {
  const providerMode = getPlanProviderMode()
  if (providerMode === 'mock') {
    return { pass: true, fixes: [] }
  }

  const nutrition = input.nutritionPlan?.trim() ?? ''
  const workout = input.workoutPlan?.trim() ?? ''
  if (!nutrition || !workout) {
    return {
      pass: false,
      fixes: [
        !nutrition ? 'Diet plan is empty — generate a full 7-day nutrition plan.' : '',
        !workout ? 'Workout plan is empty — generate a full training week.' : '',
      ].filter(Boolean),
    }
  }

  // Deterministic gate before spending tokens on the AI recheck.
  const env = resolveWorkoutEnvironment(input.profile)
  const availableDays = input.profile.onboarding_data?.training?.availableDays
  const expectedTrainingDays = resolveExpectedTrainingDays(
    input.profile.onboarding_data?.training?.daysPerWeek,
    env,
    availableDays
  )
  const completeness = assessPlanCompleteness(
    {
      nutrition_plan: { meals: [{ description: nutrition }] },
      workout_plan: { overview: workout, days: [] },
    },
    { mode: 'full', expectedTrainingDays, workoutEnvironment: env }
  )
  if (!completeness.ok) {
    return {
      pass: false,
      fixes: [completeness.error ?? 'Plan incomplete — fill every required day.'],
    }
  }

  const badWorkout = workoutRevisionRejectReason(workout)
  if (badWorkout || countParsedWorkoutExercises(workout) === 0) {
    return {
      pass: false,
      fixes: [
        badWorkout ??
          'Workout has no trackable exercises. Write each training day with Main Workout and sets x reps.',
      ],
    }
  }
  if (workoutWithholdsTraining(workout)) {
    return {
      pass: false,
      fixes: [
        'Workout withheld training for medical reasons. Prescribe real training days with safety cues instead of Rest-only / clearance holds.',
      ],
    }
  }
  const dayErr = workoutViolatesAvailableDays(workout, availableDays)
  if (dayErr) {
    return { pass: false, fixes: [dayErr] }
  }

  const userPrompt = [
    '# HARD CONSTRAINTS',
    buildHardConstraints(input.profile),
    '',
    '# DIET PLAN',
    nutrition.slice(0, 28000),
    '',
    '# WORKOUT PLAN',
    workout.slice(0, 28000),
    '',
    'Return {"pass":true,"fixes":[]} or {"pass":false,"fixes":["..."]}.',
  ].join('\n')

  try {
    const response = await callPlanProvider(providerMode, {
      systemPrompt: RECHECK_SYSTEM,
      userPrompt,
      model: MODELS.GPT_LUNA,
      maxTokens: 1200,
      temperature: 0.2,
    })
    return parseRecheckResponse(response.text)
  } catch (err) {
    console.warn(
      '[plan-recheck] provider failed; allowing delivery with warning',
      err instanceof Error ? err.message : err
    )
    // API failure ≠ fail the client — do not block delivery on recheck outage.
    return { pass: true, fixes: [], raw: 'recheck_provider_error' }
  }
}

/**
 * Run AI recheck; on failure, regenerate diet and/or workout once with fix hints, then revalidate.
 */
export async function recheckAndRepairInitialPlan(input: {
  profile: OnboardingProfile
  form: PlanFormData
  clientJourney?: string | null
}): Promise<InitialPlanRecheckRepairResult> {
  const first = await recheckInitialPlan({
    profile: input.profile,
    nutritionPlan: input.form.nutrition_plan,
    workoutPlan: input.form.workout_plan,
  })

  if (first.pass) {
    return { form: input.form, repaired: false, recheck: first, postRepairRecheck: null }
  }

  const fixBlock = [
    'FINAL RECHECK FAILED — apply these concrete fixes:',
    ...first.fixes.map((f, i) => `${i + 1}. ${f}`),
  ].join('\n')

  let nextForm = { ...input.form }

  try {
    const dietResult = await generatePlan({
      profile: input.profile,
      actionId: 'initial_diet',
      validationMode: 'nutrition_focus',
      coachInstructions: fixBlock,
      clientJourney: input.clientJourney,
    })
    const dietForm = generatedDietFormData(dietResult.generatedPlan, input.profile.id)
    nextForm = {
      ...nextForm,
      nutrition_plan: dietForm.nutrition_plan,
      phase: dietForm.phase || nextForm.phase,
    }
  } catch (err) {
    console.warn(
      '[plan-recheck] diet repair regen failed',
      err instanceof Error ? err.message : err
    )
  }

  try {
    const workoutResult = await generatePlan({
      profile: input.profile,
      actionId: 'initial_workout',
      validationMode: 'workout_focus',
      coachInstructions: fixBlock,
      clientJourney: input.clientJourney,
    })
    const workoutForm = generatedWorkoutFormData(workoutResult.generatedPlan, input.profile.id)
    nextForm = {
      ...nextForm,
      workout_plan: workoutForm.workout_plan,
    }
  } catch (err) {
    console.warn(
      '[plan-recheck] workout repair regen failed',
      err instanceof Error ? err.message : err
    )
  }

  const second = await recheckInitialPlan({
    profile: input.profile,
    nutritionPlan: nextForm.nutrition_plan,
    workoutPlan: nextForm.workout_plan,
  })

  // Prefer repaired draft even if second recheck still soft-fails — generation already
  // ran quality loops; do not block ready/delivery forever.
  return {
    form: nextForm,
    repaired: true,
    recheck: first,
    postRepairRecheck: second,
  }
}
