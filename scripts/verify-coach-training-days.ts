/**
 * The coach's instruction beats the training days on the client's form, and nothing else does.
 * Run: npx tsx scripts/verify-coach-training-days.ts
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  coachTrainingDayError,
  coachTrainingDaysProfilePatch,
  parseCoachTrainingDayAsk,
} from '../src/lib/ai/coach-training-days'
import { workoutViolatesAvailableDays } from '../src/lib/ai/medical-plan-constraints'

const WEEK = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const week = (...training: string[]) =>
  WEEK.map((day, i) =>
    training.includes(day.slice(0, 3))
      ? `Day ${i + 1} (${day}): Full Body\nMain Workout:\nGoblet Squat: 3 sets x 10 reps`
      : `Day ${i + 1} (${day}): Rest`
  ).join('\n')

const check = (instruction: string, form: string[], current: string, revised: string) =>
  coachTrainingDayError({
    formError: workoutViolatesAvailableDays(revised, form),
    instruction,
    currentWorkout: current,
    revisedWorkout: revised,
    availableDays: form,
  })

const twoDays = ['monday', 'tuesday']
const fiveDays = week('Mon', 'Tue', 'Wed', 'Thu', 'Fri')

// Aditi Kamble: 5 day split asked, form says Monday and Tuesday.
const aditi =
  'Apply the coach comment: change the training plan to a 5-day home workout split. Structure workouts across five training days using home-appropriate exercises, with rest or recovery on the remaining days. Leave nutrition, steps, running, and all other plan elements unchanged. Coach comment: give 5 days workout split for home workout'
assert.equal(parseCoachTrainingDayAsk(aditi)?.count, 5)
assert.equal(check(aditi, twoDays, week('Mon', 'Tue'), fiveDays), null)
assert.match(check(aditi, twoDays, week('Mon', 'Tue'), week('Mon', 'Tue', 'Wed')) ?? '', /asked for 5 training days/)

// The next small edit keeps the schedule the coach already set.
assert.equal(check('Replace pushups with dumbbell press', twoDays, fiveDays, fiveDays), null)
// Without an ask, the model may not invent days or drop them.
assert.match(check('Replace pushups with dumbbell press', twoDays, week('Mon', 'Tue'), fiveDays) ?? '', /not allowed/)
assert.match(check('Add more abs', twoDays, week('Mon', 'Tue'), week('Mon')) ?? '', /Missing training day tuesday/)

// Named weekdays.
const named =
  'New training days are Monday, Tuesday, Wednesday, Friday and Saturday. Thursday and Sunday are Rest. Write all 7 days in full with Warm up, Main Workout and Post Workout.'
const namedAsk = parseCoachTrainingDayAsk(named)
assert.deepEqual(namedAsk?.train.sort(), ['friday', 'monday', 'saturday', 'tuesday', 'wednesday'])
assert.deepEqual(namedAsk?.rest.sort(), ['sunday', 'thursday'])
assert.equal(check(named, twoDays, week('Mon', 'Tue'), week('Mon', 'Tue', 'Wed', 'Fri', 'Sat')), null)
assert.match(check(named, twoDays, week('Mon', 'Tue'), fiveDays) ?? '', /thursday is a rest day/)
assert.deepEqual(parseCoachTrainingDayAsk('6 training days, Monday to Saturday, Sunday Rest: Push, Pull, Legs')?.rest, ['sunday'])
assert.equal(parseCoachTrainingDayAsk('6 training days, Monday to Saturday, Sunday Rest')?.train.length, 6)
assert.deepEqual(parseCoachTrainingDayAsk('Do not put a Main Workout on Thursday or Sunday')?.train, [])
assert.deepEqual(parseCoachTrainingDayAsk('Do not put a Main Workout on Thursday or Sunday')?.rest.sort(), ['sunday', 'thursday'])
assert.deepEqual(
  parseCoachTrainingDayAsk('Tuesday starts with Barbell Deadlift as the first exercise and has no barbell row')?.rest,
  []
)
// Naming a day to change its exercises does not let the model drop another day.
assert.match(
  check('Update Tuesday workout to be equipment free', ['monday', 'tuesday', 'friday'], week('Mon', 'Tue', 'Fri'), week('Mon', 'Tue')) ?? '',
  /Missing training day friday/
)
assert.equal(parseCoachTrainingDayAsk('train 5 days, keep the same exercises')?.count, 5)
assert.equal(parseCoachTrainingDayAsk('workout 4 days a week')?.count, 4)

// Not schedule requests.
for (const text of [
  'Leave all other workouts, exercises, sets, reps, training days, and schedule unchanged.',
  'Add cardio guidance: 3 days per week, 20 minutes of brisk walking or cycling.',
  'Eat eggs on Monday, Wednesday and Friday.',
  'Rewrite the full week with Day 1 (Monday) through Day 7 (Sunday).',
  'Write all 7 days in full with Warm up, Main Workout and Post Workout.',
  'Increase workout volume by 15% while keeping the existing exercises and training days.',
]) {
  assert.equal(parseCoachTrainingDayAsk(text), null, text)
}

// What gets saved for later automatic plans.
assert.deepEqual(coachTrainingDaysProfilePatch({ instruction: aditi, workout: fiveDays, availableDays: twoDays }), {
  availableDays: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
  daysPerWeek: '5',
})
const patch = (instruction: string, workout: string, availableDays: string[]) =>
  coachTrainingDaysProfilePatch({ instruction, workout, availableDays })
assert.equal(patch('Replace pushups', fiveDays, twoDays), null)
assert.equal(patch('give 5 days workout split for this week', fiveDays, twoDays), null, 'short-term change')
assert.equal(patch('train 2 days a week', week('Mon', 'Tue'), ['monday', 'tuesday', 'friday']), null, 'fewer days')

// Client-made edits and automatic plans keep the strict rule.
const editSource = readFileSync(new URL('../src/lib/ai/edit-plan-section.ts', import.meta.url), 'utf8')
assert.match(editSource, /source === 'coach' && input\.coachInstruction\?\.trim\(\)\s*\? coachTrainingDayError/)
const generateSource = readFileSync(new URL('../src/lib/ai/generate-plan.ts', import.meta.url), 'utf8')
assert.doesNotMatch(generateSource, /coachTrainingDayError/)

console.log('verify-coach-training-days: ok')
