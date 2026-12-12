/**
 * Checks gym/home cardio placement and the WHO 30×5 / 150 min floor.
 * Run: npx tsx scripts/verify-cardio-tiers.ts
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  applyCardioTierToText,
  buildCardioPlanText,
  CARDIO_SESSION_MINUTES,
  CARDIO_TIER_VALUES,
  CARDIO_WEEKLY_MINUTES,
  cardioTierForPlan,
  cardioTierFromSource,
  DEFAULT_ELEVATED_CARDIO_TIER,
  hasElevatedCardioLine,
  parseCardioTier,
} from '../src/lib/ai/cardio-tiers'
import { extractStepCount } from '../src/lib/ai/cardio-steps'
import { buildMedicalPlanConstraintLines } from '../src/lib/ai/medical-plan-constraints'
import { buildTrackerSnapshot } from '../src/lib/daily-tracker/parser'
import { applyLifestyleGuidance } from '../src/lib/lifestyle-guidance'
import { CARDIO_TIME_OPTIONS, formatMedicalConditionNotes } from '../src/lib/onboarding'
import { cardioTextForAnswer } from '../src/lib/cardio-time-update'
import { splitStepsAndCardioPlan } from '../src/lib/cardio-plan-display'

function pass(label: string) {
  console.log(`  ✓ ${label}`)
}

const floorRe = new RegExp(
  `Elevated cardio: ${CARDIO_SESSION_MINUTES} min, 5 days a week \\(${CARDIO_WEEKLY_MINUTES} min a week\\)`
)

const gymPlenty = {
  onboarding_data: {
    training: { cardioTime: 'plenty', location: 'gym' },
    lifestyle: { dailySteps: '3000_6000' },
  },
}
const gymLimited = {
  onboarding_data: {
    training: { cardioTime: 'limited', location: 'gym' },
    lifestyle: { dailySteps: '3000_6000' },
  },
}
const gymNone = {
  onboarding_data: {
    training: { cardioTime: 'none', location: 'gym' },
    lifestyle: { dailySteps: '3000_6000' },
  },
}
const homeOnly = {
  onboarding_data: {
    training: { cardioTime: null, location: 'home' },
    lifestyle: { dailySteps: '3000_6000' },
  },
}
const unanswered = {
  onboarding_data: { training: { cardioTime: null }, lifestyle: { dailySteps: '3000_6000' } },
}

assert.deepEqual([...CARDIO_TIER_VALUES], ['plenty', 'limited', 'none'])
assert.deepEqual(
  CARDIO_TIME_OPTIONS.map((o) => o.value),
  [...CARDIO_TIER_VALUES]
)
assert.equal(DEFAULT_ELEVATED_CARDIO_TIER, 'plenty')
pass('onboarding options match the tier values and default is plenty')

assert.equal(parseCardioTier('plenty'), 'plenty')
assert.equal(parseCardioTier(' none '), 'none')
assert.equal(parseCardioTier('everyday'), null)
assert.equal(cardioTierFromSource(unanswered), null)
assert.equal(cardioTierForPlan(unanswered), 'plenty')
assert.equal(cardioTierForPlan(homeOnly), 'plenty')
pass('parses tier values and defaults unanswered / home clients to plenty')

const unansweredText = applyCardioTierToText(unanswered, '9000 steps')
assert.equal(extractStepCount(unansweredText), 9000)
assert.ok(hasElevatedCardioLine(unansweredText))
assert.match(unansweredText, floorRe)
assert.doesNotMatch(unansweredText, /15 min a day|10 min, 2 days/)
pass('unanswered clients get the WHO floor, never under-floor minutes')

const homeText = applyCardioTierToText(homeOnly, '9000 steps')
assert.match(homeText, floorRe)
assert.match(homeText, /at home/i)
assert.doesNotMatch(homeText, /after lifting/i)
pass('home clients get home cardio at the WHO floor')

const plentyText = applyCardioTierToText(gymPlenty, '9000 steps')
assert.equal(extractStepCount(plentyText), 9000)
assert.match(plentyText, floorRe)
assert.match(plentyText, /after lifting/i)
pass('gym plenty keeps steps and schedules cardio after lifting')

const limitedText = applyCardioTierToText(gymLimited, 'Elevated cardio only')
assert.equal(extractStepCount(limitedText), 8000)
assert.match(limitedText, floorRe)
assert.match(limitedText, /when you have time|at home/i)
pass('gym sometimes still uses the WHO floor with home fill-in')

const noneText = applyCardioTierToText(gymNone, '9000 steps')
assert.equal(extractStepCount(noneText), 9000)
assert.match(noneText, floorRe)
assert.match(noneText, /separately from lifting|at home/i)
assert.doesNotMatch(noneText, /15 min a day|10 min, 2 days/)
pass('gym no-after still gets 30×5 home cardio and keeps steps')

for (const tier of CARDIO_TIER_VALUES) {
  assert.doesNotMatch(buildCardioPlanText(tier, 8000), /[-–—]/)
}
pass('tier text uses no hyphens or dashes')

function snapshotFor(cardioText: string) {
  return buildTrackerSnapshot(
    {
      id: 'plan-test',
      client_id: 'client-test',
      title: 'Test',
      phase: 'Phase 1',
      workout_plan: '',
      nutrition_plan: '',
      cardio_plan: cardioText,
      supplement_plan: '',
      coach_notes: '',
      version: 1,
      active: true,
    } as never,
    null,
    new Date('2026-11-27T06:00:00.000Z')
  )
}

const plentySnapshot = snapshotFor(plentyText)
const plentyCardio = plentySnapshot.items.filter((i) => i.type === 'cardio')
const plentySteps = plentyCardio.find((i) => i.unit === 'steps')
const plentyElevated = plentyCardio.find((i) => i.unit === 'min')
assert.ok(plentySteps && String(plentySteps.target) === '9000')
assert.ok(plentyElevated && String(plentyElevated.target) === '30')
assert.equal(plentyCardio.filter((i) => i.unit !== 'steps').length, 1)
assert.ok(plentyElevated && 'detail' in plentyElevated && String(plentyElevated.detail ?? '').includes('Elevated cardio'))
pass('tracker shows steps and a 30 min elevated cardio item')

const splitPlenty = splitStepsAndCardioPlan(plentyText)
assert.match(splitPlenty.steps, /9000 steps/)
assert.match(splitPlenty.steps, /does not complete cardio/)
assert.equal(splitStepsAndCardioPlan('10000 steps').steps, '10000 steps a day.')
assert.equal(splitStepsAndCardioPlan('10000 steps').cardio, '')
assert.doesNotMatch(splitPlenty.steps, /Elevated cardio/)
assert.match(splitPlenty.cardio, /Elevated cardio/)
assert.doesNotMatch(splitPlenty.cardio, /9000 steps/)
assert.match(splitPlenty.cardio, /separate from your step target/i)
pass('plan display keeps the step target apart from cardio')

const splitLegacy = splitStepsAndCardioPlan(
  '6000 steps\nElevated cardio: 30 min, 5 days a week (150 min a week). Do this at home.\nHeart rate: no watch on file. Use the talk test.'
)
assert.match(splitLegacy.steps, /6000 steps/)
assert.doesNotMatch(splitLegacy.steps, /Elevated cardio/)
assert.match(splitLegacy.cardio, /Elevated cardio/)
assert.match(splitLegacy.cardio, /Heart rate/)
pass('existing plans display steps separately from cardio')

const heartSnapshot = snapshotFor(
  '6000 steps\nElevated cardio: 30 min, 5 days a week (150 min a week). Do this at home.\nHeart rate: no watch on file. Use the talk test.'
)
const heartSessions = heartSnapshot.items.filter((i) => i.type === 'cardio' && i.unit !== 'steps')
assert.equal(heartSessions.length, 1)
assert.ok(heartSessions[0] && heartSessions[0].type === 'cardio' && String(heartSessions[0].detail ?? '').includes('Heart rate'))
pass('heart rate guidance stays on the cardio session')

const noneSnapshot = snapshotFor(noneText)
const noneElevated = noneSnapshot.items.find((i) => i.type === 'cardio' && i.unit === 'min')
assert.ok(noneElevated && String(noneElevated.target) === '30')
assert.ok(noneSnapshot.items.some((i) => i.type === 'cardio' && i.unit === 'steps'))
pass('tracker keeps steps and a 30 min item for gym none')

const publishedPlenty = applyLifestyleGuidance(
  { cardio_plan: '9000 steps', coach_notes: '', nutrition_plan: '', workout_plan: '' },
  gymPlenty
)
assert.ok(hasElevatedCardioLine(publishedPlenty.cardio_plan))
assert.equal(extractStepCount(publishedPlenty.cardio_plan), 9000)
pass('publish keeps elevated cardio for plenty')

const publishedNone = applyLifestyleGuidance(
  { cardio_plan: '9000 steps', coach_notes: '', nutrition_plan: '', workout_plan: '' },
  gymNone
)
assert.ok(hasElevatedCardioLine(publishedNone.cardio_plan))
assert.equal(extractStepCount(publishedNone.cardio_plan), 9000)
assert.match(publishedNone.cardio_plan, floorRe)
pass('publish keeps WHO floor for gym none')

const publishedUnanswered = applyLifestyleGuidance(
  { cardio_plan: '', coach_notes: '', nutrition_plan: '', workout_plan: '' },
  unanswered
)
assert.equal(extractStepCount(publishedUnanswered.cardio_plan), 8000)
assert.match(publishedUnanswered.cardio_plan, floorRe)
pass('clients without a tier still get WHO-floor elevated cardio on publish')

const answeredPlenty = cardioTextForAnswer(
  { training: { location: 'gym' }, lifestyle: { dailySteps: '3000_6000' } },
  '8000 steps\nSome old cardio note',
  'plenty'
)
assert.equal(extractStepCount(answeredPlenty), 8000)
assert.ok(hasElevatedCardioLine(answeredPlenty))
assert.doesNotMatch(answeredPlenty, /old cardio note/)
pass('dashboard answer rewrites the active cardio for the chosen tier')

assert.equal(
  cardioTextForAnswer(
    { training: { location: 'gym' }, lifestyle: { dailySteps: '3000_6000' } },
    answeredPlenty,
    'plenty'
  ),
  answeredPlenty
)
pass('re-applying the same tier is a no-op')

const answeredNone = cardioTextForAnswer({ training: { location: 'gym' } }, '8000 steps', 'none')
assert.equal(extractStepCount(answeredNone), 8000)
assert.match(answeredNone, floorRe)
pass('dashboard answer "none" keeps steps and WHO-floor home cardio')

{
  const submitSrc = readFileSync(join(process.cwd(), 'src/app/api/checkin/submit/route.ts'), 'utf8')
  assert.match(submitSrc, /persistCardioTimePreference/)
  assert.match(submitSrc, /after\(\(\)\s*=>[\s\S]*?republishActivePlanCardio/)
  assert.doesNotMatch(submitSrc, /await saveCardioTimeAnswer\(/)
  assert.doesNotMatch(submitSrc, /await activatePlan\(/)
  pass('weekly check-in saves cardio preference fast and republishes after the response')
}

{
  const pcos = buildMedicalPlanConstraintLines({
    onboarding_data: {
      medical: {
        conditions: formatMedicalConditionNotes(['pcos'], ''),
        acne: 'currently',
      },
    },
  }).join('\n')
  assert.match(pcos, /PCOS/i)
  assert.match(pcos, /Acne/i)

  const celiac = buildMedicalPlanConstraintLines({
    onboarding_data: { medical: { conditions: formatMedicalConditionNotes(['celiac_gluten'], '') } },
  }).join('\n')
  assert.match(celiac, /gluten/i)

  const hr = buildMedicalPlanConstraintLines({
    onboarding_data: {
      medical: { conditions: formatMedicalConditionNotes(['elevated_heart_rate'], '') },
    },
  }).join('\n')
  assert.match(hr, /heart rate|arrhythmia/i)

  const pregnancy = buildMedicalPlanConstraintLines({
    onboarding_data: {
      medical: { conditions: formatMedicalConditionNotes(['pregnancy_breastfeeding'], '') },
    },
  }).join('\n')
  assert.match(pregnancy, /Pregnancy|breastfeeding/i)
  pass('medical constraint builder emits rules for PCOS, celiac, elevated HR, pregnancy')
}

console.log('\nAll cardio tier checks passed.')
