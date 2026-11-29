import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseExerciseLine, parseMealsInDay } from '@/lib/daily-tracker/parser'

describe('parseMealsInDay headers with a clock time', () => {
  it('reads "Breakfast, 08:30:" headers as separate meals', () => {
    const body = [
      'Breakfast, 08:30:',
      'Oats with milk and banana',
      'Lunch, 13:30:',
      '2 rotis with dal and salad',
      'Dinner, 20:00:',
      'Paneer bhurji with 2 rotis',
    ].join('\n')
    const meals = parseMealsInDay(body, 'monday', 'Monday')
    assert.equal(meals.length, 3, JSON.stringify(meals.map((m) => m.title)))
    assert.deepEqual(
      meals.map((m) => m.title),
      ['Breakfast', 'Lunch', 'Dinner']
    )
  })

  it('reads inline "Breakfast 08:30: foods" lines', () => {
    const body = ['Breakfast 08:30: Oats with milk', 'Lunch 13:30: 2 rotis with dal'].join('\n')
    const meals = parseMealsInDay(body, 'monday', 'Monday')
    assert.equal(meals.length, 2)
    assert.match(meals[0]!.foods, /Oats with milk/)
    assert.equal(meals[0]!.mealTime, '08:30')
  })

  it('still reads the plain "Breakfast: foods" form', () => {
    const meals = parseMealsInDay('Breakfast: Oats with milk\nLunch: 2 rotis', 'monday', 'Monday')
    assert.equal(meals.length, 2)
    assert.match(meals[0]!.foods, /Oats with milk/)
  })
})

describe('parseExerciseLine holds', () => {
  it('keeps the seconds unit for "3 x 30 to 45 sec" holds', () => {
    const ex = parseExerciseLine('Plank 3 x 30 to 45 sec', 'main', 0)
    assert.ok(ex, 'line should parse')
    assert.equal(ex!.targetReps, '30-45s')
    assert.equal(ex!.trackingMode, 'timed')
  })

  it('does not turn a rep set into a hold because of a rest time', () => {
    const ex = parseExerciseLine('Goblet Squat 3 x 30 reps, rest 30 sec', 'main', 0)
    assert.ok(ex, 'line should parse')
    assert.equal(ex!.targetReps, '30')
    assert.notEqual(ex!.trackingMode, 'timed')
  })
})
