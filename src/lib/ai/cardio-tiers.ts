/**
 * Extra elevated-heart-rate cardio by how much time the client can give it.
 *
 * Onboarding asks `training.cardioTime`, preferred modes, incline-walk after
 * gym, and smartwatch. The cardio section is built here so the model cannot
 * invent modalities the client cannot do.
 *
 * Tracker contract: every non-steps line becomes one cardio item, and its
 * activity name is the text before the first ":" or "-". Keep the elevated
 * line starting with "Elevated cardio:" and its first "N min" as the target.
 *
 * Joint limits: clients who report a knee, ankle, hip, or foot problem get
 * low-impact options only (no jogging, jumping, high knees, skipping, or stairs).
 */

import { defaultDailyStepTarget, extractStepCount, formatStepsOnlyCardio } from '@/lib/ai/cardio-steps'

export const CARDIO_TIER_VALUES = ['plenty', 'limited', 'none'] as const
export type CardioTier = (typeof CARDIO_TIER_VALUES)[number]

export type CardioMode =
  | 'incline_walk'
  | 'running'
  | 'skipping'
  | 'cycling'
  | 'rowing'
  | 'stair_climber'
  | 'elliptical'
  | 'none'

/** Structural subset of the onboarding profile this module reads. */
export type CardioTierSource = {
  injuries?: string | null
  medical_notes?: string | null
  onboarding_data?: {
    training?: {
      cardioTime?: string | null
      cardioModes?: string[] | null
      inclineWalkAfterGym?: string | null
      hasSmartwatch?: string | null
      exercisesDisliked?: string | null
      location?: string | null
    } | null
    lifestyle?: { dailySteps?: string | null } | null
    medical?: { conditions?: string | null } | null
  } | null
} | null | undefined

const MODE_PHRASE: Record<Exclude<CardioMode, 'none'>, string> = {
  incline_walk: 'incline walk',
  running: 'running / jogging',
  skipping: 'skipping rope',
  cycling: 'stationary bike / cycling',
  rowing: 'rowing machine',
  stair_climber: 'stair climber',
  elliptical: 'elliptical',
}

const HIGH_IMPACT_MODES = new Set<CardioMode>(['running', 'skipping', 'stair_climber'])

const ELEVATED_CARDIO_LINE: Record<CardioTier, string> = {
  plenty:
    'Elevated cardio: 30 min, 5 days a week (150 min a week). Choose any: incline walk, cycling, rowing, stair climber, or an outdoor jog or run.',
  limited:
    'Elevated cardio: 15 min a day. Pick one each day. At home: static jogging, jumping jacks, high knees, skipping rope, or step ups. At the gym: treadmill jog, bike sprint, rowing machine, or stair climber.',
  none:
    'Elevated cardio: 10 min, 2 days a week. Pick one: static jogging, jumping jacks, high knees, skipping rope, or step ups at home, or treadmill jog, bike sprint, or rowing machine at the gym. On training days, finish with 3 to 5 minutes of any of these.',
}

/** Same tiers, with no jumping, running, or stairs. Used when a knee, ankle, hip, or foot limit is reported. */
const ELEVATED_CARDIO_LINE_LOW_IMPACT: Record<CardioTier, string> = {
  plenty:
    'Elevated cardio: 30 min, 5 days a week (150 min a week). Choose any: incline walk, stationary bike, rowing machine, or swimming.',
  limited:
    'Elevated cardio: 15 min a day. Pick one each day. At home: brisk marching on the spot, or seated arm cycling. At the gym: stationary bike, rowing machine, or incline walk.',
  none:
    'Elevated cardio: 10 min, 2 days a week. Pick one: brisk marching on the spot or seated arm cycling at home, or stationary bike or rowing machine at the gym. On training days, finish with 3 to 5 minutes of any of these.',
}

const TIER_MINUTES: Record<CardioTier, { minutes: number; cadence: string }> = {
  plenty: { minutes: 30, cadence: '5 days a week (150 min a week)' },
  limited: { minutes: 15, cadence: 'a day' },
  none: { minutes: 10, cadence: '2 days a week' },
}

/** Joint words that rule out high-impact cardio. "None" and blank answers do not match. */
const LOWER_LIMB_JOINT_LIMIT = /\b(knees?|ankles?|hips?|achilles|shins?|feet|foot|plantar|meniscus|acl)\b/i

/** Sciatica, deadlifts, and forward leans should not be given a rowing machine. */
export function avoidsForwardLeanCardio(source: CardioTierSource): boolean {
  const text = [
    source?.injuries,
    source?.medical_notes,
    source?.onboarding_data?.medical?.conditions,
    source?.onboarding_data?.training?.exercisesDisliked,
  ]
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .join(' ')
  return /\b(sciatica|deadlifts?|lean(?:ing)? forward|forward lean)\b/i.test(text)
}

function withoutRowing(line: string): string {
  return line
    .replace(/,?\s*rowing machine/gi, '')
    .replace(/,?\s*rowing/gi, '')
    .replace(/,\s*,/g, ',')
    .replace(/:\s*,/g, ': ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** True when the client's injury or medical text names a knee, ankle, hip, or foot problem. */
export function hasLowerLimbJointLimit(source: CardioTierSource): boolean {
  const text = [source?.injuries, source?.medical_notes, source?.onboarding_data?.medical?.conditions]
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .join(' ')
  return LOWER_LIMB_JOINT_LIMIT.test(text)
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

/**
 * Every published plan gets elevated heart-rate cardio. Clients who answered
 * the cardio-time question keep that tier. Everyone else defaults to limited
 * (15 min a day) so a missing answer can never strip elevated cardio back to
 * steps-only.
 */
export const DEFAULT_ELEVATED_CARDIO_TIER: CardioTier = 'limited'

export function cardioTierForPlan(source: CardioTierSource): CardioTier {
  return cardioTierFromSource(source) ?? DEFAULT_ELEVATED_CARDIO_TIER
}

export function hasElevatedCardioLine(text: string | null | undefined): boolean {
  return /^\s*elevated cardio\b/im.test(text ?? '')
}

export function preferredCardioModes(source: CardioTierSource): CardioMode[] {
  const raw = source?.onboarding_data?.training?.cardioModes ?? []
  return raw.filter(
    (value): value is CardioMode =>
      typeof value === 'string' && (value === 'none' || value in MODE_PHRASE)
  )
}

function usablePreferredModes(source: CardioTierSource, lowImpact: boolean): Exclude<CardioMode, 'none'>[] {
  const preferred = preferredCardioModes(source).filter((mode): mode is Exclude<CardioMode, 'none'> => mode !== 'none')
  if (preferred.length === 0) return []
  const avoidRow = avoidsForwardLeanCardio(source)
  return preferred.filter((mode) => {
    if (lowImpact && HIGH_IMPACT_MODES.has(mode)) return false
    if (avoidRow && mode === 'rowing') return false
    return true
  })
}

function buildPreferredElevatedLine(
  tier: CardioTier,
  modes: Exclude<CardioMode, 'none'>[]
): string {
  const { minutes, cadence } = TIER_MINUTES[tier]
  const list =
    modes.length === 1
      ? MODE_PHRASE[modes[0]!]
      : modes.map((mode) => MODE_PHRASE[mode]).join(', ').replace(/, ([^,]+)$/, ', or $1')
  if (tier === 'none') {
    return `Elevated cardio: ${minutes} min, ${cadence}. Use only: ${list}. On training days, finish with 3 to 5 minutes of any of these.`
  }
  if (tier === 'limited') {
    return `Elevated cardio: ${minutes} min ${cadence}. Pick one each day from what you can do: ${list}.`
  }
  return `Elevated cardio: ${minutes} min, ${cadence}. Choose from what you can do: ${list}.`
}

function inclineWalkAfterGymLine(source: CardioTierSource): string | null {
  const answer = source?.onboarding_data?.training?.inclineWalkAfterGym
  if (answer === 'yes') {
    return 'After lifting: finish with an incline walk when you have time at the gym.'
  }
  if (answer === 'sometimes') {
    return 'After lifting: add an incline walk on days you have the extra time.'
  }
  return null
}

function heartRateGuidanceLine(source: CardioTierSource): string {
  const hasWatch = source?.onboarding_data?.training?.hasSmartwatch === 'yes'
  if (hasWatch) {
    return 'Heart rate: use your smartwatch. Target a zone where breathing is hard but you can still speak short phrases (about 120–150 bpm for most adults). Stay in that range for the elevated block.'
  }
  return 'Heart rate: no watch on file. Use the talk test — breathe hard but still speak short phrases. Slow down if you cannot talk. Do not invent a numeric bpm target.'
}

/**
 * Full cardio section text for a tier. Steps line first when the tier keeps steps.
 * Pass `lowImpact` true for clients with a joint limit.
 */
export function buildCardioPlanText(
  tier: CardioTier,
  steps: number | null,
  lowImpact = false,
  source: CardioTierSource = null
): string {
  const lines: string[] = []
  if (tierKeepsSteps(tier) && steps != null) lines.push(formatStepsOnlyCardio(steps))

  const preferred = usablePreferredModes(source, lowImpact)
  let elevated =
    preferred.length > 0
      ? buildPreferredElevatedLine(tier, preferred)
      : lowImpact
        ? ELEVATED_CARDIO_LINE_LOW_IMPACT[tier]
        : ELEVATED_CARDIO_LINE[tier]

  if (avoidsForwardLeanCardio(source)) {
    elevated = withoutRowing(elevated)
  }

  lines.push(elevated)
  const incline = inclineWalkAfterGymLine(source)
  if (incline) lines.push(incline)
  if (source?.onboarding_data?.training?.hasSmartwatch) {
    lines.push(heartRateGuidanceLine(source))
  }
  return lines.join('\n')
}

/**
 * Rewrites cardio text for the client's tier, or the default elevated tier
 * when they have not answered yet. Always includes an elevated-cardio line.
 */
export function applyCardioTierToText(source: CardioTierSource, cardioText: string | null | undefined): string {
  const tier = cardioTierForPlan(source)
  const habit = source?.onboarding_data?.lifestyle?.dailySteps
  const steps = tierKeepsSteps(tier)
    ? (extractStepCount(cardioText) ?? defaultDailyStepTarget(habit))
    : null
  return buildCardioPlanText(tier, steps, hasLowerLimbJointLimit(source), source)
}
