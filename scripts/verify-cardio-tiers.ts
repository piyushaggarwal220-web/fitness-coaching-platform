/**
 * Checks for the extra-cardio time question (plenty | limited | none).
 * Run: npx tsx scripts/verify-cardio-tiers.ts
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  applyCardioTierToText,
  buildCardioPlanText,
  CARDIO_TIER_VALUES,
  cardioTierForPlan,
  cardioTierFromSource,
  DEFAULT_ELEVATED_CARDIO_TIER,
  hasElevatedCardioLine,
  parseCardioTier,
} from '../src/lib/ai/cardio-tiers'
import { extractStepCount } from '../src/lib/ai/cardio-steps'
import { buildTrackerSnapshot } from '../src/lib/daily-tracker/parser'
import { applyLifestyleGuidance } from '../src/lib/lifestyle-guidance'
import { CARDIO_TIME_OPTIONS } from '../src/lib/onboarding'
import { cardioTextForAnswer } from '../src/lib/cardio-time-update'

function pass(label: string) {
  console.log(`  ✓ ${label}`)
}

const plenty = { onboarding_data: { training: { cardioTime: 'plenty' }, lifestyle: { dailySteps: '3000_6000' } } }
const limited = { onboarding_data: { training: { cardioTime: 'limited' }, lifestyle: { dailySteps: '3000_6000' } } }
const none = { onboarding_data: { training: { cardioTime: 'none' }, lifestyle: { dailySteps: '3000_6000' } } }
const unanswered = { onboarding_data: { training: { cardioTime: null }, lifestyle: { dailySteps: '3000_6000' } } }

assert.deepEqual([...CARDIO_TIER_VALUES], ['plenty', 'limited', 'none'])
assert.deepEqual(
  CARDIO_TIME_OPTIONS.map((o) => o.value),
  [...CARDIO_TIER_VALUES]
)
pass('onboarding options match the tier values')

assert.equal(parseCardioTier('plenty'), 'plenty')
assert.equal(parseCardioTier(' none '), 'none')
assert.equal(parseCardioTier('everyday'), null)
assert.equal(parseCardioTier(null), null)
assert.equal(cardioTierFromSource(unanswered), null)
assert.equal(cardioTierFromSource(null), null)
assert.equal(cardioTierForPlan(unanswered), DEFAULT_ELEVATED_CARDIO_TIER)
assert.equal(cardioTierForPlan(null), DEFAULT_ELEVATED_CARDIO_TIER)
pass('parses tier values and defaults unanswered clients to elevated cardio')

// No answer: still get the default elevated tier, never steps-only.
const unansweredText = applyCardioTierToText(unanswered, '9000 steps')
assert.equal(extractStepCount(unansweredText), 9000)
assert.ok(hasElevatedCardioLine(unansweredText))
assert.match(unansweredText, /Elevated cardio: 15 min a day/)
assert.ok(hasElevatedCardioLine(applyCardioTierToText(null, '9000 steps')))
pass('clients without a tier answer still get elevated cardio')

// Plenty: steps kept, 30 min elevated line.
const plentyText = applyCardioTierToText(plenty, '9000 steps')
assert.equal(extractStepCount(plentyText), 9000)
assert.ok(hasElevatedCardioLine(plentyText))
assert.match(plentyText, /Elevated cardio: 30 min, 5 days a week/)
pass('plenty keeps the step target and adds 150 min a week of elevated cardio')

// Limited: steps kept, uses the habit default when the text has no steps.
const limitedText = applyCardioTierToText(limited, 'Elevated cardio only')
assert.equal(extractStepCount(limitedText), 8000)
assert.match(limitedText, /Elevated cardio: 15 min a day/)
assert.match(limitedText, /static jogging/)
pass('limited keeps steps, falls back to habit, and lists home and gym options')

// None: no step target at all, even if the model wrote one.
const noneText = applyCardioTierToText(none, '9000 steps')
assert.equal(extractStepCount(noneText), null)
assert.ok(hasElevatedCardioLine(noneText))
assert.match(noneText, /Elevated cardio: 10 min, 2 days a week/)
assert.doesNotMatch(noneText, /steps/i)
pass('none drops the step target and keeps only elevated cardio')

// Writing style: client-facing cardio text has no hyphen or dash characters.
for (const tier of CARDIO_TIER_VALUES) {
  assert.doesNotMatch(buildCardioPlanText(tier, 8000), /[-–—]/)
}
pass('tier text uses no hyphens or dashes')

// Tracker contract: elevated line becomes one timed cardio item; steps stay a steps item.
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
const plentySteps = plentyCardio.find((i) => i.type === 'cardio' && i.unit === 'steps')
const plentyElevated = plentyCardio.find((i) => i.type === 'cardio' && i.unit === 'min')
assert.ok(plentySteps && String(plentySteps.target) === '9000')
assert.ok(plentyElevated && String(plentyElevated.target) === '30')
pass('tracker shows steps and a 30 min elevated cardio item for plenty')

const noneSnapshot = snapshotFor(noneText)
const noneCardio = noneSnapshot.items.filter((i) => i.type === 'cardio')
assert.equal(noneCardio.some((i) => i.type === 'cardio' && i.unit === 'steps'), false)
const noneElevated = noneCardio.find((i) => i.type === 'cardio' && i.unit === 'min')
assert.ok(noneElevated && String(noneElevated.target) === '10')
pass('tracker has no step item for none, and a 10 min elevated item')

// Publish path: lifestyle guidance must not strip elevated cardio.
const publishedPlenty = applyLifestyleGuidance(
  { cardio_plan: '9000 steps', coach_notes: '', nutrition_plan: '', workout_plan: '' },
  plenty
)
assert.ok(hasElevatedCardioLine(publishedPlenty.cardio_plan))
assert.equal(extractStepCount(publishedPlenty.cardio_plan), 9000)
pass('publish keeps elevated cardio for plenty')

const publishedNone = applyLifestyleGuidance(
  { cardio_plan: '9000 steps', coach_notes: '', nutrition_plan: '', workout_plan: '' },
  none
)
assert.ok(hasElevatedCardioLine(publishedNone.cardio_plan))
assert.equal(extractStepCount(publishedNone.cardio_plan), null)
assert.equal(publishedNone.addedSteps, false)
pass('publish keeps the none tier without a step target')

const publishedUnanswered = applyLifestyleGuidance(
  { cardio_plan: '', coach_notes: '', nutrition_plan: '', workout_plan: '' },
  unanswered
)
assert.equal(extractStepCount(publishedUnanswered.cardio_plan), 8000)
assert.ok(hasElevatedCardioLine(publishedUnanswered.cardio_plan))
assert.match(publishedUnanswered.cardio_plan, /Elevated cardio: 15 min a day/)
assert.equal(publishedUnanswered.addedSteps, true)
assert.equal(publishedUnanswered.addedElevatedCardio, true)
pass('clients without a tier still get elevated cardio on publish')

// Dashboard answer: the active plan's cardio is rewritten for the chosen tier.
const answeredPlenty = cardioTextForAnswer(
  { training: {}, lifestyle: { dailySteps: '3000_6000' } },
  '8000 steps\nSome old cardio note',
  'plenty'
)
assert.equal(extractStepCount(answeredPlenty), 8000)
assert.ok(hasElevatedCardioLine(answeredPlenty))
assert.doesNotMatch(answeredPlenty, /old cardio note/)
pass('dashboard answer rewrites the active cardio for the chosen tier')

// Applying the same answer twice does not change the text (no needless republish).
assert.equal(
  cardioTextForAnswer({ training: {}, lifestyle: { dailySteps: '3000_6000' } }, answeredPlenty, 'plenty'),
  answeredPlenty
)
pass('re-applying the same tier is a no-op')

const answeredNone = cardioTextForAnswer({ training: {} }, '8000 steps', 'none')
assert.equal(extractStepCount(answeredNone), null)
assert.ok(hasElevatedCardioLine(answeredNone))
pass('dashboard answer "none" removes the step target')

// Check-in submit must never block on full plan activation (browser "Failed to fetch").
{
  const submitSrc = readFileSync(join(process.cwd(), 'src/app/api/checkin/submit/route.ts'), 'utf8')
  assert.match(submitSrc, /persistCardioTimePreference/)
  assert.match(submitSrc, /after\(\(\)\s*=>[\s\S]*?republishActivePlanCardio/)
  assert.doesNotMatch(submitSrc, /await saveCardioTimeAnswer\(/)
  assert.doesNotMatch(submitSrc, /await activatePlan\(/)
  pass('weekly check-in saves cardio preference fast and republishes after the response')
}

console.log('\nAll cardio tier checks passed.')
