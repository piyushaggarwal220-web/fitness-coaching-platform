import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isCommonYouTubeExercise } from '@/lib/ai/workout-structure'

describe('isCommonYouTubeExercise', () => {
  it('accepts hyphenated bodyweight names', () => {
    for (const name of ['Push-Up', 'Pull-Ups', 'Wall Push-Up', 'Incline Push-Up', 'Step-Up']) {
      assert.equal(isCommonYouTubeExercise(name), true, name)
    }
  })

  it('accepts common press variants that the exact list missed', () => {
    for (const name of ['Incline Dumbbell Press', 'Overhead Dumbbell Press', 'Seated Dumbbell Press']) {
      assert.equal(isCommonYouTubeExercise(name), true, name)
    }
  })

  it('accepts home and band moves', () => {
    for (const name of ['Burpee', 'Russian Twist', 'Band Pull Apart', 'Resistance Band Pull Apart', 'Hollow Hold']) {
      assert.equal(isCommonYouTubeExercise(name), true, name)
    }
  })

  it('still rejects made-up or custom setups', () => {
    for (const name of ['Tempo Zercher Squat', 'Pause Bench Press with Band', 'Mystery Flow Move']) {
      assert.equal(isCommonYouTubeExercise(name), false, name)
    }
  })

  it('keeps the original accepted names', () => {
    for (const name of ['Barbell Bench Press', 'Lat Pulldown', 'Romanian Deadlift', 'Plank']) {
      assert.equal(isCommonYouTubeExercise(name), true, name)
    }
  })
})
