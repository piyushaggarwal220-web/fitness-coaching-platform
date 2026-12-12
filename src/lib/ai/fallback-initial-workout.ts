import { resolveWorkoutEnvironment } from '@/lib/ai/workout-prompt-selection'
import type { OnboardingProfile } from '@/types/database'

const WEEKDAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const

type Weekday = (typeof WEEKDAYS)[number]

function titleCase(day: string): string {
  return day.charAt(0).toUpperCase() + day.slice(1)
}

function normalizeDay(value: string): Weekday | null {
  const key = value.trim().toLowerCase()
  return (WEEKDAYS as readonly string[]).includes(key) ? (key as Weekday) : null
}

/** Training weekdays from the intake. Falls back to the first N weekdays. */
export function fallbackTrainingDays(profile: OnboardingProfile): Weekday[] {
  const listed = (profile.onboarding_data?.training?.availableDays ?? [])
    .map((day) => normalizeDay(String(day)))
    .filter((day): day is Weekday => Boolean(day))
  const unique = WEEKDAYS.filter((day) => listed.includes(day))
  if (unique.length > 0) return unique

  const raw = profile.onboarding_data?.training?.daysPerWeek
  const parsed =
    typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? '').replace(/[^\d]/g, ''), 10)
  const count = Number.isFinite(parsed) && parsed >= 1 && parsed <= 7 ? parsed : 3
  return WEEKDAYS.slice(0, count)
}

function needsEasyPush(profile: OnboardingProfile): boolean {
  const value = profile.onboarding_data?.training?.canPushup?.trim().toLowerCase()
  return value === 'no' || value === 'with_modification'
}

function cannotSquat(profile: OnboardingProfile): boolean {
  return profile.onboarding_data?.training?.canSquat?.trim().toLowerCase() === 'no'
}

function cannotPullup(profile: OnboardingProfile): boolean {
  const value = profile.onboarding_data?.training?.canPullup?.trim().toLowerCase()
  return value === 'no' || value === 'with_modification'
}

function kneeLimited(profile: OnboardingProfile): boolean {
  const text = `${profile.injuries ?? ''} ${profile.medical_notes ?? ''}`.toLowerCase()
  return /\bknee/.test(text)
}

function sessionBlock(title: string, lines: string[]): string {
  return [`${title}`, 'Warm-up:', 'Easy March: 5 min.', 'Main Workout:', ...lines, 'Post-Workout:', 'Easy Stretch: 30 sec.'].join(
    '\n'
  )
}

function homeUpper(profile: OnboardingProfile, variant: number): string[] {
  const push = needsEasyPush(profile) ? 'Knee Push Up' : 'Push Up'
  if (variant % 2 === 0) {
    return [
      `Wall Push Up: 3 sets x 8 reps`,
      `${push}: 3 sets x 8 reps`,
      'Shoulder Tap: 3 sets x 8 reps',
      'Biceps Curl: 3 sets x 12 reps',
      'Triceps Dip: 3 sets x 8 reps',
      'Plank: 3 sets x 20 sec',
    ]
  }
  return [
    `Incline Push Up: 3 sets x 8 reps`,
    'Pike Push Up: 3 sets x 6 reps',
    'Superman: 3 sets x 10 reps',
    'Hammer Curl: 3 sets x 10 reps',
    'Overhead Extension: 3 sets x 10 reps',
    'Dead Bug: 3 sets x 8 reps',
  ]
}

function homeLower(profile: OnboardingProfile, variant: number): string[] {
  const squatSafe = cannotSquat(profile) || kneeLimited(profile)
  if (variant % 2 === 0) {
    return squatSafe
      ? [
          'Glute Bridge: 3 sets x 12 reps',
          'Hip Thrust: 3 sets x 10 reps',
          'Donkey Kick: 3 sets x 10 reps',
          'Calf Raise: 3 sets x 12 reps',
          'Bird Dog: 3 sets x 8 reps',
        ]
      : [
          'Squat: 3 sets x 10 reps',
          'Glute Bridge: 3 sets x 12 reps',
          'Lunge: 3 sets x 8 reps',
          'Calf Raise: 3 sets x 12 reps',
          'Wall Sit: 3 sets x 20 sec',
        ]
  }
  return squatSafe
    ? [
        'Hip Thrust: 3 sets x 10 reps',
        'Fire Hydrant: 3 sets x 10 reps',
        'Wall Sit: 3 sets x 20 sec',
        'Dead Bug: 3 sets x 8 reps',
        'Superman: 3 sets x 10 reps',
      ]
    : [
        'Split Squat: 3 sets x 8 reps',
        'Hip Thrust: 3 sets x 10 reps',
        'Step Up: 3 sets x 8 reps',
        'Donkey Kick: 3 sets x 10 reps',
        'Wall Sit: 3 sets x 20 sec',
      ]
}

function gymUpper(profile: OnboardingProfile, variant: number): string[] {
  const pull = cannotPullup(profile) ? 'Lat Pulldown: 3 sets x 10 reps' : 'Pull Up: 3 sets x 6 reps'
  if (variant % 2 === 0) {
    return [
      'Dumbbell Bench Press: 3 sets x 10 reps',
      'Seated Cable Row: 3 sets x 10 reps',
      'Dumbbell Shoulder Press: 3 sets x 10 reps',
      'Lateral Raise: 3 sets x 12 reps',
      'Dumbbell Curl: 3 sets x 10 reps',
      'Triceps Pushdown: 3 sets x 12 reps',
    ]
  }
  return [
    'Incline Dumbbell Press: 3 sets x 10 reps',
    pull,
    'Cable Fly: 3 sets x 12 reps',
    'Face Pull: 3 sets x 12 reps',
    'Hammer Curl: 3 sets x 10 reps',
    'Overhead Extension: 3 sets x 12 reps',
  ]
}

function gymLower(profile: OnboardingProfile, variant: number): string[] {
  const squatSafe = cannotSquat(profile) || kneeLimited(profile)
  if (variant % 2 === 0) {
    return squatSafe
      ? [
          'Hip Thrust: 3 sets x 10 reps',
          'Leg Curl: 3 sets x 12 reps',
          'Glute Bridge: 3 sets x 12 reps',
          'Calf Raise: 3 sets x 12 reps',
          'Dead Bug: 3 sets x 8 reps',
        ]
      : [
          'Goblet Squat: 3 sets x 10 reps',
          'Romanian Deadlift: 3 sets x 10 reps',
          'Leg Press: 3 sets x 10 reps',
          'Leg Curl: 3 sets x 12 reps',
          'Calf Raise: 3 sets x 12 reps',
        ]
  }
  return squatSafe
    ? [
        'Leg Extension: 3 sets x 12 reps',
        'Calf Raise: 3 sets x 12 reps',
        'Bird Dog: 3 sets x 8 reps',
        'Plank: 3 sets x 20 sec',
        'Dead Bug: 3 sets x 8 reps',
      ]
    : [
        'Split Squat: 3 sets x 8 reps',
        'Hip Thrust: 3 sets x 10 reps',
        'Step Up: 3 sets x 8 reps',
        'Leg Extension: 3 sets x 12 reps',
        'Calf Raise: 3 sets x 12 reps',
      ]
}

/**
 * Deterministic starter week used when initial workout generation fails.
 * Keeps a client from staying plan-less after model or validation failures.
 */
export function buildFallbackInitialWorkout(profile: OnboardingProfile): string {
  const environment = resolveWorkoutEnvironment(profile)
  const trainingDays = fallbackTrainingDays(profile)
  const training = new Set(trainingDays)
  const focus = new Map<Weekday, 'upper' | 'lower'>()
  let lastFocus: 'upper' | 'lower' | null = null
  let lastIndex = -2
  for (const day of trainingDays) {
    const index = WEEKDAYS.indexOf(day)
    const adjacent: boolean = lastFocus != null && index - lastIndex === 1
    const next: 'upper' | 'lower' = adjacent
      ? lastFocus === 'upper'
        ? 'lower'
        : 'upper'
      : lastFocus === 'upper'
        ? 'lower'
        : 'upper'
    focus.set(day, next)
    lastFocus = next
    lastIndex = index
  }
  const mondayFocus = focus.get('monday')
  const sundayFocus = focus.get('sunday')
  if (mondayFocus && sundayFocus && mondayFocus === sundayFocus) {
    focus.set('sunday', mondayFocus === 'upper' ? 'lower' : 'upper')
  }

  let upperCount = 0
  let lowerCount = 0
  let homeCount = 0
  const blocks: string[] = []

  WEEKDAYS.forEach((day, index) => {
    const label = `Day ${index + 1} (${titleCase(day)})`
    if (!training.has(day)) {
      blocks.push(`${label}: Rest\nRest day.`)
      return
    }

    const useHome = environment === 'home' || (environment === 'both' && homeCount === 0 && training.size >= 2)
    const upper = focus.get(day) === 'upper'
    if (useHome) homeCount += 1

    if (upper) {
      const lines = useHome ? homeUpper(profile, upperCount) : gymUpper(profile, upperCount)
      upperCount += 1
      blocks.push(sessionBlock(`${label}: ${useHome ? 'Home Upper' : 'Upper'}`, lines))
      return
    }

    const lines = useHome ? homeLower(profile, lowerCount) : gymLower(profile, lowerCount)
    lowerCount += 1
    blocks.push(sessionBlock(`${label}: ${useHome ? 'Home Lower' : 'Lower'}`, lines))
  })

  return blocks.join('\n\n')
}
