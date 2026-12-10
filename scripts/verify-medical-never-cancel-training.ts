/**
 * Guards: medical conditions must never zero workouts.
 * Run: npx tsx scripts/verify-medical-never-cancel-training.ts
 */
import assert from 'node:assert/strict'
import {
  buildMedicalPlanConstraintLines,
  workoutViolatesAvailableDays,
  workoutWithholdsTraining,
} from '../src/lib/ai/medical-plan-constraints'

const holdText = `Day 1 (Monday): Rest
Because you reported high blood pressure, planned training frequency is temporarily revised to 0 sessions until you receive medical clearance.
Day 2 (Tuesday): Rest
Day 3 (Wednesday): Rest
Day 4 (Thursday): Rest
Day 5 (Friday): Rest
Day 6 (Saturday): Rest
Day 7 (Sunday): Rest`

assert.equal(workoutWithholdsTraining(holdText), true)

const goodText = `Day 1 (Monday): Rest
Day 2 (Tuesday): Upper
Warm-up:
Arm Circles: 1 sets x 20 reps
Main Workout:
Dumbbell Bench Press: 3 sets x 10 reps
Post-Workout:
Chest Stretch: 1 sets x 30 sec
Day 3 (Wednesday): Rest`

assert.equal(workoutWithholdsTraining(goodText), false)

const bpProfile = {
  medical_notes: null,
  onboarding_data: {
    medical: {
      conditions: 'high_bp; arthritis',
      painDuringExercise: 'yes knees',
    },
  },
}

const lines = buildMedicalPlanConstraintLines(bpProfile).join('\n')
assert.match(lines, /NEVER cancel training/i)
assert.match(lines, /High BP: STILL prescribe/i)
assert.match(lines, /Arthritis \/ joint pain: STILL prescribe/i)
assert.doesNotMatch(lines, /recommend medical clearance/i)
assert.doesNotMatch(lines, /Flag when professional medical clearance/i)

assert.equal(workoutViolatesAvailableDays(goodText, ['tuesday']), null)
assert.match(
  workoutViolatesAvailableDays(goodText, ['wednesday']) ?? '',
  /Trained on tuesday|Train only on: wednesday/i
)
assert.match(
  workoutViolatesAvailableDays(
    `Day 1 (Monday): Rest\nDay 2 (Tuesday): Upper\nWarm-up:\nA: 1 sets x 10 reps\nMain Workout:\nB: 3 sets x 10 reps\nPost-Workout:\nC: 1 sets x 20 sec`,
    ['tuesday', 'thursday']
  ) ?? '',
  /Missing training day thursday/i
)

console.log('verify-medical-never-cancel-training: ok')
