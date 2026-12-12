/**
 * First-plan gates must not block a finished intake for a false complexity jump
 * or a tape measurement that was added after they submitted.
 * Run: npx tsx scripts/verify-initial-plan-gates.ts
 */
import assert from 'node:assert/strict'
import {
  coachFoodInclusionMissHint,
  homeWorkoutEditMissHint,
  setReductionMissHint,
  unchangedPlanRevisionHint,
} from '../src/lib/ai/coach-edit-followthrough'
import {
  complexityMetricsFromProfile,
  evaluateComplexityInputs,
  profileBlocksAiPlanWork,
} from '../src/lib/complexity/input-guards'
import {
  INITIAL_ONBOARDING_FORM,
  nightShiftHardConstraint,
  shouldRequireNewOnboardingFields,
  validateOnboardingAnswersForProfile,
  validateOnboardingStep,
} from '../src/lib/onboarding'
import type { OnboardingProfile } from '../src/types/database'

const finished = profileBlocksAiPlanWork({
  age: 30,
  height: 159,
  weight: 82,
  gender: 'female',
  fitness_goal: 'recomposition',
  training_experience: 'beginner',
  diet_preference: 'vegetarian',
  injuries: 'knee',
  medical_notes: 'note',
  complexity_score: 42,
  complexity_input_needs_review: true,
  complexity_input_review_reasons: [
    'Your updated metrics would change coaching complexity from 42 to 6. Please re-check them.',
  ],
})
assert.equal(finished.blocked, false)

const partial = evaluateComplexityInputs(
  { age: 30, height: 159, weight: 82 },
  { previousDisplayScore: 42 }
)
assert.equal(partial.needsReview, true)

const samePerson = evaluateComplexityInputs(
  complexityMetricsFromProfile({
    age: 30,
    height: 159,
    weight: 82,
    gender: 'female',
    fitness_goal: 'recomposition',
    training_experience: 'beginner',
    diet_preference: 'vegetarian',
    injuries: 'knee',
    medical_notes: 'note',
  }),
  { previousDisplayScore: 42 }
)
assert.equal(samePerson.needsReview, false)

const impossible = profileBlocksAiPlanWork({
  age: 30,
  height: 159,
  weight: 20,
  gender: 'female',
  fitness_goal: 'recomposition',
  complexity_score: 42,
  complexity_input_needs_review: false,
})
assert.equal(impossible.blocked, true)

const formMinimumHeight = profileBlocksAiPlanWork({
  age: 28,
  height: 120,
  weight: 66,
  gender: 'male',
  fitness_goal: 'recomposition',
})
assert.equal(formMinimumHeight.blocked, true)
assert.match(formMinimumHeight.reasons.join(' '), /120 cm/)

assert.match(
  unchangedPlanRevisionHint('Day 1 Squat', 'Day 1   Squat') ?? '',
  /matches the current plan/
)
assert.equal(unchangedPlanRevisionHint('Day 1 Squat', 'Day 1 Goblet Squat'), null)
assert.match(
  homeWorkoutEditMissHint('make it home workouts only', 'Day 1 Barbell Bench Press') ?? '',
  /home training/
)
assert.equal(homeWorkoutEditMissHint('add a curl', 'Day 1 Barbell Bench Press'), null)

const ravindraAsk =
  'remove chana, panner, add curd, can use egg whites with roti for dinner, poha one katori or upma, jwar bakri, cucumber, dry fruits, banana, keep 3 options'
const messPlate = 'Breakfast: outside stall poha. Lunch: 3 chapati and veggie. Snack: boiled eggs and banana.'
assert.match(coachFoodInclusionMissHint(ravindraAsk, messPlate) ?? '', /curd/)
assert.match(coachFoodInclusionMissHint(ravindraAsk, messPlate) ?? '', /egg whites/)
assert.match(coachFoodInclusionMissHint(ravindraAsk, messPlate) ?? '', /jowar bhakri/)
assert.equal(
  coachFoodInclusionMissHint(
    ravindraAsk,
    'Option 1. Curd, egg whites, poha, upma, jowar bhakri, roti, cucumber, banana, dry fruits, sabzi.'
  ),
  null
)
assert.equal(coachFoodInclusionMissHint('remove paneer', 'Lunch: dal and roti'), null)
// "3 rotis" is the same food as "roti" (Suryansh Raj edit failed because the plural did not match).
assert.equal(coachFoodInclusionMissHint('keep roti at lunch', 'Lunch: 3 rotis with dal'), null)
assert.equal(coachFoodInclusionMissHint('keep roti at lunch', 'Lunch: 2 chapatis with dal'), null)
assert.match(coachFoodInclusionMissHint('keep roti at lunch', 'Lunch: rice and dal') ?? '', /roti/)
assert.equal(coachFoodInclusionMissHint('replace roti with rice at lunch', 'Lunch: rice and dal'), null)
assert.equal(coachFoodInclusionMissHint('change roti to rice', 'Lunch: rice and dal'), null)
// Colloquial "different options every day" must not demand the literal word "option"
// (Mohammed Rehan Hangal breakfast-variety edit failed every attempt on this).
assert.equal(
  coachFoodInclusionMissHint(
    'Change breakfast to different options every day such as poha, bread omelette, potato paratha, and add oats',
    'Day 1 Breakfast: poha omelette\nDay 2 Breakfast: potato paratha\nDay 3 Breakfast: oats'
  ),
  null
)
assert.match(
  coachFoodInclusionMissHint('keep 3 options with curd and poha', 'Breakfast: poha only') ?? '',
  /named options/
)
assert.match(setReductionMissHint('reduce no of sets', 'Bench: 3 sets', 'Bench: 3 sets') ?? '', /reduce sets/)
assert.equal(setReductionMissHint('reduce no of sets', 'Bench: 3 sets', 'Bench: 2 sets'), null)

assert.equal(
  shouldRequireNewOnboardingFields({ plan_delivered: false, onboarding_complete: true }),
  false
)
assert.equal(
  shouldRequireNewOnboardingFields({ plan_delivered: false, onboarding_complete: false }),
  true
)

const finishedGoals = {
  fitness_goal: 'muscle_gain',
  selected_goals: [],
  coach_personalities: [],
  target_weight: '',
  goal_details: '',
  gender: 'male',
  starting_body_type: '',
} as Parameters<typeof validateOnboardingStep>[1]

assert.equal(
  validateOnboardingStep(2, finishedGoals, undefined, undefined, undefined, {
    requireMultiGoals: false,
    requireCoachPersonalities: false,
  }),
  null
)
assert.match(
  validateOnboardingStep(2, finishedGoals, undefined, undefined, undefined, {
    requireMultiGoals: false,
  }) ?? '',
  /coaching style/
)

assert.equal(
  validateOnboardingAnswersForProfile({
    onboarding_complete: true,
    plan_delivered: false,
    coach_personalities: [],
    training_days_per_week: '5',
    onboarding_data: { training: { availableDays: [] } },
  } as OnboardingProfile),
  null
)

const dailyLife = {
  ...INITIAL_ONBOARDING_FORM,
  occupation: 'shift_work',
  work_school_schedule: 'Rotating plant shifts',
  activity_level: 'lightly_active',
}
assert.match(validateOnboardingStep(4, dailyLife) ?? '', /night shift/)
assert.match(
  validateOnboardingStep(4, { ...dailyLife, night_shift: 'yes' }) ?? '',
  /night shift hours/
)
assert.equal(
  validateOnboardingStep(4, {
    ...dailyLife,
    night_shift: 'yes',
    night_shift_hours: '10pm to 6am. I sleep 8am to 3pm.',
  }),
  null
)
assert.equal(validateOnboardingStep(4, dailyLife, undefined, undefined, undefined, { requireNightShift: false }), null)
assert.match(nightShiftHardConstraint({ nightShift: 'yes', nightShiftHours: '10pm to 6am' }) ?? '', /sleep during the day/)
assert.equal(nightShiftHardConstraint(null), null)

console.log('✓ a finished intake is not blocked by a stale complexity flag or a later measurement')
