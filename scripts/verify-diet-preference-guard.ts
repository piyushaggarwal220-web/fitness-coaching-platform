/**
 * Offline unit checks for diet preference guard.
 * Run: npx tsx scripts/verify-diet-preference-guard.ts
 */
import { readFileSync } from 'node:fs'
import {
  buildCoachEditDietProfilePatch,
  calorieBumpFoodsForProfile,
  enforceDietPreference,
  findDietPreferenceViolations,
  resolveCoachEditDietSafetyContext,
  resolveEggetarianEggSchedule,
} from '../src/lib/ai/diet-preference-guard'

let failed = 0

function assert(label: string, ok: boolean, detail?: string) {
  if (!ok) {
    failed++
    console.error(`FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  } else {
    console.log(`PASS ${label}`)
  }
}

const veganBad = 'Have 2 rotis with paneer bhurji and 1 tsp ghee. Curd on the side.'
const veganOk =
  'Have 2 rotis with soya bhurji cooked in 1 tsp mustard oil and a katori of dal. Peanut chutney on the side.'
const vegBad = 'Breakfast: 3 eggs omelette and chicken sausage.'
const vegOk = 'Breakfast: paneer bhurji with 2 rotis and curd.'
const eggplantOk = 'Dinner: eggplant bharta with roti and dal.' // must not flag "egg"

assert(
  'vegan detects paneer/ghee/curd',
  findDietPreferenceViolations(veganBad, 'vegan').length >= 3
)
assert('vegan clean plan passes', findDietPreferenceViolations(veganOk, 'vegan').length === 0)
assert(
  'peanut butter does not false-positive butter',
  findDietPreferenceViolations('1 tbsp peanut butter with apple', 'vegan').length === 0
)
assert(
  'dairy butter still flagged',
  findDietPreferenceViolations('1 tsp butter on roti', 'vegan').some((v) => v.term === 'butter')
)
assert('vegetarian detects eggs/chicken', findDietPreferenceViolations(vegBad, 'vegetarian').length >= 2)
assert('vegetarian dairy plan passes', findDietPreferenceViolations(vegOk, 'vegetarian').length === 0)
assert(
  'eggplant does not false-positive egg',
  findDietPreferenceViolations(eggplantOk, 'vegetarian').length === 0
)

const enforced = enforceDietPreference(
  { meals: [{ meal: 'Weekly Diet Plan', example: veganBad }] },
  'vegan'
)
assert('enforceDietPreference rejects vegan dairy', !enforced.ok)
if (!enforced.ok) {
  assert('hint mentions oil only', /oil only/i.test(enforced.hint))
}

const enforcedOk = enforceDietPreference(
  { meals: [{ meal: 'Weekly Diet Plan', example: veganOk }] },
  'vegan'
)
assert('enforceDietPreference accepts vegan oil plan', enforcedOk.ok)

const sundayEggs = `Day 1 (Monday)
Breakfast: egg bhurji with roti
Day 2 (Tuesday)
Breakfast: poha with peanuts
Day 7 (Sunday)
Breakfast: 3 eggs omelette`

const weekdayFail = enforceDietPreference(
  { meals: [{ example: sundayEggs }] },
  'eggetarian',
  { eggAllowedDays: ['monday', 'wednesday', 'friday'] }
)
assert('eggs on Sunday fail when only M/W/F allowed', !weekdayFail.ok)
if (!weekdayFail.ok) {
  assert('weekday hint names Sunday constraint', /weekday/i.test(weekdayFail.hint))
}

const weekdayOk = enforceDietPreference(
  { meals: [{ example: sundayEggs.replace('3 eggs omelette', 'poha with peanuts') }] },
  'eggetarian',
  { eggAllowedDays: ['monday', 'wednesday', 'friday'] }
)
assert('eggs only on Monday pass M/W/F rule', weekdayOk.ok)

const chickenSunday = `Day 4 (Thursday)
Lunch: chicken curry with rice
Day 7 (Sunday)
Lunch: chicken biryani`
const chickenFail = enforceDietPreference(
  { meals: [{ example: chickenSunday }] },
  'non_vegetarian',
  { chickenAllowedDays: ['tuesday', 'thursday'] }
)
assert('chicken on Sunday fails Tue/Thu-only', !chickenFail.ok)

const wheyFail = enforceDietPreference(
  { meals: [{ example: 'Post workout: 1 scoop whey with water' }] },
  'vegetarian',
  { wheyProtein: 'no' }
)
assert('whey flagged when client does not use it', !wheyFail.ok)

const wheyRestated = enforceDietPreference(
  { meals: [{ example: 'No whey. Dal, soya, and paneer for protein.' }] },
  'vegetarian',
  { wheyProtein: 'no' }
)
assert('restated "no whey" is not a serving', wheyRestated.ok)

const lactoseFail = enforceDietPreference(
  { meals: [{ example: 'Lunch: paneer bhurji with curd' }] },
  'vegetarian',
  { allergies: 'Lactose intolerant' }
)
assert('lactose flags paneer and curd', !lactoseFail.ok)

const nutFail = enforceDietPreference(
  { meals: [{ example: 'Snack: apple with peanut butter' }] },
  'vegan',
  { allergies: 'Nut allergy' }
)
assert('nut allergy flags peanut butter', !nutFail.ok)

const veganBump = calorieBumpFoodsForProfile({ diet_preference: 'vegan' })
assert('vegan calorie bump never suggests ghee/paneer', !/ghee|paneer/i.test(veganBump) || /never ghee/i.test(veganBump))
assert('vegan calorie bump uses oil and soya', /oil/i.test(veganBump) && /soya/i.test(veganBump))

const lactoseBump = calorieBumpFoodsForProfile({
  diet_preference: 'vegetarian',
  onboarding_data: { diet: { allergies: 'Lactose intolerant' } },
})
assert('lactose calorie bump forbids dairy', /never ghee|never .*paneer/i.test(lactoseBump))

const generatePlanSrc = readFileSync('src/lib/ai/generate-plan.ts', 'utf8')
assert(
  'a food-day miss is not shipped after the last retry',
  !generatePlanSrc.includes('Weekday-protein warning') &&
    generatePlanSrc.includes('Diet plan failed preference safety after')
)
assert(
  'a cloned week is not shipped when variety was requested',
  generatePlanSrc.includes('Diet plan ignored the requested variety after')
)

const naEggs = resolveEggetarianEggSchedule({ eggDaysPerWeek: 'na', eggAllowedDays: null })
assert('eggetarian + N/A egg days still expects eggs', naEggs.eggsExpected)
assert('eggetarian + N/A defaults to 7 days', naEggs.daysPerWeek === '7')
assert('eggetarian + N/A defaults to all weekdays', naEggs.weekdays.length === 7)

const zeroEggs = resolveEggetarianEggSchedule({ eggDaysPerWeek: '0', eggAllowedDays: null })
assert('explicit 0 egg days means no eggs', !zeroEggs.eggsExpected)

const chaithraProfile = {
  diet_preference: 'vegetarian',
  onboarding_data: {
    diet: {
      eggDaysPerWeek: '0',
      allergies: 'Potatoes, brinjal, egg, chicken, pulses',
    },
  },
}
const coachExpand = resolveCoachEditDietSafetyContext(
  chaithraProfile,
  'She can have fish and egg from today. Add both to the diet chart.'
)
assert('coach fish+egg expands vegetarian to non_vegetarian', coachExpand.preference === 'non_vegetarian')
assert('coach fish+egg opens egg days', coachExpand.scan.eggDaysPerWeek === '7')
assert('coach fish+egg opens fish days', coachExpand.scan.fishDaysPerWeek === '3')
assert('coach fish+egg strips egg from allergies', !/\begg\b/i.test(coachExpand.scan.allergies ?? ''))
assert('coach fish+egg keeps chicken allergy text', /\bchicken\b/i.test(coachExpand.scan.allergies ?? ''))

const fishEggPlan = `Day 1 (Monday)
Breakfast: 2 boiled eggs with toast
Lunch: grilled fish with rice and salad`
const chaithraBefore = enforceDietPreference(
  { meals: [{ example: fishEggPlan }] },
  chaithraProfile.diet_preference,
  {
    eggDaysPerWeek: '0',
    allergies: chaithraProfile.onboarding_data.diet.allergies,
  }
)
assert('vegetarian + eggDays 0 rejects fish+egg plan', !chaithraBefore.ok)
const chaithraAfter = enforceDietPreference(
  { meals: [{ example: fishEggPlan }] },
  coachExpand.preference,
  coachExpand.scan
)
assert('coach-expanded safety accepts fish+egg plan', chaithraAfter.ok)

const patch = buildCoachEditDietProfilePatch(
  chaithraProfile,
  'She can have fish and egg from today. Add both to the diet chart.'
)
assert('profile patch sets non_vegetarian', patch?.diet_preference === 'non_vegetarian')
assert('profile patch writes egg days', patch?.onboarding_data?.diet?.eggDaysPerWeek === '7')

const noExpand = resolveCoachEditDietSafetyContext(chaithraProfile, 'Increase paneer portion at lunch.')
assert('food-only coach note does not expand diet', !noExpand.expanded)

const sehej = resolveCoachEditDietSafetyContext(
  { diet_preference: 'vegan', onboarding_data: { diet: { wheyProtein: 'no' } } },
  'Update the nutrition plan by removing vegan protein items, chana, and tofu. Replace those protein servings with chicken and/or eggs as appropriate, and allow Avatar whey protein instead of vegan protein. Leave all workout, schedule, and non-protein nutrition items unchanged.'
)
assert('replace X with chicken expands vegan', sehej.preference === 'non_vegetarian')
assert('replace X with chicken and eggs opens eggs', sehej.scan.eggDaysPerWeek === '7')
assert('allowing whey opens whey', sehej.scan.wheyProtein === 'yes')

const veg = { diet_preference: 'vegetarian', onboarding_data: { diet: { wheyProtein: 'no' } } }
const swaps: [string, string][] = [
  ['replace tofu with chicken', 'non_vegetarian'],
  ['Replacing paneer at dinner with grilled chicken.', 'non_vegetarian'],
  ['swap dal for fish', 'non_vegetarian'],
  ['Tofu should be replaced by eggs.', 'eggetarian'],
  ['change paneer to chicken', 'non_vegetarian'],
  ['Give him chicken instead of tofu.', 'non_vegetarian'],
  ['chicken instead of tofu at lunch', 'non_vegetarian'],
  ['substitute eggs for paneer', 'eggetarian'],
  ['Replace poha with upma and replace tofu with prawns.', 'non_vegetarian'],
]
for (const [ask, want] of swaps) {
  assert(`"${ask}" expands diet`, resolveCoachEditDietSafetyContext(veg, ask).preference === want)
}
const noSwaps = [
  'replace chicken with paneer',
  'Replace eggs with tofu at breakfast.',
  'Use paneer instead of chicken.',
  'Add dal but no eggs.',
  'Do not replace paneer with chicken.',
  "Don't give him eggs.",
  'Replace tofu with a vegetarian alternative to chicken.',
  'Replace tofu with soya chaap, he dislikes chicken.',
  'Replace tofu with vegan chicken.',
  'Replace tofu with an egg-free option.',
  'Give him a fresh new week of food at the same calories.',
  'Replace paneer with dal that has similar protein to chicken.',
  'Do not add whey.',
  'Replace whey with paneer.',
]
for (const ask of noSwaps) {
  assert(`"${ask}" keeps the diet`, !resolveCoachEditDietSafetyContext(veg, ask).expanded)
}

const promptSrc = readFileSync(new URL('../src/lib/ai/prompt-builder.ts', import.meta.url), 'utf8')
assert(
  'prompt builder resolves eggetarian N/A instead of writing Eggs na',
  promptSrc.includes('resolveEggetarianEggSchedule') && !promptSrc.includes('Eggs ${eggDays} days/week')
)

if (failed > 0) {
  console.error(`\n${failed} assertion(s) failed`)
  process.exit(1)
}
console.log('\nAll diet-preference-guard checks passed.')
