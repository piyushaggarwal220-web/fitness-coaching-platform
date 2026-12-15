/**
 * Guards: diet prompts require exact measurable portions.
 * Run: npx tsx scripts/verify-exact-diet-portions.ts
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REALISTIC_PORTION_RULES } from '../src/lib/ai/plan-quality-rules'

assert.match(REALISTIC_PORTION_RULES, /exact/i)
assert.match(REALISTIC_PORTION_RULES, /150g cooked rice/i)
assert.match(REALISTIC_PORTION_RULES, /grams or ml/i)
assert.doesNotMatch(REALISTIC_PORTION_RULES, /NEVER write cup or cups/i)

const root = join(__dirname, '..')
const initial = readFileSync(join(root, 'prompts/production/initial-diet.prompt'), 'utf8')
const updated = readFileSync(join(root, 'prompts/production/updated-diet.prompt'), 'utf8')
assert.match(initial, /exact quantities/i)
assert.match(initial, /150g cooked rice/i)
assert.match(updated, /exact quantities/i)
assert.match(updated, /paired with those exact numbers/i)

console.log('verify-exact-diet-portions: ok')
