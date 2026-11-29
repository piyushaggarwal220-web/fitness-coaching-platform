import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mergeCompletion } from '@/lib/daily-tracker/parser'
import type { TrackerCompletion } from '@/lib/daily-tracker/types'

const empty = (): TrackerCompletion => ({ meals: {}, exercises: {}, cardio: {}, supplements: {} }) as TrackerCompletion

describe('tapped workout day survives later patches', () => {
  it('keeps the pick flag when a water patch arrives after it', () => {
    const picked = mergeCompletion(empty(), {
      selectedWorkoutDay: 'day-3',
      workoutDayPickedByClient: true,
    } as TrackerCompletion)
    const later = mergeCompletion(picked, { water: { glasses: 4 } } as unknown as TrackerCompletion)
    assert.equal(later.selectedWorkoutDay, 'day-3')
    assert.equal(later.workoutDayPickedByClient, true)
  })

  it('an auto-selected day is not marked as picked', () => {
    const auto = mergeCompletion(empty(), {
      selectedWorkoutDay: 'day-1',
      workoutDayPickedByClient: false,
    } as TrackerCompletion)
    assert.equal(auto.workoutDayPickedByClient, false)
  })

  it('clearing the day with Change day clears the selection and keeps the flag off', () => {
    const picked = mergeCompletion(empty(), {
      selectedWorkoutDay: 'day-3',
      workoutDayPickedByClient: true,
    } as TrackerCompletion)
    const cleared = mergeCompletion(picked, {
      selectedWorkoutDay: null,
      workoutDayPickedByClient: false,
    } as TrackerCompletion)
    assert.equal(cleared.selectedWorkoutDay, undefined)
    assert.equal(cleared.workoutDayPickedByClient, false)
  })
})
