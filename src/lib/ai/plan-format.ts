import type { GeneratedPlan } from '@/lib/ai/generate-plan'
import { applyCardioTierToText, type CardioTierSource } from '@/lib/ai/cardio-tiers'
import { normalizeCardioPlanToSteps } from '@/lib/ai/cardio-steps'
import { syncStoredDietText } from '@/lib/ai/nutrition-macro-sync'
import { stripClientWeekHandoffLanguage } from '@/lib/ai/plan-prose-guards'
import { normalizeSupplementPlanForProfile } from '@/lib/ai/supplement-intake'
import { applyParsedSectionsToFormData } from '@/lib/plan-section-parser'
import type { OnboardingProfile, PlanFormData } from '@/types/database'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Remove AI/Markdown decoration and ALL hyphen/dash characters from client-facing plan text. */
export function normalizeAiPlanProse(value: string): string {
  const cleaned = value
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      if (/^\s*[-*_]{3,}\s*$/.test(line)) return ''
      return line
        .replace(/^\s*#{1,6}\s*/, '')
        .replace(/^\s*[-*•–—]\s+/, '')
        .replace(/\*+/g, '')
        .replace(/_{2,}/g, '')
        // Ranges like 10-15 → 10 to 15
        .replace(/(\d)\s*[-–—]\s*(\d)/g, '$1 to $2')
        // Any remaining hyphen / en / em dash → space
        .replace(/[-–—]/g, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .trimEnd()
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  // Drop invented "Welcome to week 2" style handoffs (common on client edits).
  return stripClientWeekHandoffLanguage(cleaned)
}

function formatScalar(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map(formatScalar).filter(Boolean).join(', ')
  if (isRecord(value)) {
    return Object.entries(value)
      .filter(([, v]) => v != null && v !== '')
      .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${formatScalar(v)}`)
      .join(' · ')
  }
  return String(value)
}

function formatBulletLines(items: unknown[], indent = '  • '): string {
  return items
    .map((item) => {
      const line = formatScalar(item)
      return line ? `${indent}${line}` : ''
    })
    .filter(Boolean)
    .join('\n')
}

const CARDIO_MOVEMENT =
  /\b(walk|walking|jog|jogging|run|running|bike|bicycle|cycling|cycle|row|rowing|elliptical|stair|cardio|liss|hiit|incline)\b/i

function isCardioExerciseName(name: string): boolean {
  return CARDIO_MOVEMENT.test(name)
}

function formatExerciseLine(item: unknown): string {
  if (typeof item === 'string') return item.trim()
  if (!isRecord(item)) return formatScalar(item)

  const name =
    (typeof item.name === 'string' && item.name.trim()) ||
    (typeof item.exercise === 'string' && item.exercise.trim()) ||
    (typeof item.movement === 'string' && item.movement.trim()) ||
    ''

  const sets = item.sets ?? item.target_sets ?? item.targetSets
  const reps = item.reps ?? item.target_reps ?? item.targetReps
  const duration = item.duration ?? item.hold ?? item.time

  if (name && sets != null && reps != null) {
    return `${name}: ${sets} sets x ${formatScalar(reps)} reps`
  }
  if (name && duration != null && (sets == null || isCardioExerciseName(name))) {
    return `${name}: ${formatScalar(duration)}`
  }
  if (name && sets != null && duration != null) {
    return `${name}: ${sets} sets x ${formatScalar(duration)}`
  }
  if (name && sets != null) {
    return `${name}: ${sets} sets`
  }
  if (name) return name

  return formatScalar(item)
}

function formatWorkoutDays(days: unknown[]): string {
  if (days.length === 0) return ''

  return days
    .map((day) => {
      if (!isRecord(day)) return formatScalar(day)

      const heading = [day.day, day.name, day.focus, day.title]
        .map((v) => (typeof v === 'string' ? v.trim() : ''))
        .filter(Boolean)
        .join(' — ')

      const exercises = day.exercises ?? day.movements ?? day.lifts
      const exerciseLines = Array.isArray(exercises)
        ? exercises.map((ex) => `  • ${formatExerciseLine(ex)}`).filter(Boolean)
        : []
      // Always label main lifts so the tracker does not keep them under Warm-up.
      const exerciseBlock =
        exerciseLines.length > 0 ? ['Main Workout:', ...exerciseLines].join('\n') : ''

      const warmup = day.warmup ?? day.warm_up
      const warmupBlock = Array.isArray(warmup)
        ? ['Warm-up:', ...warmup.map((ex) => `  • ${formatExerciseLine(ex)}`)].join('\n')
        : typeof warmup === 'string' && warmup.trim()
          ? `Warm-up:\n${warmup.trim()}`
          : ''

      const cooldown = day.cooldown ?? day.post_workout ?? day.postWorkout
      const cooldownBlock = Array.isArray(cooldown)
        ? ['Post-Workout:', ...cooldown.map((ex) => `  • ${formatExerciseLine(ex)}`)].join('\n')
        : typeof cooldown === 'string' && cooldown.trim()
          ? `Post-Workout:\n${cooldown.trim()}`
          : ''

      const notes = typeof day.notes === 'string' ? day.notes.trim() : ''
      const extra = notes ? `  Note: ${notes}` : ''

      return [heading, warmupBlock, exerciseBlock, cooldownBlock, extra].filter(Boolean).join('\n')
    })
    .filter(Boolean)
    .join('\n\n')
}

function formatMeals(meals: unknown[]): string {
  if (meals.length === 0) return ''

  return meals
    .map((meal) => {
      if (!isRecord(meal)) return formatScalar(meal)

      const labelKeys = ['meal_name', 'meal', 'time', 'name', 'title', 'label', 'type'] as const
      let name = 'Meal'
      let detail: unknown =
        meal.example ??
        meal.description ??
        meal.foods ??
        meal.items ??
        meal.options ??
        meal.content

      for (const key of labelKeys) {
        const value = meal[key]
        if (typeof value !== 'string' || !value.trim()) continue
        if (value.length <= 40 && !value.includes(',')) {
          name = value.trim()
        } else if (!detail) {
          detail = value
        }
      }

      if (typeof detail === 'string' && detail.trim()) {
        return `${name}: ${detail.trim()}`
      }
      if (Array.isArray(detail)) {
        const text = detail.map(formatScalar).filter(Boolean).join(', ')
        return text ? `${name}: ${text}` : name
      }
      if (isRecord(detail)) {
        const text = formatScalar(detail)
        return text ? `${name}: ${text}` : name
      }

      const macros = [meal.calories, meal.protein, meal.carbs, meal.fat]
        .map((v) => (typeof v === 'number' ? v : null))
        .filter((v) => v != null)
      if (macros.length > 0) {
        return `${name} (${macros.join(' / ')})`
      }

      const fallback = Object.entries(meal)
        .filter(([k]) => !['meal', 'name', 'title'].includes(k))
        .map(([, v]) => formatScalar(v))
        .filter(Boolean)
        .join(' · ')

      return fallback ? `${name}: ${fallback}` : name
    })
    .filter(Boolean)
    .join('\n')
}

function formatCardioSessions(sessions: unknown[], fallbackText?: string | null): string {
  return normalizeCardioPlanToSteps(sessions, null, fallbackText)
}

function formatSupplementItems(items: unknown[]): string {
  if (items.length === 0) return ''

  return items
    .map((item) => {
      if (!isRecord(item)) return formatScalar(item)

      const name =
        (typeof item.name === 'string' && item.name) ||
        (typeof item.supplement === 'string' && item.supplement) ||
        'Supplement'

      const dose =
        (typeof item.dose === 'string' && item.dose) ||
        (typeof item.dosage === 'string' && item.dosage) ||
        (typeof item.amount === 'string' && item.amount) ||
        ''

      const notes = typeof item.notes === 'string' ? item.notes.trim() : ''

      const parts = [dose, notes].filter(Boolean)
      return parts.length > 0 ? `${name} — ${parts.join(' · ')}` : name
    })
    .filter(Boolean)
    .join('\n')
}

/** Map validated AI JSON into plan editor / DB text fields. */
export function generatedPlanToFormData(
  generated: GeneratedPlan,
  clientId: string,
  options?: { title?: string; phase?: string; fallbackCardio?: string | null }
): PlanFormData {
  const overview = generated.workout_plan.overview
  const overviewAlreadyHasDays = /(?:day\s*\d+\s*\(|\bmain workout\s*:)/i.test(overview)
  const workoutDays = overviewAlreadyHasDays ? '' : formatWorkoutDays(generated.workout_plan.days)
  const workoutText = [overview, workoutDays ? `\n${workoutDays}` : ''].join('').trim()

  const mealsText = formatMeals(generated.nutrition_plan.meals)
  const nutritionText = normalizeAiPlanProse(
    syncStoredDietText(
      [
        `Calories: ${generated.nutrition_plan.calories}`,
        `Protein: ${generated.nutrition_plan.protein}g`,
        `Carbs: ${generated.nutrition_plan.carbs}g`,
        `Fat: ${generated.nutrition_plan.fat}g`,
        mealsText ? '' : null,
        mealsText || null,
      ]
        .filter((line) => line !== null)
        .join('\n')
    )
  )

  return applyParsedSectionsToFormData({
    client_id: clientId,
    title: options?.title ?? 'AI Coaching Plan (Draft)',
    phase: options?.phase ?? 'Phase 1',
    workout_plan: normalizeAiPlanProse(workoutText),
    nutrition_plan: nutritionText,
    cardio_plan: normalizeAiPlanProse(
      formatCardioSessions(generated.cardio_plan.sessions, options?.fallbackCardio)
    ),
    supplement_plan: normalizeAiPlanProse(formatSupplementItems(generated.supplement_plan.items)),
    coach_notes: normalizeAiPlanProse(generated.coach_notes),
  })
}

export function generatedDietFormData(generated: GeneratedPlan, clientId: string): PlanFormData {
  const full = generatedPlanToFormData(generated, clientId, { title: 'Diet Plan (Draft)' })
  return {
    ...full,
    workout_plan: '',
    cardio_plan: '',
    supplement_plan: '',
  }
}

export function generatedWorkoutFormData(generated: GeneratedPlan, clientId: string): PlanFormData {
  const full = generatedPlanToFormData(generated, clientId, { title: 'Workout Plan (Draft)' })
  return {
    ...full,
    nutrition_plan: '',
    cardio_plan: '',
    supplement_plan: '',
  }
}

export function generatedCardioFormData(
  generated: GeneratedPlan,
  clientId: string,
  fallbackCardio?: string | null,
  tierSource?: CardioTierSource
): PlanFormData {
  const full = generatedPlanToFormData(generated, clientId, {
    title: 'Cardio Plan (Draft)',
    fallbackCardio,
  })
  return {
    ...full,
    cardio_plan: applyCardioTierToText(tierSource, full.cardio_plan),
    workout_plan: '',
    nutrition_plan: '',
    supplement_plan: '',
  }
}

export function generatedSupplementFormData(
  generated: GeneratedPlan,
  clientId: string,
  profile?: Pick<OnboardingProfile, 'onboarding_data'> | null
): PlanFormData {
  const full = generatedPlanToFormData(generated, clientId, { title: 'Supplement Plan (Draft)' })
  return {
    ...full,
    workout_plan: '',
    nutrition_plan: '',
    cardio_plan: '',
    supplement_plan: normalizeSupplementPlanForProfile(full.supplement_plan, profile),
  }
}

export const PLAN_DRAFT_STORAGE_PREFIX = 'coach-plan-draft-'
export const AI_REASONING_STORAGE_PREFIX = 'coach-ai-reasoning-'
export const WORKOUT_RETRY_ERROR_PREFIX = 'coach-workout-retry-error-'

export function saveAiReasoningToSession(clientId: string, reasoning: unknown): void {
  if (typeof window === 'undefined') return
  sessionStorage.setItem(`${AI_REASONING_STORAGE_PREFIX}${clientId}`, JSON.stringify(reasoning))
}

export function loadAiReasoningFromSession<T>(clientId: string): T | null {
  if (typeof window === 'undefined') return null
  const raw = sessionStorage.getItem(`${AI_REASONING_STORAGE_PREFIX}${clientId}`)
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export function saveWorkoutRetryError(clientId: string, message: string): void {
  if (typeof window === 'undefined') return
  sessionStorage.setItem(`${WORKOUT_RETRY_ERROR_PREFIX}${clientId}`, message)
}

export function loadWorkoutRetryError(clientId: string): string | null {
  if (typeof window === 'undefined') return null
  return sessionStorage.getItem(`${WORKOUT_RETRY_ERROR_PREFIX}${clientId}`)
}

export function clearWorkoutRetryError(clientId: string): void {
  if (typeof window === 'undefined') return
  sessionStorage.removeItem(`${WORKOUT_RETRY_ERROR_PREFIX}${clientId}`)
}

export function savePlanDraftToSession(clientId: string, form: PlanFormData): void {
  if (typeof window === 'undefined') return
  sessionStorage.setItem(`${PLAN_DRAFT_STORAGE_PREFIX}${clientId}`, JSON.stringify(form))
}

export function loadPlanDraftFromSession(clientId: string): PlanFormData | null {
  if (typeof window === 'undefined') return null
  const raw = sessionStorage.getItem(`${PLAN_DRAFT_STORAGE_PREFIX}${clientId}`)
  if (!raw) return null
  try {
    return JSON.parse(raw) as PlanFormData
  } catch {
    return null
  }
}

export function clearPlanDraftFromSession(clientId: string): void {
  if (typeof window === 'undefined') return
  sessionStorage.removeItem(`${PLAN_DRAFT_STORAGE_PREFIX}${clientId}`)
}
