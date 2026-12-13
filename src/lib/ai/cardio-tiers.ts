/**
 * Elevated (brisk) cardio prescription.
 *
 * Cardio time is not asked. Every client gets at least 150 minutes a week.
 * Gym clients do it after lifting when they can, otherwise at home.
 * Home clients get a home bodyweight / jog / cycle menu.
 *
 * Floor: at least 30 minutes a day on 5 days (150 min / week), aligned with the
 * WHO adult moderate aerobic minimum. Never prescribe below that floor.
 *
 * Tracker contract: the steps line is a steps item. The elevated line starts
 * with "Elevated cardio:" and its first "N min" is the cardio target.
 * Heart-rate and after-lifting lines are guidance on that cardio item.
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

/** WHO-aligned floor used for every published elevated-cardio line. */
export const CARDIO_SESSION_MINUTES = 30
export const CARDIO_DAYS_PER_WEEK = 5
export const CARDIO_WEEKLY_MINUTES = CARDIO_SESSION_MINUTES * CARDIO_DAYS_PER_WEEK

const HOME_MENU =
  'brisk walking, jogging in place, jumping jacks, high knees, skipping rope, cycling, or a bodyweight circuit that keeps you breathing hard'
const HOME_MENU_LOW =
  'brisk marching on the spot, seated arm cycling, easy cycling, or a low impact bodyweight circuit that keeps you breathing harder'
const GYM_MENU =
  'incline walk, treadmill jog, stationary bike, rowing machine, stair climber, or elliptical'
const GYM_MENU_LOW = 'incline walk, stationary bike, rowing machine, or elliptical'

const LOWER_LIMB_JOINT_LIMIT = /\b(knees?|ankles?|hips?|achilles|shins?|feet|foot|plantar|meniscus|acl)\b/i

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

export function hasLowerLimbJointLimit(source: CardioTierSource): boolean {
  const text = [source?.injuries, source?.medical_notes, source?.onboarding_data?.medical?.conditions]
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .join(' ')
  return LOWER_LIMB_JOINT_LIMIT.test(text)
}

/** Steps stay on for every published plan (WHO floor uses daily movement + cardio). */
export function tierKeepsSteps(_tier: CardioTier): boolean {
  return true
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
 * Default for missing answers: full WHO floor (30 min × 5 days).
 * Home clients often have no cardioTime answer — they still get this floor.
 */
export const DEFAULT_ELEVATED_CARDIO_TIER: CardioTier = 'plenty'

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
  const preferred = preferredCardioModes(source).filter(
    (mode): mode is Exclude<CardioMode, 'none'> => mode !== 'none'
  )
  if (preferred.length === 0) return []
  const avoidRow = avoidsForwardLeanCardio(source)
  return preferred.filter((mode) => {
    if (lowImpact && HIGH_IMPACT_MODES.has(mode)) return false
    if (avoidRow && mode === 'rowing') return false
    return true
  })
}

function trainingLocation(source: CardioTierSource): 'gym' | 'home' | 'both' | null {
  const location = source?.onboarding_data?.training?.location
  if (location === 'gym' || location === 'home' || location === 'both') return location
  return null
}

function trainsAtGymLocation(location: 'gym' | 'home' | 'both' | null): boolean {
  return location === 'gym' || location === 'both'
}

function buildPreferredElevatedLine(
  modes: Exclude<CardioMode, 'none'>[],
  placement: string
): string {
  const list =
    modes.length === 1
      ? MODE_PHRASE[modes[0]!]
      : modes.map((mode) => MODE_PHRASE[mode]).join(', ').replace(/, ([^,]+)$/, ', or $1')
  return `Elevated cardio: ${CARDIO_SESSION_MINUTES} min, ${CARDIO_DAYS_PER_WEEK} days a week (${CARDIO_WEEKLY_MINUTES} min a week). This weekly cardio is required. ${placement} Choose from what you can do: ${list}.`
}

function defaultElevatedLine(
  source: CardioTierSource,
  tier: CardioTier,
  lowImpact: boolean
): string {
  const location = trainingLocation(source)
  const gym = trainsAtGymLocation(location)
  const homeMenu = lowImpact ? HOME_MENU_LOW : HOME_MENU
  const gymMenu = lowImpact ? GYM_MENU_LOW : GYM_MENU
  const floor = `Elevated cardio: ${CARDIO_SESSION_MINUTES} min, ${CARDIO_DAYS_PER_WEEK} days a week (${CARDIO_WEEKLY_MINUTES} min a week). This weekly cardio is required.`

  // Home-only (or unknown location treated as home-friendly): always home menu.
  if (!gym) {
    return `${floor} Do this at home: ${homeMenu}. Keep moving so breathing stays hard for the full block.`
  }

  return `${floor} Do this after lifting at the gym when you can: ${gymMenu}. If you miss a gym day, use a home option: ${homeMenu}.`
}

function afterGymPlacementLine(source: CardioTierSource, _tier: CardioTier): string | null {
  if (!trainsAtGymLocation(trainingLocation(source))) return null
  return 'After lifting: stay for your cardio block when you train at the gym. If you cannot stay, finish the same block later at home or outdoors.'
}

export function heartRateGuidanceLine(source: CardioTierSource): string {
  const hasWatch = source?.onboarding_data?.training?.hasSmartwatch === 'yes'
  if (hasWatch) {
    return 'Heart rate: use your smartwatch. Target a zone where breathing is hard but you can still speak short phrases, about 120 to 150 bpm for most adults. Stay in that range for the cardio block.'
  }
  return 'Heart rate: no watch on file. Use the talk test. Breathe hard but still speak short phrases. Slow down if you cannot talk. Do not invent a numeric bpm target.'
}

/**
 * Full cardio section text. Steps line first, then elevated cardio at the WHO floor.
 */
export function buildCardioPlanText(
  tier: CardioTier,
  steps: number | null,
  lowImpact = false,
  source: CardioTierSource = null
): string {
  const lines: string[] = []
  if (tierKeepsSteps(tier) && steps != null) {
    lines.push(`Daily step target: ${formatStepsOnlyCardio(steps)}`)
    lines.push('This walking target is separate from cardio.')
  }

  const preferred = usablePreferredModes(source, lowImpact)
  const gym = trainsAtGymLocation(trainingLocation(source))
  const placement = !gym
    ? 'Do this at home.'
    : 'Prefer after lifting at the gym; use home options if you miss a day.'

  let elevated =
    preferred.length > 0
      ? buildPreferredElevatedLine(preferred, placement)
      : defaultElevatedLine(source, tier, lowImpact)

  if (avoidsForwardLeanCardio(source)) {
    elevated = withoutRowing(elevated)
  }

  lines.push(elevated)
  const afterGym = afterGymPlacementLine(source, tier)
  if (afterGym) lines.push(afterGym)
  // Legacy incline-walk answer still honored when present.
  const incline = source?.onboarding_data?.training?.inclineWalkAfterGym
  if (incline === 'yes') {
    lines.push('After lifting: an incline walk is a good way to fill the cardio block at the gym.')
  } else if (incline === 'sometimes') {
    lines.push('After lifting: use an incline walk for the cardio block on days you have extra time.')
  }
  lines.push(heartRateGuidanceLine(source))
  return lines.join('\n')
}

/** Elevated cardio plus the heart-rate or talk-test line that belongs with it. */
export function hasElevatedHeartRateCardio(text: string | null | undefined): boolean {
  const raw = text ?? ''
  return hasElevatedCardioLine(raw) && /(?:^|\n)\s*heart rate\b/i.test(raw)
}

/** Compulsory weekly cardio: elevated heart-rate session totaling at least 150 minutes. */
export function hasCompulsoryWeeklyCardio(text: string | null | undefined): boolean {
  return hasElevatedHeartRateCardio(text) && /150\s*min/i.test(text ?? '')
}

/** Elevated session that already totals at least 150 minutes a week. */
export function hasWeeklyCardioFloor(text: string | null | undefined): boolean {
  return hasElevatedCardioLine(text) && /150\s*min/i.test(text ?? '')
}

/**
 * Keep a plan that already has the 150 minute weekly session.
 * Add the heart-rate line when that session is present and the line is missing.
 * Otherwise rebuild the cardio section, keeping the current step count.
 */
export function ensureElevatedHeartRateCardio(
  source: CardioTierSource,
  current: string | null | undefined
): string {
  const existing = (current ?? '').trim()
  if (hasCompulsoryWeeklyCardio(existing)) return existing
  if (hasWeeklyCardioFloor(existing)) {
    if (hasElevatedHeartRateCardio(existing)) return existing
    return `${existing}\n${heartRateGuidanceLine(source)}`
  }
  const tier = cardioTierForPlan(source)
  const habit = source?.onboarding_data?.lifestyle?.dailySteps
  const steps = tierKeepsSteps(tier)
    ? (extractStepCount(existing) ?? defaultDailyStepTarget(habit))
    : null
  return buildCardioPlanText(tier, steps, hasLowerLimbJointLimit(source), source)
}

/**
 * Rewrites cardio text for the client's tier, or the WHO-floor default when
 * they have not answered yet. Always includes an elevated-cardio line.
 */
export function applyCardioTierToText(source: CardioTierSource, cardioText: string | null | undefined): string {
  const tier = cardioTierForPlan(source)
  const habit = source?.onboarding_data?.lifestyle?.dailySteps
  const steps = extractStepCount(cardioText) ?? defaultDailyStepTarget(habit)
  return buildCardioPlanText(tier, steps, hasLowerLimbJointLimit(source), source)
}
