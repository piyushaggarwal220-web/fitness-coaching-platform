import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { painReplyRules, triageCheckinPain } from '@/lib/checkin-pain-policy'

describe('triageCheckinPain', () => {
  it('treats chest pain and numbness as red flags', () => {
    assert.equal(triageCheckinPain({ pain_injuries: 'sharp chest pain on the treadmill' }), 'red_flag')
    assert.equal(triageCheckinPain({ adherence_struggles: 'numbness down my left leg' }), 'red_flag')
  })

  it('does not treat a missed routine as a fall', () => {
    assert.equal(triageCheckinPain({ adherence_struggles: 'I fell off my routine after travel' }), 'none')
  })

  it('treats posture and back pain as pain, not a red flag', () => {
    assert.equal(triageCheckinPain({ pain_injuries: 'upper back stiff from desk work' }), 'pain')
    assert.equal(triageCheckinPain({ pain_injuries: 'lower back ache after deadlifts' }), 'pain')
  })

  it('returns none when no pain is mentioned', () => {
    assert.equal(triageCheckinPain({ progress_notes: 'belt one notch tighter' }), 'none')
    assert.equal(triageCheckinPain({}), 'none')
  })
})

describe('painReplyRules', () => {
  it('gives no rules without pain', () => {
    assert.deepEqual(painReplyRules({ progress_notes: 'good week' }), [])
  })

  it('uses posture guidance for upper back pain', () => {
    const rules = painReplyRules({ pain_injuries: 'upper back pain from laptop work' }).join(' ')
    assert.match(rules, /Upper back or neck pain is usually posture/)
    assert.doesNotMatch(rules, /Lower back pain is usually/)
  })

  it('uses strength guidance for lower back pain', () => {
    const rules = painReplyRules({ pain_injuries: 'lower back tight after squats' }).join(' ')
    assert.match(rules, /Lower back pain is usually a weak lower back/)
  })

  it('never tells the client to stop training', () => {
    const rules = painReplyRules({ pain_injuries: 'knee sore' }).join(' ')
    assert.match(rules, /Never tell them to stop training altogether/)
  })
})
