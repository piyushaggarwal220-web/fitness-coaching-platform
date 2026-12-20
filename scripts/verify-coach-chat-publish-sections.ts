/**
 * Coach chat publish: a diet request must not rewrite the workout, and meal text can never be published as a workout.
 * Also: clarifying questions / incomplete charts must never publish as nutrition_plan (Janhavi regression).
 * Run: npx tsx scripts/verify-coach-chat-publish-sections.ts
 */
import assert from 'node:assert/strict'
import { editedSectionMismatch, sectionsToEdit } from '../src/lib/coach-chat-plan-sections'
import {
  looksLikePlanClarifyingReply,
  nutritionRevisionRejectReason,
  workoutRevisionRejectReason,
} from '../src/lib/plan-body-kind'

function pass(label: string) {
  console.log(`  ✓ ${label}`)
}

const mealText = [
  'Calories: 1800',
  'Protein: 100g',
  'Carbs: 180g',
  'Fat: 50g',
  '',
  'Day 1 (Monday)',
  'Breakfast: Oats',
  'Lunch: Eggs',
  'Dinner: Chicken',
  'Day 2 (Tuesday)',
  'Breakfast: Oats',
  'Lunch: Eggs',
  'Dinner: Chicken',
  'Day 3 (Wednesday)',
  'Breakfast: Oats',
  'Lunch: Eggs',
  'Dinner: Chicken',
  'Day 4 (Thursday)',
  'Breakfast: Oats',
  'Lunch: Eggs',
  'Dinner: Chicken',
  'Day 5 (Friday)',
  'Breakfast: Oats',
  'Lunch: Eggs',
  'Dinner: Chicken',
  'Day 6 (Saturday)',
  'Breakfast: Oats',
  'Lunch: Eggs',
  'Dinner: Chicken',
  'Day 7 (Sunday)',
  'Breakfast: Oats',
  'Lunch: Eggs',
  'Dinner: Chicken',
].join('\n')

const workoutText = [
  'Day 1 (Monday): Push',
  'Warm-up:',
  'Easy Bike: 5 min',
  'Main Workout:',
  'Bench Press: 3 sets x 8 reps',
  'Incline Dumbbell Press: 3 sets x 10 reps',
  'Day 2 (Tuesday): Legs',
  'Warm-up:',
  'Easy Walk: 5 min',
  'Main Workout:',
  'Back Squat: 4 sets x 6 reps',
  'Romanian Deadlift: 3 sets x 8 reps',
  'Day 3 (Wednesday): Pull',
  'Main Workout:',
  'Lat Pulldown: 3 sets x 10 reps',
  'Day 4 (Thursday): Legs',
  'Main Workout:',
  'Leg Press: 3 sets x 10 reps',
  'Day 5 (Friday): Upper',
  'Main Workout:',
  'Shoulder Press: 3 sets x 10 reps',
  'Day 6 (Saturday): Rest',
  'Day 7 (Sunday): Rest',
].join('\n')

const clarifyingDiet =
  'You mentioned severe hunger overnight during your night shift and that you ate dal rice. What would you like changed to manage the hunger better—meal timing, a larger night meal, an added snack, or shifting more of the current portions toward dal and rice?'

// Model flags win.
assert.deepEqual(
  sectionsToEdit({ touchesNutrition: true, touchesWorkout: false }, 'Remove chicken from Tuesday'),
  { nutrition: true, workout: false }
)
pass('a diet-only request edits nutrition and leaves the workout alone')

assert.deepEqual(
  sectionsToEdit({ touchesNutrition: false, touchesWorkout: true }, 'Add a leg day'),
  { nutrition: false, workout: true }
)
pass('a training-only request edits the workout and leaves the diet alone')

// Keyword fallback when the model omits the flags (Vishal's case: diet text, no training words).
assert.deepEqual(
  sectionsToEdit({ touchesNutrition: null, touchesWorkout: null }, 'Replace paneer with tofu at dinner'),
  { nutrition: true, workout: false }
)
pass('keyword fallback keeps a diet-only request out of the workout')

assert.deepEqual(
  sectionsToEdit({ touchesNutrition: null, touchesWorkout: null }, 'Swap squats for leg press, 4 sets of 8'),
  { nutrition: false, workout: true }
)
pass('keyword fallback sends training requests to the workout')

// Guard: meal text can never be published as the workout.
assert.match(
  editedSectionMismatch({ nutritionText: mealText, workoutText: mealText, editedNutrition: true, editedWorkout: true }) ?? '',
  /no training sessions/
)
pass('blocks publishing when the workout edit came back as meal text')

const mealNotesWorkout = [
  'Day 1 (Monday)',
  '',
  'Existing meals, quantities, training, running, steps, and schedule remain unchanged.',
  '',
  'Day 2 (Tuesday)',
  '',
  '5:00 a.m. Breakfast: Portable omelette sandwich prepared at home.',
  '1:00 p.m. Office snack: Fruit and yogurt.',
  '4:00 p.m. Lunch: Main lunch after returning home.',
  '',
  'Day 3 (Wednesday)',
  '',
  '5:00 a.m. Breakfast: Portable overnight oats with protein prepared at home.',
  '',
  'Day 4 (Thursday)',
  '',
  'Existing meals, quantities, training, running, steps, and schedule remain unchanged.',
  '',
  'Day 5 (Friday)',
  '',
  '5:00 a.m. Breakfast: Portable oats with a protein source prepared at home.',
  '',
  'Day 6 (Saturday)',
  '',
  'Existing meals, quantities, training, running, steps, and schedule remain unchanged.',
  '',
  'Day 7 (Sunday)',
  '',
  'Existing meals, quantities, training, running, steps, and schedule remain unchanged.',
].join('\n')

assert.match(workoutRevisionRejectReason(mealNotesWorkout) ?? '', /meal text|no training sessions/i)
assert.match(
  editedSectionMismatch({
    nutritionText: mealText,
    workoutText: mealNotesWorkout,
    editedNutrition: true,
    editedWorkout: false,
  }) ?? '',
  /no training sessions/
)
pass('an untouched broken workout cannot be copied onto the next plan (Abishek rest-week regression)')

assert.equal(workoutRevisionRejectReason('N/A'), null)
pass('diet-only digital plans may keep an N/A workout')

const mixedLiveWorkout = [
  'Kshitij, this plan uses six focused gym sessions.',
  '',
  'Breakfast can be muesli with milk or yogurt and a banana.',
  '',
  'Day 1 (Monday): Push',
  'Main Workout:',
  'Bench Press: 3 sets x 8 reps',
].join('\n')
assert.equal(workoutRevisionRejectReason(mixedLiveWorkout), null)
pass('a real training week with a short meal note is still a workout')

// Good plans pass.
assert.equal(
  editedSectionMismatch({ nutritionText: mealText, workoutText: workoutText, editedNutrition: true, editedWorkout: true }),
  null
)
pass('a real workout and a real diet publish normally')

assert.equal(looksLikePlanClarifyingReply(clarifyingDiet), true)
assert.match(nutritionRevisionRejectReason(clarifyingDiet) ?? '', /clarifying question/i)
assert.match(
  editedSectionMismatch({
    nutritionText: clarifyingDiet,
    workoutText: workoutText,
    editedNutrition: true,
    editedWorkout: false,
  }) ?? '',
  /question or incomplete/
)
pass('blocks publishing a clarifying-question diet (Janhavi regression)')

assert.match(
  editedSectionMismatch({
    nutritionText: 'Breakfast: oats only',
    workoutText: workoutText,
    editedNutrition: true,
    editedWorkout: false,
  }) ?? '',
  /question or incomplete/
)
pass('blocks publishing an incomplete diet without Day 1–7')

// Final delivery gate (activatePlan) uses the same reject helper.
assert.equal(nutritionRevisionRejectReason(mealText), null)
assert.match(nutritionRevisionRejectReason(clarifyingDiet) ?? '', /clarifying question/i)
assert.equal(workoutRevisionRejectReason(workoutText), null)
assert.match(workoutRevisionRejectReason(mealNotesWorkout) ?? '', /meal text|no training sessions/i)
pass('activatePlan helper rejects clarifying diets, rest-week workouts, and accepts real charts')

console.log('\nAll coach chat publish checks passed.')
