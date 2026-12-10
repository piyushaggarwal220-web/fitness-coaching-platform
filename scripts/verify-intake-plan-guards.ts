/**
 * Guards: questionnaire training days + no invented supplements.
 * Run: npx tsx scripts/verify-intake-plan-guards.ts
 */
import assert from 'node:assert/strict'
import {
  assessPlanCompleteness,
  resolveExpectedTrainingDays,
  resolveExpectedTrainingSessionCount,
} from '../src/lib/ai/plan-completeness'
import {
  workoutViolatesAvailableDays,
  workoutWithholdsTraining,
} from '../src/lib/ai/medical-plan-constraints'
import {
  clientTakesNoSupplements,
  normalizeSupplementPlanForProfile,
} from '../src/lib/ai/supplement-intake'

assert.equal(resolveExpectedTrainingSessionCount('4', ['tuesday', 'thursday', 'saturday', 'sunday']), 4)
assert.equal(resolveExpectedTrainingDays('4', 'home', ['tuesday', 'thursday', 'saturday', 'sunday']), 4)
assert.equal(resolveExpectedTrainingDays('4', 'home'), 4)
assert.notEqual(resolveExpectedTrainingDays('4', 'home'), 7)

const homeWeek = `Day 1 (Monday): Rest
Day 2 (Tuesday): Upper
Warm-up:
A: 1 sets x 10 reps
Main Workout:
B: 3 sets x 10 reps
Post-Workout:
C: 1 sets x 20 sec
Day 3 (Wednesday): Rest
Day 4 (Thursday): Lower
Warm-up:
A: 1 sets x 10 reps
Main Workout:
B: 3 sets x 10 reps
Post-Workout:
C: 1 sets x 20 sec
Day 5 (Friday): Rest
Day 6 (Saturday): Upper
Warm-up:
A: 1 sets x 10 reps
Main Workout:
B: 3 sets x 10 reps
Post-Workout:
C: 1 sets x 20 sec
Day 7 (Sunday): Lower
Warm-up:
A: 1 sets x 10 reps
Main Workout:
B: 3 sets x 10 reps
Post-Workout:
C: 1 sets x 20 sec`

assert.equal(workoutWithholdsTraining(homeWeek), false)
assert.equal(
  workoutViolatesAvailableDays(homeWeek, ['tuesday', 'thursday', 'saturday', 'sunday']),
  null
)

const completeness = assessPlanCompleteness(
  {
    nutrition_plan: {
      meals: [
        {
          example: `Day 1 (Monday)
Day 2 (Tuesday)
Day 3 (Wednesday)
Day 4 (Thursday)
Day 5 (Friday)
Day 6 (Saturday)
Day 7 (Sunday)`,
        },
      ],
    },
    workout_plan: { overview: homeWeek, days: [] },
  },
  { mode: 'full', workoutEnvironment: 'home', expectedTrainingDays: 4 }
)
assert.equal(completeness.ok, true)

const shortWorkout = assessPlanCompleteness(
  {
    nutrition_plan: { meals: [{ example: 'Day 1 (Monday)\nDay 2 (Tuesday)\nDay 3 (Wednesday)\nDay 4 (Thursday)\nDay 5 (Friday)\nDay 6 (Saturday)\nDay 7 (Sunday)' }] },
    workout_plan: {
      overview: 'Day 2 (Tuesday): Upper\nMain Workout:\nB: 3 sets x 10 reps',
      days: [],
    },
  },
  { mode: 'workout_focus', workoutEnvironment: 'home' }
)
assert.equal(shortWorkout.ok, false)
assert.match(shortWorkout.error ?? '', /Rest on days the client does not train/i)

const noSuppProfile = {
  onboarding_data: { supplements: { takesSupplements: 'no', current: 'None' } },
}
assert.equal(clientTakesNoSupplements(noSuppProfile), true)
assert.match(normalizeSupplementPlanForProfile('Creatine monohydrate 3 g daily', noSuppProfile), /None/i)

console.log('verify-intake-plan-guards: ok')
