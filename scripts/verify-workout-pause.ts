/**
 * A coach can pause all training for an injured client. The diet keeps running,
 * and only the coach can bring training back.
 * Run: npx tsx scripts/verify-workout-pause.ts
 */
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'
import { splitStepsAndCardioPlan } from '../src/lib/cardio-plan-display'
import { chatPauseAlsoEditsDiet, chatWorkoutPauseRequest, editedSectionMismatch } from '../src/lib/coach-chat-plan-sections'
import { buildTrackerSnapshot } from '../src/lib/daily-tracker/parser'
import { applyLifestyleGuidance } from '../src/lib/lifestyle-guidance'
import { workoutRevisionRejectReason } from '../src/lib/plan-body-kind'
import { resolvePlanSections } from '../src/lib/plan-section-parser'
import { activatePlan } from '../src/lib/plans'
import {
  buildPausedCardio,
  buildPausedWorkout,
  isWorkoutPaused,
  isWorkoutPauseInstruction,
  parseWorkoutPause,
  pausedWorkoutForClient,
  readWorkoutPauseRequest,
  withoutWorkoutPauseSentences,
  workoutPauseEndFrom,
} from '../src/lib/workout-pause'
import type { Plan } from '../src/types/database'

const now = new Date('2026-12-30T10:00:00Z') // 30 Dec 2026 in India
const read = (text: string, current?: string) =>
  readWorkoutPauseRequest(text, { now, current: current ? { until: current } : null })

const nipul =
  'Pause the entire gym and workout plan for 1 month while the client follows the doctor-prescribed bed rest. Remove all exercise, walking, step targets, and training-day requirements during this period; do not add substitute exercises unless the treating doctor specifically clears them. Leave the nutrition plan unchanged. Reassess and rebuild training only after medical clearance.'

const pauses: Array<[string, string]> = [
  [nipul, '2027-01-30'],
  ['pause workout for 1 month', '2027-01-30'],
  ['Pause his workouts for two weeks', '2027-01-13'],
  ['stop the workout for 10 days', '2027-01-09'],
  ['Stop all training for 3 weeks due to surgery', '2027-01-20'],
  ['put the workout on hold for a week', '2027-01-06'],
  ['He fractured his ankle 1 week ago. Suspend training for 4 weeks.', '2027-01-27'],
  ['pause workout till 20 Jan', '2027-01-20'],
  ['Pause training until February 5th', '2027-02-05'],
  ['no workout for 2 weeks, he is injured', '2027-01-13'],
  ['Give him complete rest for 7 days', '2027-01-06'],
  ['Remove all exercises for 2 weeks', '2027-01-13'],
  ['workout 1 mahine ke liye band kar do', '2027-01-30'],
  ['The workout should be paused for 2-3 weeks', '2027-01-20'],
  ['Pause workouts for 2 weeks, then resume training after that', '2027-01-13'],
]
for (const [text, until] of pauses) {
  assert.deepEqual(read(text), { kind: 'pause', until }, text)
}

assert.equal(read('pause the workout')?.kind, 'invalid')
assert.equal(read('pause workout for 12 months')?.kind, 'invalid')
assert.equal(read('pause workout till 20 Dec 2026')?.kind, 'invalid')
assert.deepEqual(workoutPauseEndFrom('1 month', now), { kind: 'pause', until: '2027-01-30' })
assert.deepEqual(workoutPauseEndFrom('20 Jan', now), { kind: 'pause', until: '2027-01-20' })
assert.equal(workoutPauseEndFrom('', now), null)

const notPauses = [
  'Add a one-week home workout plan for three nonconsecutive days using dumbbells, with full-body movements, moderate effort, and appropriate rest.',
  'Replace the current gym workout plan with a 1-month home training plan using only the available barbell.',
  'Restart the client’s plan using 70 kg as the current reference weight.',
  'His right foot is fully recovered, so remove every seated only rule. Write a normal 6 day gym week.',
  'make the plan for monday, tuesday, wednesday, then thursday rest, friday saturday gym again',
  'Replace the cable triceps pushdown machine exercise with dumbbell overhead triceps extensions, keeping the same prescribed sets, reps, rest periods, and training day.',
  'Remove all exercises that load the knee for 2 weeks',
  'Stop training legs for 2 weeks',
  'Pause leg workouts for 2 weeks',
  'Stop gym for 1 month and give a home workout plan',
  'Pause gym workouts for 2 weeks. Add a bodyweight home workout instead.',
  'stop gym for 1 month, only home workouts',
  "Don't pause the workout, just make it lighter for 2 weeks",
  'Tell him to stop the exercise if he feels pain',
  'Add a 2 second pause at the bottom of each squat',
  'No workout on Sundays',
  'Give complete rest on Sunday',
  'Remove all exercises from Friday',
  'Cancel the workout on Wednesday',
  'Add more protein for 2 weeks',
  'Reduce training volume for 1 week',
  'He took a break from the gym 2 months ago, make it easier',
]
for (const text of notPauses) assert.equal(read(text), null, text)

const paused = '2027-01-20'
for (const text of ['resume workout', 'Resume the workout plan', 'unpause', 'end the pause', 'start his workout again', 'bring back the old workout', 'he can start training again', 'workout wapas start kar do', 'resume']) {
  assert.deepEqual(read(text, paused), { kind: 'resume', followUp: '' }, text)
}
assert.deepEqual(read('Resume workout but remove squats', paused), { kind: 'resume', followUp: 'remove squats' })
assert.equal(read("don't resume the workout yet", paused), null)
assert.equal(read('resume workout'), null, 'resume only matters while paused')
assert.deepEqual(read('extend the workout pause by 1 week', paused), { kind: 'pause', until: '2027-01-27' })
assert.deepEqual(read('keep the workout paused and add more protein', paused), { kind: 'pause', until: paused })

assert.ok(isWorkoutPauseInstruction(nipul))
assert.ok(isWorkoutPauseInstruction('resume workout'))
assert.ok(!isWorkoutPauseInstruction('Swap Friday bench for dumbbell press'))
assert.equal(withoutWorkoutPauseSentences('Pause workout for 2 weeks. Remove paneer from dinner.'), 'Remove paneer from dinner.')

// Chat: selected messages can pause, only the coach can resume.
const chat = (o: Partial<Parameters<typeof chatWorkoutPauseRequest>[0]>) =>
  chatWorkoutPauseRequest({ coachComment: '', instruction: '', modelPause: '', current: null, now, ...o })
assert.deepEqual(chat({ instruction: nipul }), { kind: 'pause', until: '2027-01-30' })
assert.deepEqual(chat({ instruction: 'Hold off while he heals.', modelPause: '1 month' }), { kind: 'pause', until: '2027-01-30' })
assert.equal(chat({ coachComment: 'give him upper body workout', modelPause: '1 month' }), null)
assert.equal(chat({ instruction: 'Resume the workout plan.', current: { until: paused } }), null)
assert.equal(chat({ coachComment: 'resume workout', current: { until: paused } })?.kind, 'resume')
assert.equal(chat({ instruction: 'Keep the workout paused.', current: { until: paused } }), null)
assert.equal(chatPauseAlsoEditsDiet(true, nipul), false)
assert.equal(chatPauseAlsoEditsDiet(true, 'Pause workout for 2 weeks. Replace paneer with tofu and leave other meals unchanged.'), true)

// Stored text.
const pause = { until: '2027-01-30' }
const pausedWorkout = buildPausedWorkout(pause)
const pausedCardio = buildPausedCardio(pause)
assert.deepEqual(parseWorkoutPause(pausedWorkout), pause)
assert.equal(isWorkoutPaused(`${pausedWorkout}\nSquat: 3 sets x 10 reps`), false)
assert.equal(workoutRevisionRejectReason(pausedWorkout), null)
assert.ok(workoutRevisionRejectReason('Day 1 (Monday): Rest\nDay 2 (Tuesday): Rest'), 'plain rest weeks stay blocked')
assert.equal(pausedWorkoutForClient(pausedWorkout, now), pausedWorkout)
assert.match(pausedWorkoutForClient(pausedWorkout, new Date('2027-02-02T10:00:00Z')), /was till 30 Jan 2027/)

const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const diet = ['Calories: 1800', 'Protein: 100g', '', ...days.flatMap((d, i) => [`Day ${i + 1} (${d})`, 'Breakfast: Oats with milk', 'Lunch: Rice and dal', 'Dinner: Roti and paneer'])].join('\n')
const workout = ['Day 1 (Monday): Push', 'Main Workout:', 'Bench Press: 3 sets x 8 reps', 'Shoulder Press: 3 sets x 10 reps', 'Day 2 (Tuesday): Legs', 'Main Workout:', 'Back Squat: 4 sets x 6 reps', 'Leg Press: 3 sets x 10 reps'].join('\n')
const cardio = 'Daily step target: 7500 steps'

assert.equal(editedSectionMismatch({ nutritionText: diet, workoutText: pausedWorkout, editedNutrition: false, editedWorkout: true }), null)
const sections = resolvePlanSections({ nutrition_plan: diet, workout_plan: pausedWorkout, cardio_plan: cardio })
assert.equal(sections.workout, pausedWorkout)
assert.equal(sections.cardio, pausedCardio)
assert.deepEqual(splitStepsAndCardioPlan(sections.cardio), { steps: pausedCardio, cardio: '' })
assert.equal(applyLifestyleGuidance({ workout_plan: pausedWorkout, cardio_plan: cardio, coach_notes: 'Hi' }, {}).cardio_plan, pausedCardio)

const plan = { id: 'p', version: 1, title: 't', nutrition_plan: diet, workout_plan: pausedWorkout, cardio_plan: cardio, supplement_plan: '', coach_notes: '', updated_at: '' } as unknown as Plan
const snapshot = buildTrackerSnapshot(plan)
assert.equal(snapshot.workoutPausedUntil, pause.until)
assert.ok(snapshot.items.some((i) => i.type === 'meal'))
assert.ok(!snapshot.items.some((i) => i.type === 'workout' || i.type === 'cardio'))
assert.ok(buildTrackerSnapshot({ ...plan, workout_plan: workout }).items.some((i) => i.type === 'workout'))

// Publishing through activatePlan against an in-memory table.
type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
function fakeDb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = []
    let patch: Row | null = null
    let order: [string, boolean] | null = null
    let limit = Infinity
    let single = false
    const run = () => {
      let rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)))
      if (patch) rows.forEach((r) => Object.assign(r, patch))
      if (order) {
        const [k, asc] = order
        rows = [...rows].sort((a, b) => (a[k] < b[k] ? -1 : 1) * (asc ? 1 : -1))
      }
      rows = rows.slice(0, limit)
      return { data: single ? rows[0] ?? null : rows, count: rows.length, error: null }
    }
    const q: Row = {
      select: () => q,
      update: (p: Row) => ((patch = p), q),
      insert: () => q,
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
      neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), q),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), q),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), q),
      not: (k: string) => (filters.push((r) => r[k] != null), q),
      order: (k: string, o?: { ascending?: boolean }) => ((order = [k, o?.ascending !== false]), q),
      limit: (n: number) => ((limit = n), q),
      maybeSingle: () => ((single = true), Promise.resolve(run())),
      single: () => ((single = true), Promise.resolve(run())),
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
    }
    return q
  }
  return { from, rpc: async () => ({ data: null, error: null }) } as unknown as SupabaseClient
}

async function publishing() {
  const base = { client_id: 'c', coach_id: 'k', title: 'Updated Plan', nutrition_plan: diet, coach_notes: 'Keep going.', active: false, delivered_at: null }
  const plans: Row[] = [{ ...base, id: 'v1', version: 1, workout_plan: workout, cardio_plan: cardio, active: true, delivered_at: '2026-01-01T00:00:00Z' }]
  const db = fakeDb({ plans, profiles: [{ id: 'c', coach_id: 'k', access_source: 'admin_trial', checkin_schedule_started_at: '2026-01-01' }] })
  const publish = async (id: string, w: string, c: string, options = {}) => {
    const row = { ...base, id, version: plans.length + 1, workout_plan: w, cardio_plan: c }
    plans.push(row)
    await new Promise((r) => setTimeout(r, 5))
    assert.deepEqual(await activatePlan(db, row, options), { error: null })
    return row
  }
  const quiet = console.error
  console.error = () => undefined

  const v2 = await publish('v2', pausedWorkout, cardio, { newWorkoutPause: true })
  assert.equal(v2.cardio_plan, pausedCardio)
  const v3 = await publish('v3', workout, cardio)
  assert.equal(v3.workout_plan, pausedWorkout, 'an automatic update keeps the pause')
  assert.equal(v3.cardio_plan, pausedCardio)
  const v4 = await publish('v4', pausedWorkout, pausedCardio, { resumeWorkout: true })
  assert.equal(v4.workout_plan, workout)
  assert.match(v4.cardio_plan, /7500/)
  const v5 = await publish('v5', pausedWorkout, pausedCardio)
  assert.equal(v5.workout_plan, workout, 'a stale draft does not pause again')
  const v6 = await publish('v6', workout, cardio)
  assert.equal(v6.workout_plan, workout)
  console.error = quiet
}

publishing().then(() => {
  console.log('All workout pause checks passed.')
  process.exit(0)
})
