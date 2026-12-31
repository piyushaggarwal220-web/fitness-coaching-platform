import { editPlanSection } from '@/lib/ai/edit-plan-section'
import { autoDietCoachInstruction } from '@/lib/ai/calorie-targets'
import { isWorkoutPaused, readWorkoutPauseRequest } from '@/lib/workout-pause'
import type { OnboardingProfile, PlanFormData } from '@/types/database'

/** Rewrite diet + workout using profile-computed calorie targets (coach notes optional). */
export async function regeneratePlanWithCoachInstruction(input: {
  profile: OnboardingProfile
  draft: Pick<PlanFormData, 'nutrition_plan' | 'workout_plan'>
  coachInstruction?: string | null
}): Promise<Pick<PlanFormData, 'nutrition_plan' | 'workout_plan'>> {
  const instruction = input.coachInstruction?.trim() || autoDietCoachInstruction(input.profile)

  const shared = {
    coachInstruction: instruction,
    editSource: 'coach' as const,
    remakeFromScratch: false,
    clientId: input.profile.id,
    clientName: input.profile.name,
    profile: input.profile,
  }

  const currentWorkout = input.draft.workout_plan ?? ''
  const pauseRequest = readWorkoutPauseRequest(input.coachInstruction)
  if (pauseRequest?.kind === 'invalid') throw new Error(pauseRequest.error)
  if (pauseRequest?.kind === 'pause') {
    const paused = await editPlanSection({
      section: 'workout',
      currentText: currentWorkout,
      ...shared,
      workoutPause: { request: pauseRequest },
    })
    return { nutrition_plan: input.draft.nutrition_plan ?? '', workout_plan: paused.revisedText }
  }

  const nutrition = await editPlanSection({
    section: 'nutrition',
    currentText: input.draft.nutrition_plan ?? '',
    ...shared,
  })

  if (isWorkoutPaused(currentWorkout)) {
    return { nutrition_plan: nutrition.revisedText, workout_plan: currentWorkout }
  }

  const workout = await editPlanSection({
    section: 'workout',
    currentText: currentWorkout,
    ...shared,
  })

  return {
    nutrition_plan: nutrition.revisedText,
    workout_plan: workout.revisedText,
  }
}
