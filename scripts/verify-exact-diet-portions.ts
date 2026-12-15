/**
 * Guards: diet plans must not use vague cup portions.
 * Run: npx tsx scripts/verify-exact-diet-portions.ts
 */
import assert from 'node:assert/strict'
import { dietHasVagueCupPortions } from '../src/lib/ai/diet-portion-exactness'
import { REALISTIC_PORTION_RULES } from '../src/lib/ai/plan-quality-rules'

assert.equal(
  dietHasVagueCupPortions(
    'Lunch: 1.5 cups cooked rice with 1 katori dal and salad.'
  ),
  true
)
assert.equal(
  dietHasVagueCupPortions('Breakfast: 2 cups poha with peanuts.'),
  true
)
assert.equal(dietHasVagueCupPortions('Snack: half cup oats.'), true)
assert.equal(
  dietHasVagueCupPortions(
    'Lunch: 150g cooked rice with 1 katori cooked dal, about 150g, salad, and 1 tsp oil.'
  ),
  false
)
assert.equal(
  dietHasVagueCupPortions('Breakfast: 40g dry oats cooked in 200ml milk, 1 banana.'),
  false
)
assert.match(REALISTIC_PORTION_RULES, /NEVER write cup or cups/i)
assert.match(REALISTIC_PORTION_RULES, /150g cooked rice/i)

console.log('verify-exact-diet-portions: ok')
