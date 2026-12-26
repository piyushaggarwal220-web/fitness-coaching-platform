/**
 * Client-facing workout text: one session per day, one line per exercise,
 * and no lift from the other region on a day that is already named upper or lower.
 * Chest on a leg day is the example. The same rule covers every body part.
 */

const DAY_HEADER =
  /^(?:#{1,3}\s*|\*{1,2}\s*)?(?:day\s*\d+\b|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b)/i

const EXERCISE_LINE =
  /^(?:[-*•]\s*)?(?:([^:\n]{2,80}?):\s*(\d+)\s*sets?\b|([A-Za-z][^:\n]{1,60}?)\s+(\d+)\s*(?:(?:x|×)\s*\d+|sets?\b))/i

const LOWER_LIFT =
  /\b(squat|leg press|lunge|romanian|deadlift|leg curl|hamstring curl|hip thrust|glute bridge|calf|split squat|hack squat|leg extension|goblet|step up|pull through)\b/i

const UPPER_LIFT =
  /\b(bench|chest press|chest fly|pec|push-?up|pulldown|pull-?up|chin-?up|row|shoulder press|overhead press|lateral raise|rear delt|face pull|fly|curl|tricep|triceps|pushdown|dip)\b/i

const STAYS_ON_ANY_DAY =
  /\b(stretch|pose|plank|dead bug|crunch|pallof|wood chop|bird dog|walk|bike|circle|breathing|foam)\b/i

type DayRegion = 'upper' | 'lower' | null

const IMPLEMENT = /\b(barbell|dumbbell|cable|smith|band|kettlebell|ez)\b/g

/**
 * Same key means the same exercise. The implement is part of it: a cable curl and a
 * barbell curl are two exercises, and hiding one drops real work from the client's day.
 */
export function exerciseKey(raw: string): string {
  const words = raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(dumbbell|barbell|cable|band|kettlebell)s\b/g, '$1')
  const implement = [...new Set(words.match(IMPLEMENT) ?? [])].sort().join('+')
  const base = words
    .replace(IMPLEMENT, ' ')
    .replace(/\b(machine|resistance|flat)\b/g, ' ')
    // Seated and standing calf raises train different muscles. Elsewhere it is only posture.
    .replace(/\b(seated|standing)\b/g, /\bcalf\b/.test(words) ? '$1' : ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return base ? `${implement}|${base}` : ''
}

const FULL_BODY_TITLE = /\b(?:full|whole|total)[\s-]*body\b/
const LOWER_TITLE_WORD =
  /\b(lower|legs?|quads?|quadriceps|hamstrings?|glutes?|calf|calves|squats?|hinges?|deadlifts?|lunges?|hips?|thighs?|knees?|unilateral|posterior chain)\b/
const UPPER_TITLE_WORD =
  /\b(upper|chest|push|pull|back|shoulders?|arms?|biceps?|triceps?|delts?|deltoids?|posture|vertical|lats?|pecs?|v[\s-]*taper|press|bench|rows?)\b/

/** A region only when the title names one. "Squat and Chest" or "Full Body" keeps everything. */
function dayRegion(header: string): DayRegion {
  const text = header.toLowerCase()
  if (FULL_BODY_TITLE.test(text)) return null
  if (/\b(lower|legs?)\b/.test(text) && !UPPER_TITLE_WORD.test(text)) return 'lower'
  if (/\b(upper|chest|push|pull|back|shoulder|arms?)\b/.test(text) && !LOWER_TITLE_WORD.test(text)) return 'upper'
  return null
}

/** A deadlift or Romanian deadlift is normal back work, so a pull or back day keeps it. */
function keepsHinge(header: string, line: string): boolean {
  return /\b(pull|back)\b/i.test(header) && /\b(deadlift|romanian|rdl)\b/i.test(line)
}

function lineRegion(line: string): DayRegion {
  if (STAYS_ON_ANY_DAY.test(line)) return null
  const withoutLegCurl = line.replace(/\b(leg|hamstring|lying|nordic)\s+curl\b/gi, '')
  const lower = LOWER_LIFT.test(line)
  const upper = UPPER_LIFT.test(withoutLegCurl)
  if (lower && !upper) return 'lower'
  if (upper && !lower) return 'upper'
  if (lower && upper) return 'lower'
  return null
}

function weekdayKey(header: string): string {
  const named = header.match(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i)
  if (named) return named[1].toLowerCase()
  const day = header.match(/\bday\s*(\d+)\b/i)
  return day ? `day-${day[1]}` : header.toLowerCase()
}

function tidyDay(block: string): string {
  const lines = block.split('\n')
  const header = lines[0] ?? ''
  const region = dayRegion(header)
  const kept: string[] = []
  const bestSets = new Map<string, number>()
  const bestIndex = new Map<string, number>()

  for (const line of lines) {
    const match = line.match(EXERCISE_LINE)
    if (!match) {
      kept.push(line)
      continue
    }
    const regionOfLine = lineRegion(line)
    if (region && regionOfLine && regionOfLine !== region && !keepsHinge(header, line)) continue
    const name = exerciseKey(match[1] ?? match[3] ?? '')
    const sets = Number(match[2] ?? match[4])
    if (!name) {
      kept.push(line)
      continue
    }
    const previous = bestSets.get(name)
    if (previous == null) {
      bestSets.set(name, sets)
      bestIndex.set(name, kept.length)
      kept.push(line)
      continue
    }
    if (sets > previous) {
      const index = bestIndex.get(name)
      if (index != null) kept[index] = line
      bestSets.set(name, sets)
    }
  }

  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** Drop a pasted second week, a repeated lift, and the other region on a named upper or lower day. */
export function tidyWorkoutPlanText(text: string): string {
  const input = text.replace(/\r\n/g, '\n').trim()
  if (!input) return ''

  const lines = input.split('\n')
  const blocks: string[][] = []
  let preamble: string[] = []
  let current: string[] | null = null

  for (const line of lines) {
    if (DAY_HEADER.test(line.trim())) {
      current = [line]
      blocks.push(current)
      continue
    }
    if (current) current.push(line)
    else preamble.push(line)
  }

  const order: string[] = []
  const kept = new Map<string, string>()
  const isStub = (text: string) => {
    const lines = text.split('\n').filter((line) => line.trim()).length
    const exercises = text.split('\n').filter((line) => EXERCISE_LINE.test(line)).length
    return lines <= 3 && exercises <= 1
  }
  for (const block of blocks) {
    const key = weekdayKey(block[0] ?? '')
    const tidied = tidyDay(block.join('\n'))
    if (!tidied) continue
    const previous = kept.get(key)
    if (!previous) {
      order.push(key)
      kept.set(key, tidied)
      continue
    }
    // "Monday — Push" must not hide the full session written under that day later.
    // A pasted second week that is already a real session still keeps the first copy.
    if (isStub(previous) && !isStub(tidied)) kept.set(key, tidied)
  }
  const days = order.map((key) => kept.get(key)).filter((text): text is string => Boolean(text))

  return [...preamble, ...days].join('\n').replace(/\n{3,}/g, '\n\n').trim()
}
