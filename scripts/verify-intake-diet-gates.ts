/**
 * Intake diet screens must not ask vegans/vegetarians for egg/meat days or N/A.
 * Run: npx tsx scripts/verify-intake-diet-gates.ts
 */
import assert from 'node:assert/strict'
import {
  dietAllowsDairyQuestion,
  dietAllowsEggs,
  dietAllowsMeat,
  proteinDayCountOptions,
} from '../src/lib/onboarding'
import { activeIntakeQuestions } from '../src/lib/onboarding/question-flow'
import type { OnboardingFormData } from '../src/types/database'
import { INITIAL_ONBOARDING_FORM } from '../src/lib/onboarding'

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

console.log('verify-intake-diet-gates: ok')
