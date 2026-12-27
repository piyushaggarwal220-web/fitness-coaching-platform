/**
 * Training days when the coach asks for a different schedule than the client's form.
 *
 * `onboarding_data.training.availableDays` is the hard rule for automatic and client-made plans.
 * A coach instruction beats it: "give 5 days workout split" must work for a client whose form
 * says Monday and Tuesday (Aditi Kamble, 27 Dec 2026).
 *
 * Pure. This only ever relaxes the form rule, so an edit that passes today still passes.
 */
import { listWorkoutTrainingWeekdays } from '@/lib/ai/medical-plan-constraints'

const WEEK = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const
type Weekday = (typeof WEEK)[number]

const DAY = '(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)s?'
const COUNT = '([2-7]|two|three|four|five|six|seven)'
const COUNT_WORDS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 }

const TRAINING_WORDS = /\b(train(?:ing)?|work\s?-?outs?|gym|split|exercises?|sessions?|push|pull|legs?|upper|lower)\b/i
const OTHER_TOPIC_WORDS = /\b(cardio|walk(?:ing|s)?|steps?|running|cycling|diet|meals?|calories|eggs?|chicken|fish)\b/i
const KEEPS_SCHEDULE =
  /\b(unchanged|do not (?:change|alter)|don'?t (?:change|alter)|leave|(?:without|not) (?:removing|changing)|keep(?:ing)? (?:the |all )?(?:current|existing|same))\b/i

const NO_TRAINING_ON =
  /\b(?:do not|don'?t|no|never)\s+(?:put\s+|do\s+|have\s+|add\s+)?(?:an?\s+|any\s+)?(?:main\s+)?(?:train(?:ing)?|work\s?-?outs?|sessions?|gym)\s+on\b/i

const COUNT_PATTERNS = [
  new RegExp(`\\b${COUNT}[\\s-]*days?\\s*(?:a|per|/|in a)\\s*week\\b`, 'i'),
  new RegExp(`\\b${COUNT}[\\s-]*days?\\s+(?:[a-z-]+\\s+){0,2}(?:split|work\\s?-?outs?|training|gym|routine|program(?:me)?)\\b`, 'i'),
  new RegExp(`\\b${COUNT}\\s+(?:[a-z-]+\\s+)?(?:training|work\\s?-?out|gym)\\s+days?\\b`, 'i'),
  new RegExp(`\\b(?:train|work\\s?-?outs?|training|gym|split)\\s+(?:[a-z-]+\\s+){0,3}${COUNT}\\s+(?:[a-z-]+\\s+)?days?\\b`, 'i'),
]

export type CoachTrainingDayAsk = {
  /** Number of training days the coach asked for. */
  count: number | null
  /** Weekdays the coach named as training days. */
  train: string[]
  /** Weekdays the coach named as rest. */
  rest: string[]
}

function toWeekday(raw: string): Weekday | null {
  const key = raw.trim().toLowerCase().slice(0, 3)
  return WEEK.find((day) => day.startsWith(key)) ?? null
}

function expandRange(from: string, to: string): Weekday[] {
  const start = WEEK.indexOf(toWeekday(from) as Weekday)
  const end = WEEK.indexOf(toWeekday(to) as Weekday)
  if (start < 0 || end < 0) return []
  const days: Weekday[] = []
  for (let i = start; ; i = (i + 1) % 7) {
    days.push(WEEK[i])
    if (i === end) return days
  }
}

/** What the coach said about the training schedule, or null when the instruction is not about it. */
export function parseCoachTrainingDayAsk(instruction: string | null | undefined): CoachTrainingDayAsk | null {
  // "Day 1 (Monday) through Day 7 (Sunday)" describes the output layout, not the schedule.
  const text = (instruction ?? '').replace(new RegExp(`\\bDay\\s+\\d\\s*\\(\\s*${DAY}\\s*\\)`, 'gi'), ' ')
  let count: number | null = null
  const train = new Set<Weekday>()
  const rest = new Set<Weekday>()

  for (const rawSentence of text.split(/[.;!?\n]+/)) {
    // "give 5 days split, keep the same exercises": drop only the part that says to keep things.
    const sentence = rawSentence
      .split(/,|\bbut\b|\bwhile\b/i)
      .filter((clause) => !KEEPS_SCHEDULE.test(clause))
      .join(',')
    if (!sentence.trim()) continue
    const aboutTraining = TRAINING_WORDS.test(sentence)
    const aboutRest = /\b(rest|off|recovery)\b/i.test(sentence)
    if (!aboutTraining && !aboutRest && OTHER_TOPIC_WORDS.test(sentence)) continue

    if (count == null && aboutTraining) {
      for (const pattern of COUNT_PATTERNS) {
        const raw = sentence.match(pattern)?.[1]?.toLowerCase()
        if (!raw) continue
        count = COUNT_WORDS[raw] ?? Number(raw)
        break
      }
    }

    if (!aboutTraining && !aboutRest) continue
    // "no barbell row" is about an exercise. Only "no workout on Sunday" makes a rest day.
    const noTraining = NO_TRAINING_ON.test(sentence)
    let remaining = sentence
    const take = (pattern: RegExp, target: Set<Weekday>) => {
      remaining = remaining.replace(pattern, (match) => {
        for (const day of match.match(new RegExp(`\\b${DAY}\\b`, 'gi')) ?? []) {
          const weekday = toWeekday(day)
          if (weekday) target.add(weekday)
        }
        return ' '
      })
    }
    const dayList = `\\b${DAY}\\b(?:\\s*(?:,|and|&|or)+\\s*(?:and\\s+)?${DAY}\\b)*`
    const thenRest = '\\s*(?:is|are|as|:|-|=)?\\s*(?:a\\s+|full\\s+)?(?:rest|off|recovery)\\b'
    // Ranges first: in "Monday to Saturday, Sunday Rest" only Sunday is the rest day.
    remaining = remaining.replace(
      new RegExp(`\\b(${DAY})\\s*(?:to|-|–|through|till|until)\\s*(${DAY})\\b(${thenRest})?`, 'gi'),
      (_match, from: string, to: string, restAfter: string | undefined) => {
        for (const day of expandRange(from, to)) (noTraining || restAfter ? rest : train).add(day)
        return ' '
      }
    )
    take(new RegExp(`${dayList}${thenRest}`, 'gi'), rest)
    take(new RegExp(`\\b(?:rest|off|recovery)\\s*(?:days?\\s*)?(?:on|is|are|:|-)\\s*${dayList}`, 'gi'), rest)
    take(new RegExp(`\\b${DAY}\\b`, 'gi'), noTraining ? rest : train)
  }

  for (const day of rest) train.delete(day)
  if (count == null && train.size === 0 && rest.size === 0) return null
  return { count, train: [...train], rest: [...rest] }
}

/**
 * Final word on a coach workout edit that broke the form rule (`formError`).
 * Returns null when the coach's own instruction, or the plan already live, explains the days.
 */
export function coachTrainingDayError(input: {
  formError: string | null
  instruction: string | null | undefined
  currentWorkout: string | null | undefined
  revisedWorkout: string
  availableDays: string[] | null | undefined
}): string | null {
  if (!input.formError) return null
  const training = new Set(listWorkoutTrainingWeekdays(input.revisedWorkout))
  if (training.size === 0) return input.formError

  const ask = parseCoachTrainingDayAsk(input.instruction)
  const brokenRest = (ask?.rest ?? []).find((day) => training.has(day))
  if (brokenRest) return `The coach said ${brokenRest} is a rest day. Label it Rest and move that session.`

  if (ask?.count != null && training.size === ask.count) return null

  // Days already in the live plan stay allowed, so the next small edit does not undo a schedule
  // the coach set earlier.
  const current = new Set(listWorkoutTrainingWeekdays(input.currentWorkout))
  const form = new Set((input.availableDays ?? []).map(toWeekday).filter(Boolean) as string[])
  const named = new Set(ask?.train ?? [])
  const onlyKnownDays = [...training].every((day) => form.has(day) || current.has(day) || named.has(day))
  const coachRest = new Set(ask?.rest ?? [])
  const droppedDay = [...form].some(
    (day) => !training.has(day) && !coachRest.has(day) && (current.size === 0 || current.has(day))
  )
  const exactlyNamedDays = named.size === training.size && [...training].every((day) => named.has(day))
  if (onlyKnownDays && (!droppedDay || exactlyNamedDays)) return null

  if (ask?.count != null) {
    return `The coach asked for ${ask.count} training days, but this week has ${training.size}. Write exactly ${ask.count} training days and label the other days Rest.`
  }
  return input.formError
}

/**
 * Training answers to save after a coach adds days beyond the form, so later automatic plans keep
 * the new schedule. Null when nothing should be saved: same days, fewer days, or a short-term change.
 */
export function coachTrainingDaysProfilePatch(input: {
  instruction: string | null | undefined
  workout: string
  availableDays: string[] | null | undefined
}): { availableDays: string[]; daysPerWeek: string } | null {
  const form = new Set((input.availableDays ?? []).map(toWeekday).filter(Boolean) as string[])
  if (form.size === 0) return null
  const ask = parseCoachTrainingDayAsk(input.instruction)
  if (!ask || (ask.count == null && ask.train.length === 0)) return null
  if (/\b(this week|next week|one[\s-]week|1[\s-]week|for now|temporar\w*)\b/i.test(input.instruction ?? '')) return null

  const training = new Set(listWorkoutTrainingWeekdays(input.workout))
  const days = WEEK.filter((day) => training.has(day))
  if (!days.some((day) => !form.has(day))) return null
  return { availableDays: days, daysPerWeek: String(days.length) }
}
