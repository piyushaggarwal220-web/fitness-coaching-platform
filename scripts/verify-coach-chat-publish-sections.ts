/**
 * Coach chat publish: a diet request must not rewrite the workout, and meal text can never be published as a workout.
 * Run: npx tsx scripts/verify-coach-chat-publish-sections.ts
 */
import assert from 'node:assert/strict'
import { editedSectionMismatch, sectionsToEdit } from '../src/lib/coach-chat-plan-sections'

function pass(label: string) {
  console.log(`  ✓ ${label}`)
}

const mealText = [
  'Meal Schedule',
  '',
  'Breakfast: Oats',
  '',
  'Afternoon meal: Eggs',
  '',
  'Dinner: Chicken',
].join('\n')

const workoutText = [
  'Day 1 (Monday): Push',
  'Bench Press: 3 sets x 8 reps',
  'Incline Dumbbell Press: 3 sets x 10 reps',
  'Day 2 (Tuesday): Legs',
  'Back Squat: 4 sets x 6 reps',
  'Romanian Deadlift: 3 sets x 8 reps',
].join('\n')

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
  /workout edit came back as meal text/
)
pass('blocks publishing when the workout edit came back as meal text')

// Guard only applies to sections that were actually edited.
assert.equal(
  editedSectionMismatch({ nutritionText: 'Day 1 (Monday)\nBreakfast: oats', workoutText: mealText, editedNutrition: true, editedWorkout: false }),
  null
)
pass('an untouched workout is not checked')

// Good plans pass.
assert.equal(
  editedSectionMismatch({ nutritionText: mealText, workoutText: workoutText, editedNutrition: true, editedWorkout: true }),
  null
)
pass('a real workout and a real diet publish normally')

console.log('\nAll coach chat publish checks passed.')
