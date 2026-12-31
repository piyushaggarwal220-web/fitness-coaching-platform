/**
 * Which plan sections a coach-chat edit may rewrite. Pure, so it can be tested without the DB or the model.
 */
import {
  classifyPlanText,
  nutritionRevisionRejectReason,
  workoutRevisionRejectReason,
} from '@/lib/plan-body-kind'
import {
  readWorkoutPauseRequest,
  workoutPauseEndFrom,
  type WorkoutPause,
  type WorkoutPauseRequest,
} from '@/lib/workout-pause'

const KEEP_DIET =
  /\b(?:(?:leave|keep|preserve)\s+(?:the\s+|his\s+|her\s+|their\s+)?(?:current\s+|existing\s+|entire\s+|whole\s+)?(?:diet|nutrition|meals?)(?:\s+(?:plan|chart|section))?(?:,?[^.;]{0,40}?)?\s+(?:unchanged|the same|same|as is|as it is|alone|untouched|running)|(?:do not|don't|dont)\s+(?:change|touch|alter|modify|edit)\s+(?:the\s+|his\s+|her\s+)?(?:current\s+|existing\s+)?(?:diet|nutrition)|(?:diet|nutrition)(?:\s+plan)?\s+(?:stays?|remains?|should (?:stay|remain))\s+(?:the\s+)?(?:same|unchanged))/i

/**
 * Pause or resume for a coach-chat edit.
 * A pause may come from messages the coach picked. Only the coach's own comment can resume.
 */
export function chatWorkoutPauseRequest(input: {
  coachComment: string
  instruction: string
  /** Model answer: how long to pause all training, or '' for no pause. */
  modelPause: string
  current: WorkoutPause | null
  now?: Date
}): WorkoutPauseRequest | null {
  const options = { current: input.current, now: input.now }
  const fromCoach = readWorkoutPauseRequest(input.coachComment, options)
  if (fromCoach && fromCoach.kind !== 'invalid') return fromCoach
  // The coach asked for some training, so the model's reading cannot stop all of it.
  if (
    !fromCoach &&
    /\b(?:(?:home|light|upper|seated|easy|gentle|bed)[- ]?(?:body )?(?:workouts?|exercises?|training)|(?:don'?t|do not|no need to)\s+(?:pause|stop)|keep\b[^.;]{0,20}\b(?:workouts?|training))\b/i.test(
      input.coachComment
    )
  ) {
    return null
  }

  const fromModel = readWorkoutPauseRequest(input.instruction, options)
  const length = workoutPauseEndFrom(input.modelPause, input.now)
  const inferred = fromModel?.kind === 'pause' ? fromModel : length?.kind === 'pause' ? length : null
  if (inferred?.kind === 'pause') {
    // Repeating the current end date changes nothing.
    return inferred.until === input.current?.until ? null : inferred
  }
  if (fromCoach) return fromCoach
  if (fromModel?.kind === 'invalid') return fromModel
  return null
}

/** Whether a pause or resume edit should also rewrite the diet. */
export function chatPauseAlsoEditsDiet(touchesNutrition: boolean | null, instruction: string): boolean {
  return touchesNutrition === true && !KEEP_DIET.test(instruction)
}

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
