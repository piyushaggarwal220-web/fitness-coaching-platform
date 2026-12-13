/**
 * Home summary: what is happening now, and the next thing to do.
 */

import { absentPlanCopy } from '@/lib/client-plan-presence'
import { getCheckinTypeDisplayName } from '@/lib/checkin-schedule'
import { UPDATED_PLAN_READY_WITHIN_LABEL } from '@/lib/checkin-reply-timing'
import { INSTANT_PLAN_WINDOW_LABEL } from '@/lib/plan-delivery-window'
import { PLAN_DELIVERY_HOURS } from '@/lib/purchase-dashboard'

export type NewClientStep = {
  id: string
  label: string
  state: 'done' | 'current' | 'upcoming'
}

export type NewClientStatus = {
  happeningNow: string
  nextAction: string
  summary: string[]
  actionLabel: string | null
  actionHref: string | null
  steps: NewClientStep[]
  showChecklist: boolean
}

export type NewClientStatusInput = {
  onboardingComplete: boolean
  planDelivered: boolean
  hasActivePlan: boolean
  dietOpened: boolean
  workoutOpened: boolean
  generationStatus?: string | null
  instantDelivery: boolean
  weeklyCheckinSubmitted: boolean
  weeklyPlanDeliveredAfterCheckin: boolean
  dueCheckinType?: 'weekly' | 'mid_week' | null
  nextCheckinLabel?: string | null
  expectedDeliveryLabel?: string | null
  planTitle?: string | null
  todaySummary?: string | null
  coachingWeek?: number | null
}

const STEP_LABELS = [
  { id: 'onboarding', label: 'Finish the assessment' },
  { id: 'plan', label: 'Receive your plan' },
  { id: 'open', label: 'Open diet and workout' },
  { id: 'follow', label: 'Follow today in the tracker' },
  { id: 'checkin', label: 'Submit the weekly check-in' },
] as const

function stepsFor(currentId: (typeof STEP_LABELS)[number]['id']): NewClientStep[] {
  const currentIndex = STEP_LABELS.findIndex((step) => step.id === currentId)
  return STEP_LABELS.map((step, index) => ({
    id: step.id,
    label: step.label,
    state: index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'upcoming',
  }))
}

/** First-week steps stay during week 1, until the first Sunday check-in is submitted. */
function stillInFirstWeek(input: NewClientStatusInput): boolean {
  if (input.weeklyCheckinSubmitted) return false
  if (typeof input.coachingWeek === 'number' && input.coachingWeek > 1) return false
  return true
}

function summaryLines(input: NewClientStatusInput): string[] {
  const plan = input.hasActivePlan
    ? `${input.planTitle?.trim() || 'Your coaching plan'} is in My Plan.`
    : input.planDelivered
      ? 'The plan is marked delivered.'
      : 'The plan is not in My Plan yet.'
  const today = input.todaySummary?.trim()
    ? input.todaySummary.trim()
    : input.hasActivePlan
      ? 'Log meals, workout, steps, water, and the required cardio.'
      : 'Nothing to log until the plan arrives.'
  const checkin = input.dueCheckinType
    ? null
    : input.nextCheckinLabel
      ? `Next check-in: ${input.nextCheckinLabel}.`
      : 'The next check-in opens on its scheduled day.'
  return [plan, today, checkin, 'Cardio is at least 150 minutes a week, separate from steps.'].filter(
    (line): line is string => Boolean(line)
  )
}

function status(
  input: NewClientStatusInput,
  fields: Omit<NewClientStatus, 'summary' | 'showChecklist'> & { steps: NewClientStep[] }
): NewClientStatus {
  const showChecklist = stillInFirstWeek(input)
  return {
    ...fields,
    summary: summaryLines(input),
    steps: showChecklist ? fields.steps : [],
    showChecklist,
  }
}

export function getNewClientStatus(input: NewClientStatusInput): NewClientStatus {
  if (!input.onboardingComplete) {
    return status(input, {
      happeningNow: 'Your account is ready. The assessment is not finished yet.',
      nextAction: 'Finish the assessment, including photos if they are asked for.',
      actionLabel: 'Continue assessment',
      actionHref: '/onboarding',
      steps: stepsFor('onboarding'),
    })
  }

  if (!input.hasActivePlan) {
    const copy = absentPlanCopy({
      jobStatus: input.generationStatus,
      planDelivered: input.planDelivered,
      instant: input.instantDelivery,
      windowLabel: input.instantDelivery ? INSTANT_PLAN_WINDOW_LABEL : `${PLAN_DELIVERY_HOURS} hours`,
    })
    return status(input, {
      happeningNow: copy.headline,
      nextAction: copy.inProgress
        ? `${copy.detail} You do not need to do anything until it arrives.`
        : copy.detail,
      actionLabel: input.planDelivered ? 'Open My Plan' : null,
      actionHref: input.planDelivered ? '/plan' : null,
      steps: stepsFor('plan'),
    })
  }

  if (input.weeklyCheckinSubmitted && !input.weeklyPlanDeliveredAfterCheckin) {
    return status(input, {
      happeningNow: 'Your Sunday check-in is in. The updated plan is being prepared.',
      nextAction: `Check My Plan within ${UPDATED_PLAN_READY_WITHIN_LABEL}. Follow the current plan until then.`,
      actionLabel: 'Open My Plan',
      actionHref: '/plan',
      steps: stepsFor('checkin'),
    })
  }

  const opened = input.dietOpened && input.workoutOpened
  if (!opened) {
    const missing =
      !input.dietOpened && !input.workoutOpened
        ? 'Open both the diet and the workout in My Plan.'
        : !input.dietOpened
          ? 'Open the diet in My Plan. The workout is already opened.'
          : 'Open the workout in My Plan. The diet is already opened.'
    return status(input, {
      happeningNow: 'Your plan is ready in My Plan.',
      nextAction: `${missing} That unlocks today’s tracker.`,
      actionLabel: 'Open My Plan',
      actionHref: '/plan',
      steps: stepsFor('open'),
    })
  }

  if (input.dueCheckinType) {
    const name = getCheckinTypeDisplayName(input.dueCheckinType)
    return status(input, {
      happeningNow: `${name} is open now.`,
      nextAction:
        input.dueCheckinType === 'weekly'
          ? 'Submit this Sunday check-in with your weight, measurements, and photos.'
          : 'Submit this mid-week check-in.',
      actionLabel: `Start ${name}`,
      actionHref: input.dueCheckinType === 'weekly' ? '/checkin' : '/checkin/mid-week',
      steps: stepsFor('checkin'),
    })
  }

  const firstWeek = !input.weeklyCheckinSubmitted
  return status(input, {
    happeningNow: firstWeek
      ? 'Your first week is underway. Diet and workout are open.'
      : 'Your current plan is active.',
    nextAction: 'Log today’s meals, workout, steps, water, and required cardio.',
    actionLabel: 'Open today’s tracker',
    actionHref: '/tracker',
    steps: stepsFor('follow'),
  })
}
