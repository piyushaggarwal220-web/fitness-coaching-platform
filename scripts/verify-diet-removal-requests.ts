/**
 * A request to drop a food must never be read as a request to serve it.
 * Run: npx tsx scripts/verify-diet-removal-requests.ts
 */
import assert from 'node:assert/strict'
import { coachFoodInclusionMissHint } from '../src/lib/ai/coach-edit-followthrough'

const plain = 'Breakfast: oats and milk. Lunch: rice and rajma.'

const removals = [
  'Update the nutrition plan by removing Upma from breakfast and drinking Dal from lunch and dinner. Replace them with equivalent preferred meal options that maintain the same calorie and macro targets; do not change workout, steps, or schedule. Coach comment: change what he doesnt like.',
  'Update the diet plan to remove Upma as a breakfast option and remove drinking Dal at lunch or dinner. Replace each with nutritionally equivalent meal options that fit the existing calorie and macro targets.',
  'Keep vegetables minimal, and remove curd from the plan because it causes a sore throat. Leave training unchanged.',
  'No parathas, no chilla, no poha and no oats at breakfast. Write all 7 days.',
  'He is allergic to dahi: no curd, dahi, raita, chaas or lassi anywhere.',
  'Dinner must have no roti and no atta of any kind on every day.',
  'Kindly remove banana and dahi from my diet as Im suffering from sinus .',
  'Replace the planned dinner of roti and sabji with the household meal prepared that day.',
  'Update the meal plan to replace the current dal and sabzi options with equivalent homemade alternatives.',
  'Replacing upma at breakfast with oats.',
  'Replace upma at breakfast.',
  'Exclude poha, upma and curd from every meal this week.',
  'She doesn’t like upma for breakfast.',
  'The client does not prefer upma. Do not include curd.',
  "I'm not a big Upma / Dal fan.",
  'She dislikes cucumber.',
  'Give oats instead of upma.',
  'Instead of upma, give oats.',
  'Use oats rather than poha at breakfast.',
  'Find an alternative to upma for breakfast.',
  'Upma should be removed from breakfast.',
  'Curd is not preferred.',
  'upma hata do',
  'Remove upma from breakfast. Upma upsets her stomach.',
  'Remove: upma and poha',
  'Take out the banana.',
  'Serve oats, not upma.',
  'Switch from roti to rice.',
  'Take upma and dal out of her diet.',
  'Leave curd out.',
  'Cut upma out of breakfast.',
  "I'm not a big Upma / Dal fan, like I don't prefer Upma for breakfast and drinking Dal for lunch / dinner, could that be replaced!",
  "She can't do upma.",
  'Remove upma and give something similar to upma.',
  'Replace upma with an option that has the same calories as upma.',
]
for (const ask of removals) {
  assert.equal(coachFoodInclusionMissHint(ask, plain), null, ask)
}
console.log(`  ✓ ${removals.length} removal requests do not demand the removed food`)

const requests: [string, string][] = [
  ['Remove upma and add curd.', 'curd'],
  ['Remove upma, add curd', 'curd'],
  ['Removing upma from breakfast and adding poha.', 'poha'],
  ['Replace upma with poha at breakfast.', 'poha'],
  ['Replacing every parantha and replacing it with roti.', 'roti'],
  ['Give poha instead of upma.', 'poha'],
  ['Instead of upma, give poha.', 'poha'],
  ['Change upma to poha.', 'poha'],
  ['Upma should be replaced with poha.', 'poha'],
  ['No curd at dinner. Add curd at lunch.', 'curd'],
  ['Do not remove curd from lunch.', 'curd'],
  ['Keep curd and upma should be removed.', 'curd'],
  ['Avoid repetition, rotate curd and rice.', 'curd'],
  ['Swap in curd at lunch.', 'curd'],
  ['Cut banana to 1 medium banana at breakfast.', 'banana'],
  ['Apart from curd, add rice.', 'curd'],
  ['She does not mind curd.', 'curd'],
  ['No eggs: paneer, dal and curd for protein.', 'curd'],
  ['Use no-cook or simple bought roti with dal.', 'roti'],
  ['Use 2 rotis at breakfast and lunch, not 3.', 'roti'],
  ['Remove upma. Keep banana in the evening.', 'banana'],
  ['Change the dishes on every day so the week looks different, with different sabzi.', 'sabzi'],
]
for (const [ask, food] of requests) {
  const hint = coachFoodInclusionMissHint(ask, plain) ?? ''
  assert.match(hint, new RegExp(`named ${food}\\.`), ask)
}
console.log(`  ✓ ${requests.length} requests still demand the food that was asked for`)
console.log('\nAll diet removal request checks passed.')
