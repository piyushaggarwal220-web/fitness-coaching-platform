import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  INITIAL_MID_WEEK_FORM,
  INITIAL_WEEKLY_FORM,
  validateMidWeekForm,
  validateWeeklyCheckinForm,
} from '@/lib/checkin'

// Sliders show 5 when untouched. The form must submit the same 5, not Number('') = 0.
describe('check-in form defaults match what the sliders show', () => {
  it('mid-week: untouched score sliders submit 5, not 0', () => {
    const form = {
      ...INITIAL_MID_WEEK_FORM,
      adherence_wins: 'Walking daily',
      adherence_struggles: 'Late dinners',
    }
    for (const key of ['diet_adherence', 'workout_adherence', 'energy_level', 'sleep_quality', 'stress_level', 'hunger_level'] as const) {
      assert.equal(Number(form[key]), 5, `${key} submits 5`)
    }
    assert.equal(validateMidWeekForm(form), null)
  })

  it('weekly: untouched score sliders submit 5, not 0', () => {
    for (const key of [
      'diet_adherence',
      'workout_adherence',
      'energy_level',
      'sleep_quality',
      'stress_level',
      'hunger_level',
      'motivation_level',
      'progress_rating',
    ] as const) {
      assert.equal(Number(INITIAL_WEEKLY_FORM[key]), 5, `${key} submits 5`)
    }
  })

  it('weekly: a blank score is still rejected', () => {
    const form = { ...INITIAL_WEEKLY_FORM, weight: '70', chest: '90', thigh: '55', navel: '80', energy_level: '' }
    const error = validateWeeklyCheckinForm(form, { front: null, side: null, back: null }, { gender: 'female' })
    assert.equal(error, 'Energy must be between 1 and 10.')
  })
})
