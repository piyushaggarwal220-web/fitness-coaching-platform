import type { WorkoutEnvironment } from '@/lib/ai/workout-prompt-selection'

/**
 * Weekly workout updates were rewriting the week from scratch.
 * These checks stop a plan that repeats the same lifts on back-to-back days,
 * drops direct arm work, or lets leg work collapse.
 */

const WEEKDAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const

const DAY_SPLIT =
  /(?:^|\n)\s*(?:day\s*\d+\s*\(\s*)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi

const SET_LINE = /(\d+)\s*sets?\s*x\b/i
const ARM_MOVE =
  /\b(curl|tricep|triceps|bicep|biceps|pushdown|push down|skull|kickback|preacher|overhead extension)\b/i
const LEG_CURL = /\b(leg|hamstring|lying|nordic)\s+curl\b/i
const LEG_MOVE =
  /\b(squat|leg press|lunge|rdl|romanian|deadlift|leg curl|hamstring curl|leg extension|hip thrust|glute bridge|pull through|split squat|bulgarian|step up|hack squat|goblet|good morning|calf)\b/i
const UPPER_MOVE =
  /\b(bench|chest press|floor press|incline press|decline press|overhead press|shoulder press|row|pulldown|pull down|pullup|pull up|push up|pushup|fly|lateral raise|face pull|pushdown|push down|dip|pullover)\b/i
const CORE_MOVE =
  /\b(plank|dead bug|wood chop|pallof|crunch|sit up|sit-up|bird dog|ab wheel|hollow|russian twist)\b/i

export type WorkingExercise = {
  name: string
  label: string
  sets: number
  arm: boolean
  leg: boolean
}

/** Ordinary moves a person can search on YouTube. Equipment words are stripped first. */
const COMMON_EXERCISE =
  /\b(bench press|chest press|floor press|incline press|decline press|push ups?|press ups?|dips?|flye?s?|pec deck|overhead press|shoulder press|military press|lateral raises?|front raises?|face pulls?|shrugs?|upright rows?|rows?|pulldowns?|pull downs?|pull ups?|chin ups?|pullovers?|curls?|pushdowns?|push downs?|pressdowns?|press downs?|tricep extensions?|triceps extensions?|overhead extensions?|back extensions?|hyperextensions?|kickbacks?|squats?|leg press|lunges?|split squats?|step ups?|romanian deadlifts?|deadlifts?|hip thrusts?|glute bridges?|leg curls?|hamstring curls?|leg extensions?|calf raises?|good mornings?|hack squats?|planks?|crunch(?:es)?|sit ups?|dead bugs?|bird dogs?|leg raises?|mountain climbers?|hip abductions?|hip adductions?|swings?|wall sits?|donkey kicks?|supermans?)\b/i

/** A real move with a made-up setup is still a custom exercise. */
const CUSTOM_EXERCISE =
  /\b(tempo|paused?|deficit|pulses?|isometric|mechanical|complex|flow|combo|circuit|custom|special|unique|meadows?|pendlay|zercher|snatch|turkish|jefferson|copenhagen|renegade|landmine|nordic|sots|anderson|spoto|larsen|elevated|eccentric|half kneeling|tall kneeling|anti rotation|with|coach)\b|\bto\b/i

/** Press and bodyweight names the exact list above misses: "Incline Dumbbell Press", "Burpee", "Band Pull Apart". */
const COMMON_EXTRA_EXERCISE =
  /\b((?:incline|decline|overhead|seated|standing|military|arnold)\s+(?:dumbbell |barbell |machine |db |bb )?press|burpees?|russian twists?|hip hinges?|band pull aparts?|pull aparts?|hollow holds?|jumping jacks?|high knees?|skipping|jump rope)\b/i

/** Common home bodyweight moves the gym list misses. "Shoulder Tap" is searchable and ordinary. */
const COMMON_HOME_EXERCISE =
  /\b(shoulder taps?|plank shoulder taps?|fire hydrants?|clamshells?|inchworms?|bear crawls?|flutter kicks?|pikes?|pike push ups?|side lying leg raises?)\b/i

export function isCommonYouTubeExercise(name: string): boolean {
  // "Push-Up" and "Pull-Up" are the same moves as "Push Up" and "Pull Up".
  // "Low to High Cable Fly" is a normal cable fly. The word "to" is only a custom
  // marker when it is not that direction phrase (Yuvraj Bhatia workout loop).
  const key = name
    .toLowerCase()
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b(low to high|high to low)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!key || CUSTOM_EXERCISE.test(key)) return false
  return COMMON_EXERCISE.test(key) || COMMON_EXTRA_EXERCISE.test(key) || COMMON_HOME_EXERCISE.test(key)
}

export type TrainingDay = {
  weekday: string
  /** Push or pull when the day title says so. Upper and lower days stay unset. */
  pattern: 'push' | 'pull' | null
  exercises: WorkingExercise[]
}

const PRESS_MOVE =
  /\b(bench press|chest press|floor press|incline press|decline press|overhead press|shoulder press|military press|push ups?|press ups?|pec deck|flye?s?|dips?)\b/i
const ROW_MOVE = /\b(rows?|pulldowns?|pull downs?|pull ups?|chin ups?|chinups?)\b/i

/** Upper and lower days may mix a press with a row. A titled push or pull day may not. */
function sessionPattern(header: string): 'push' | 'pull' | null {
  const label = header.split(':').slice(1).join(':').toLowerCase()
  if (!label.trim() || /\b(upper|lower|full)\b/.test(label)) return null
  if (/\bpull\b/.test(label) && !/\bpush\b/.test(label)) return 'pull'
  if (/\bpush\b/.test(label) && !/\bpull\b/.test(label)) return 'push'
  if (/\b(back|lats?)\b/.test(label) && !/\b(chest|shoulder|push)\b/.test(label)) return 'pull'
  if (/\b(chest|shoulders?)\b/.test(label) && !/\b(back|pull)\b/.test(label)) return 'push'
  return null
}

function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(barbell|dumbbell|machine|cable|smith|resistance|band|kettlebell|ez)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function isNonWorkingLine(line: string): boolean {
  return /\b(warm[\s-]?up|stretch|mobility|very light|groove|foam|cool down|post[\s-]?workout|rest day|active recovery)\b/i.test(
    line
  )
}

function exerciseFromLine(line: string): WorkingExercise | null {
  if (isNonWorkingLine(line)) return null
  const setsMatch = line.match(SET_LINE)
  if (!setsMatch) return null
  const rawName = line.split(':')[0]?.trim() || line
  const name = normalizeName(rawName)
  if (!name || name.length < 3) return null
  const sets = Number(setsMatch[1])
  if (!Number.isFinite(sets) || sets <= 0) return null
  return {
    name,
    label: rawName.replace(/^[-*•]\s*/, '').trim(),
    sets,
    arm: ARM_MOVE.test(line) && !LEG_CURL.test(line),
    leg: LEG_MOVE.test(line) || LEG_CURL.test(line),
  }
}

/** Training days in calendar order. Rest days with no working sets are left out. */
export function parseTrainingDays(text: string): TrainingDay[] {
  if (!text?.trim()) return []
  const marks: { index: number; weekday: string }[] = []
  const re = new RegExp(DAY_SPLIT.source, 'gi')
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    marks.push({ index: match.index, weekday: match[1].toLowerCase() })
  }
  const days: TrainingDay[] = []
  for (let i = 0; i < marks.length; i += 1) {
    const start = marks[i].index
    const end = i + 1 < marks.length ? marks[i + 1].index : text.length
    const body = text.slice(start, end)
    const main = body.split(/post[\s-]?workout\s*:/i)[0] ?? body
    const afterWarmup = main.split(/main workout\s*:/i)
    const working = afterWarmup.length > 1 ? afterWarmup.slice(1).join('\n') : main
    const exercises = working
      .split(/\n/)
      .map((line) => exerciseFromLine(line))
      .filter((row): row is WorkingExercise => Boolean(row))
    if (exercises.length === 0) continue
    const existing = days.find((day) => day.weekday === marks[i].weekday)
    // A second copy of the same weekday is the week pasted again. Keep the first session.
    if (existing) continue
    const header = body
      .split('\n')
      .map((line) => line.trim())
      .find(Boolean) ?? ''
    days.push({ weekday: marks[i].weekday, pattern: sessionPattern(header), exercises })
  }
  return days.sort(
    (a, b) => WEEKDAYS.indexOf(a.weekday as (typeof WEEKDAYS)[number]) - WEEKDAYS.indexOf(b.weekday as (typeof WEEKDAYS)[number])
  )
}

function movementRegion(exercise: WorkingExercise): 'leg' | 'upper' | 'other' {
  if (CORE_MOVE.test(exercise.name) && !exercise.leg) return 'other'
  if (exercise.leg) return 'leg'
  if (exercise.arm || UPPER_MOVE.test(exercise.name)) return 'upper'
  return 'other'
}

function setCount(days: TrainingDay[], kind: 'arm' | 'leg'): number {
  return days.reduce(
    (sum, day) => sum + day.exercises.filter((exercise) => exercise[kind]).reduce((inner, exercise) => inner + exercise.sets, 0),
    0
  )
}

function waives(note: string | null | undefined, pattern: RegExp): boolean {
  return pattern.test(note ?? '')
}

/** A broken rewrite can keep the client's current workout instead of failing the whole week. */
export function failedWorkoutRewriteCanKeepCurrent(message: string): boolean {
  return /back-to-back|arm work is too low|leg work is too low|working exercise|pull day|push day|mixes body parts|not a normal exercise|\btwice\b/i.test(
    message
  )
}

const HOME_GYM_MACHINE = /\b(barbell|smith|leg press|lat pulldown|pull down|cable|hack squat)\b/i

export function assessWorkoutStructure(
  nextText: string,
  previousText?: string | null,
  note?: string | null,
  environment?: WorkoutEnvironment
): string[] {
  const next = parseTrainingDays(nextText)
  if (next.length === 0) return []
  const previous = parseTrainingDays(previousText ?? '')
  const errors: string[] = []

  if (
    environment === 'home' &&
    next.some((day) => day.exercises.some((exercise) => HOME_GYM_MACHINE.test(exercise.label)))
  ) {
    errors.push(
      'This is a home workout. Remove barbell, Smith machine, leg press, hack squat, cable, and lat pulldown. Use push ups, goblet squats, dumbbell or band rows, hip thrusts, and glute bridges.'
    )
  }

  for (const day of next) {
    const legs = day.exercises.filter((exercise) => movementRegion(exercise) === 'leg')
    const upper = day.exercises.filter((exercise) => movementRegion(exercise) === 'upper')
    if (legs.length > 0 && upper.length > 0) {
      errors.push(
        `${day.weekday} mixes body parts (${upper[0]?.name} with ${legs[0]?.name}). One region per day: upper, lower, push, pull, or legs. Chest on a leg day is only an example. A core finisher may stay. Do not write a full-body day.`
      )
    }
    const wrongPattern =
      day.pattern === 'pull'
        ? day.exercises.filter((exercise) => PRESS_MOVE.test(exercise.name))
        : day.pattern === 'push'
          ? day.exercises.filter((exercise) => ROW_MOVE.test(exercise.name))
          : []
    if (wrongPattern.length > 0) {
      const shown = wrongPattern
        .slice(0, 3)
        .map((exercise) => exercise.label)
        .join(', ')
      errors.push(
        day.pattern === 'pull'
          ? `${day.weekday} is a pull day and lists ${shown}. A pull day is rows, pulldowns, and pull-ups. Move bench press, incline press, shoulder press, dips, push-ups, and flies to a push day.`
          : `${day.weekday} is a push day and lists ${shown}. A push day is presses, dips, and raises. Move rows, pulldowns, and pull-ups to a pull day.`
      )
    }
    const unusual = day.exercises.filter((exercise) => !isCommonYouTubeExercise(exercise.name))
    if (unusual.length > 0) {
      const shown = unusual
        .slice(0, 3)
        .map((exercise) => exercise.label)
        .join(', ')
      errors.push(
        environment === 'home'
          ? `${day.weekday} lists ${shown}, which is not a normal exercise people can search on YouTube. Use Push Up, Goblet Squat, Dumbbell Row, Dumbbell Romanian Deadlift, Hip Thrust, or Glute Bridge. Do not switch a home plan to a lat pulldown, leg press, or cable machine.`
          : `${day.weekday} lists ${shown}, which is not a normal exercise people can search on YouTube. Use a common exercise such as Bench Press, Squat, Romanian Deadlift, Row, Shoulder Press, or Push Up. Do not invent a move.`
      )
    }
    const seen = new Set<string>()
    for (const exercise of day.exercises) {
      // Equipment stays in the duplicate key. Dumbbell Biceps Curl and Barbell
      // Biceps Curl are different lifts; stripping equipment made them look repeated.
      const duplicateKey = exercise.label
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (seen.has(duplicateKey)) {
        errors.push(`${day.weekday} lists ${exercise.name} twice. Each exercise once per day. Do not repeat it in the warm-up and the main work.`)
        break
      }
      seen.add(duplicateKey)
    }
  }

  for (let i = 0; i < next.length; i += 1) {
    const day = next[i]
    const other = next[i + 1] ?? (i === next.length - 1 ? next[0] : undefined)
    if (!other || other === day) continue
    const a = WEEKDAYS.indexOf(day.weekday as (typeof WEEKDAYS)[number])
    const b = WEEKDAYS.indexOf(other.weekday as (typeof WEEKDAYS)[number])
    const gap = (b - a + 7) % 7
    if (gap !== 1) continue
    const names = new Set(day.exercises.map((exercise) => exercise.name))
    const shared = other.exercises.map((exercise) => exercise.name).filter((name) => names.has(name))
    const unique = [...new Set(shared)]
    // Home beginners reuse a few bodyweight staples. Four shared lifts means
    // the same session was copied onto the next day.
    const repeatLimit = environment === 'home' ? 4 : 2
    if (unique.length >= repeatLimit) {
      errors.push(
        `${day.weekday} and ${other.weekday} repeat ${unique.slice(0, 3).join(', ')}. Do not put the same working lifts on back-to-back days.`
      )
    }
  }

  const nextArms = setCount(next, 'arm')
  const prevArms = setCount(previous, 'arm')
  const trainsUpper = next.some((day) => day.exercises.some((exercise) => UPPER_MOVE.test(exercise.name) || exercise.arm))
  const skipArms = waives(note, /\b(no arms|skip arms|no curls|elbow pain|elbow)\b/i)
  const easing = waives(note, /\b(easier|deload|lighter week|less volume|cut the volume)\b/i)
  if (!skipArms && !easing && trainsUpper) {
    const floor = prevArms >= 4 ? Math.max(4, Math.floor(prevArms * 0.5)) : 4
    if (nextArms < floor) {
      errors.push(
        `Arm work is too low (${nextArms} direct sets, need at least ${floor}). Keep a curl and a triceps exercise in the week.`
      )
    }
  }

  const nextLegs = setCount(next, 'leg')
  const prevLegs = setCount(previous, 'leg')
  const skipLegs = waives(note, /\b(no legs|skip legs|do not train legs|knee pain|no squat)\b/i)
  if (!skipLegs && !easing && (prevLegs >= 6 || next.length >= 3)) {
    const floor = prevLegs >= 6 ? Math.max(6, Math.floor(prevLegs * 0.6)) : 6
    if (nextLegs < floor) {
      errors.push(
        environment === 'home'
          ? `Leg work is too low (${nextLegs} sets, need at least ${floor}). Keep a squat, goblet squat, or split squat, and a hinge such as a dumbbell Romanian deadlift or hip thrust.`
          : `Leg work is too low (${nextLegs} sets, need at least ${floor}). Keep a squat or leg press and a hinge.`
      )
    }
  }

  return errors
}
