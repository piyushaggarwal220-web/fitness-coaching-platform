/**
 * Initial workout recovery must accept ordinary names and keep a usable week
 * when the model omits days or generation fails.
 * Run: npx tsx scripts/verify-initial-workout-recovery.ts
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildFallbackInitialWorkout, fallbackTrainingDays } from '../src/lib/ai/fallback-initial-workout'
import { validateGeneratedPlan } from '../src/lib/ai/generate-plan'
import { assessWorkoutStructure, isCommonYouTubeExercise } from '../src/lib/ai/workout-structure'
import { collapseDuplicateWorkoutWeekdays, workoutViolatesAvailableDays } from '../src/lib/ai/medical-plan-constraints'
import { canRecoverInitialGenerationJob, MAX_AUTO_INITIAL_GENERATION_ATTEMPTS } from '../src/lib/initial-plan-generation-policy'
import type { OnboardingProfile } from '../src/types/database'

assert.equal(isCommonYouTubeExercise('Low to High Cable Fly'), true)
assert.equal(isCommonYouTubeExercise('High to Low Cable Fly'), true)
assert.equal(isCommonYouTubeExercise('Shoulder Tap'), true)
assert.equal(isCommonYouTubeExercise('deficit push up'), false)
assert.equal(isCommonYouTubeExercise('bench press to failure'), false)

const variants = `
Day 2 (Tuesday): Pull
Main Workout:
Lat Pulldown: 4 sets x 8 reps
Seated Cable Row: 3 sets x 10 reps
Dumbbell Biceps Curl: 3 sets x 10 reps
Barbell Biceps Curl: 3 sets x 10 reps
`
assert.equal(assessWorkoutStructure(variants).some((line) => /twice/i.test(line)), false)

const missingDays = validateGeneratedPlan(
  {
    workout_plan: {
      overview: 'Day 1 (Monday): Upper\nMain Workout:\nPush Up: 3 sets x 8 reps',
    },
    nutrition_plan: { calories: 1800, protein: 120, carbs: 180, fat: 50, meals: [] },
    cardio_plan: { sessions: [] },
    supplement_plan: { items: [] },
    coach_notes: '',
  },
  { mode: 'workout_focus' }
)
assert.equal(missingDays.error, null)
assert.deepEqual(missingDays.plan?.workout_plan.days, [])

const badDays = validateGeneratedPlan(
  {
    workout_plan: { overview: 'Day 1 (Monday)', days: 'Monday' },
    nutrition_plan: { calories: 1800, protein: 120, carbs: 180, fat: 50, meals: [] },
    cardio_plan: { sessions: [] },
    supplement_plan: { items: [] },
    coach_notes: '',
  },
  { mode: 'workout_focus' }
)
assert.equal(badDays.error, 'workout_plan.days must be an array.')

const homeProfile = {
  injuries: '',
  medical_notes: '',
  onboarding_data: {
    training: {
      location: 'home',
      availableDays: ['monday', 'tuesday', 'wednesday', 'saturday', 'sunday'],
      canPushup: 'no',
      canSquat: 'yes',
      canPullup: 'no',
    },
  },
} as OnboardingProfile

const homeWorkout = buildFallbackInitialWorkout(homeProfile)
assert.deepEqual(fallbackTrainingDays(homeProfile), ['monday', 'tuesday', 'wednesday', 'saturday', 'sunday'])
assert.match(homeWorkout, /Knee Push Up/)
assert.doesNotMatch(homeWorkout, /barbell|cable|leg press|lat pulldown/i)
assert.equal(
  workoutViolatesAvailableDays(homeWorkout, ['monday', 'tuesday', 'wednesday', 'saturday', 'sunday']),
  null
)
assert.equal(assessWorkoutStructure(homeWorkout, '', null, 'home').length, 0, assessWorkoutStructure(homeWorkout, '', null, 'home').join(' | '))
assert.match(homeWorkout, /Day 4 \(Thursday\): Rest/)

const gymProfile = {
  injuries: 'knee pain',
  medical_notes: '',
  onboarding_data: {
    training: {
      location: 'gym',
      availableDays: ['monday', 'wednesday', 'friday'],
      canPushup: 'yes',
      canSquat: 'no',
      canPullup: 'yes',
    },
  },
} as OnboardingProfile
const gymWorkout = buildFallbackInitialWorkout(gymProfile)
assert.doesNotMatch(gymWorkout, /Goblet Squat|Split Squat|Lunge/)
assert.equal(workoutViolatesAvailableDays(gymWorkout, ['monday', 'wednesday', 'friday']), null)
assert.match(gymWorkout, /Hip Thrust/)

const doubledWeek = `
Day 1 (Monday): Rest
Rest day.
Day 2 (Tuesday): Upper
Main Workout:
Push Up: 3 sets x 8 reps
Day 3 (Wednesday): Lower
Main Workout:
Squat: 3 sets x 8 reps
Day 4 (Thursday): Upper
Main Workout:
Row: 3 sets x 8 reps
Day 5 (Friday): Lower
Main Workout:
Lunge: 3 sets x 8 reps
Day 6 (Saturday): Upper
Main Workout:
Press: 3 sets x 8 reps
Day 7 (Sunday): Rest
Rest day.
Day 1 (Monday): Rest
Day 2 (Tuesday): Upper
Main Workout:
Push Up: 3 sets x 8 reps
Day 3 (Wednesday): Lower
Main Workout:
Squat: 3 sets x 8 reps
Day 4 (Thursday): Upper
Main Workout:
Row: 3 sets x 8 reps
Day 5 (Friday): Lower
Main Workout:
Lunge: 3 sets x 8 reps
Day 6 (Saturday): Upper
Main Workout:
Press: 3 sets x 8 reps
Day 7 (Sunday): Rest
`
const collapsed = collapseDuplicateWorkoutWeekdays(doubledWeek)
assert.equal(
  workoutViolatesAvailableDays(doubledWeek, ['tuesday', 'wednesday', 'thursday', 'friday', 'saturday']),
  'Expected 5 training days (tuesday, wednesday, thursday, friday, saturday), found 10.'
)
assert.equal(
  workoutViolatesAvailableDays(collapsed, ['tuesday', 'wednesday', 'thursday', 'friday', 'saturday']),
  null
)
assert.equal((collapsed.match(/^Day\s+\d+/gim) ?? []).length, 7)

const workoutPrompt = readFileSync(join(process.cwd(), 'src/lib/ai/generate-plan.ts'), 'utf8')
assert.doesNotMatch(workoutPrompt, /Prefer also filling workout_plan\.days/)
assert.match(workoutPrompt, /Set workout_plan\.days to \[\]\. The client-facing week lives only in workout_plan\.overview/)
assert.match(workoutPrompt, /Write each weekday once/)

assert.equal(MAX_AUTO_INITIAL_GENERATION_ATTEMPTS, 5)
assert.equal(
  canRecoverInitialGenerationJob({ status: 'failed', attempt_count: 5, started_at: null }),
  false
)
assert.equal(
  canRecoverInitialGenerationJob({ status: 'failed', attempt_count: 4, started_at: null }),
  true
)

console.log('verify-initial-workout-recovery: ok')
