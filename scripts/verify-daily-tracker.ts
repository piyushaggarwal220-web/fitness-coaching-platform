import {
  TRACKER_PARSER_VERSION,
  buildTrackerSnapshot,
  countParsedWorkoutExercises,
  dropSelectedDaysForPlanChange,
  mergeCompletion,
  planContentSignature,
  trackerSnapshotsDiverged,
  remapWorkoutDayKey,
  resolveSuggestedDayKey,
  suggestedWorkoutDayKey,
} from '../src/lib/daily-tracker/parser'
import { compactTrackerSnapshotForStorage, hydrateTrackerSnapshot } from '../src/lib/daily-tracker/display'
import { getCurrentExercise } from '../src/lib/daily-tracker/exercise-utils'
import { calculateTrackerScores } from '../src/lib/daily-tracker/scores'
import {
  sleepHoursFromBedAndWake,
  withDerivedSleepHours,
} from '../src/lib/daily-tracker/sleep-duration'
import { getOrCreateTodayTracker, trackerCompletionWritePayload } from '../src/lib/daily-tracker/service'
import { applyTrackerDraft } from '../src/lib/daily-tracker/tracker-draft'
import { formatPlanDayHeadersForClient } from '../src/lib/plan-day-labels'
import type { Plan } from '../src/types/database'

let failed = 0

function assert(label: string, condition: boolean) {
  if (!condition) {
    console.error(`FAIL ${label}`)
    failed++
  } else {
    console.log(`PASS ${label}`)
  }
}

const planV1: Plan = {
  id: 'plan-1',
  client_id: 'client-1',
  coach_id: 'coach-1',
  title: 'Week 2 Plan',
  phase: 'Fat loss',
  nutrition_plan: `Breakfast
Oats and eggs

Lunch
Chicken rice bowl

Dinner
Salmon and vegetables`,
  workout_plan: `Monday — Chest + Triceps
Warm-up
- Arm circles 2x15
- Push-up 2x10

Main Workout
- Bench press 4x8 @ 60 kg
- Incline press 3x10 @ 40 kg
- Row 3x10

Cool-down
- Chest stretch 2x30s`,
  cardio_plan: '8000 steps daily',
  supplement_plan: 'Creatine 5g morning\nVitamin D evening',
  coach_notes: 'Drink 3L water daily. Bed by 10:30 PM.',
  version: 1,
  active: true,
  delivered_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
}

const snapV1 = buildTrackerSnapshot(planV1)
assert('parses meals from diet', snapV1.items.some((i) => i.type === 'meal' && i.title === 'Breakfast'))
assert('parses workout exercises', snapV1.items.some((i) => i.type === 'workout' && 'exercises' in i && i.exercises.length > 0))
const workoutItem = snapV1.items.find((i) => i.type === 'workout')
assert(
  'parses workout phases',
  workoutItem?.type === 'workout' && workoutItem.phases.length >= 2
)
assert(
  'parses day label and focus',
  workoutItem?.type === 'workout' &&
    workoutItem.dayLabel === 'Day 1 (Monday)' &&
    workoutItem.focus === 'Chest + Triceps'
)
assert('parses cardio steps', snapV1.items.some((i) => i.type === 'cardio'))
const stepsItem = snapV1.items.find((i) => i.type === 'cardio' && 'unit' in i && i.unit === 'steps')
assert('cardio target is 8000 steps', stepsItem?.type === 'cardio' && stepsItem.target === '8000')

const snapBare = buildTrackerSnapshot({ ...planV1, id: 'plan-bare-steps', cardio_plan: '10000' })
const bareItem = snapBare.items.find((i) => i.type === 'cardio')
assert(
  'bare step number parses as daily steps',
  bareItem?.type === 'cardio' && bareItem.unit === 'steps' && bareItem.target === '10000'
)
assert('parses supplements', snapV1.items.some((i) => i.type === 'supplement'))
assert('includes water target', snapV1.items.some((i) => i.type === 'water'))
assert('includes sleep', snapV1.items.some((i) => i.type === 'sleep'))
assert('snapshot version matches plan', snapV1.planVersion === 1)

const multiDayDietPlan: Plan = {
  ...planV1,
  id: 'plan-diet-days',
  nutrition_plan: `Weekly Diet Plan

**MONDAY**

**Breakfast (7–8 am)**
3 whole eggs with 2 slices of bread
(P: 22g | C: 28g | F: 15g | ~330 kcal)

**Lunch (1–2 pm)**
Chicken rice bowl
(P: 38g | C: 58g | F: 10g | ~480 kcal)

**TUESDAY**

**Breakfast (7–8 am)**
2 rotis with scrambled eggs
(P: 28g | C: 38g | F: 12g | ~380 kcal)

**Dinner (8–9 pm)**
Grilled fish with sabzi
(P: 40g | C: 20g | F: 12g | ~350 kcal)
`,
}

const dietSnap = buildTrackerSnapshot(multiDayDietPlan)
const mondayMeals = dietSnap.items.filter((i) => i.type === 'meal' && i.dietDay === 'monday')
const tuesdayMeals = dietSnap.items.filter((i) => i.type === 'meal' && i.dietDay === 'tuesday')
assert('parses multi-day diet days list', (dietSnap.dietDays?.length ?? 0) >= 2)
assert('parses monday meals', mondayMeals.length >= 2)
assert('parses tuesday meals', tuesdayMeals.length >= 2)
assert(
  'labels diet days as Day N (Weekday)',
  dietSnap.dietDays?.some((d) => d.key === 'monday' && d.label === 'Day 1 (Monday)') === true &&
    dietSnap.dietDays?.some((d) => d.key === 'tuesday' && d.label === 'Day 2 (Tuesday)') === true
)
assert(
  'meal ids include day',
  mondayMeals.some((m) => m.type === 'meal' && m.id.includes('monday'))
)

const aiStylePlan: Plan = {
  ...planV1,
  id: 'plan-ai',
  workout_plan: `Intro paragraph about training.

**Day 1 — Upper Strength (Horizontal Push & Pull Focus)**
Barbell Bench Press: 5 sets x 5 reps (leave 1-2 reps in the tank)
Barbell Bent-Over Row: 4 sets x 6 reps (chest to bar)
Incline Dumbbell Press: 3 sets x 8 reps
Core: Weighted Cable Crunches 3 sets x 12 reps, Pallof Press (each side) 2 sets x 10 reps

**Day 2 — Lower Power (Squat Focus)**
Barbell Back Squat: 5 sets x 5 reps
Romanian Deadlift: 4 sets x 6 reps
Leg Press: 3 sets x 10 reps
`,
}

// Tuesday → Day 2 in Mon-first numbered plans
const tuesday = new Date('2026-07-14T12:00:00.000Z')
const aiSnap = buildTrackerSnapshot(aiStylePlan, null, tuesday)
const aiWorkouts = aiSnap.items.filter((i) => i.type === 'workout')
assert('parses all AI workout days', aiWorkouts.length >= 2)
assert('exposes workoutDays list', (aiSnap.workoutDays?.length ?? 0) >= 2)
const aiDay2 = aiWorkouts.find((i) => i.type === 'workout' && i.workoutDay === 'day-2')
assert(
  'parses AI sets x reps format',
  aiDay2?.type === 'workout' && aiDay2.exercises.length >= 3
)
assert(
  'includes Day 2 squat session',
  aiDay2?.type === 'workout' &&
    (aiDay2.dayLabel?.toLowerCase().includes('day 2') ||
      aiDay2.focus?.toLowerCase().includes('squat') === true)
)
assert(
  'parses Barbell Back Squat from AI format',
  aiDay2?.type === 'workout' &&
    aiDay2.exercises.some((ex) => /squat/i.test(ex.name) && ex.targetSets === 5)
)

const warmupPlan: Plan = {
  ...planV1,
  id: 'plan-warmup',
  workout_plan: `Before every session, spend about 10 minutes on this warmup: 2-3 minutes easy walking or light jogging on the treadmill, then move through 8-10 arm circles each direction, 10 bodyweight squats, 10 inchworms, 10 cat-cows, and 5 glute bridges.

**Day 2 — Lower Power**
Barbell Back Squat: 5 sets x 5 reps (rest 180s)
Romanian Deadlift: 4 sets x 6 reps

Post-workout: 30-60 seconds walk, then 10 hip flexor stretches each side, 10 chest openers.
`,
}

const warmupSnap = buildTrackerSnapshot(warmupPlan, null, tuesday)
const warmupWorkout = warmupSnap.items.find((i) => i.type === 'workout')
assert(
  'parses shared warm-up phase',
  warmupWorkout?.type === 'workout' &&
    warmupWorkout.phases.some((p) => p.phase === 'warmup' && p.exercises.length >= 3)
)
assert(
  'parses post-workout phase',
  warmupWorkout?.type === 'workout' &&
    warmupWorkout.phases.some((p) => p.phase === 'cooldown' && p.exercises.length >= 1)
)
assert(
  'parses explicit rest seconds',
  warmupWorkout?.type === 'workout' &&
    warmupWorkout.exercises.some((ex) => /squat/i.test(ex.name) && ex.restSeconds === 180)
)

const noWarmupPlan: Plan = {
  ...planV1,
  id: 'plan-no-warmup',
  workout_plan: `**Day 2 — Lower Power**
Barbell Back Squat: 5 sets x 5 reps
Romanian Deadlift: 4 sets x 6 reps
`,
}
const noWarmupSnap = buildTrackerSnapshot(noWarmupPlan, null, tuesday)
const noWarmupWorkout = noWarmupSnap.items.find((i) => i.type === 'workout')
assert(
  'always includes default warm-up when plan has none',
  noWarmupWorkout?.type === 'workout' &&
    noWarmupWorkout.phases.some((p) => p.phase === 'warmup' && p.exercises.length >= 3)
)

const planV2: Plan = { ...planV1, version: 2, nutrition_plan: 'Breakfast\nGreek yogurt and berries\n\nLunch\nTuna salad' }
const snapV2 = buildTrackerSnapshot(planV2)
assert('version 2 snapshot updates meals', snapV2.planVersion === 2)
assert('version 2 has updated breakfast', snapV2.items.some((i) => i.type === 'meal' && i.foods.includes('Greek yogurt')))
assert('snapshot stores plan content signature', Boolean(snapV1.planContentSignature))
assert(
  'plan content signature changes when diet changes',
  planContentSignature(planV1) !== planContentSignature(planV2)
)
assert(
  'snapshot signature matches helper',
  snapV2.planContentSignature === planContentSignature(planV2)
)
assert('updated plan diverges from the stored snapshot', trackerSnapshotsDiverged(snapV1, snapV2))
assert('same snapshot does not diverge', !trackerSnapshotsDiverged(snapV2, snapV2))
assert(
  'plan change drops frozen diet/workout day picks',
  dropSelectedDaysForPlanChange({
    selectedDietDay: 'monday',
    selectedWorkoutDay: 'tuesday',
    meals: { 'meal-monday-breakfast': { completed: true } },
  }).selectedDietDay == null &&
    dropSelectedDaysForPlanChange({
      selectedDietDay: 'monday',
      selectedWorkoutDay: 'tuesday',
      meals: { 'meal-monday-breakfast': { completed: true } },
    }).selectedWorkoutDay == null
)
assert(
  'plan change keeps meal checkmarks',
  Boolean(
    dropSelectedDaysForPlanChange({
      selectedDietDay: 'monday',
      meals: { 'meal-monday-breakfast': { completed: true } },
    }).meals?.['meal-monday-breakfast']?.completed
  )
)

const { scores, overall } = calculateTrackerScores(snapV1, {
  meals: Object.fromEntries(
    snapV1.items
      .filter((i) => i.type === 'meal')
      .map((m) => [m.id, { completed: true }])
  ),
  water: { ml: 3000 },
})
assert('completion scoring works', scores.diet === 100 && overall > 0)

const mergedSession = mergeCompletion(
  { workoutSession: { status: 'in_progress', startedAt: '2026-07-30T10:00:00.000Z', durationSeconds: 120 } },
  { workoutSession: { status: 'in_progress', durationSeconds: 180, paused: true } }
)
assert(
  'mergeCompletion keeps in-progress workout session fields',
  mergedSession.workoutSession?.status === 'in_progress' &&
    mergedSession.workoutSession?.durationSeconds === 180 &&
    mergedSession.workoutSession?.paused === true &&
    mergedSession.workoutSession?.startedAt === '2026-07-30T10:00:00.000Z'
)

const mealNoteKept = mergeCompletion(
  { meals: { breakfast: { completed: false, notes: 'Two eggs' } } },
  { meals: { breakfast: { completed: true } } }
)
assert(
  'marking a meal done keeps what they ate instead',
  mealNoteKept.meals?.breakfast?.completed === true && mealNoteKept.meals?.breakfast?.notes === 'Two eggs'
)
const mealNoteCleared = mergeCompletion(
  { meals: { breakfast: { completed: true, notes: 'Two eggs' } } },
  { meals: { breakfast: { completed: true, notes: '' } } }
)
assert(
  'clearing a meal note removes it and keeps the meal done',
  mealNoteCleared.meals?.breakfast?.notes === '' && mealNoteCleared.meals?.breakfast?.completed === true
)
const exerciseNoteKept = mergeCompletion(
  {
    exercises: {
      bench: {
        completed: false,
        sets: [{ reps: 8, completed: true }],
        notes: 'Did dumbbell press',
      },
    },
  },
  { exercises: { bench: { completed: true, sets: [{ reps: 8, weight: 20, completed: true }] } } }
)
assert(
  'logging a set keeps the different exercise note',
  exerciseNoteKept.exercises?.bench?.notes === 'Did dumbbell press' &&
    exerciseNoteKept.exercises?.bench?.sets?.[0]?.weight === 20 &&
    exerciseNoteKept.exercises?.bench?.completed === true
)

const draftMerged = applyTrackerDraft(
  { exercises: { ex1: { completed: false } } },
  {
    dayId: 'day-1',
    updatedAt: new Date().toISOString(),
    completion: { exercises: { ex1: { completed: true, sets: [{ completed: true }] } } },
  }
)
assert(
  'applyTrackerDraft restores unsynced exercise progress',
  draftMerged.exercises?.ex1?.completed === true
)

const weekdayPlan: Plan = {
  ...planV1,
  id: 'plan-weekdays',
  workout_plan: `Monday — Push
Main Workout
- Bench 4x8

Tuesday — Pull
Main Workout
- Row 4x8

Wednesday — Rest

Thursday — Legs
Main Workout
- Squat 4x5`,
}
const weekdaySnap = buildTrackerSnapshot(weekdayPlan)
const weekdayDays = weekdaySnap.workoutDays ?? []
assert('keeps rest day in workoutDays', weekdayDays.some((d) => d.key === 'wednesday'))
assert(
  'labels weekday workout days as Day N (Weekday)',
  weekdayDays.some((d) => d.key === 'monday' && d.label === 'Day 1 (Monday)') &&
    weekdayDays.some((d) => d.key === 'tuesday' && d.label === 'Day 2 (Tuesday)')
)
assert(
  'rest day has Rest focus',
  weekdaySnap.items.some(
    (i) => i.type === 'workout' && i.workoutDay === 'wednesday' && i.focus === 'Rest day'
  )
)

// Fixed IST Monday 2026-08-03 12:00 UTC = evening IST Monday
const istMonday = new Date('2026-08-03T06:30:00.000Z')
assert(
  'suggests monday for IST Monday on weekday plan',
  suggestedWorkoutDayKey(weekdayDays, istMonday) === 'monday'
)

const dayNPlan: Plan = {
  ...planV1,
  id: 'plan-day-n',
  workout_plan: `Day 1 — Push
Main Workout
- Bench 4x8

Day 2 — Pull
Main Workout
- Row 4x8

Day 3 — Legs
Main Workout
- Squat 4x5`,
}
const dayNDays = buildTrackerSnapshot(dayNPlan).workoutDays ?? []
assert(
  'Day 1 plan infers Monday so today (Monday) maps to day-1',
  suggestedWorkoutDayKey(dayNDays, istMonday) === 'day-1'
)
assert(
  'maps bare Day N labels via coaching day-in-week',
  suggestedWorkoutDayKey(
    [
      { key: 'day-1', label: 'Day 1 (Monday)', calendarAligned: false },
      { key: 'day-2', label: 'Day 2 (Tuesday)', calendarAligned: false },
    ],
    istMonday,
    { coachingDayInWeek: 2 }
  ) === 'day-2'
)
assert(
  'rolling Day N plan uses coaching day not IST calendar on start mid-week',
  suggestedWorkoutDayKey(
    [
      { key: 'day-1', label: 'Day 1 (Monday)', calendarAligned: false },
      { key: 'day-2', label: 'Day 2 (Tuesday)', calendarAligned: false },
      { key: 'day-3', label: 'Day 3 (Wednesday)', calendarAligned: false },
    ],
    new Date('2026-08-06T06:30:00.000Z'),
    { coachingDayInWeek: 1 }
  ) === 'day-1'
)
assert(
  'remaps day-1 selection onto monday key',
  remapWorkoutDayKey('day-1', [{ key: 'monday', label: 'Day 1' }]) === 'monday'
)
assert(
  'remaps monday selection onto day-1 key',
  remapWorkoutDayKey('monday', [{ key: 'day-1', label: 'Day 1' }]) === 'day-1'
)

assert(
  'formats plan prose headers with weekdays',
  formatPlanDayHeadersForClient('Monday — Push\nBench 4x8\n\nDay 2 (Wednesday) — Pull\nRow 4x8\n\nDay 3 — Rest') ===
    'Day 1 (Monday) — Push\nBench 4x8\n\nDay 2 (Wednesday) — Pull\nRow 4x8\n\nDay 3 (Wednesday) — Rest'
)

// AI plan style forbids hyphens and writes "6 to 8" — must parse as training, not Rest.
const toRangePlan: Plan = {
  ...planV1,
  id: 'plan-to-ranges',
  workout_plan: `Day 1 — Lower Power
Barbell Back Squat: 4 sets x 6 to 8 reps
Romanian Deadlift: 3 sets x 8 to 10 reps
Leg Press: 3 sets of 10 to 12 reps

Day 2 — Upper Push
Bench Press: 4 sets x 6 to 8 reps
Overhead Press: 3 sets x 8 to 10 reps

Day 3 — Rest
`,
}
const toRangeSnap = buildTrackerSnapshot(toRangePlan, null, tuesday)
const toRangeDay1 = toRangeSnap.items.find(
  (i) => i.type === 'workout' && i.workoutDay === 'day-1'
)
const toRangeDay3 = toRangeSnap.items.find(
  (i) => i.type === 'workout' && i.workoutDay === 'day-3'
)
assert(
  'parses AI "N to M" rep ranges as real Lower Power session',
  toRangeDay1?.type === 'workout' &&
    toRangeDay1.focus !== 'Rest day' &&
    toRangeDay1.exercises.length >= 3 &&
    toRangeDay1.exercises.some((ex) => /squat/i.test(ex.name) && ex.targetReps === '6-8')
)
assert(
  'parses "sets of N to M" format',
  toRangeDay1?.type === 'workout' &&
    toRangeDay1.exercises.some((ex) => /leg press/i.test(ex.name) && ex.targetReps === '10-12')
)
assert(
  'still marks explicit Rest day as rest',
  toRangeDay3?.type === 'workout' && toRangeDay3.focus === 'Rest day'
)
assert(
  'does not mark Upper Push as rest when using to-ranges',
  toRangeSnap.items.some(
    (i) =>
      i.type === 'workout' &&
      i.workoutDay === 'day-2' &&
      i.focus !== 'Rest day' &&
      i.exercises.length >= 2
  )
)

// Weekday headers + per-day Post-Workout must NOT pull Tuesday's lifts into Monday cooldown.
const weekdayPostWorkoutPlan: Plan = {
  ...planV1,
  id: 'plan-weekday-post-workout',
  workout_plan: `Monday — Lower Strength
Warm-up
- Bodyweight squat 2x10

Main Workout
- Barbell Back Squat: 4 sets x 6 reps
- Romanian Deadlift: 3 sets x 8 reps

Post-Workout
- Hip Flexor Stretch: 2x30s
- Couch Stretch: 2x30s each side

Tuesday — Upper Push
Warm-up
- Arm circles 2x15

Main Workout
- Barbell Bench Press: 4 sets x 6 reps
- Overhead Press: 3 sets x 8 reps

Post-Workout
- Chest Opener: 2x30s
- Doorway Stretch: 2x30s
`,
}
const postWorkoutSnap = buildTrackerSnapshot(weekdayPostWorkoutPlan)
const mondayWorkout = postWorkoutSnap.items.find(
  (i) => i.type === 'workout' && (i.workoutDay === 'monday' || i.dayLabel === 'Monday')
)
const tuesdayWorkout = postWorkoutSnap.items.find(
  (i) => i.type === 'workout' && (i.workoutDay === 'tuesday' || i.dayLabel === 'Tuesday')
)
assert(
  'weekday plan parses Monday and Tuesday workouts',
  mondayWorkout?.type === 'workout' && tuesdayWorkout?.type === 'workout'
)
const mondayCooldown =
  mondayWorkout?.type === 'workout'
    ? mondayWorkout.phases.find((p) => p.phase === 'cooldown')?.exercises ?? []
    : []
assert(
  'Monday Post-Workout keeps stretches only',
  mondayCooldown.some((ex) => /hip flexor|couch stretch/i.test(ex.name)) &&
    !mondayCooldown.some((ex) => /bench|overhead press/i.test(ex.name))
)
assert(
  'Monday Post-Workout does not include shared next-day compounds',
  !mondayCooldown.some((ex) => /shared/i.test(ex.id) && /bench|press|squat/i.test(ex.name))
)
assert(
  'Tuesday Post-Workout keeps its own stretches',
  tuesdayWorkout?.type === 'workout' &&
    (tuesdayWorkout.phases.find((p) => p.phase === 'cooldown')?.exercises ?? []).some((ex) =>
      /chest opener|doorway/i.test(ex.name)
    )
)

if (mondayWorkout?.type === 'workout') {
  const completion: Record<string, { completed: boolean }> = {}
  for (const ex of mondayWorkout.exercises) {
    if (ex.phase !== 'cooldown') completion[ex.id] = { completed: true }
  }
  const current = getCurrentExercise(mondayWorkout.exercises, completion)
  assert(
    'after Monday main work, current exercise is a stretch (not Tuesday lift)',
    Boolean(current && /stretch|opener/i.test(current.name) && current.phase === 'cooldown')
  )
  assert(
    'after Monday main work, current is not a next-day compound',
    Boolean(current && !/bench|overhead press/i.test(current.name))
  )
}

{
  const weekdayHeaderPlan: Plan = {
    ...planV1,
    workout_plan: `Day 4 (Thursday): Lower Hypertrophy and Core Density
Lower
Goblet Squat: 4 sets x 10
Romanian Deadlift: 3 sets x 8
Core endurance for the full race effort
Hanging Knee Raise: 3 sets x 12`,
  }
  const snap = buildTrackerSnapshot(weekdayHeaderPlan)
  const workout = snap.items.find((i) => i.type === 'workout')
  const names = workout?.type === 'workout' ? workout.exercises.map((ex) => ex.name) : []
  assert(
    'Day N (Weekday) header is not stored as an exercise name',
    !names.some((name) => /day 4|thursday|lower hypertrophy/i.test(name))
  )
  assert(
    'muscle-group-only line Lower is not an exercise',
    !names.some((name) => /^lower$/i.test(name.trim()))
  )
  assert(
    'purpose sentence is not used as the exercise name',
    !names.some((name) => /core endurance for the full race/i.test(name))
  )
  assert(
    'real lifts still parse under Day N (Weekday) headers',
    names.some((name) => /goblet squat/i.test(name)) && names.some((name) => /hanging knee raise/i.test(name))
  )
}

{
  const coachingCuePlan: Plan = {
    ...planV1,
    workout_plan: `Day 1 (Monday): Lower Power
Goblet Squat: 3 sets x 8
Focus on the squat and RDL today — these are your strength anchors. Keep the tempo controlled on the way down (2-3s). Rest 20 seconds
Romanian Deadlift: 3 sets x 8
Plank: 45 seconds`,
  }
  const coachingNames = (buildTrackerSnapshot(coachingCuePlan).items.find((i) => i.type === 'workout') as
    | { exercises: { name: string }[] }
    | undefined)?.exercises.map((ex) => ex.name) ?? []
  assert(
    'coaching tempo sentence is not stored as an exercise',
    !coachingNames.some((name) => /focus on the squat|strength anchors|tempo controlled/i.test(name))
  )
  assert(
    'real lifts still parse next to coaching prose',
    coachingNames.some((name) => /goblet squat/i.test(name)) &&
      coachingNames.some((name) => /romanian deadlift/i.test(name)) &&
      coachingNames.some((name) => /^plank$/i.test(name))
  )
}

{
  const leakedSectionsPlan: Plan = {
    ...planV1,
    id: 'plan-leaked-sections',
    workout_plan: `Day 1 (Monday): Lower Power
Warm-up:
- Arm circles 2x15
- Bodyweight squat 2x10
- Goblet Squat: 3 sets x 8 reps

Main Workout:
- Romanian Deadlift: 3 sets x 8 reps

Post-Workout:
- Tricep Rope Pushdown: 3 sets x 12 reps
- Hip Flexor Stretch: 2x30s
`,
  }
  const leakedSnap = buildTrackerSnapshot(leakedSectionsPlan)
  const leakedWorkout = leakedSnap.items.find((i) => i.type === 'workout')
  const leakedWarm =
    leakedWorkout?.type === 'workout'
      ? leakedWorkout.phases.find((p) => p.phase === 'warmup')?.exercises ?? []
      : []
  const leakedMain =
    leakedWorkout?.type === 'workout'
      ? leakedWorkout.phases.find((p) => p.phase === 'main')?.exercises ?? []
      : []
  const leakedCool =
    leakedWorkout?.type === 'workout'
      ? leakedWorkout.phases.find((p) => p.phase === 'cooldown')?.exercises ?? []
      : []
  assert(
    'working squat in Warm-up is rehomed to Main Workout',
    leakedMain.some((ex) => /goblet squat/i.test(ex.name)) &&
      !leakedWarm.some((ex) => /goblet squat/i.test(ex.name))
  )
  assert(
    'light bodyweight squat stays in Warm-up',
    leakedWarm.some((ex) => /bodyweight squat/i.test(ex.name))
  )
  assert(
    'arm work does not stay on a lower day',
    !leakedMain.some((ex) => /pushdown/i.test(ex.name)) &&
      !leakedCool.some((ex) => /pushdown/i.test(ex.name)) &&
      !(leakedWorkout?.type === 'workout' && leakedWorkout.exercises.some((ex) => /pushdown/i.test(ex.name)))
  )
  assert(
    'stretches stay in Post-Workout',
    leakedCool.some((ex) => /hip flexor/i.test(ex.name))
  )
  assert(
    'RDL stays in Main Workout',
    leakedMain.some((ex) => /romanian deadlift/i.test(ex.name))
  )
}

{
  const walkingPlan: Plan = {
    ...planV1,
    workout_plan: `Day 1 (Monday) — Lower
Warm-up
Walking: 3 sets x 15 min

Main Workout
Barbell Back Squat: 4 sets x 6 reps`,
  }
  const walkingSnap = buildTrackerSnapshot(walkingPlan)
  const walkingWorkout = walkingSnap.items.find((i) => i.type === 'workout')
  const walkingEx =
    walkingWorkout?.type === 'workout'
      ? walkingWorkout.exercises.find((ex) => /walk/i.test(ex.name))
      : undefined
  assert('walking is a single timed session not multi-set strength', walkingEx?.targetSets === 1)
  assert('walking duration preserved', walkingEx?.targetReps === '15 min')
}

{
  const spacedPhasePlan: Plan = {
    ...planV1,
    workout_plan: `Day 1 (Monday): Lower Body Power

Warm up:
5 minutes easy walk or cycle
Bodyweight squats: 2 sets x 10 reps

Main Workout:
Barbell Back Squat: 3 sets x 10 reps
Dumbbell Romanian Deadlift: 3 sets x 12 reps
Leg Press: 2 sets x 15 reps
Walking Lunges: 2 sets x 10 reps each leg
Plank: 2 sets x 30 to 45 seconds

Post Workout:
Quad stretch: 30 seconds each leg
Hamstring stretch: 30 seconds each leg
`,
  }
  const spacedSnap = buildTrackerSnapshot(spacedPhasePlan)
  const spacedWorkout = spacedSnap.items.find((i) => i.type === 'workout')
  const phases =
    spacedWorkout?.type === 'workout' ? spacedWorkout.phases : []
  const warmupNames = (phases.find((p) => p.phase === 'warmup')?.exercises ?? []).map((e) => e.name)
  const mainNames = (phases.find((p) => p.phase === 'main')?.exercises ?? []).map((e) => e.name)
  const coolNames = (phases.find((p) => p.phase === 'cooldown')?.exercises ?? []).map((e) => e.name)
  assert(
    'Warm up: header is warmup not default cardio dump',
    warmupNames.some((n) => /walk|cycle/i.test(n)) &&
      warmupNames.some((n) => /squat/i.test(n)) &&
      !warmupNames.some((n) => /arm circles/i.test(n))
  )
  assert(
    'Main Workout keeps compounds only',
    mainNames.some((n) => /back squat/i.test(n)) &&
      mainNames.some((n) => /leg press/i.test(n)) &&
      !mainNames.some((n) => /stretch/i.test(n)) &&
      !mainNames.some((n) => /easy walk/i.test(n))
  )
  assert(
    'Post Workout stretches are cooldown',
    coolNames.some((n) => /quad stretch/i.test(n)) && coolNames.some((n) => /hamstring/i.test(n))
  )
  const lunge = spacedWorkout?.type === 'workout'
    ? spacedWorkout.exercises.find((e) => /lunge/i.test(e.name))
    : undefined
  assert('each-leg sets x reps still parse as a lift', (lunge?.targetSets ?? 0) >= 2)
}

{
  const altNamePlan: Plan = {
    ...planV1,
    workout_plan: `Day 1 (Monday): Full Body Strength and Skill

Warm up:
5 minutes easy walk or cycle

Main Workout:
Trap Bar Deadlift (or Barbell Deadlift): 3 sets x 8 reps
Lat Pulldown (Close Grip or Neutral Grip): 2 sets x 10 reps
Cable Tricep Pushdown (Rope or Straight Bar): 2 sets x 12 reps
Bulgarian Split Squat (bodyweight or light dumbbell): 3 sets x 10 reps
Walking Lunge: 2 sets x 20 reps total

Post Workout:
Quad stretch: 30 seconds each leg
`,
  }
  const altSnap = buildTrackerSnapshot(altNamePlan)
  const altWorkout = altSnap.items.find((i) => i.type === 'workout')
  const altMain =
    altWorkout?.type === 'workout'
      ? (altWorkout.phases.find((p) => p.phase === 'main')?.exercises ?? []).map((e) => e.name)
      : []
  assert(
    'parenthetical or-alternative compounds stay in Main',
    altMain.some((n) => /trap bar deadlift/i.test(n)) &&
      altMain.some((n) => /lat pulldown/i.test(n)) &&
      altMain.some((n) => /tricep pushdown/i.test(n)) &&
      altMain.some((n) => /bulgarian split squat/i.test(n))
  )
  const totalLunge =
    altWorkout?.type === 'workout'
      ? altWorkout.exercises.find((e) => /walking lunge/i.test(e.name))
      : undefined
  assert('reps total still parses as a lift', (totalLunge?.targetSets ?? 0) === 2)
}

{
  const sameLinePlan: Plan = {
    ...planV1,
    workout_plan: `Day 1 (Monday): Lower Power

Warm up:
5 minutes easy walk or cycle

Main Workout:
Barbell Back Squat: 3 sets x 10 reps. Keep your chest up, knees tracking over your toes.
Walking Dumbbell Lunges: 2 sets x 10 reps per leg. Step forward and stay upright.
Plank with Shoulder Tap: 3 sets x 20 taps (10 each side)
Mountain Climbers (controlled, no jumping): 3 sets x 30 seconds
Goblet Squat (light dumbbell): 12 reps
Chest opener: 30 to 45 seconds

Post Workout:
Quad stretch: 30 seconds each leg
`,
  }
  const sameSnap = buildTrackerSnapshot(sameLinePlan)
  const sameWorkout = sameSnap.items.find((i) => i.type === 'workout')
  const sameMain =
    sameWorkout?.type === 'workout'
      ? (sameWorkout.phases.find((p) => p.phase === 'main')?.exercises ?? []).map((e) => e.name)
      : []
  const squat =
    sameWorkout?.type === 'workout'
      ? sameWorkout.exercises.find((e) => /barbell back squat/i.test(e.name))
      : undefined
  assert(
    'same-line coaching after sets x reps still keeps the squat',
    sameMain.some((n) => /barbell back squat/i.test(n))
  )
  assert(
    'same-line how-to is kept under the exercise',
    /keep your chest up/i.test(squat?.notes ?? '')
  )
  assert(
    'same-line coaching keeps walking lunges',
    sameMain.some((n) => /walking dumbbell lunges/i.test(n))
  )
  assert(
    'plank with taps is a main lift',
    sameMain.some((n) => /plank with shoulder tap/i.test(n))
  )
  assert(
    'parenthetical controlled cue does not drop mountain climbers',
    sameMain.some((n) => /mountain climbers/i.test(n))
  )
  assert(
    'reps-only circuit line is a lift not the whole sentence',
    sameMain.some((n) => /^goblet squat$/i.test(n))
  )
  const opener =
    sameWorkout?.type === 'workout'
      ? sameWorkout.exercises.find((e) => /chest opener/i.test(e.name))
      : undefined
  assert('timed stretch range 30 to 45 seconds parses', Boolean(opener) && /30-45/.test(String(opener?.targetReps)))
}

{
  const enduranceCuePlan: Plan = {
    ...planV1,
    workout_plan: `Day 1 (Monday): Lower Hypertrophy

Warm up:
Light dumbbell bench press, 2 sets x 8 reps with just the movement

Main Workout:
Goblet Squat: 3 sets x 15 reps. Hold a dumbbell at your chest. Higher reps today to build muscle endurance and really feel the burn.
Barbell Romanian Deadlift: 3 sets x 10 reps.

Post Workout:
Quad stretch: 30 seconds each leg
`,
  }
  const enduranceSnap = buildTrackerSnapshot(enduranceCuePlan)
  const enduranceWorkout = enduranceSnap.items.find((i) => i.type === 'workout')
  const enduranceMain =
    enduranceWorkout?.type === 'workout'
      ? (enduranceWorkout.phases.find((p) => p.phase === 'main')?.exercises ?? []).map((e) => e.name)
      : []
  const enduranceWarm =
    enduranceWorkout?.type === 'workout'
      ? (enduranceWorkout.phases.find((p) => p.phase === 'warmup')?.exercises ?? []).map((e) => e.name)
      : []
  assert(
    'same-line endurance cue does not drop goblet squat',
    enduranceMain.some((n) => /goblet squat/i.test(n))
  )
  assert(
    'a chest press does not stay on a lower day',
    !enduranceMain.some((n) => /bench|light dumbbell/i.test(n)) &&
      !enduranceWarm.some((n) => /bench|light dumbbell/i.test(n)) &&
      !(enduranceWorkout?.type === 'workout' &&
        enduranceWorkout.exercises.some((ex) => /bench|light dumbbell/i.test(ex.name)))
  )
}

{
  const macroPlan: Plan = {
    ...planV1,
    nutrition_plan: `Day 1 (Monday)
Breakfast
Oats and eggs (P: 28g | C: 45g | F: 12g | ~420 kcal)

Lunch
Chicken rice (P: 40g | C: 55g | F: 10g | ~520 kcal)`,
  }
  const macroSnap = buildTrackerSnapshot(macroPlan)
  const breakfast = macroSnap.items.find(
    (i) => i.type === 'meal' && i.title === 'Breakfast'
  )
  assert(
    'parses parenthetical meal macro line',
    breakfast?.type === 'meal' &&
      breakfast.macros?.calories === 420 &&
      breakfast.macros?.protein === 28
  )
}

{
  const dupPlan: Plan = {
    ...planV1,
    workout_plan: `Day 1 (Monday) — Upper
Bench press 4x8
Row 4x8
Incline press 3x10
Pulldown 3x12

Monday — Upper
Bench press 4x8
Row 4x8

Day 2 (Tuesday) — Lower
Squat 5x5
RDL 4x8
Lunge 3x10
Calf raise 3x15
`,
  }
  const dupSnap = buildTrackerSnapshot(dupPlan)
  const keys = (dupSnap.workoutDays ?? []).map((d) => d.key)
  assert('duplicate Day 1 / Monday headers collapse to one picker day', keys.length === 2)
  assert('duplicate headers keep monday key once', keys.filter((k) => k === 'monday').length === 1)
}

{
  const nightShiftPlan: Plan = {
    ...planV1,
    nutrition_plan: `Day 1 (Monday)

Post shift breakfast (around 7am, after you finish work):
2 parathas with curd and chai.

Pre shift dinner (around 8pm, before you head to the hospital):
Rice, dal tadka, and sabzi.

Mid shift snack (around 2am at the canteen):
2 bananas and biscuits.

Evening snack (calorie fill): 2 rotis, dal, banana.
Daily Total: P: 66g | C: 288g | F: 66g | ~2390 kcal`,
  }
  const nightSnap = buildTrackerSnapshot(nightShiftPlan)
  const nightMeals = nightSnap.items.filter((i) => i.type === 'meal')
  const titles = nightMeals.map((i) => (i.type === 'meal' ? i.title : '')).join(', ')
  assert(
    'parses Post shift breakfast',
    nightMeals.some((i) => i.type === 'meal' && /breakfast/i.test(i.title) && /paratha/i.test(i.foods))
  )
  assert(
    'parses Pre shift dinner',
    nightMeals.some((i) => i.type === 'meal' && /dinner/i.test(i.title) && /dal/i.test(i.foods))
  )
  assert(
    'parses Mid shift snack',
    nightMeals.some((i) => i.type === 'meal' && /snack/i.test(i.title) && /banana/i.test(i.foods))
  )
  assert(`night-shift day has 3+ tracker meals (${titles})`, nightMeals.length >= 3)
}

{
  // Sonali: chart had snacks but tracker dropped them — "Snacks" / "Snack option"
  // must parse as meal headers, not only singular "Snack".
  const sonaliSnackPlan: Plan = {
    ...planV1,
    nutrition_plan: `Day 1 (Monday)
Breakfast 10:00: 2 boiled eggs with poha
Lunch 13:00: 2 rotis with dal
Snacks 17:00: homemade bhel and fruit
Dinner 20:30: rice with dal

Day 2 (Tuesday)
Breakfast 10:00: upma
Lunch 13:00: roti dal
Snack option 17:00: Maggi with chana
Dinner 20:30: jawari bhakri`,
  }
  const sonaliSnap = buildTrackerSnapshot(sonaliSnackPlan)
  const mon = sonaliSnap.items.filter((i) => i.type === 'meal' && i.dietDay === 'monday')
  const tue = sonaliSnap.items.filter((i) => i.type === 'meal' && i.dietDay === 'tuesday')
  assert(
    'parses plural Snacks as a meal card',
    mon.length === 4 &&
      mon.some((i) => i.type === 'meal' && /^snacks?$/i.test(i.title) && /bhel/i.test(i.foods))
  )
  assert(
    'parses Snack option as a meal card',
    tue.length === 4 &&
      tue.some((i) => i.type === 'meal' && /snack/i.test(i.title) && /maggi/i.test(i.foods))
  )
}

{
  const aroundPlan: Plan = {
    ...planV1,
    nutrition_plan: `Day 1 (Monday)

Post shift breakfast around 7am:
2 parathas with curd and chai.

Afternoon snack around 2pm (after waking):
1 banana.

Pre shift dinner around 8pm:
Rice, dal tadka, and sabzi.

Mid shift snack around 2am:
2 bananas and biscuits.

Late shift meal around 5am:
1 bowl of poha.`,
  }
  const aroundSnap = buildTrackerSnapshot(aroundPlan)
  const aroundMeals = aroundSnap.items.filter((i) => i.type === 'meal')
  const aroundTitles = aroundMeals.map((i) => (i.type === 'meal' ? i.title : '')).join(', ')
  assert(
    `parses "around 7am" night-shift headers (${aroundTitles})`,
    aroundMeals.length >= 4 &&
      aroundMeals.some((i) => i.type === 'meal' && /breakfast/i.test(i.title) && /paratha/i.test(i.foods)) &&
      aroundMeals.some((i) => i.type === 'meal' && /dinner/i.test(i.title) && /dal/i.test(i.foods)) &&
      aroundMeals.some((i) => i.type === 'meal' && /meal/i.test(i.title) && /poha/i.test(i.foods))
  )
}

{
  const mealPrefixPlan: Plan = {
    ...planV1,
    nutrition_plan: `Calories: 3091
Protein: 90g

Meal: Day 1 (Monday)

Breakfast (8:00 AM)
Poha from the mess.
Lunch (1:00 PM)
Rice and dal.
Dinner (8:00 PM)
Roti and sabzi.

Day 2 (Tuesday)

Breakfast (8:00 AM)
Bread with peanut butter.
Lunch (1:00 PM)
Rice and dal.
Dinner (8:00 PM)
Roti and soya.`,
  }
  const mealPrefixSnap = buildTrackerSnapshot(mealPrefixPlan)
  const keys = (mealPrefixSnap.dietDays ?? []).map((d) => d.key)
  assert(
    'Meal: Day 1 header still yields 2 unique diet days',
    keys.length === 2 && keys.includes('monday') && keys.includes('tuesday')
  )
}

{
  const coachTypedPlan: Plan = {
    ...planV1,
    nutrition_plan: `Day 7 (Sunday)
4 eggs, oats, and fruit
Rice, dal, and curd for lunch
Roti and paneer at night

Day 2 (Tuesday)
Poha in the morning
Chicken rice bowl
Fish curry and sabzi`,
  }
  const coachSnap = buildTrackerSnapshot(coachTypedPlan)
  const sundayMeals = coachSnap.items.filter((i) => i.type === 'meal' && i.dietDay === 'sunday')
  const tuesdayMeals = coachSnap.items.filter((i) => i.type === 'meal' && i.dietDay === 'tuesday')
  assert(
    'keeps coach-typed diet days without Breakfast/Lunch headers',
    (coachSnap.dietDays?.length ?? 0) === 2 && sundayMeals.length === 1 && tuesdayMeals.length === 1
  )
  assert(
    'coach-typed day body becomes a loggable meal',
    sundayMeals.some((m) => m.type === 'meal' && /oats/i.test(m.foods))
  )
  const sunday = new Date('2026-09-06T08:00:00+05:30')
  assert(
    'suggests Sunday diet day from Day 7 (Sunday) label',
    resolveSuggestedDayKey(coachSnap.dietDays ?? [], sunday) === 'sunday'
  )
}

{
  const spacedTimePlan: Plan = {
    ...planV1,
    nutrition_plan: `Day 1 (Monday)

9:00 AM Breakfast
Poha and curd

1:30 PM Lunch
Rice and dal

5:00 PM Snack + Whey
Apple and whey

8:00 PM Dinner
Roti and paneer`,
  }
  const spacedSnap = buildTrackerSnapshot(spacedTimePlan)
  const spaced = spacedSnap.items.filter((i) => i.type === 'meal')
  const spacedTitles = spaced.map((i) => (i.type === 'meal' ? i.title : '')).join(', ')
  assert(
    `space-separated time headers split the day (${spacedTitles})`,
    spaced.length >= 4 &&
      spaced.some((i) => i.type === 'meal' && /breakfast/i.test(i.title) && /poha/i.test(i.foods)) &&
      spaced.some((i) => i.type === 'meal' && /dinner/i.test(i.title) && /paneer/i.test(i.foods)) &&
      !spaced.some((i) => i.type === 'meal' && i.title === 'Meals')
  )
}

{
  const timeFirstPlan: Plan = {
    ...planV1,
    nutrition_plan: `DAY 1 — MONDAY

9:00 AM – BREAKFAST
4 whole eggs scrambled
2 slices bread

11:00 AM – MID-MORNING
250ml milk

1:00 PM – LUNCH
3 rotis and chicken

4:00 PM – EVENING SNACK
2 boiled eggs

6:00 PM – POST-WORKOUT
2 bananas

8:00 PM – DINNER
Rice, dal, and chicken

10:00 PM – BEFORE BED
250ml milk

5:30–7:00 AM – Workout
Do not log this as a meal

DAY 2 — TUESDAY

9:00 AM — BREAKFAST
Poha and curd

1:30 PM — LUNCH
Rice and dal`,
  }
  const timeSnap = buildTrackerSnapshot(timeFirstPlan)
  const monday = timeSnap.items.filter((i) => i.type === 'meal' && i.dietDay === 'monday')
  const tuesday = timeSnap.items.filter((i) => i.type === 'meal' && i.dietDay === 'tuesday')
  const mondayTitles = monday.map((i) => (i.type === 'meal' ? i.title : '')).join(', ')
  assert(
    `time-first headers split Monday into meals (${mondayTitles})`,
    monday.length >= 6 &&
      monday.some((i) => i.type === 'meal' && /breakfast/i.test(i.title) && /eggs/i.test(i.foods)) &&
      monday.some((i) => i.type === 'meal' && /lunch/i.test(i.title) && /roti/i.test(i.foods)) &&
      monday.some((i) => i.type === 'meal' && /dinner/i.test(i.title) && /dal/i.test(i.foods)) &&
      monday.some((i) => i.type === 'meal' && /before bed/i.test(i.title) && /milk/i.test(i.foods))
  )
  assert('time-first Tuesday has breakfast + lunch', tuesday.length >= 2)
  assert(
    'workout time block is not a meal',
    !monday.some((i) => i.type === 'meal' && /workout/i.test(i.title) && !/pre|post/i.test(i.title))
  )
}

{
  const numberedPlan: Plan = {
    ...planV1,
    nutrition_plan: `DAY 1 — MONDAY

MEAL 1 — BREAKFAST
Oats with whey

MEAL 2 — LUNCH
Dal + roti + sabzi

MEAL 3 — EVENING / PRE-WORKOUT
Moong dal chilla

MEAL 4 — DINNER
Soya and salad`,
  }
  const numberedSnap = buildTrackerSnapshot(numberedPlan)
  const numbered = numberedSnap.items.filter((i) => i.type === 'meal')
  const titles = numbered.map((i) => (i.type === 'meal' ? i.title : '')).join(', ')
  assert(
    `MEAL N headers split one day (${titles})`,
    numbered.length >= 4 &&
      numbered.some((i) => i.type === 'meal' && /breakfast/i.test(i.title) && /oats/i.test(i.foods)) &&
      numbered.some((i) => i.type === 'meal' && /lunch/i.test(i.title) && /dal/i.test(i.foods)) &&
      numbered.some((i) => i.type === 'meal' && /dinner/i.test(i.title) && /soya/i.test(i.foods))
  )
}

{
  const dashTimePlan: Plan = {
    ...planV1,
    nutrition_plan: `DAY 1

Breakfast — Around 8:00 AM
3 whole eggs scrambled
2 medium rotis

Lunch — Around 1:00 PM
2 rotis and dal

Evening Snack — Around 5:00 PM / Post Workout
1 protein bar

Dinner — Around 8:30 PM
150g grilled chicken

Before Sleep
200ml milk and dry fruits`,
  }
  const dashSnap = buildTrackerSnapshot(dashTimePlan)
  const dashMeals = dashSnap.items.filter((i) => i.type === 'meal')
  const dashTitles = dashMeals.map((i) => (i.type === 'meal' ? i.title : '')).join(', ')
  assert(
    `dash times and Before Sleep split the day (${dashTitles})`,
    dashMeals.length >= 5 &&
      dashMeals.some((i) => i.type === 'meal' && /breakfast/i.test(i.title) && /eggs/i.test(i.foods)) &&
      dashMeals.some((i) => i.type === 'meal' && /dinner/i.test(i.title) && /chicken/i.test(i.foods)) &&
      dashMeals.some((i) => i.type === 'meal' && /before sleep/i.test(i.title) && /milk/i.test(i.foods))
  )
}

{
  const demoDietWithBullets = `DEMO DIET — ~2200 kcal (view only)

Daily targets: 2200 kcal · 160g protein · 220g carbs · 65g fat

Monday–Friday
- Breakfast: Poha with peanuts + 2 eggs
- Lunch: 150g chicken, 2 roti, dal, salad
- Snack: Greek yogurt + fruit
- Dinner: Rice, dal tadka, sabzi, paneer 80g

Saturday–Sunday
- Breakfast: Besan chilla + curd
- Lunch: Rajma rice + salad
- Dinner: Same as weekday dinner, skip paneer if full

Water: 3–4 litres. No whey. This plan is a sample so visitors can smoke the app.`
  const demoSnap = buildTrackerSnapshot({
    ...planV1,
    nutrition_plan: demoDietWithBullets,
  })
  const weekdayMeals = demoSnap.items.filter((i) => i.type === 'meal' && i.dietDay === 'monday')
  const weekendMeals = demoSnap.items.filter((i) => i.type === 'meal' && i.dietDay === 'saturday')
  const weekdayTitles = weekdayMeals.map((i) => (i.type === 'meal' ? i.title : '')).join(', ')
  assert(
    `demo diet bullets split weekday meals (${weekdayTitles})`,
    weekdayMeals.length >= 4 &&
      weekdayMeals.some((i) => i.type === 'meal' && /breakfast/i.test(i.title) && /poha/i.test(i.foods)) &&
      weekdayMeals.some((i) => i.type === 'meal' && /lunch/i.test(i.title) && /chicken/i.test(i.foods)) &&
      weekdayMeals.some((i) => i.type === 'meal' && /snack/i.test(i.title) && /yogurt/i.test(i.foods)) &&
      weekdayMeals.some((i) => i.type === 'meal' && /dinner/i.test(i.title) && /paneer/i.test(i.foods)) &&
      !weekdayMeals.some((i) => i.type === 'meal' && i.title === 'Meals')
  )
  assert(
    'demo diet bullets split weekend meals',
    weekendMeals.length >= 3 &&
      weekendMeals.some((i) => i.type === 'meal' && /breakfast/i.test(i.title) && /chilla/i.test(i.foods)) &&
      !weekendMeals.some((i) => i.type === 'meal' && i.title === 'Meals')
  )
}

{
  // WEEKLY SPLIT outlines used to become monday/tuesday keys with only shared
  // warmups, stealing the day picker from real Day N sessions that have mains.
  const splitOutlinePlan: Plan = {
    ...planV1,
    id: 'plan-split-outline',
    workout_plan: `WEEKLY SPLIT

Monday — Chest + Biceps
Tuesday — Back + Triceps
Wednesday — Quads
Sunday — Full Rest

BEFORE EVERY WORKOUT
• 5 min brisk walk
• Arm circles 10 each way
• Bodyweight squats 10

DAY 1 — CHEST + BICEPS
1. Incline Press — 3×8-12
2. Flat Dumbbell Press — 3×8-12
3. Cable Curl — 3×10-15

DAY 2 — BACK + TRICEPS
1. Lat Pulldown — 3×8-12
2. Chest Supported Row — 3×8-12
3. Triceps Pushdown — 3×10-15

DAY 3 — QUADS
1. Hack Squat — 3×8-12
2. Leg Extension — 3×12-15`,
  }
  const outlineSnap = buildTrackerSnapshot(splitOutlinePlan)
  const outlineWorkouts = outlineSnap.items.filter((i) => i.type === 'workout')
  const outlineKeys = outlineWorkouts
    .map((i) => (i.type === 'workout' ? i.workoutDay : null))
    .filter(Boolean)
  assert(
    'split outline does not create weekday warmup-only days',
    outlineWorkouts.every(
      (i) =>
        i.type !== 'workout' ||
        !['monday', 'tuesday', 'wednesday'].includes(i.workoutDay ?? '') ||
        i.exercises.length === 0
    ) && !outlineKeys.includes('monday') && !outlineKeys.includes('tuesday')
  )
  const day1 = outlineWorkouts.find((i) => i.type === 'workout' && i.workoutDay === 'day-1')
  assert(
    'split outline Day 1 keeps main lifts',
    day1?.type === 'workout' &&
      (day1.phases.find((p) => p.phase === 'main')?.exercises.length ?? 0) >= 2 &&
      day1.exercises.some((ex) => /incline|press/i.test(ex.name))
  )
  const suggested = resolveSuggestedDayKey(outlineSnap.workoutDays ?? [], new Date('2026-09-14T12:00:00+05:30'))
  assert(
    `split outline suggests a Day N with mains (got ${suggested})`,
    suggested === 'day-1' ||
      (Boolean(suggested) &&
        outlineWorkouts.some(
          (i) =>
            i.type === 'workout' &&
            i.workoutDay === suggested &&
            (i.phases.find((p) => p.phase === 'main')?.exercises.length ?? 0) > 0
        ))
  )
}

{
  // Title-only remakes must not invent default-warmup-only tracker days.
  const titleOnlyPlan: Plan = {
    ...planV1,
    id: 'plan-title-only',
    workout_plan: `Day 1 (Monday): Push A Chest, shoulders, triceps
Day 2 (Tuesday): Pull A Back and biceps
Day 3 (Wednesday): Legs A Quads and hamstrings
Day 7 (Sunday): Active Recovery`,
  }
  const titleSnap = buildTrackerSnapshot(titleOnlyPlan)
  const titleWorkouts = titleSnap.items.filter((i) => i.type === 'workout')
  const warmupOnly = titleWorkouts.filter(
    (i) =>
      i.type === 'workout' &&
      i.exercises.length > 0 &&
      !(i.phases.find((p) => p.phase === 'main')?.exercises.length)
  )
  assert('title-only plan does not create warmup-only training days', warmupOnly.length === 0)
}

{
  assert('parser version rebuilds stored tracker days', TRACKER_PARSER_VERSION === 26)
  const liveDiet = `Day 3 (Wednesday)
Breakfast, 10:00
Have 60g oats.
(P: 25g | C: 75g | F: 22g | ~598 kcal)
Lunch, 14:00
Rice and chicken.
(P: 40g | C: 80g | F: 12g | ~600 kcal)
Snack
Fruit.
Dinner 22:15
Eggs.
Daily total: 1800 kcal`
  const liveWorkout = `Day 3 (Wednesday)
Leg Press: 3 sets x 10 to 12 reps
Stationary Bike: 1 set x 5 minutes
Quadriceps Stretch: 2 sets x 30 seconds each side`
  const liveSnap = buildTrackerSnapshot({
    id: 'plan-live-headers',
    version: 9,
    nutrition_plan: liveDiet,
    workout_plan: liveWorkout,
  } as Plan)
  const wedMeals = liveSnap.items.filter((item) => item.type === 'meal' && item.dietDay === 'wednesday')
  assert(
    'comma and clock meal headers stay separate',
    wedMeals.map((item) => item.title).join('|') === 'Breakfast|Lunch|Snack|Dinner'
  )
  const portionDiet = `Day 1 (Monday)
Breakfast, 22:35
4 eggs cooked as bhurji with oil.
Lunch, 13:45
Outside meal: 250g cooked rice and chicken curry.
Snack
2 cups chai.
Dinner, 22:30
4 medium rotis, 2 katoris varan, and 100g chicken curry from the family meal.
(P: 43g | C: 90g | F: 20g | ~709 kcal)
Daily Total: P: 150g | C: 365g | F: 80g | ~2781 kcal`
  const portionSnap = buildTrackerSnapshot({
    id: 'plan-portion-family-meal',
    version: 1,
    nutrition_plan: portionDiet,
    workout_plan: '',
  } as Plan)
  const monMeals = portionSnap.items.filter((item) => item.type === 'meal' && item.dietDay === 'monday')
  const monDinner = monMeals.find((item) => item.title === 'Dinner')
  assert(
    'portion lines with family meal keep Dinner (not Meal)',
    monMeals.map((item) => item.title).join('|') === 'Breakfast|Lunch|Snack|Dinner'
  )
  assert(
    'Dinner keeps roti foods and clock time',
    Boolean(monDinner && /roti/i.test(monDinner.foods) && monDinner.mealTime === '22:30')
  )
  assert(
    'Outside meal stays lunch food, not a Meal header',
    Boolean(monMeals.find((item) => item.title === 'Lunch' && /Outside meal:/i.test(item.foods)))
  )
  const wedWorkout = liveSnap.items.find((item) => item.type === 'workout' && item.workoutDay === 'wednesday')
  const names =
    wedWorkout && wedWorkout.type === 'workout' ? wedWorkout.exercises.map((exercise) => exercise.name) : []
  assert(
    'sets, timed cardio, and stretches stay in the workout',
    ['Leg Press', 'Stationary Bike', 'Quadriceps Stretch'].every((name) => names.includes(name))
  )
  const junkSnap = buildTrackerSnapshot({
    id: 'plan-junk-name',
    version: 1,
    workout_plan: `Day 1 (Monday)
4 sets x 5 reps
Leg Press: 4 sets x 5 reps`,
  } as Plan)
  const junkNames = junkSnap.items.flatMap((item) =>
    item.type === 'workout' ? item.exercises.map((exercise) => exercise.name) : []
  )
  assert('a bare prescription is not stored as an exercise name', !junkNames.includes('4 sets x 5 reps'))
  assert('the named lift next to a bare prescription still parses', junkNames.includes('Leg Press'))
}

{
  const compact = compactTrackerSnapshotForStorage(snapV1)
  const storedWorkout = compact.items.find((item) => item.type === 'workout')
  assert(
    'compact storage drops duplicated workout exercises',
    storedWorkout?.type === 'workout' &&
      storedWorkout.phases.length > 0 &&
      !('exercises' in storedWorkout)
  )
  const hydrated = hydrateTrackerSnapshot(compact)
  const live = snapV1.items.find((item) => item.type === 'workout')
  const restored = hydrated.items.find((item) => item.type === 'workout')
  assert(
    'hydrate restores exercise ids from phases',
    live?.type === 'workout' &&
      restored?.type === 'workout' &&
      restored.exercises.map((exercise) => exercise.id).join() ===
        live.exercises.map((exercise) => exercise.id).join()
  )
  const before = calculateTrackerScores(snapV1, {})
  const after = calculateTrackerScores(hydrated, {})
  assert('compact roundtrip keeps scores', JSON.stringify(before) === JSON.stringify(after))

  const loaded = {
    id: 'd1',
    client_id: 'c1',
    log_date: '2026-10-29',
    plan_id: 'plan-1',
    plan_version: 1,
    coaching_day: 1,
    coaching_week: 1,
    snapshot: snapV1,
    completion: {},
    scores: null,
    overall_percent: null,
    created_at: 't',
    updated_at: 't',
  }
  const tap = trackerCompletionWritePayload({
    loaded,
    current: loaded,
    completion: { water: { ml: 500 } },
    scores: before.scores,
    overall: before.overall,
    now: 'now',
  })
  assert('completion save does not rewrite snapshot', !('snapshot' in tap))

  const rebuilt = { ...loaded, snapshot: { ...snapV1, generatedAt: 'later' } }
  const aligned = trackerCompletionWritePayload({
    loaded,
    current: rebuilt,
    completion: {},
    scores: before.scores,
    overall: before.overall,
    now: 'now',
  })
  const stored = aligned.snapshot as { items?: Array<{ type?: string; exercises?: unknown }> } | undefined
  const storedAlignedWorkout = stored?.items?.find((item) => item.type === 'workout')
  assert(
    'plan change still writes compact snapshot',
    Boolean(stored) && storedAlignedWorkout != null && !('exercises' in storedAlignedWorkout)
  )
}

const fullerMondayDiet: Plan = {
  ...planV1,
  nutrition_plan: `Monday
Oats

Day 1 (Monday)
Breakfast
Idli and sambar

Lunch
Rice and dal

Dinner
Roti and paneer
`,
}
const fullerMondaySnap = buildTrackerSnapshot(fullerMondayDiet)
const dietFoods = fullerMondaySnap.items
  .filter((item) => item.type === 'meal')
  .map((item) => ('foods' in item ? item.foods : ''))
  .join('\n')
assert('a short Monday diet does not hide the full day', dietFoods.includes('Rice and dal'))
assert('the full Monday diet keeps later meals', dietFoods.includes('Roti and paneer'))

// Regression: AI refusals and empty workout shells must yield 0 parsed exercises so edits cannot wipe live workouts.
assert(
  'countParsedWorkoutExercises rejects AI refusal text',
  countParsedWorkoutExercises(
    'The current plan contains no diet section or meal portions to revise. Because of that, I cannot accurately add four chicken-and-egg days.'
  ) === 0
)
assert(
  'countParsedWorkoutExercises rejects zero-exercise workout shell',
  countParsedWorkoutExercises(
    'Workout Plan\n\nDay 1 (Monday)\nWarm-up:\nNo exercises were included in the provided current plan.\nMain Workout:\nNo exercises were included in the provided current plan.'
  ) === 0
)
assert(
  'countParsedWorkoutExercises counts exercises in real workout plan',
  countParsedWorkoutExercises(planV1.workout_plan ?? '') > 0
)

{
  const mealNotesWorkout = `Day 1 (Monday)

Existing meals, quantities, training, running, steps, and schedule remain unchanged.

Day 2 (Tuesday)

5:00 a.m. Breakfast: Portable omelette sandwich prepared at home.
1:00 p.m. Office snack: Fruit and yogurt.
4:00 p.m. Lunch: Main lunch after returning home.

Day 3 (Wednesday)

5:00 a.m. Breakfast: Portable overnight oats with protein prepared at home.

Day 4 (Thursday)

Existing meals, quantities, training, running, steps, and schedule remain unchanged.

Day 5 (Friday)

5:00 a.m. Breakfast: Portable oats with a protein source prepared at home.

Day 6 (Saturday)

Existing meals, quantities, training, running, steps, and schedule remain unchanged.

Day 7 (Sunday)

Existing meals, quantities, training, running, steps, and schedule remain unchanged.`
  const mealSnap = buildTrackerSnapshot({
    ...planV1,
    workout_plan: mealNotesWorkout,
  })
  const mealWorkouts = mealSnap.items.filter((item) => item.type === 'workout')
  assert(
    'meal notes in the workout field do not become a rest-all-week tracker',
    mealWorkouts.every((item) => item.focus !== 'Rest day') && mealWorkouts.length === 0
  )
}

{
  const clockDiet = `Day 6 (Saturday)
Breakfast at 08:30: 3 eggs and toast
Lunch at 13:10: rice and dal
Snacks at 16:30: peanuts and fruit
Dinner at 21:00: roti and paneer
Before bed at 22:15 PM: milk`
  const clockSnap = buildTrackerSnapshot({
    ...planV1,
    id: 'plan-clock-colon',
    nutrition_plan: clockDiet,
  })
  const clockMeals = clockSnap.items.filter((item) => item.type === 'meal')
  const breakfast = clockMeals.find((item) => item.type === 'meal' && item.title === 'Breakfast')
  assert(
    'clock colons stay in the meal time, not the food text',
    Boolean(
      breakfast &&
        breakfast.type === 'meal' &&
        /eggs/i.test(breakfast.foods) &&
        !/^30/.test(breakfast.foods.trim()) &&
        /08:30/.test(breakfast.mealTime ?? '')
    )
  )
  assert(
    'before-bed clock header keeps the milk',
    clockMeals.some(
      (item) => item.type === 'meal' && /before bed/i.test(item.title) && /milk/i.test(item.foods)
    )
  )
}

{
  const flexibleDiet = `Day 6 (Saturday)
Breakfast, around 10:45:
Poha and curd
Snack after college
Banana and chana
Snack, between lunch and dinner: fruit and peanuts
Portable lunch at 14:15: chicken rice
Dinner after work at 22:00: fish and roti
Cricket practice meal at 12:00: milk and banana
Breakfast 08:00–08:30: eggs
Lunch 01:00, packed for work: rotis and dal`
  const flexibleSnap = buildTrackerSnapshot({
    ...planV1,
    id: 'plan-flexible-headers',
    nutrition_plan: flexibleDiet,
  })
  const flexible = flexibleSnap.items.filter((item) => item.type === 'meal')
  const titles = flexible.map((item) => (item.type === 'meal' ? item.title : '')).join('|')
  assert(`flexible meal headers split the day (${titles})`, flexible.length >= 8)
  assert(
    'around-comma breakfast is not one Meals card',
    flexible.some((item) => item.type === 'meal' && /breakfast/i.test(item.title) && /poha/i.test(item.foods)) &&
      !flexible.some((item) => item.type === 'meal' && item.title === 'Meals')
  )
  assert(
    'snack after college stays a snack',
    flexible.some((item) => item.type === 'meal' && /snack/i.test(item.title) && /banana/i.test(item.foods))
  )
  assert(
    'portable lunch keeps the food after the clock',
    flexible.some(
      (item) => item.type === 'meal' && /lunch/i.test(item.title) && /chicken/i.test(item.foods) && !/^15/.test(item.foods.trim())
    )
  )
  assert(
    'dinner after work is its own meal',
    flexible.some((item) => item.type === 'meal' && /dinner/i.test(item.title) && /fish/i.test(item.foods))
  )
  assert(
    'practice meal keeps its own name',
    flexible.some(
      (item) => item.type === 'meal' && /cricket practice meal/i.test(item.title) && /milk/i.test(item.foods)
    )
  )
  const workoutMealSnap = buildTrackerSnapshot({
    ...planV1,
    id: 'plan-pre-workout-meal',
    nutrition_plan: `Pre workout meal at 17:30: oats and milk
Snack between breakfast and lunch
Fruit and curd`,
  })
  const workoutMeals = workoutMealSnap.items.filter((item) => item.type === 'meal')
  assert(
    'pre workout meal and snack between meals stay separate',
    workoutMeals.some((item) => item.type === 'meal' && /pre workout meal/i.test(item.title) && /oats/i.test(item.foods)) &&
      workoutMeals.some((item) => item.type === 'meal' && /snack/i.test(item.title) && /fruit/i.test(item.foods))
  )
  assert(
    'clock-range breakfast and packed lunch both parse',
    flexible.some((item) => item.type === 'meal' && /breakfast/i.test(item.title) && /eggs/i.test(item.foods)) &&
      flexible.some((item) => item.type === 'meal' && /lunch/i.test(item.title) && /rotis/i.test(item.foods))
  )
}

{
  const noneSnack = buildTrackerSnapshot({
    ...planV1,
    id: 'plan-none-snack',
    nutrition_plan: `Breakfast
Oats
Snack
None
Dinner
Dal and rice`,
  })
  const noneMeals = noneSnack.items.filter((item) => item.type === 'meal')
  assert(
    'a snack marked None is not a tracker card',
    noneMeals.length === 2 && !noneMeals.some((item) => item.type === 'meal' && /snack/i.test(item.title))
  )
}

assert('glued pm bedtime parses', sleepHoursFromBedAndWake('11:45pm', '7:00am') === 7.5)
assert('missing AM/PM reads 11 to 7 as a night', sleepHoursFromBedAndWake('11:00', '7:00') === 8)
assert('9:30 to 5:30 is a night, not 20 hours', sleepHoursFromBedAndWake('9:30', '5:30') === 8)
assert('explicit day sleep stays a day sleep', sleepHoursFromBedAndWake('8:00 AM', '4:00 PM') === 8)
assert('spaced clock times parse', sleepHoursFromBedAndWake('03 48 am', '10 40 am') === 7)
assert('dotted morning time parses', sleepHoursFromBedAndWake('11.50pm', '6.45am') === 7)
assert(
  'stale 19.5 hour log is repaired from the times',
  withDerivedSleepHours({ bedtime: '12:30Am', wakeTime: '8:00', hours: 19.5 })?.hours === 7.5
)
assert(
  'changing sleep times recalculates hours',
  mergeCompletion(
    { sleep: { bedtime: '11:00 PM', wakeTime: '7:00 AM', hours: 8 } },
    { sleep: { bedtime: '12:30 AM', wakeTime: '8:00 AM' } }
  ).sleep?.hours === 7.5
)

// Regression: Clients with a delivered active plan must see their workout immediately on delivery day
// even when checkin_schedule_started_at is next midnight IST (Day 0).
async function verifyDayZeroTrackerAccess() {
  const tomorrowMidnight = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString()
  let insertedRow: Record<string, unknown> | null = null
  const mockSupabase = {
    from(table: string) {
      if (table === 'plans') {
        return {
          select() {
            return {
              eq() { return this },
              order() { return this },
              limit() { return this },
              async maybeSingle() {
                return { data: planV1, error: null }
              },
            }
          },
        }
      }
      if (table === 'daily_tracker_days') {
        return {
          select() {
            return {
              eq() { return this },
              async maybeSingle() {
                return { data: insertedRow, error: null }
              },
            }
          },
          insert(payload: Record<string, unknown>) {
            insertedRow = { id: 'day-0-row', ...payload }
            return {
              select() {
                return {
                  async single() {
                    return { data: insertedRow, error: null }
                  },
                }
              },
            }
          },
        }
      }
      throw new Error(`Unexpected table ${table}`)
    },
  }

  const res = await getOrCreateTodayTracker(
    mockSupabase as unknown as Parameters<typeof getOrCreateTodayTracker>[0],
    'client-1',
    {
      id: 'client-1',
      checkin_schedule_started_at: tomorrowMidnight,
    } as Parameters<typeof getOrCreateTodayTracker>[2]
  )
  assert('Day 0 client with active plan gets tracker immediately', res.error === null && res.day !== null)
  assert(
    'Day 0 tracker snapshot includes workout items',
    Boolean(res.day?.snapshot.items.some((item) => item.type === 'workout'))
  )
}

void verifyDayZeroTrackerAccess().then(() => {
  if (failed > 0) {
    console.error(`\n${failed} daily tracker checks failed`)
    process.exit(1)
  }

  console.log('\nAll daily tracker checks passed')
})
