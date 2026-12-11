/**
 * Intake diet screens must not ask vegans/vegetarians for egg/meat days or N/A.
 * Run: npx tsx scripts/verify-intake-diet-gates.ts
 */
import assert from 'node:assert/strict'
import {
  INITIAL_ONBOARDING_FORM,
  buildOnboardingData,
  dietAllowsDairyQuestion,
  dietAllowsEggs,
  dietAllowsMeat,
  proteinDayCountOptions,
} from '../src/lib/onboarding'
import { activeIntakeQuestions } from '../src/lib/onboarding/question-flow'
import type { OnboardingFormData } from '../src/types/database'

function form(pref: string): OnboardingFormData {
  return { ...INITIAL_ONBOARDING_FORM, diet_preference: pref }
}

assert.equal(dietAllowsEggs('vegetarian'), false)
assert.equal(dietAllowsEggs('vegan'), false)
assert.equal(dietAllowsEggs('eggetarian'), true)
assert.equal(dietAllowsMeat('vegetarian'), false)
assert.equal(dietAllowsMeat('non_vegetarian'), true)
assert.equal(dietAllowsDairyQuestion('vegan'), false)
assert.equal(dietAllowsDairyQuestion('vegetarian'), true)

const eggOpts = proteinDayCountOptions('eggs_eggetarian')
assert.ok(!eggOpts.some((o) => o.value === 'na'), 'eggetarian egg chips must not include N/A')
assert.ok(!eggOpts.some((o) => o.value === '0'), 'eggetarian egg chips must not include 0')

const meatOpts = proteinDayCountOptions('meat')
assert.ok(!meatOpts.some((o) => o.value === 'na'), 'meat chips must not include N/A')
assert.ok(meatOpts.some((o) => o.value === '0'), 'meat chips keep 0 days')

assert.ok(
  !activeIntakeQuestions(form('vegetarian')).some((q) => q.id === 'protein_days'),
  'vegetarian skips protein_days'
)
assert.ok(
  !activeIntakeQuestions(form('vegan')).some((q) => q.id === 'protein_days'),
  'vegan skips protein_days'
)
assert.ok(
  activeIntakeQuestions(form('eggetarian')).some((q) => q.id === 'protein_days'),
  'eggetarian still sees protein_days'
)
assert.ok(
  !activeIntakeQuestions(form('vegan')).some((q) => q.id === 'dairy'),
  'vegan skips dairy question'
)
assert.ok(
  activeIntakeQuestions(form('vegetarian')).some((q) => q.id === 'dairy'),
  'vegetarian still sees dairy'
)
assert.ok(
  activeIntakeQuestions(form('vegetarian')).some((q) => q.id === 'diet_notes'),
  'vegetarian still gets diet exception notes'
)
assert.ok(
  activeIntakeQuestions(form('eggetarian')).some((q) => q.id === 'diet_notes'),
  'eggetarian still gets diet exception notes'
)

const vegSaved = buildOnboardingData(
  {
    ...form('vegetarian'),
    egg_days: 'na',
    egg_allowed_days: ['monday'],
    chicken_days: '3',
    chicken_allowed_days: ['tuesday'],
    fish_days: '2',
    fish_allowed_days: ['wednesday'],
  },
  14
)
assert.equal(vegSaved.diet?.eggDaysPerWeek ?? null, null, 'veg save clears egg days')
assert.equal(vegSaved.diet?.chickenDaysPerWeek ?? null, null, 'veg save clears chicken days')
assert.equal(vegSaved.diet?.fishDaysPerWeek ?? null, null, 'veg save clears fish days')

const veganSaved = buildOnboardingData({ ...form('vegan'), dairy_ok: 'yes' }, 15)
assert.equal(veganSaved.diet?.dairyOk, 'no', 'vegan save forces dairy no')

console.log('verify-intake-diet-gates: ok')
