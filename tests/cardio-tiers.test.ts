import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyCardioTierToText,
  buildCardioPlanText,
  CARDIO_WEEKLY_MINUTES,
  hasLowerLimbJointLimit,
  type CardioTier,
} from '@/lib/ai/cardio-tiers'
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
    assert.equal(next.cardio_plan, coachText)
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
})
