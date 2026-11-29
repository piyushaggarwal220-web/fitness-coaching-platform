import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { calculateTrackerScores, isRestWorkoutItem } from '@/lib/daily-tracker/scores'
import type { TrackerCompletion, TrackerSnapshot } from '@/lib/daily-tracker/types'

// A rest day is a workout item with no exercises. Water is the only other module.
const snapshot = {
  items: [
    {
      id: 'workout-day-3',
      type: 'workout',
      period: 'workout',
      title: 'Wednesday — Rest',
      focus: 'Rest day',
      workoutDay: 'day-3',
      exercises: [],
      phases: [],
    },
    { id: 'water', type: 'water', targetMl: 2000 },
  ],
  workoutDays: [{ key: 'day-3', label: 'Wednesday' }],
} as unknown as TrackerSnapshot

describe('rest day scoring', () => {
  it('does not lift the overall score on a rest day', () => {
    const completion = { selectedWorkoutDay: 'day-3', meals: {}, exercises: {}, cardio: {}, supplements: {} } as unknown as TrackerCompletion
    const { overall } = calculateTrackerScores(snapshot, completion)
    // Only water counts. Nothing logged, so overall is 0, not 50 from a free 100% workout.
    assert.equal(overall, 0)
  })

  it('recognises the rest day item', () => {
    const rest = snapshot.items[0] as Parameters<typeof isRestWorkoutItem>[0]
    assert.equal(isRestWorkoutItem(rest), true)
  })

  it('does not treat a normal training day as rest', () => {
    const training = {
      id: 'workout-day-1',
      type: 'workout',
      focus: 'Push',
      workoutDay: 'day-1',
      exercises: [{ id: 'ex-1', name: 'Push Up', sets: 3 }],
      phases: [],
    } as unknown as Parameters<typeof isRestWorkoutItem>[0]
    assert.equal(isRestWorkoutItem(training), false)
  })
})
