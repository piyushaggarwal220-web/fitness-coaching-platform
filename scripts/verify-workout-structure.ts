import assert from 'node:assert/strict'
import {
  assessWorkoutStructure,
  failedWorkoutRewriteCanKeepCurrent,
  isCommonYouTubeExercise,
} from '../src/lib/ai/workout-structure'
import { assessDietFollowsRequest, clientRequestedDietChange } from '../src/lib/ai/diet-update-check'

const broken = `
Day 1 (Monday)
Main Workout:
Barbell Bench Press: 3 sets x 8 reps
Lat Pulldown: 3 sets x 10 reps
Back Squat: 3 sets x 8 reps
Day 2 (Tuesday)
Main Workout:
Barbell Bench Press: 3 sets x 8 reps
Lat Pulldown: 3 sets x 10 reps
Back Squat: 3 sets x 8 reps
`
const brokenNotes = assessWorkoutStructure(broken)
assert.ok(brokenNotes.some((line) => /back-to-back/i.test(line)), brokenNotes.join(' | '))

const homeSharedPair = `
Day 1 (Monday): Upper
Main Workout:
Knee Push Up: 3 sets x 8 reps
Incline Push Up: 3 sets x 8 reps
Biceps Curl: 3 sets x 12 reps
Plank: 3 sets x 30 sec
Day 2 (Tuesday): Upper
Main Workout:
Incline Push Up: 3 sets x 8 reps
Biceps Curl: 3 sets x 12 reps
Shoulder Tap: 3 sets x 10 reps
Plank: 3 sets x 20 sec
`
assert.equal(
  assessWorkoutStructure(homeSharedPair, '', null, 'home').some((line) => /back-to-back/i.test(line)),
  false
)
assert.ok(assessWorkoutStructure(homeSharedPair).some((line) => /back-to-back/i.test(line)))
assert.equal(failedWorkoutRewriteCanKeepCurrent(brokenNotes.join(' ')), true)
assert.equal(
  failedWorkoutRewriteCanKeepCurrent('monday is a pull day and lists Bench Press'),
  true
)
assert.equal(failedWorkoutRewriteCanKeepCurrent('OpenAI billing hold'), false)
assert.ok(brokenNotes.some((line) => /mixes body parts/i.test(line)), brokenNotes.join(' | '))

const chestWithLegs = `
Day 1 (Monday): Full Body Chest Focus
Main Workout:
Leg Press: 3 sets x 10 reps
Dumbbell Bench Press: 3 sets x 8 reps
Lat Pulldown: 3 sets x 10 reps
Dumbbell Romanian Deadlift: 3 sets x 10 reps
Cable Lateral Raise: 3 sets x 12 reps
Forearm Plank: 3 sets x 30 sec
`
assert.ok(
  assessWorkoutStructure(chestWithLegs).some((line) => /mixes body parts/i.test(line)),
  assessWorkoutStructure(chestWithLegs).join(' | ')
)

const good = `
Day 1 (Monday)
Main Workout:
Barbell Bench Press: 4 sets x 6 reps
Barbell Row: 4 sets x 8 reps
Overhead Press: 3 sets x 8 reps
Dumbbell Curl: 3 sets x 10 reps
Tricep Pushdown: 3 sets x 12 reps
Lateral Raise: 3 sets x 12 reps
Day 2 (Tuesday)
Main Workout:
Back Squat: 4 sets x 6 reps
Romanian Deadlift: 3 sets x 8 reps
Leg Press: 3 sets x 10 reps
Leg Curl: 3 sets x 12 reps
Calf Raise: 3 sets x 12 reps
Day 4 (Thursday)
Main Workout:
Incline Bench Press: 4 sets x 8 reps
Pull Up: 4 sets x 6 reps
Dumbbell Shoulder Press: 3 sets x 8 reps
Hammer Curl: 3 sets x 10 reps
Overhead Extension: 3 sets x 12 reps
Face Pull: 3 sets x 15 reps
`
const legDay = `
Day 1 (Wednesday)
Main Workout:
Leg Press: 3 sets x 10 reps
Romanian Deadlift: 3 sets x 8 reps
Hamstring Curl: 3 sets x 12 reps
`
assert.deepEqual(assessWorkoutStructure(legDay), [])

const homeWithMachines = `
Day 1 (Monday): Home Upper
Main Workout:
Push Up: 3 sets x 10 reps
Dumbbell Row: 3 sets x 10 reps
Dumbbell Curl: 3 sets x 12 reps
Lat Pulldown: 3 sets x 12 reps
Day 2 (Tuesday): Home Lower
Main Workout:
Goblet Squat: 3 sets x 10 reps
Dumbbell Romanian Deadlift: 3 sets x 8 reps
Hip Thrust: 3 sets x 10 reps
`
assert.ok(
  assessWorkoutStructure(homeWithMachines, '', null, 'home').some((line) => /home workout/i.test(line)),
  'home plans cannot keep a cable pushdown'
)

const homeBodyweight = `
Day 1 (Monday): Home Upper
Main Workout:
Push Up: 3 sets x 10 reps
Dumbbell Row: 3 sets x 10 reps
Dumbbell Curl: 3 sets x 12 reps
Overhead Extension: 3 sets x 12 reps
Day 2 (Tuesday): Home Lower
Main Workout:
Goblet Squat: 3 sets x 10 reps
Dumbbell Romanian Deadlift: 3 sets x 8 reps
Hip Thrust: 3 sets x 10 reps
`
assert.deepEqual(assessWorkoutStructure(homeBodyweight, '', null, 'home'), [])

const twice = `
Day 1 (Monday): Upper Body
Main Workout:
Dumbbell Bench Press: 2 sets x 10 reps
Dumbbell Bench Press: 3 sets x 8 reps
`
assert.ok(assessWorkoutStructure(twice).some((line) => /twice/i.test(line)))

const curlVariants = `
Day 2 (Tuesday): Pull
Main Workout:
Lat Pulldown: 4 sets x 8 reps
Seated Cable Row: 3 sets x 10 reps
Dumbbell Biceps Curl: 3 sets x 10 reps
Barbell Biceps Curl: 3 sets x 10 reps
Hammer Curl: 3 sets x 12 reps
`
assert.equal(assessWorkoutStructure(curlVariants).some((line) => /twice/i.test(line)), false)
assert.deepEqual(assessWorkoutStructure(good), [])

const benchOnPull = `
Day 3 (Wednesday): Pull
Main Workout:
Lat Pulldown: 4 sets x 8 reps
Barbell Bench Press: 4 sets x 6 reps
Seated Cable Row: 3 sets x 10 reps
`
const pullNotes = assessWorkoutStructure(benchOnPull)
assert.ok(pullNotes.some((line) => /pull day/i.test(line) && /bench press/i.test(line)), pullNotes.join(' | '))

const rowOnPush = `
Day 2 (Tuesday): Push
Main Workout:
Barbell Bench Press: 4 sets x 6 reps
Lat Pulldown: 4 sets x 8 reps
`
assert.ok(assessWorkoutStructure(rowOnPush).some((line) => /push day/i.test(line) && /pulldown/i.test(line)))

const upperMayMix = `
Day 1 (Monday): Upper
Main Workout:
Barbell Bench Press: 4 sets x 6 reps
Lat Pulldown: 4 sets x 8 reps
Dumbbell Curl: 3 sets x 10 reps
Tricep Pushdown: 3 sets x 12 reps
Day 2 (Tuesday): Lower
Main Workout:
Back Squat: 4 sets x 6 reps
Romanian Deadlift: 3 sets x 8 reps
Leg Press: 3 sets x 10 reps
Leg Curl: 3 sets x 12 reps
Calf Raise: 3 sets x 12 reps
`
assert.deepEqual(assessWorkoutStructure(upperMayMix), [])

const supportedRowOnPull = `
Day 2 (Tuesday): Pull, Back and arms
Main Workout:
Chest Supported Dumbbell Row: 4 sets x 8 reps
Lat Pulldown: 4 sets x 10 reps
Dumbbell Curl: 3 sets x 10 reps
Tricep Pushdown: 3 sets x 12 reps
`
assert.deepEqual(assessWorkoutStructure(supportedRowOnPull), [])

const invented = `
Day 1 (Monday)
Main Workout:
Heel Elevated Tempo Squat: 3 sets x 8 reps
Meadows Row: 3 sets x 10 reps
Dumbbell Curl: 3 sets x 10 reps
Tricep Pushdown: 3 sets x 12 reps
`
assert.ok(
  assessWorkoutStructure(invented).some((line) => /search on YouTube/i.test(line)),
  assessWorkoutStructure(invented).join(' | ')
)
assert.deepEqual(
  assessWorkoutStructure(`
Day 1 (Monday)
Main Workout:
Goblet Squat: 3 sets x 10 reps
Dumbbell Romanian Deadlift: 3 sets x 8 reps
Walking Lunge: 3 sets x 10 reps
Leg Curl: 3 sets x 12 reps
Plank: 3 sets x 30 sec
`),
  []
)

const noArms = `
Day 1 (Monday)
Main Workout:
Barbell Bench Press: 4 sets x 6 reps
Barbell Row: 4 sets x 8 reps
Overhead Press: 3 sets x 8 reps
Lateral Raise: 3 sets x 12 reps
Day 3 (Wednesday)
Main Workout:
Back Squat: 4 sets x 6 reps
Romanian Deadlift: 3 sets x 8 reps
Leg Press: 3 sets x 10 reps
Leg Curl: 3 sets x 12 reps
`
assert.ok(assessWorkoutStructure(noArms).some((line) => /arm work/i.test(line)))

const previousLegs = `
Day 1 (Monday)
Main Workout:
Back Squat: 4 sets x 6 reps
Romanian Deadlift: 4 sets x 8 reps
Leg Press: 3 sets x 10 reps
Leg Curl: 3 sets x 12 reps
Dumbbell Curl: 3 sets x 10 reps
Tricep Pushdown: 3 sets x 12 reps
Day 3 (Wednesday)
Main Workout:
Barbell Bench Press: 4 sets x 6 reps
Barbell Row: 4 sets x 8 reps
Overhead Press: 3 sets x 8 reps
Lateral Raise: 3 sets x 12 reps
`
const lightLegs = `
Day 1 (Monday)
Main Workout:
Calf Raise: 2 sets x 15 reps
Back Squat: 2 sets x 8 reps
Dumbbell Curl: 3 sets x 10 reps
Tricep Pushdown: 3 sets x 12 reps
Barbell Bench Press: 4 sets x 6 reps
Day 3 (Wednesday)
Main Workout:
Barbell Row: 4 sets x 8 reps
Overhead Press: 3 sets x 8 reps
Lateral Raise: 3 sets x 12 reps
Face Pull: 3 sets x 15 reps
Hammer Curl: 3 sets x 10 reps
`
assert.ok(
  assessWorkoutStructure(lightLegs, previousLegs).some((line) => /leg work/i.test(line)),
  assessWorkoutStructure(lightLegs, previousLegs).join(' | ')
)

const oldDiet = 'Day 1 (Monday)\nBreakfast: paneer bhurji and roti\nLunch: rice and dal\nDinner: roti and curd'
const sameDiet = oldDiet
assert.match(
  assessDietFollowsRequest(sameDiet, 'Please remove paneer from breakfast.', oldDiet) ?? '',
  /paneer|template/
)
const changedDiet = 'Day 1 (Monday)\nBreakfast: oats and milk\nLunch: rice and dal\nDinner: roti and curd'
assert.equal(assessDietFollowsRequest(changedDiet, 'Please remove paneer from breakfast.', oldDiet), null)
assert.match(
  assessDietFollowsRequest(changedDiet, 'Add chicken at lunch.', oldDiet) ?? '',
  /chicken/
)
assert.equal(
  assessDietFollowsRequest(oldDiet, 'Workouts felt hard. Please change the split.', oldDiet),
  null
)

const shortDay = `
Day 1 (Monday)
Main Workout:
Back Squat: 4 sets x 6 reps
Romanian Deadlift: 3 sets x 8 reps
Leg Curl: 3 sets x 12 reps
Day 3 (Wednesday)
Main Workout:
Barbell Bench Press: 4 sets x 6 reps
Barbell Row: 4 sets x 8 reps
Dumbbell Curl: 3 sets x 10 reps
Tricep Pushdown: 3 sets x 12 reps
Lateral Raise: 3 sets x 12 reps
`
assert.deepEqual(assessWorkoutStructure(shortDay), [])
assert.deepEqual(assessWorkoutStructure(noArms, null, 'Elbow pain, skip arms this week'), [])

assert.equal(clientRequestedDietChange({ progress_notes: 'Diet was good and workouts felt strong.' }), false)
assert.equal(clientRequestedDietChange({ progress_notes: 'Please remove paneer and add more rice.' }), true)
assert.equal(clientRequestedDietChange({ progress_notes: 'I am hungry all evening.' }), true)
assert.equal(clientRequestedDietChange({ digestion: 'bloated after lunch' }), true)

assert.equal(isCommonYouTubeExercise('kneeling crunch'), true)
assert.equal(isCommonYouTubeExercise('incline press'), true)
assert.equal(isCommonYouTubeExercise('rope triceps pressdown'), true)
assert.equal(isCommonYouTubeExercise('decline press'), true)
assert.equal(isCommonYouTubeExercise('lat pull down'), true)
assert.equal(isCommonYouTubeExercise('pullover'), true)
assert.equal(isCommonYouTubeExercise('back extension'), true)
assert.equal(isCommonYouTubeExercise('romanian deadlift'), true)
assert.equal(isCommonYouTubeExercise('deficit push up'), false)
assert.equal(isCommonYouTubeExercise('nordic curl'), false)
assert.equal(isCommonYouTubeExercise('hip hinge'), false)
assert.equal(isCommonYouTubeExercise('Shoulder Tap'), true)
assert.equal(isCommonYouTubeExercise('Shoulder Taps'), true)
assert.equal(isCommonYouTubeExercise('Low to High Cable Fly'), true)
assert.equal(isCommonYouTubeExercise('High to Low Cable Fly'), true)
assert.equal(isCommonYouTubeExercise('bench press to failure'), false)

const standardNames = `
Day 1 (Monday)
Main Workout:
Lat Pull Down: 3 sets x 10 reps
Dumbbell Pullover: 3 sets x 10 reps
Back Extension: 3 sets x 12 reps
Dumbbell Curl: 3 sets x 10 reps
Tricep Pushdown: 3 sets x 12 reps
`
assert.deepEqual(assessWorkoutStructure(standardNames), [])

console.log('workout structure and diet request checks passed')
