import assert from 'node:assert/strict'
import {
  canRecoverInitialGenerationJob,
  canRetryInitialGeneration,
  draftHasRequiredCoreSections,
  INITIAL_GENERATION_CLAIM_STATUS,
  shouldDeliverExistingInitialDraft,
  shouldStartInitialGeneration,
  validateAuthoritativeOnboarding,
} from '../src/lib/initial-plan-generation-policy'
import {
  buildProfilePayload,
  gymEquipmentConstraintLines,
  INITIAL_ONBOARDING_FORM,
  ONBOARDING_SCREEN_COUNT,
  validateOnboardingStep,
} from '../src/lib/onboarding'
import {
  AI_DRAFT_DELIVERY_STATE,
  hasAuthoritativeOnboardingCompletion,
} from '../src/lib/plans'
import type { OnboardingFormData, OnboardingProfile } from '../src/types/database'

const form: OnboardingFormData = {
  ...INITIAL_ONBOARDING_FORM,
  name: 'Verification Client',
  age: '30',
  gender: 'male',
  height: '175',
  weight: '75',
  chest: '98',
  thigh: '58',
  navel: '84',
  left_bicep: '34',
  right_bicep: '34',
  fitness_goal: 'fat_loss',
  selected_goals: ['fat_loss', 'improve_fitness'],
  target_weight: '68',
  goal_deadline: '12_weeks',
  biggest_struggle: 'consistency',
  occupation: 'desk_job',
  work_school_schedule: 'Office 10am–7pm weekdays',
  activity_level: 'lightly_active',
  daily_steps: '5000_7500',
  sleep_duration: '7_8',
  stress_level: 'moderate',
  water_intake: '2_3',
  flux_capacity: 'build_up',
  diet_variety: 'fifty_fifty',
  training_location: 'gym',
  training_experience: 'beginner',
  training_duration: 'under_6_months',
  training_days_per_week: '4',
  training_available_days: ['monday', 'tuesday', 'thursday', 'saturday'],
  workout_duration: '45_60',
  preferred_workout_time: 'morning',
  cardio_time: 'limited',
  workout_split_preference: 'system_decide',
  can_squat: 'yes',
  can_pushup: 'yes',
  can_pullup: 'with_modification',
  recent_program: 'None',
  acne_status: 'none',
  hair_loss_status: 'none',
  sexual_health_status: 'normal',
  pain_during_exercise: 'none',
  diet_preference: 'vegetarian',
  whey_protein: 'yes',
  monthly_food_budget: '8000',
  cooking_ability: 'basic',
  breakfast: 'Oats and fruit',
  lunch: 'Rice, dal, and vegetables',
  dinner: 'Roti and paneer',
  snacks: 'Fruit',
  timing_breakfast: '08:00',
  timing_lunch: '13:00',
  timing_dinner: '20:00',
  timing_snacks: '17:00',
  current_supplements: 'None',
  terms_accepted: true,
}

assert.match(
  String(validateOnboardingStep(8, { ...form, training_available_days: [] })),
  /which days of the week you can train/i
)
assert.match(
  String(validateOnboardingStep(8, { ...form, training_available_days: ['monday'] })),
  /exactly 4 days/i
)
assert.equal(validateOnboardingStep(8, { ...form, cardio_time: '' }), null)
assert.equal(validateOnboardingStep(8, form), null)

assert.equal(
  validateOnboardingStep(9, {
    ...form,
    training_location: 'gym',
    gym_stations: ['dumbbells', 'squat_rack'],
    dumbbell_max_kg: '',
  }),
  null,
  'A gym client who does not know the heaviest dumbbell can leave it blank'
)
assert.equal(
  validateOnboardingStep(9, {
    ...form,
    training_location: 'gym',
    gym_stations: [],
    equipment_available: [],
    dumbbell_max_kg: '',
  }),
  null,
  'A blank gym list does not block Continue'
)
assert.equal(
  validateOnboardingStep(9, {
    ...form,
    training_location: 'gym',
    gym_stations: ['not_sure'],
    dumbbell_max_kg: '',
  }),
  null,
  'A client who does not know the gym machines can continue'
)
assert.match(
  gymEquipmentConstraintLines({ stations: ['not_sure'] }).join('\n'),
  /GYM EQUIPMENT UNCONFIRMED/
)
assert.doesNotMatch(
  gymEquipmentConstraintLines({ stations: ['not_sure'] }).join('\n'),
  /Full commercial gym/
)
assert.match(
  gymEquipmentConstraintLines({
    stations: ['dumbbells', 'squat_rack'],
    dumbbellMaxKg: '20',
  }).join('\n'),
  /heaviest pair they use is 20 kg/
)
assert.equal(
  validateOnboardingStep(9, {
    ...form,
    training_location: 'gym',
    gym_stations: ['dumbbells'],
    dumbbell_max_kg: 'not sure',
  }),
  null,
  'An unknown dumbbell weight does not block Continue'
)
assert.doesNotMatch(
  gymEquipmentConstraintLines({
    stations: ['dumbbells'],
    dumbbellMaxKg: 'not sure',
  }).join('\n'),
  /not sure/
)

const complete = buildProfilePayload(form, '00000000-0000-4000-8000-000000000001', {
  resumeStep: ONBOARDING_SCREEN_COUNT - 1,
  complete: true,
  photoUrls: { front: 'front.jpg', side: 'side.jpg', back: 'back.jpg' },
}) as OnboardingProfile
complete.coach_id = '00000000-0000-4000-8000-000000000002'

assert.deepEqual(complete.onboarding_data?.training?.availableDays, [
  'monday',
  'tuesday',
  'thursday',
  'saturday',
])

assert.equal(validateAuthoritativeOnboarding(complete), null)
assert.match(
  validateAuthoritativeOnboarding({ ...complete, onboarding_complete: false }),
  /not complete/i
)
assert.match(
  String(
    validateOnboardingStep(21, form, undefined, {
      front: 'front.jpg',
      side: 'side.jpg',
      back: null,
    })
  ),
  /back progress photo/i
)
assert.equal(
  validateAuthoritativeOnboarding({
    ...complete,
    gender: 'female',
    progress_photo_front: null,
    progress_photo_side: null,
    progress_photo_back: null,
  }),
  null
)

assert.equal(INITIAL_GENERATION_CLAIM_STATUS, 'queued')
assert.equal(shouldStartInitialGeneration('queued'), true)
assert.equal(shouldStartInitialGeneration('generating'), false)
assert.equal(shouldStartInitialGeneration('ready'), false)
assert.equal(canRetryInitialGeneration('failed'), true)
assert.equal(canRetryInitialGeneration('generating'), false)

// Regression: a ready job with no draft (Yash prajapat, 2026-11) must be recoverable,
// otherwise it blocks every future generation and the client never gets a plan.
assert.equal(
  canRecoverInitialGenerationJob({ status: 'ready', started_at: null, draft_plan_id: null }),
  true
)
assert.equal(
  canRecoverInitialGenerationJob({
    status: 'ready',
    started_at: null,
    draft_plan_id: '00000000-0000-0000-0000-000000000001',
  }),
  false,
  'ready job with a real draft must not be re-queued'
)
assert.equal(
  canRecoverInitialGenerationJob({ status: 'failed', started_at: null, draft_plan_id: null }),
  true
)
assert.equal(
  canRecoverInitialGenerationJob({ status: 'generating', started_at: new Date().toISOString(), draft_plan_id: null }),
  false,
  'fresh generating job must not be re-queued'
)
assert.equal(
  canRecoverInitialGenerationJob({
    status: 'failed',
    started_at: null,
    draft_plan_id: null,
    attempt_count: 5,
  }),
  false,
  'auto recovery stops after repeated attempts'
)
assert.equal(
  canRecoverInitialGenerationJob(
    { status: 'failed', started_at: null, draft_plan_id: null, attempt_count: 5 },
    { ignoreAttemptCap: true }
  ),
  true,
  'coach retry can still recover a capped job'
)
assert.deepEqual(AI_DRAFT_DELIVERY_STATE, { active: false, delivered_at: null })
assert.equal(
  hasAuthoritativeOnboardingCompletion({
    onboarding_complete: true,
  }),
  true,
  'delivery must accept the same authoritative completion flag as the database trigger'
)

assert.equal(
  draftHasRequiredCoreSections({
    nutritionPlan: 'Day 1 meals',
    workoutPlan: '',
    digitalSections: null,
  }),
  false,
  'coaching must not treat a diet-only draft as deliverable'
)
assert.equal(
  draftHasRequiredCoreSections({
    nutritionPlan: 'Day 1 meals',
    workoutPlan: 'Day 1 Main Workout',
    digitalSections: null,
  }),
  true,
  'coaching needs both diet and workout'
)
assert.equal(
  draftHasRequiredCoreSections({
    nutritionPlan: 'Day 1 meals',
    workoutPlan: '',
    digitalSections: 'diet',
  }),
  true,
  'digital diet SKU only needs the diet'
)
assert.equal(
  draftHasRequiredCoreSections({
    nutritionPlan: '',
    workoutPlan: 'Day 1 Main Workout',
    digitalSections: 'workout',
  }),
  true,
  'digital workout SKU only needs the workout'
)
assert.equal(
  draftHasRequiredCoreSections({
    nutritionPlan: 'Day 1 meals',
    workoutPlan: '',
    digitalSections: 'both',
  }),
  false,
  'digital complete still needs both sections'
)

const staleStart = new Date(Date.now() - 11 * 60 * 1000).toISOString()
assert.equal(
  shouldDeliverExistingInitialDraft({
    status: 'generating',
    startedAt: staleStart,
    hasDeliverableCore: true,
    now: Date.now(),
  }),
  true,
  'a stale job with diet and workout must be delivered even after the attempt cap'
)
assert.equal(
  shouldDeliverExistingInitialDraft({
    status: 'generating',
    startedAt: new Date().toISOString(),
    hasDeliverableCore: true,
  }),
  false,
  'a job that is still running must not be delivered out from under itself'
)
assert.equal(
  shouldDeliverExistingInitialDraft({
    status: 'failed',
    startedAt: null,
    hasDeliverableCore: true,
  }),
  true
)
assert.equal(
  shouldDeliverExistingInitialDraft({
    status: 'generating',
    startedAt: staleStart,
    hasDeliverableCore: false,
  }),
  false,
  'diet-only coaching drafts stay undelivered'
)

console.log('✓ incomplete onboarding and required photos are gated while female photos remain optional')
console.log('✓ duplicate workers only claim queued jobs')
console.log('✓ only failed jobs are retryable')
console.log('✓ generated plans remain inactive, undelivered drafts')
console.log('✓ delivery uses the authoritative onboarding completion flag')
console.log('✓ diet-only coaching drafts are not treated as deliverable')
