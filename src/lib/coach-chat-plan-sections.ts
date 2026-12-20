/**
 * Which plan sections a coach-chat edit may rewrite. Pure, so it can be tested without the DB or the model.
 */
import {
  classifyPlanText,
  nutritionRevisionRejectReason,
  workoutRevisionRejectReason,
} from '@/lib/plan-body-kind'

export const WORKOUT_REQUEST_TERMS =
  /\b(workout|training|exercises?|sets?|reps?|lifts?|squats?|deadlifts?|press(?:es)?|rows?|sessions?|gym|split|day \d)\b/i
export const DIET_REQUEST_TERMS =
  /\b(diet|meals?|food|foods|calories?|protein|carbs?|fats?|breakfast|lunch|dinner|snacks?|eggs?|chicken|paneer|roti|rice|dal|oats|milk)\b/i

/**
 * Model flags win. When the model omits a flag, fall back to keywords in the instruction.
 * A section is only rewritten when it is asked for.
 */
export function sectionsToEdit(
  flags: { touchesNutrition: boolean | null; touchesWorkout: boolean | null },
  instruction: string
): { nutrition: boolean; workout: boolean } {
  return {
    nutrition: flags.touchesNutrition ?? DIET_REQUEST_TERMS.test(instruction),
    workout: flags.touchesWorkout ?? WORKOUT_REQUEST_TERMS.test(instruction),
  }
}

/** Returns an error message when an edited section is unpublishable. */
export function editedSectionMismatch(input: {
  nutritionText: string | null
  workoutText: string | null
  editedNutrition: boolean
  editedWorkout: boolean
}): string | null {
  if (input.workoutText != null) {
    const badWorkout = workoutRevisionRejectReason(input.workoutText)
    if (badWorkout) {
      return 'The workout has no training sessions, so nothing was published. Restore a real training week before delivering.'
    }
  }
  if (input.editedWorkout && input.workoutText != null && ['diet', 'mixed'].includes(classifyPlanText(input.workoutText))) {
    return 'The workout edit came back as meal text, so nothing was published. Try again or edit the workout by hand.'
  }
  if (input.editedNutrition && input.nutritionText != null) {
    if (classifyPlanText(input.nutritionText) === 'workout') {
      return 'The diet edit came back as workout text, so nothing was published. Try again or edit the diet by hand.'
    }
    const reject = nutritionRevisionRejectReason(input.nutritionText)
    if (reject) {
      return 'The diet edit came back as a question or incomplete chart, so nothing was published. Try again or edit the diet by hand.'
    }
  }
  return null
}
