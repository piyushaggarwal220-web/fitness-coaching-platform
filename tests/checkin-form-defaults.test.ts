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

  it('weekly: every written question is required, and cardio time is not asked', () => {
    const photos = { front: null, side: null, back: null }
    const base = {
      ...INITIAL_WEEKLY_FORM,
      weight: '70',
      chest: '90',
      thigh: '55',
      navel: '80',
      digestion: 'fine',
      pain_injuries: 'none',
      cardio_completed: 'none',
      cardio_time: 'limited' as const,
      additional_notes: 'none',
      progress_notes: 'Stronger on squats',
      diet_plan_preference: 'keep' as const,
      diet_day_pattern: 'same' as const,
    }
    assert.equal(validateWeeklyCheckinForm(base, photos, { gender: 'female' }), null)
    assert.equal(
      validateWeeklyCheckinForm({ ...base, cardio_time: '' }, photos, { gender: 'female' }),
      null
    )
    assert.equal(
      validateWeeklyCheckinForm({ ...base, digestion: '   ' }, photos, { gender: 'female' }),
      'Tell us how your digestion has been. Write "none" if it is fine.'
    )
    assert.equal(
      validateWeeklyCheckinForm({ ...base, pain_injuries: '' }, photos, { gender: 'female' }),
      'Tell us about pain or injuries. Write "none" if you have none.'
    )
    assert.equal(
      validateWeeklyCheckinForm({ ...base, cardio_completed: '' }, photos, { gender: 'female' }),
      'Tell us what cardio you completed. Write "none" if you did none.'
    )
    assert.equal(
      validateWeeklyCheckinForm({ ...base, additional_notes: '' }, photos, { gender: 'female' }),
      'Add a note for your coach. Write "none" if you have nothing else.'
    )
  })

  it('weekly: photos stay optional for women and required otherwise', () => {
    const form = {
      ...INITIAL_WEEKLY_FORM,
      weight: '70',
      chest: '90',
      thigh: '55',
      navel: '80',
      digestion: 'fine',
      pain_injuries: 'none',
      cardio_completed: 'none',
      cardio_time: 'plenty' as const,
      additional_notes: 'none',
      progress_notes: 'Clothes fit looser',
      diet_plan_preference: 'keep' as const,
      diet_day_pattern: 'same' as const,
    }
    const photos = { front: null, side: null, back: null }
    assert.equal(validateWeeklyCheckinForm(form, photos, { gender: 'female' }), null)
    assert.equal(validateWeeklyCheckinForm(form, photos, { gender: 'male' }), 'Front progress photo is required.')
  })
})
