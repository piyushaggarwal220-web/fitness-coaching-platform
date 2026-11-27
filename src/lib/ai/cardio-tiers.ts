/**
 * Extra elevated-heart-rate cardio by how much time the client can give it.
 *
 * Onboarding asks `training.cardioTime`. The cardio section is built here,
 * deterministically, so the model cannot drift on minutes or sessions.
 * Clients without an answer keep the steps-only cardio plan.
 *
 * Tracker contract: every non-steps line becomes one cardio item, and its
 * activity name is the text before the first ":" or "-". Keep the elevated
 * line starting with "Elevated cardio:" and its first "N min" as the target.
 */

import { defaultDailyStepTarget, extractStepCount, formatStepsOnlyCardio } from '@/lib/ai/cardio-steps'

export const CARDIO_TIER_VALUES = ['plenty', 'limited', 'none'] as const
export type CardioTier = (typeof CARDIO_TIER_VALUES)[number]

/** Structural subset of the onboarding profile this module reads. */
export type CardioTierSource = {
  onboarding_data?: {
    training?: { cardioTime?: string | null } | null
    lifestyle?: { dailySteps?: string | null } | null
  } | null
} | null | undefined

const ELEVATED_CARDIO_LINE: Record<CardioTier, string> = {
  plenty:
    'Elevated cardio: 30 min, 5 days a week (150 min a week). Choose any: incline walk, cycling, rowing, stair climber, or an outdoor jog or run.',
  limited:
    'Elevated cardio: 15 min a day. Pick one each day. At home: static jogging, jumping jacks, high knees, skipping rope, or step ups. At the gym: treadmill jog, bike sprint, rowing machine, or stair climber.',
  none:
    'Elevated cardio: 10 min, 2 days a week. Pick one: static jogging, jumping jacks, high knees, skipping rope, or step ups at home, or treadmill jog, bike sprint, or rowing machine at the gym. On training days, finish with 3 to 5 minutes of any of these.',
}

/** The no-time tier has no daily step target. Everyone else keeps steps. */
export function tierKeepsSteps(tier: CardioTier): boolean {
  return tier !== 'none'
}

export function parseCardioTier(value: unknown): CardioTier | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return (CARDIO_TIER_VALUES as readonly string[]).includes(trimmed) ? (trimmed as CardioTier) : null
}

export function cardioTierFromSource(source: CardioTierSource): CardioTier | null {
  return parseCardioTier(source?.onboarding_data?.training?.cardioTime)
}

export function hasElevatedCardioLine(text: string | null | undefined): boolean {
  return /^\s*elevated cardio\b/im.test(text ?? '')
}

/** Full cardio section text for a tier. Steps line first when the tier keeps steps. */
export function buildCardioPlanText(tier: CardioTier, steps: number | null): string {
  const lines: string[] = []
  if (tierKeepsSteps(tier) && steps != null) lines.push(formatStepsOnlyCardio(steps))
  lines.push(ELEVATED_CARDIO_LINE[tier])
  return lines.join('\n')
}

/**
 * Rewrites a steps-based cardio text for a tier-answered client.
 * Returns the text unchanged when the client has no tier answer.
 */
export function applyCardioTierToText(source: CardioTierSource, cardioText: string | null | undefined): string {
  const tier = cardioTierFromSource(source)
  if (!tier) return cardioText ?? ''
  const habit = source?.onboarding_data?.lifestyle?.dailySteps
  const steps = tierKeepsSteps(tier)
    ? (extractStepCount(cardioText) ?? defaultDailyStepTarget(habit))
    : null
  return buildCardioPlanText(tier, steps)
}
