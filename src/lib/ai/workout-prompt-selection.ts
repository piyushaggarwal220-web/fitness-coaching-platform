import type { CoachAiActionId } from '@/lib/coach/ai-actions'
import type { OnboardingProfile, PromptLibraryCategory } from '@/types/database'

/** Workout programming environment derived from client onboarding. */
export type WorkoutEnvironment = 'gym' | 'home' | 'both'

export const GYM_WORKOUT_PROMPT_CATEGORIES = {
  initial: 'initial_workout',
  weekly: 'weekly_workout_update',
} as const satisfies Record<'initial' | 'weekly', PromptLibraryCategory>

export const HOME_WORKOUT_PROMPT_CATEGORIES = {
  initial: 'initial_workout_home',
  weekly: 'weekly_workout_update_home',
} as const satisfies Record<'initial' | 'weekly', PromptLibraryCategory>

export function isWorkoutCoachAction(actionId: CoachAiActionId): boolean {
  return actionId === 'initial_workout' || actionId === 'review_update_workout'
}

export function isCardioCoachAction(actionId: CoachAiActionId): boolean {
  return actionId === 'initial_cardio' || actionId === 'review_update_cardio'
}

/**
 * Resolve where this client trains.
 * Home stays home. "Both" stays mixed. Only a gym answer, or a missing answer, becomes gym.
 */
export function resolveWorkoutEnvironment(
  profile: Pick<OnboardingProfile, 'onboarding_data'>
): WorkoutEnvironment {
  const location = profile.onboarding_data?.training?.location?.trim().toLowerCase()

  if (location === 'home') return 'home'
  if (location === 'both') return 'both'
  return 'gym'
}

/** Home sessions inside a week that also uses the gym. */
export function mixedGymHomeConstraintLines(homeEquipment: string[]): string[] {
  const kit = homeEquipment.filter(Boolean).join(', ') || 'bodyweight only'
  return [
    '- GYM AND HOME (HARD): this client trains in both places. Do not write a gym-only week.',
    `- At least one training day must be a home session. When they train 4 or more days, about half the training days are home sessions. Home equipment only: ${kit}.`,
    '- Put the word Home in that day title, for example "Day 3 (Wednesday): Home Lower".',
    '- A home session must not use a barbell, Smith machine, leg press, hack squat, cable station, or lat pulldown unless that exact item is in the home equipment list.',
    '- The other training days are gym days and follow the gym station list.',
  ]
}

export function resolveWorkoutPromptCategory(
  actionId: 'initial_workout' | 'review_update_workout' | 'initial_cardio' | 'review_update_cardio',
  environment: WorkoutEnvironment
): PromptLibraryCategory {
  const initial =
    actionId === 'initial_workout' || actionId === 'initial_cardio'
  // Mixed weeks use the gym library prompt. Hard constraints add the home days.
  const home = environment === 'home'
  if (initial) {
    return home ? HOME_WORKOUT_PROMPT_CATEGORIES.initial : GYM_WORKOUT_PROMPT_CATEGORIES.initial
  }

  return home ? HOME_WORKOUT_PROMPT_CATEGORIES.weekly : GYM_WORKOUT_PROMPT_CATEGORIES.weekly
}

export function isHomeWorkoutPromptCategory(category: PromptLibraryCategory): boolean {
  return (
    category === HOME_WORKOUT_PROMPT_CATEGORIES.initial ||
    category === HOME_WORKOUT_PROMPT_CATEGORIES.weekly
  )
}

/** Prompt Library category for a coach action, accounting for workout environment. */
export function getPromptCategoryForAction(
  actionId: CoachAiActionId,
  profile?: OnboardingProfile | null
): PromptLibraryCategory {
  if (
    actionId === 'initial_workout' ||
    actionId === 'review_update_workout' ||
    actionId === 'initial_cardio' ||
    actionId === 'review_update_cardio'
  ) {
    const environment = resolveWorkoutEnvironment(profile ?? {})
    return resolveWorkoutPromptCategory(actionId, environment)
  }

  const staticMap: Record<
    Exclude<
      CoachAiActionId,
      'initial_workout' | 'review_update_workout' | 'initial_cardio' | 'review_update_cardio'
    >,
    PromptLibraryCategory
  > = {
    initial_diet: 'initial_diet',
    review_update_diet: 'weekly_diet_update',
    // Reuse diet library context; output format forces supplement-only JSON.
    initial_supplements: 'initial_diet',
    review_update_supplements: 'weekly_diet_update',
  }

  return staticMap[actionId]
}
