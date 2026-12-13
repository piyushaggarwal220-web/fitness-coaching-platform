import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyCardioTierToText,
  buildCardioPlanText,
  CARDIO_WEEKLY_MINUTES,
  ensureElevatedHeartRateCardio,
  hasElevatedHeartRateCardio,
  hasLowerLimbJointLimit,
  type CardioTier,
} from '@/lib/ai/cardio-tiers'
import { getNewClientStatus } from '@/lib/new-client-status'
import { applyLifestyleGuidance } from '@/lib/lifestyle-guidance'

const HIGH_IMPACT = /jog|jump|high knees|skipping|step ups|sprint|run\b|stair/i
const FLOOR = new RegExp(`Elevated cardio: 30 min, 5 days a week \\(${CARDIO_WEEKLY_MINUTES} min a week\\)`)

function tierSource(
  tier: CardioTier,
  injuries: string | null,
  medicalNotes: string | null = null,
  location: 'gym' | 'home' | 'both' = 'gym'
) {
  return {
    injuries,
    medical_notes: medicalNotes,
    onboarding_data: {
      training: { cardioTime: tier, location },
      lifestyle: { dailySteps: '3000_6000' },
    },
  }
}

describe('joint limit detection', () => {
  it('flags knee, ankle, hip, and foot problems in injuries or medical notes', () => {
    assert.equal(hasLowerLimbJointLimit({ injuries: 'Previous knee strain' }), true)
    assert.equal(hasLowerLimbJointLimit({ injuries: null, medical_notes: 'Sore ankles' }), true)
    assert.equal(hasLowerLimbJointLimit({ injuries: 'Hip flexor tightness' }), true)
    assert.equal(
      hasLowerLimbJointLimit({ onboarding_data: { medical: { conditions: 'Plantar fasciitis' } } }),
      true
    )
  })

  it('does not flag "None", blank answers, or back and shoulder problems', () => {
    assert.equal(hasLowerLimbJointLimit({ injuries: 'None' }), false)
    assert.equal(hasLowerLimbJointLimit({ injuries: '' }), false)
    assert.equal(hasLowerLimbJointLimit({ injuries: 'Lower back stiffness' }), false)
    assert.equal(hasLowerLimbJointLimit({ injuries: 'Mild shoulder tightness' }), false)
    assert.equal(hasLowerLimbJointLimit(null), false)
  })
})

describe('tier cardio text for joint limits', () => {
  for (const tier of ['plenty', 'limited', 'none'] as const) {
    it(`${tier}: keeps the WHO floor when there is no joint limit`, () => {
      const text = applyCardioTierToText(tierSource(tier, 'None'), '9000 steps')
      assert.match(text, FLOOR)
      assert.doesNotMatch(text, /[-–—]/)
      assert.doesNotMatch(text, /15 min a day|10 min, 2 days/)
    })

    it(`${tier}: removes high-impact options when a knee limit is reported`, () => {
      const text = applyCardioTierToText(tierSource(tier, 'Previous knee strain'), '9000 steps')
      const elevated = text.split('\n').find((line) => /^Elevated cardio/.test(line)) ?? ''
      assert.ok(elevated.length > 0, 'elevated line present')
      assert.doesNotMatch(elevated, HIGH_IMPACT)
      assert.doesNotMatch(text, /[-–—]/)
    })
  }

  it('drops rowing when the client cannot lean forward', () => {
    const text = applyCardioTierToText(
      {
        ...tierSource('plenty', 'Sciatica, much better but not gone'),
        onboarding_data: {
          training: {
            cardioTime: 'plenty',
            location: 'gym',
            exercisesDisliked: 'Deadlifts or anything where I have to lean forward',
          },
        },
      },
      '8000 steps'
    )
    assert.doesNotMatch(text, /row/i)
    assert.match(text, /8000 steps/)
  })

  it('home clients get a home menu; gym plenty mentions after lifting', () => {
    const home = applyCardioTierToText(tierSource('plenty', 'None', null, 'home'), '8000 steps')
    assert.match(home, /at home/i)
    assert.doesNotMatch(home, /after lifting/i)

    const gym = applyCardioTierToText(tierSource('plenty', 'None', null, 'gym'), '8000 steps')
    assert.match(gym, /after lifting/i)

    assert.match(buildCardioPlanText('plenty', 8000, false, tierSource('none', null, null, 'home')), FLOOR)
    assert.doesNotMatch(buildCardioPlanText('plenty', 8000, true, tierSource('plenty', null, null, 'home')), HIGH_IMPACT)
  })
})

describe('publish keeps coach edits to the elevated cardio line', () => {
  it('keeps existing cardio text for a tier client with the steps line in place', () => {
    const coachText = '8000 steps\nElevated cardio: 30 min, 5 days a week (150 min a week). Coach chose brisk walks.'
    const next = applyLifestyleGuidance({ cardio_plan: coachText }, tierSource('limited', null))
    assert.match(next.cardio_plan, /Coach chose brisk walks/)
    assert.match(next.cardio_plan, /Heart rate:/)
    assert.equal(next.addedSteps, false)
  })

  it('rebuilds the tier text when the elevated line is missing', () => {
    const next = applyLifestyleGuidance({ cardio_plan: '9000 steps' }, tierSource('plenty', null))
    assert.match(next.cardio_plan, FLOOR)
    assert.match(next.cardio_plan, /9000 steps/)
  })

  it('uses low impact options on publish for a knee limit', () => {
    const next = applyLifestyleGuidance({ cardio_plan: '' }, tierSource('plenty', 'Knee pain on stairs'))
    assert.match(next.cardio_plan, FLOOR)
    assert.doesNotMatch(next.cardio_plan, HIGH_IMPACT)
  })

  it('rebuilds WHO floor for the none tier when the elevated line is missing', () => {
    const next = applyLifestyleGuidance({ cardio_plan: '9000 steps' }, tierSource('none', null))
    assert.match(next.cardio_plan, /9000 steps/)
    assert.match(next.cardio_plan, FLOOR)
    assert.doesNotMatch(next.cardio_plan, /10 min, 2 days|15 min a day/)
  })

  it('gives unanswered clients elevated cardio at the default plenty tier', () => {
    const next = applyLifestyleGuidance(
      { cardio_plan: '9000 steps' },
      {
        injuries: null,
        onboarding_data: { training: { cardioTime: null }, lifestyle: { dailySteps: '3000_6000' } },
      }
    )
    assert.match(next.cardio_plan, /9000 steps/)
    assert.match(next.cardio_plan, FLOOR)
    assert.equal(next.addedElevatedCardio, true)
  })

  it('adds sleep and water notes when they are missing', () => {
    const next = applyLifestyleGuidance(
      { cardio_plan: '', coach_notes: 'Follow this week as written.' },
      tierSource('plenty', null)
    )
    assert.match(next.coach_notes, /Sleep and water/)
    assert.match(next.coach_notes, /Sleep:/)
    assert.match(next.coach_notes, /Water:/)
    assert.equal(next.addedSleepWater, true)
  })

  it('adds elevated heart rate cardio to a steps-only plan', () => {
    const next = ensureElevatedHeartRateCardio(tierSource('plenty', null), '8000 steps')
    assert.equal(hasElevatedHeartRateCardio('8000 steps'), false)
    assert.equal(hasElevatedHeartRateCardio(next), true)
    assert.match(next, /8000 steps/)
    assert.match(next, FLOOR)
    assert.match(next, /Heart rate:/)
  })

  it('keeps a plan that already has elevated heart rate cardio', () => {
    const current =
      '8000 steps\nElevated cardio: 30 min, 5 days a week (150 min a week). Coach chose brisk walks.\nHeart rate: no watch on file. Use the talk test.'
    assert.equal(ensureElevatedHeartRateCardio(tierSource('plenty', null), current), current)
    const shortWeek =
      '8000 steps\nElevated cardio: 10 min, 2 days a week.\nHeart rate: no watch on file. Use the talk test.'
    const raised = ensureElevatedHeartRateCardio(tierSource('plenty', null), shortWeek)
    assert.match(raised, /150 min a week/)
    assert.match(raised, /required/i)
  })

  it('adds only the heart-rate line when the 150 minute session is already written', () => {
    const current = '8000 steps\nElevated cardio: 30 min, 5 days a week (150 min a week). Coach chose brisk walks.'
    const next = ensureElevatedHeartRateCardio(tierSource('plenty', null), current)
    assert.match(next, /Coach chose brisk walks/)
    assert.match(next, /Heart rate:/)
    assert.equal(next.startsWith(current), true)
  })
})

describe('new client status', () => {
  it('tells a new client to open the plan that is ready', () => {
    const status = getNewClientStatus({
      onboardingComplete: true,
      planDelivered: true,
      hasActivePlan: true,
      dietOpened: false,
      workoutOpened: false,
      instantDelivery: true,
      weeklyCheckinSubmitted: false,
      weeklyPlanDeliveredAfterCheckin: false,
    })
    assert.equal(status.happeningNow, 'Your plan is ready in My Plan.')
    assert.match(status.nextAction, /Open both the diet and the workout/)
    assert.equal(status.actionHref, '/plan')
    assert.equal(status.showChecklist, true)
    assert.ok(status.steps.some((step) => step.label === 'Finish the assessment'))
    assert.equal(status.summary.some((line) => line.startsWith('Next:')), false)
  })

  it('hides the first-week checklist after week 1 even when no weekly check-in is stored', () => {
    const status = getNewClientStatus({
      onboardingComplete: true,
      planDelivered: true,
      hasActivePlan: true,
      dietOpened: true,
      workoutOpened: true,
      instantDelivery: true,
      weeklyCheckinSubmitted: false,
      weeklyPlanDeliveredAfterCheckin: false,
      dueCheckinType: 'mid_week',
      coachingWeek: 14,
      planTitle: 'Week 1 fat loss',
    })
    assert.equal(status.showChecklist, false)
    assert.equal(status.steps.length, 0)
    assert.equal(status.summary.some((line) => /open now/.test(line)), false)
  })

  it('keeps a summary after the first weekly check-in plan is delivered', () => {
    const status = getNewClientStatus({
      onboardingComplete: true,
      planDelivered: true,
      hasActivePlan: true,
      dietOpened: true,
      workoutOpened: true,
      instantDelivery: true,
      weeklyCheckinSubmitted: true,
      weeklyPlanDeliveredAfterCheckin: true,
      planTitle: 'Week 4 Updated Plan',
    })
    assert.match(status.happeningNow, /current plan is active/)
    assert.match(status.nextAction, /required cardio/)
    assert.ok(status.summary.some((line) => /150 minutes/.test(line)))
    assert.equal(status.showChecklist, false)
    assert.equal(status.steps.length, 0)
  })
})
