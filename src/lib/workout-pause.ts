/**
 * A coach can pause a client's whole workout, step target and cardio for a set time
 * (injury, bed rest) while the diet keeps running.
 *
 * The pause is stored as the workout text itself. Its first line is the marker:
 * "Workout paused till 30 Jan 2027". Only coach actions write or remove it.
 * After the end date training stays off until the coach resumes it.
 */

export type WorkoutPause = {
  /** Last paused day, YYYY-MM-DD in India time. */
  until: string
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAY_MS = 86_400_000
const INDIA_OFFSET_MS = 330 * 60_000
export const MAX_WORKOUT_PAUSE_DAYS = 180

const DATE = String.raw`(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (\d{4})`
const WORKOUT_MARKER = new RegExp(String.raw`^workouts? paused (?:till|until) ${DATE}\.?$`, 'i')
const CARDIO_MARKER = new RegExp(String.raw`^steps and cardio paused (?:till|until) ${DATE}\.?$`, 'i')
const TRAINING_LINE = /\d+\s*sets?\s*[x×]|\b\d+\s*[x×]\s*\d+\b|main workout\s*:/i

function toKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

function fromKey(key: string): number {
  return Date.parse(`${key}T00:00:00Z`)
}

function dateKey(year: number, month: number, day: number): string | null {
  const ms = Date.UTC(year, month, day)
  const d = new Date(ms)
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month || d.getUTCDate() !== day) return null
  return toKey(ms)
}

export function todayInIndia(now: Date = new Date()): string {
  return toKey(now.getTime() + INDIA_OFFSET_MS)
}

export function addPauseDays(key: string, days: number): string {
  return toKey(fromKey(key) + days * DAY_MS)
}

function addMonths(key: string, months: number): string {
  const d = new Date(fromKey(key))
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1))
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  return toKey(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(d.getUTCDate(), lastDay)))
}

export function formatPauseDate(key: string): string {
  const d = new Date(fromKey(key))
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
}

function readMarker(text: string | null | undefined, marker: RegExp): WorkoutPause | null {
  const value = text?.trim() ?? ''
  if (!value || value.length > 1500) return null
  const first = value.split('\n')[0]!.trim()
  const match = first.match(marker)
  if (!match) return null
  const month = MONTHS.findIndex((m) => m.toLowerCase() === match[2]!.toLowerCase())
  const until = dateKey(Number(match[3]), month, Number(match[1]))
  return until ? { until } : null
}

/** The pause stored in a workout field. Text that also lists exercises is not a pause. */
export function parseWorkoutPause(text: string | null | undefined): WorkoutPause | null {
  const pause = readMarker(text, WORKOUT_MARKER)
  return pause && !TRAINING_LINE.test(text ?? '') ? pause : null
}

export function isWorkoutPaused(text: string | null | undefined): boolean {
  return parseWorkoutPause(text) != null
}

export function parseCardioPause(text: string | null | undefined): WorkoutPause | null {
  return readMarker(text, CARDIO_MARKER)
}

export function isCardioPaused(text: string | null | undefined): boolean {
  return parseCardioPause(text) != null
}

export function hasWorkoutPauseEnded(pause: WorkoutPause, now: Date = new Date()): boolean {
  return todayInIndia(now) > pause.until
}

export function buildPausedWorkout(pause: WorkoutPause): string {
  return [
    `Workout paused till ${formatPauseDate(pause.until)}`,
    '',
    'Take full rest from workouts for now. No gym, no exercise and no step or cardio targets.',
    'Keep following your diet as usual and focus on getting better.',
    'Once you are ready to start again, message your coach and your workout will be switched back on.',
  ].join('\n')
}

export function buildPausedCardio(pause: WorkoutPause): string {
  return [
    `Steps and cardio paused till ${formatPauseDate(pause.until)}`,
    'No step target and no cardio while your workout is paused.',
  ].join('\n')
}

/** What the client reads. After the end date it asks them to check in before training again. */
export function pausedWorkoutForClient(text: string, now: Date = new Date()): string {
  const pause = parseWorkoutPause(text)
  if (!pause || !hasWorkoutPauseEnded(pause, now)) return text.trim()
  return [
    `Your workout pause was till ${formatPauseDate(pause.until)}`,
    '',
    'Your workout is still switched off. Once you feel ready to train again, message your coach and it will be switched back on.',
    'Till then, keep following your diet as usual.',
  ].join('\n')
}

export function pausedTrackerMessage(pause: WorkoutPause, now: Date = new Date()): string {
  const date = formatPauseDate(pause.until)
  return hasWorkoutPauseEnded(pause, now)
    ? `Your workout pause was till ${date}. Message your coach when you are ready to start again.`
    : `Your workout, steps and cardio are paused till ${date}. Take rest and keep following your diet.`
}

export function workoutPauseCoachNote(pause: WorkoutPause): string {
  return `I've paused your workout, steps and cardio till ${formatPauseDate(pause.until)}. Take proper rest and keep following your diet as usual. Message me once you're ready to start training again.`
}

/** Keeps generated client messages from pushing training during a pause. */
export function workoutPauseMessageRule(pause: WorkoutPause): string {
  return `The coach has paused this client's workout, steps and cardio till ${formatPauseDate(pause.until)} so they can rest and recover. Do not ask them to train, walk, do cardio or hit steps, do not criticise missed workouts, and do not say their workout changed. Focus on diet, sleep, water and recovery.`
}

export const WORKOUT_RESUME_COACH_NOTE =
  "Your workout, steps and cardio are back on. Start easy for the first few days and message me if anything feels off."

/** Why a chosen end date cannot be used. */
export function workoutPauseDateError(until: string, now: Date = new Date()): string | null {
  const match = until.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match || !dateKey(Number(match[1]), Number(match[2]) - 1, Number(match[3]))) {
    return 'Pick a valid end date for the workout pause.'
  }
  const today = todayInIndia(now)
  if (until < today) return 'That end date has already passed. Pick a later date for the workout pause.'
  if (until > addPauseDays(today, MAX_WORKOUT_PAUSE_DAYS)) {
    return 'A workout pause can be at most 6 months. Pick a shorter time and extend it later if needed.'
  }
  return null
}

export const WORKOUT_PAUSE_NEEDS_DURATION =
  'Say how long to pause the workout, for example "pause workout for 1 month" or "pause workout till 20 Jan".'

export function workoutStillPausedError(pause: WorkoutPause): string {
  return `This client's workout is paused till ${formatPauseDate(pause.until)}. To change it, write "resume workout" first, or "extend workout pause by 1 week" to keep resting.`
}

/* ---------- Reading a coach instruction ---------- */

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, ek: 1, two: 2, couple: 2, three: 3, teen: 3, four: 4, char: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, thirty: 30,
}
const COUNT = String.raw`(\d{1,3}|a couple of|couple of|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty|ek|teen|char)`
const UNIT = String.raw`(days?|din|weeks?|wks?|hafte|hafta|months?|mahine|mahina|maheene|fortnight)`
const DURATION = new RegExp(
  String.raw`\b${COUNT}(?:\s*(?:-|to|or)\s*(\d{1,3}))?(?:\s+more)?[\s-]*${UNIT}\b`,
  'gi'
)
const MONTH_NAME = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`
const UNTIL = String.raw`\b(?:till|until|upto|up to|through|thru|to)\s+(?:the\s+)?`
const DAY_MONTH = new RegExp(String.raw`${UNTIL}(\d{1,2})(?:st|nd|rd|th)?\s*(?:of\s+)?${MONTH_NAME}\b\.?(?:,?\s*(\d{4}))?`, 'i')
const MONTH_DAY = new RegExp(String.raw`${UNTIL}${MONTH_NAME}\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s*(\d{4}))?`, 'i')
const NUMERIC_DATE = new RegExp(String.raw`${UNTIL}(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\b`, 'i')

function monthIndex(name: string): number {
  return MONTHS.findIndex((m) => m.toLowerCase() === name.slice(0, 3).toLowerCase())
}

function resolveDate(day: number, month: number, year: string | undefined, today: string): string | null {
  if (year) return dateKey(year.length === 2 ? 2000 + Number(year) : Number(year), month, day)
  const thisYear = Number(today.slice(0, 4))
  const key = dateKey(thisYear, month, day)
  if (key && key >= today) return key
  // "till 20 Jan" written in December means next year.
  if (key && fromKey(today) - fromKey(key) < 60 * DAY_MS) return key
  return dateKey(thisYear + 1, month, day)
}

function explicitEndDate(text: string, today: string): string | null {
  const dm = text.match(DAY_MONTH)
  if (dm) return resolveDate(Number(dm[1]), monthIndex(dm[2]!), dm[3], today)
  const md = text.match(MONTH_DAY)
  if (md) return resolveDate(Number(md[2]), monthIndex(md[1]!), md[3], today)
  const numeric = text.match(NUMERIC_DATE)
  if (numeric) return resolveDate(Number(numeric[1]), Number(numeric[2]) - 1, numeric[3], today)
  return null
}

type Duration = { index: number; end: (from: string) => string }

function durations(text: string): Duration[] {
  const found: Duration[] = []
  for (const match of text.matchAll(DURATION)) {
    const index = match.index ?? 0
    const before = text.slice(Math.max(0, index - 25), index)
    const after = text.slice(index + match[0].length, index + match[0].length + 25)
    // "fractured 2 weeks ago", "3 days a week", "5 day split" are not pause lengths.
    if (/^\s*(ago|back|pehle|earlier|before)\b/i.test(after)) continue
    if (/^\s*(?:(?:a|per|each|every|in a|\/)\s*(?:week|month)|split|workout|training|gym|program|plan|rotation|cycle)/i.test(after)) continue
    if (/(?:\b(?:per|each|every|in the last|over the last|for the last|for the past|last|past|since|after|within)\s*)$/i.test(before)) continue
    if (/\d\s*(?:days?|times?|x|sessions?)\s*$/i.test(before)) continue
    if (/^an?$/i.test(match[1]!) && /(?:once|twice|thrice|times?|sessions?|meals?|steps|km|hours?|hrs?|mins?|minutes?|\d\w*)\s*$/i.test(before)) continue
    const raw = match[1]!.toLowerCase().replace(/^(?:a )?couple of$/, 'couple')
    const count = Number(match[2] ?? (/^\d+$/.test(raw) ? raw : NUMBER_WORDS[raw]))
    if (!count) continue
    const unit = match[3]!.toLowerCase()
    if (unit.startsWith('mo') || unit.startsWith('ma')) {
      found.push({ index, end: (from) => addMonths(from, count) })
    } else {
      const days = unit === 'fortnight' ? count * 14 : /^(w|h)/.test(unit) ? count * 7 : count
      found.push({ index, end: (from) => addPauseDays(from, days) })
    }
  }
  const fortnight = text.search(/\bfortnight\b/i)
  if (fortnight >= 0 && found.length === 0) found.push({ index: fortnight, end: (from) => addPauseDays(from, 14) })
  return found
}

function endDateNear(text: string, at: number, from: string, today: string): string | null {
  const explicit = explicitEndDate(text, today)
  if (explicit) return explicit
  const all = durations(text)
  if (all.length === 0) return null
  const distance = (d: Duration) => (d.index >= at ? d.index - at : at - d.index + 40)
  return [...all].sort((a, b) => distance(a) - distance(b))[0]!.end(from)
}

const OWNER = String.raw`(?:(?:the|all|of|his|her|their|my|this|client'?s|entire|whole|complete|full|current|existing|any|every|regular|scheduled|structured|physical|gym|weight|strength|resistance)\s+)*`
const ACTIVITY = String.raw`(?:work\s?outs?|training|exercis(?:e|es|ing)|gym|workouts?|lifting|physical activit(?:y|ies)|exercise routine)`
const SUFFIX = String.raw`(?:\s+(?:plan|program(?:me)?|routine|schedule|sessions?|regimen|regime|activities|activity|requirements?))?`
const WHOLE = String.raw`${OWNER}${ACTIVITY}(?:\s*(?:,|and|&|/|or)\s*${OWNER}(?:${ACTIVITY}|cardio|walking|steps?|step targets?))*${SUFFIX}`

const STRONG = [
  new RegExp(String.raw`\b(?:pause|suspend|halt|freeze|shelve)\s+(?:temporarily\s+)?${WHOLE}\b`, 'i'),
  new RegExp(String.raw`\b(?:put|keep|place|hold)\s+${WHOLE}\s+on\s+(?:hold|pause|a break)\b`, 'i'),
  new RegExp(String.raw`\b${WHOLE}\s+(?:(?:should|must|will|is|are|to|can|needs? to)\s+)?(?:be\s+|stay\s+|remain\s+)?(?:completely\s+|fully\s+|temporarily\s+)?(?:paused|suspended|on hold|on pause|halted)\b`, 'i'),
  new RegExp(String.raw`\b(?:extend|increase|prolong)\s+(?:the\s+|his\s+|her\s+)?(?:workout |training )?pause\b`, 'i'),
  /\b(?:workout|training|gym|exercise)\s+(?:\S+\s+){0,4}?(?:ke liye|tak)\s+(?:pause|band|stop|hold)\b/i,
  /\bpause\s+kar\w*\s+(?:workout|gym|training)\b/i,
]

const WEAK = [
  new RegExp(String.raw`\b(?:stop|cancel|discontinue|hold off(?: on)?|skip|drop)\s+(?:temporarily\s+|completely\s+|doing\s+|going to\s+)?${WHOLE}\b`, 'i'),
  new RegExp(String.raw`\b(?:remove|clear|cut out|delete)\s+(?:all|every|the entire|the whole|entire|whole)\s+(?:of\s+)?${WHOLE}\b`, 'i'),
  new RegExp(String.raw`\b(?:remove|delete|clear)\s+${WHOLE}\s+(?:completely|entirely|altogether|for)\b`, 'i'),
  new RegExp(String.raw`\b(?:break|time off|rest|off)\s+from\s+${WHOLE}\b`, 'i'),
  new RegExp(String.raw`\bno\s+${WHOLE}\s+(?:at all\s+)?(?:for|till|until|during)\b`, 'i'),
  new RegExp(String.raw`\b(?:complete|full|total|strict|absolute|bed)\s*rest\b`, 'i'),
  new RegExp(String.raw`\b(?:give|take|grant)\s+(?:him |her |them |the client )?(?:a\s+)?(?:\S+\s+){0,2}(?:rest|break|off)\s+(?:from\s+)?${WHOLE}\b`, 'i'),
  /\b(?:workout|gym|training|exercise)\s+(?:band|bandh|rok|stop)\b/i,
]

const NEGATED = /(?:\b(?:don'?t|do not|dont|never|not|no need to|without|avoid|rather than|instead of|shouldn'?t|won'?t|cannot|can'?t|isn'?t|wasn'?t|no longer)\s+(?:\w+\s+){0,3})$/i
const CONDITIONAL = /\b(?:if|unless|whenever|in case|should (?:he|she|they|the client))\b[^.;]*$/i
const PARTIAL_AFTER = new RegExp(
  String.raw`^\s*(?:(?:plan|sessions?|days?|routine|program(?:me)?)\s+)?(?:` +
    [
      String.raw`(?:on|every|each)\s+(?:mon|tue|wed|thu|fri|sat|sun|weekends?|weekdays?|day \d|rest|leg|travel)`,
      String.raw`(?:that|which|involving|targeting|loading|for (?:the |his |her |their )?(?:legs?|lower|upper|shoulders?|knees?|back|chest|arms?|core|abs))\b`,
      String.raw`(?:from|in)\s+(?:the\s+)?(?:mon|tue|wed|thu|fri|sat|sun|day \d|leg|lower|upper|warm)`,
      String.raw`(?:and|&)\s+(?:replace|switch|swap|move|give|add|create|build|write|provide|make|convert|shift)\b[^.;,]{0,40}?\b(?:workouts?|exercises?|training|routine|movements?|sessions?|stretch\w*|yoga|mobility|walk\w*|home)\b`,
      String.raw`(?:with|in favou?r of|to (?:make room|focus|switch|do))\b`,
      String.raw`(?:intensity|volume|load|weights?|frequency|duration|length|progression|time|timing|between|at the bottom|at the top|membership|subscription)\b`,
      String.raw`(?:above|over|beyond|heavier|heavy)\b`,
      String.raw`(?:during|after|before)\s+(?:office|work hours|meals?|lunch|dinner|breakfast|periods?)`,
      String.raw`(?:when|whenever|if)\b`,
    ].join('|') +
    ')',
  'i'
)
/** The same request also prescribes training, so it is a swap and not a full stop. */
const SUBSTITUTE =
  /(?:^\s*|[.;,]\s*|\b(?:and|but|also|then|instead|please|just|only)\s+)(?:give|add|provide|create|build|write|prescribe|include|assign|program|replace|switch|move|convert|make|design|keep)\b[^.;]{0,50}?\b(?:home|bodyweight|upper[- ]body|seated|chair|mobility|rehab|stretch\w*|yoga|light|gentle|low[- ]impact|alternative|substitute|modified|replacement|walking|cardio|bed)\b[^.;]{0,30}?\b(?:workouts?|exercises?|training|routine|movements?|plan|sessions?|program(?:me)?|walks?|stretch\w*)/i
const REPLACED_WITH = /\b(?:replace|swap|substitute)\b[^.;]{0,60}\b(?:with|for|by)\b[^.;]{0,40}\b(?:workouts?|exercises?|training|routine|movements?|sessions?|stretch\w*|yoga|mobility)\b/i

function normalize(text: string | null | undefined): string {
  return (text ?? '').replace(/[’‘]/g, "'").replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim()
}

function sentenceAround(text: string, index: number): string {
  const start = Math.max(text.lastIndexOf('.', index), text.lastIndexOf(';', index), text.lastIndexOf('!', index)) + 1
  const rest = text.slice(index).search(/[.;!]/)
  return text.slice(start, rest < 0 ? text.length : index + rest)
}

function findMatch(text: string, patterns: RegExp[]): number | null {
  let best: number | null = null
  for (const pattern of patterns) {
    const global = new RegExp(pattern.source, 'gi')
    for (const match of text.matchAll(global)) {
      const index = match.index ?? 0
      const before = text.slice(Math.max(0, index - 60), index)
      const clause = before.split(/[.;!,]/).pop() ?? ''
      const after = text.slice(index + match[0].length)
      if (NEGATED.test(clause) || CONDITIONAL.test(before)) continue
      if (/\b(?:was|were|had been|previously|earlier)\s+(?:\w+\s+)?$/i.test(clause)) continue
      if (/^\s*(?:(?:was|were|had been)\b)/i.test(after)) continue
      if (/\b(?:was|were)\s+(?:paused|suspended|on hold|on pause|halted)/i.test(match[0])) continue
      if (PARTIAL_AFTER.test(after)) continue
      // "remove all exercises that load the knee", "stop training legs"
      if (/^\s*(?:legs?|lower|upper|shoulders?|chest|back|arms?|core|abs|biceps|triceps|heavy|hard|intensely)\b/i.test(after)) continue
      if (best == null || index < best) best = index
    }
  }
  return best
}

function prescribesSubstitute(text: string): boolean {
  return text.split(/[.;!]/).some((sentence) => {
    const cleaned = sentence.replace(/\b(?:do not|don't|dont|never|no need to|without|avoid)\b[^,]*/gi, '')
    return SUBSTITUTE.test(cleaned) || REPLACED_WITH.test(cleaned)
  })
}

export type WorkoutPauseRequest =
  | { kind: 'pause'; until: string }
  | { kind: 'resume'; followUp: string }
  | { kind: 'invalid'; error: string }

const RESUME = [
  new RegExp(String.raw`\b(?:resume|unpause|un-pause|restart|reinstate|reactivate|re-activate|restore)\s+(?:${OWNER})?(?:(?:previous|old|earlier|original|paused|normal|pre-injury)\s+)*(?:${ACTIVITY})\b`, 'i'),
  /\b(?:unpause|un-pause)\b/i,
  /\b(?:end|lift|remove|cancel|stop|finish)\s+(?:the\s+|this\s+|his\s+|her\s+)?(?:workout |training |gym )?(?:pause|hold|break)\b/i,
  new RegExp(String.raw`\b(?:start|bring|turn|switch|put|get)\s+(?:back\s+|on\s+)?(?:${OWNER})?(?:(?:previous|old|earlier|original)\s+)*${ACTIVITY}${SUFFIX}\s+(?:back|again|on)\b`, 'i'),
  new RegExp(String.raw`\b(?:bring|turn|switch|put)\s+(?:back|on)\s+(?:${OWNER})?(?:(?:previous|old|earlier|original)\s+)*${ACTIVITY}\b`, 'i'),
  new RegExp(String.raw`\b(?:start|begin)\s+${ACTIVITY}\s+again\b`, 'i'),
  new RegExp(String.raw`\b(?:can|ready to|cleared to|wants to|ok to|okay to|allowed to|fit to)\s+(?:start|begin|resume|restart|return to|go back to)\s+${ACTIVITY}\b`, 'i'),
  /\b(?:workout|gym|training|exercise)\s+(?:wapas|vapas|phir se|fir se|dobara|again)?\s*(?:start|shuru|chalu|resume)\s*(?:kar|kr)/i,
  /^\s*(?:please\s+)?resume(?:\s+(?:it|now|again))*\s*[.!]?\s*$/i,
]

function findResume(text: string): RegExpMatchArray | null {
  for (const pattern of RESUME) {
    for (const match of text.matchAll(new RegExp(pattern.source, 'gi'))) {
      const index = match.index ?? 0
      const clause = (text.slice(Math.max(0, index - 60), index).split(/[.;!,]/).pop() ?? '')
      const after = text.slice(index + match[0].length)
      if (NEGATED.test(clause) || CONDITIONAL.test(clause)) continue
      if (/\b(?:before|until|till|once|when|after|then|later)\s+(?:\w+\s+){0,3}$/i.test(clause)) continue
      if (/^\s*(?:plan\s+)?(?:only\s+)?(?:after|once|when|later|next|following|in \d|from next|on clearance)\b/i.test(after)) continue
      if (/^\s*(?:only\s+)?(?:with|upon|post)\s+(?:medical|doctor|clearance)/i.test(after)) continue
      return match
    }
  }
  return null
}

/** Extra changes asked for alongside a resume, such as "but remove squats". */
function resumeFollowUp(text: string, match: RegExpMatchArray): string {
  const index = match.index ?? 0
  const rest = `${text.slice(0, index)} ${text.slice(index + match[0].length)}`
  const asks = rest
    .split(/[.;!]|\bbut\b|\band\b|,/i)
    .map((part) => part.trim())
    .filter((part) =>
      /\b(?:remove|replace|swap|add|reduce|increase|decrease|change|make|give|avoid|exclude|keep|switch|cut|lower|drop|no|lighter|easier|light|easy|beginner|\d+\s*days?)\b/i.test(part) &&
      !/\b(?:unchanged|same|as (?:it )?(?:was|before|is)|previous|old|original|diet|nutrition|meals?|calories?)\b/i.test(part)
    )
  return asks.join('. ')
}

/**
 * Read a pause or resume request from a coach instruction.
 * `current` is the pause already on the plan; resume only counts while paused.
 */
export function readWorkoutPauseRequest(
  instruction: string | null | undefined,
  options: { current?: WorkoutPause | null; now?: Date } = {}
): WorkoutPauseRequest | null {
  const text = normalize(instruction)
  if (!text) return null
  const now = options.now ?? new Date()
  const today = todayInIndia(now)
  const current = options.current ?? null

  const strong = findMatch(text, STRONG)
  const weak = strong == null ? findMatch(text, WEAK) : null

  if (current) {
    const resume = findResume(text)
    const extending = /\b(?:extend|increase|prolong)\b[^.;]{0,30}\b(?:pause|break|rest)\b/i.test(text)
    if (resume && !extending && (strong == null || /\b(?:end|lift|remove|cancel|stop|finish)\b/i.test(resume[0]))) {
      return { kind: 'resume', followUp: resumeFollowUp(text, resume) }
    }
  }

  const at = strong ?? weak
  if (at == null) return null
  const keepsPause = current != null && /\b(?:keep|stay|remain|still|continue)\b/i.test(sentenceAround(text, at))
  if (prescribesSubstitute(text) && !(keepsPause && strong != null)) return null
  // "Stop gym for a month, only home workouts" moves training home.
  if (strong == null && /\b(?:home|bodyweight|upper[- ]body|seated)[- ](?:workouts?|exercises?|training|only)\b/i.test(text.replace(/\b(?:do not|don't|dont|never|no|without|avoid|remove|stop|cancel)\b[^.;,]*/gi, ''))) return null

  const extending = current != null && /\b(?:extend|increase|prolong|another|more)\b/i.test(sentenceAround(text, at))
  const from = extending && current.until > today ? current.until : today
  const until = endDateNear(text, at, from, today)
  if (!until) {
    if (strong == null) return null
    if (current && keepsPause) {
      return { kind: 'pause', until: current.until }
    }
    return { kind: 'invalid', error: WORKOUT_PAUSE_NEEDS_DURATION }
  }
  const error = workoutPauseDateError(until, now)
  if (error) return strong == null ? null : { kind: 'invalid', error }
  return { kind: 'pause', until }
}

/** End date from a short model answer such as "1 month" or "till 20 Jan". */
export function workoutPauseEndFrom(length: string | null | undefined, now: Date = new Date()): WorkoutPauseRequest | null {
  const text = normalize(length)
  if (!text) return null
  const today = todayInIndia(now)
  const until = /^\d{4}-\d{2}-\d{2}$/.test(text)
    ? text
    : endDateNear(text, 0, today, today) ?? explicitEndDate(`till ${text}`, today)
  if (!until) return { kind: 'invalid', error: WORKOUT_PAUSE_NEEDS_DURATION }
  const error = workoutPauseDateError(until, now)
  return error ? { kind: 'invalid', error } : { kind: 'pause', until }
}

/** Pause and resume requests are one-off. They must not become standing coach requests. */
export function isWorkoutPauseInstruction(instruction: string | null | undefined): boolean {
  const text = normalize(instruction)
  if (!text) return false
  if (findMatch(text, STRONG) != null) return true
  return readWorkoutPauseRequest(text) != null || (findResume(text) != null && /\b(?:resume|unpause|un-pause|pause)\b/i.test(text))
}

/** Keep only the food part of a mixed pause + diet request, for standing coach requests. */
export function withoutWorkoutPauseSentences(instruction: string): string {
  return instruction
    .split(/(?<=[.;!])\s+|\n+/)
    .filter((s) => s.trim() && !/\b(?:paus\w*|workouts?|training|exercis\w*|gym|cardio|steps?|walking|rest|resum\w*|injur\w*|fractur\w*|clearance|doctor)\b/i.test(s))
    .join(' ')
    .trim()
}

/* ---------- Publishing ---------- */

export type TrainingSections = { workout: string; cardio: string }

/**
 * Decide the workout and cardio a plan goes live with.
 * A live pause survives every publish unless the coach explicitly resumes.
 */
export function resolveTrainingForPublish(input: {
  next: TrainingSections
  live: TrainingSections | null
  resume?: boolean
  /** The incoming pause was delivered before and has since been ended. */
  staleNextPause?: boolean
  /** Last real training before the pause, used when stale paused text must be replaced. */
  previous?: TrainingSections | null
}): TrainingSections {
  const livePause = parseWorkoutPause(input.live?.workout)
  const nextPause = parseWorkoutPause(input.next.workout)

  const hold = (workout: string, pause: WorkoutPause): TrainingSections => ({
    workout: workout.trim(),
    cardio: buildPausedCardio(pause),
  })

  if (livePause && input.live) {
    if (!input.resume) return nextPause ? hold(input.next.workout, nextPause) : hold(input.live.workout, livePause)
    const workout = nextPause ? input.previous?.workout ?? '' : input.next.workout
    const cardio = isCardioPaused(input.next.cardio) || !input.next.cardio.trim()
      ? input.previous?.cardio ?? ''
      : input.next.cardio
    return { workout, cardio }
  }

  if (nextPause) {
    if (!input.staleNextPause) return hold(input.next.workout, nextPause)
    const source = input.live ?? input.previous
    return { workout: source?.workout ?? '', cardio: source?.cardio ?? '' }
  }

  if (isCardioPaused(input.next.cardio)) {
    const source = input.live ?? input.previous
    return { workout: input.next.workout, cardio: source && !isCardioPaused(source.cardio) ? source.cardio : '' }
  }
  return input.next
}
