'use client'

/**
 * Local preview of the new-client status section and the Sunday check-in cardio rewrite.
 * Not linked from the app. Open http://localhost:3000/dev/new-client-status
 */

import { useMemo, useState } from 'react'
import { NewClientStatus } from '@/components/dashboard/NewClientStatus'
import { ensureElevatedHeartRateCardio } from '@/lib/ai/cardio-tiers'
import { splitStepsAndCardioPlan } from '@/lib/cardio-plan-display'
import { getNewClientStatus, type NewClientStatusInput } from '@/lib/new-client-status'
import { clientColors as colors, spacing } from '@/lib/design-tokens'

const STATES: { id: string; label: string; input: NewClientStatusInput }[] = [
  {
    id: 'assessment',
    label: 'Assessment unfinished',
    input: {
      onboardingComplete: false,
      planDelivered: false,
      hasActivePlan: false,
      dietOpened: false,
      workoutOpened: false,
      instantDelivery: true,
      weeklyCheckinSubmitted: false,
      weeklyPlanDeliveredAfterCheckin: false,
    },
  },
  {
    id: 'preparing',
    label: 'Plan being prepared',
    input: {
      onboardingComplete: true,
      planDelivered: false,
      hasActivePlan: false,
      dietOpened: false,
      workoutOpened: false,
      generationStatus: 'generating',
      instantDelivery: true,
      weeklyCheckinSubmitted: false,
      weeklyPlanDeliveredAfterCheckin: false,
    },
  },
  {
    id: 'ready',
    label: 'Plan ready, not opened',
    input: {
      onboardingComplete: true,
      planDelivered: true,
      hasActivePlan: true,
      dietOpened: false,
      workoutOpened: false,
      instantDelivery: true,
      weeklyCheckinSubmitted: false,
      weeklyPlanDeliveredAfterCheckin: false,
    },
  },
  {
    id: 'following',
    label: 'First week underway',
    input: {
      onboardingComplete: true,
      planDelivered: true,
      hasActivePlan: true,
      dietOpened: true,
      workoutOpened: true,
      instantDelivery: true,
      weeklyCheckinSubmitted: false,
      weeklyPlanDeliveredAfterCheckin: false,
      nextCheckinLabel: 'Wednesday, Day 3 check-in',
    },
  },
  {
    id: 'midweek',
    label: 'Mid-week check-in due',
    input: {
      onboardingComplete: true,
      planDelivered: true,
      hasActivePlan: true,
      dietOpened: true,
      workoutOpened: true,
      instantDelivery: true,
      weeklyCheckinSubmitted: false,
      weeklyPlanDeliveredAfterCheckin: false,
      dueCheckinType: 'mid_week',
    },
  },
  {
    id: 'sunday',
    label: 'Sunday check-in due',
    input: {
      onboardingComplete: true,
      planDelivered: true,
      hasActivePlan: true,
      dietOpened: true,
      workoutOpened: true,
      instantDelivery: true,
      weeklyCheckinSubmitted: false,
      weeklyPlanDeliveredAfterCheckin: false,
      dueCheckinType: 'weekly',
    },
  },
  {
    id: 'ongoing',
    label: 'Later week summary',
    input: {
      onboardingComplete: true,
      planDelivered: true,
      hasActivePlan: true,
      dietOpened: true,
      workoutOpened: true,
      instantDelivery: true,
      weeklyCheckinSubmitted: true,
      weeklyPlanDeliveredAfterCheckin: true,
      nextCheckinLabel: 'Sunday, Weekly Check-in',
      coachingWeek: 14,
      planTitle: 'Week 14 Updated Plan',
      todaySummary: '40% of today’s tracker is done.',
    },
  },
  {
    id: 'waiting',
    label: 'Sunday check-in submitted',
    input: {
      onboardingComplete: true,
      planDelivered: true,
      hasActivePlan: true,
      dietOpened: true,
      workoutOpened: true,
      instantDelivery: true,
      weeklyCheckinSubmitted: true,
      weeklyPlanDeliveredAfterCheckin: false,
    },
  },
]

const STEPS_ONLY = '8000 steps'
const COACH_WEEK =
  '8000 steps\nElevated cardio: 30 min, 5 days a week (150 min a week). Coach chose brisk walks.'

export default function NewClientStatusPreviewPage() {
  const [stateId, setStateId] = useState(STATES[2]!.id)
  const selected = STATES.find((state) => state.id === stateId) ?? STATES[0]!
  const status = getNewClientStatus(selected.input)
  const afterCheckin = useMemo(
    () =>
      ensureElevatedHeartRateCardio(
        {
          injuries: null,
          medical_notes: null,
          onboarding_data: {
            training: { cardioTime: 'plenty', location: 'gym', hasSmartwatch: 'no' },
            lifestyle: { dailySteps: '3000_6000' },
          },
        },
        STEPS_ONLY
      ),
    []
  )
  const split = splitStepsAndCardioPlan(afterCheckin)
  const coachKept = useMemo(
    () =>
      ensureElevatedHeartRateCardio(
        {
          injuries: null,
          medical_notes: null,
          onboarding_data: {
            training: { cardioTime: 'plenty', location: 'gym', hasSmartwatch: 'no' },
            lifestyle: { dailySteps: '3000_6000' },
          },
        },
        COACH_WEEK
      ),
    []
  )

  return (
    <main
      style={{
        minHeight: '100vh',
        background: colors.bgPrimary,
        color: colors.textPrimary,
        padding: spacing[5],
        fontFamily: 'Manrope, sans-serif',
      }}
    >
      <div style={{ maxWidth: 640, margin: '0 auto' }}>
        <h1 style={{ margin: 0, fontSize: 28, letterSpacing: '-0.03em' }}>New client status</h1>
        <p style={{ margin: '8px 0 16px', color: colors.textSecondary, lineHeight: 1.5 }}>
          Local preview. Nothing on this page is saved.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: spacing[4] }}>
          {STATES.map((state) => (
            <button
              key={state.id}
              type="button"
              onClick={() => setStateId(state.id)}
              style={{
                minHeight: 36,
                padding: '6px 12px',
                borderRadius: 999,
                border: `1px solid ${state.id === stateId ? colors.accent : colors.borderSubtle}`,
                background: state.id === stateId ? colors.accent : colors.bgCard,
                color: state.id === stateId ? colors.textInverse : colors.textPrimary,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {state.label}
            </button>
          ))}
        </div>
        {status ? <NewClientStatus status={status} /> : <p>This client is past the new-client stage.</p>}

        <section style={{ marginTop: spacing[6] }}>
          <h2 style={{ margin: '0 0 8px', fontSize: 22 }}>After the next Sunday check-in</h2>
          <p style={{ margin: '0 0 12px', color: colors.textSecondary, lineHeight: 1.5 }}>
            A steps-only plan receives elevated heart-rate cardio when that check-in is submitted.
          </p>
          <div
            style={{
              background: colors.bgCard,
              border: `1px solid ${colors.borderSubtle}`,
              borderRadius: 16,
              padding: spacing[4],
              marginBottom: spacing[3],
            }}
          >
            <p style={{ margin: 0, fontSize: 13, fontWeight: 700, color: colors.textMuted }}>Before</p>
            <pre style={{ margin: '8px 0 0', whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>{STEPS_ONLY}</pre>
          </div>
          <div
            style={{
              background: colors.bgCard,
              border: `1px solid ${colors.borderSubtle}`,
              borderRadius: 16,
              padding: spacing[4],
            }}
          >
            <p style={{ margin: 0, fontSize: 13, fontWeight: 700, color: colors.textMuted }}>Daily step target</p>
            <pre style={{ margin: '8px 0 12px', whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>{split.steps}</pre>
            <p style={{ margin: 0, fontSize: 13, fontWeight: 700, color: colors.textMuted }}>Cardio target</p>
            <pre style={{ margin: '8px 0 0', whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>{split.cardio}</pre>
          </div>
          <div
            style={{
              background: colors.bgCard,
              border: `1px solid ${colors.borderSubtle}`,
              borderRadius: 16,
              padding: spacing[4],
              marginTop: spacing[3],
            }}
          >
            <p style={{ margin: 0, fontSize: 13, fontWeight: 700, color: colors.textMuted }}>
              150 minute session already written
            </p>
            <p style={{ margin: '8px 0 0', color: colors.textSecondary, lineHeight: 1.5 }}>
              Coach wording stays. Only the heart-rate line is added.
            </p>
            <pre style={{ margin: '8px 0 0', whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>{coachKept}</pre>
          </div>
        </section>
      </div>
    </main>
  )
}
