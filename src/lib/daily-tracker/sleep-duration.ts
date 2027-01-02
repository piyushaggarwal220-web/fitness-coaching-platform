import type { SleepCompletion } from './types'

type ClockParts = {
  hour: number
  minute: number
  meridiem: 'am' | 'pm' | null
}

function readClock(raw: string | undefined | null): ClockParts | null {
  if (!raw) return null
  let s = raw.trim().toLowerCase()
  if (!s) return null
  s = s.replace(/([0-9\s])([ap])\s*\.?\s*m\.?/g, '$1$2m')
  s = s.replace(/^([ap])\s*\.?\s*m\.?/, '$1m')
  s = s.replace(/(\d)\.(\d)/g, '$1:$2')
  s = s.replace(/(\d{1,2})\s+(\d{2})\b/g, '$1:$2')
  s = s.replace(/\s+/g, ' ').trim()

  const meridiemMatch = s.match(/([ap]m)\b/)
  const meridiem = meridiemMatch?.[1] === 'pm' ? 'pm' : meridiemMatch?.[1] === 'am' ? 'am' : null
  const timePart = s.replace(/[ap]m\b/g, '').replace(/[^0-9:]/g, '').trim()
  if (!timePart) return null

  let hour: number
  let minute = 0
  if (timePart.includes(':')) {
    const [h, m = '0'] = timePart.split(':')
    hour = Number(h)
    minute = Number(m.slice(0, 2))
  } else if (timePart.length <= 2) {
    hour = Number(timePart)
  } else if (timePart.length === 3) {
    hour = Number(timePart.slice(0, 1))
    minute = Number(timePart.slice(1))
  } else {
    hour = Number(timePart.slice(0, timePart.length - 2))
    minute = Number(timePart.slice(-2))
  }

  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null
  if (minute < 0 || minute > 59) return null
  if (meridiem) {
    if (hour < 1 || hour > 12) return null
  } else if (hour < 0 || hour > 23) {
    return null
  }
  return { hour, minute, meridiem }
}

function applyMeridiem(hour: number, meridiem: 'am' | 'pm'): number {
  if (meridiem === 'am') return hour === 12 ? 0 : hour
  return hour === 12 ? 12 : hour + 12
}

function minutesOf(hour: number, minute: number): number {
  return hour * 60 + minute
}

/** Minutes from midnight. Accepts 22:30, 10:30 PM, 11:45pm, 9 pm, 930pm, 9.30 am. */
export function parseClockToMinutes(raw: string | undefined | null): number | null {
  const clock = readClock(raw)
  if (!clock) return null
  const hour = clock.meridiem ? applyMeridiem(clock.hour, clock.meridiem) : clock.hour
  if (hour < 0 || hour > 23) return null
  return minutesOf(hour, clock.minute)
}

function durationMinutes(bed: number, wake: number): number {
  let mins = wake - bed
  if (mins <= 0) mins += 24 * 60
  return mins
}

function hoursFromMinutes(mins: number): number | null {
  const hours = Math.round((mins / 60) * 2) / 2
  if (hours <= 0 || hours > 20) return null
  return hours
}

function candidateMinutes(clock: ClockParts): number[] {
  if (clock.meridiem) return [minutesOf(applyMeridiem(clock.hour, clock.meridiem), clock.minute)]
  if (clock.hour === 0 || clock.hour > 12) return [minutesOf(clock.hour, clock.minute)]
  if (clock.hour === 12) return [minutesOf(0, clock.minute), minutesOf(12, clock.minute)]
  return [minutesOf(clock.hour, clock.minute), minutesOf(clock.hour + 12, clock.minute)]
}

function plausibleSleep(mins: number): boolean {
  return mins >= 3 * 60 && mins <= 14 * 60
}

/**
 * Duration in hours. Times without AM/PM are read as a normal night when that
 * fits, so 11:00 to 7:00 is 8 hours. Explicit AM/PM is kept, including day sleep.
 */
export function sleepHoursFromBedAndWake(
  bedtime?: string | null,
  wakeTime?: string | null
): number | null {
  const bed = readClock(bedtime)
  const wake = readClock(wakeTime)
  if (!bed || !wake) return null

  const bedChoices = candidateMinutes(bed)
  const wakeChoices = candidateMinutes(wake)
  const options: { mins: number; overnightNight: boolean }[] = []
  for (const bedMins of bedChoices) {
    for (const wakeMins of wakeChoices) {
      const mins = durationMinutes(bedMins, wakeMins)
      const bedHour = Math.floor(bedMins / 60)
      const wakeHour = Math.floor(wakeMins / 60)
      options.push({
        mins,
        overnightNight: bedHour >= 18 && wakeHour <= 12,
      })
    }
  }

  const usable = options.filter((option) => hoursFromMinutes(option.mins) != null)
  const plausible = usable.filter((option) => plausibleSleep(option.mins))
  const pool = plausible.length > 0 ? plausible : usable
  if (pool.length === 0) return null

  pool.sort((a, b) => {
    if (a.overnightNight !== b.overnightNight) return a.overnightNight ? -1 : 1
    return Math.abs(a.mins - 8 * 60) - Math.abs(b.mins - 8 * 60)
  })
  return hoursFromMinutes(pool[0]!.mins)
}

function chosenSleepMinutes(
  bedtime?: string | null,
  wakeTime?: string | null
): { bed: number; wake: number } | null {
  const bed = readClock(bedtime)
  const wake = readClock(wakeTime)
  if (!bed || !wake) return null
  const options: { bed: number; wake: number; mins: number; overnightNight: boolean }[] = []
  for (const bedMins of candidateMinutes(bed)) {
    for (const wakeMins of candidateMinutes(wake)) {
      const mins = durationMinutes(bedMins, wakeMins)
      options.push({
        bed: bedMins,
        wake: wakeMins,
        mins,
        overnightNight: Math.floor(bedMins / 60) >= 18 && Math.floor(wakeMins / 60) <= 12,
      })
    }
  }
  const usable = options.filter((option) => hoursFromMinutes(option.mins) != null)
  const plausible = usable.filter((option) => plausibleSleep(option.mins))
  const pool = plausible.length > 0 ? plausible : usable
  if (pool.length === 0) return null
  pool.sort((a, b) => {
    if (a.overnightNight !== b.overnightNight) return a.overnightNight ? -1 : 1
    return Math.abs(a.mins - 8 * 60) - Math.abs(b.mins - 8 * 60)
  })
  return { bed: pool[0]!.bed, wake: pool[0]!.wake }
}

function formatClockInput(mins: number): string {
  const hour = Math.floor(mins / 60)
  const minute = mins % 60
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/** HH:MM for a time input. Empty when the saved text cannot be read as a clock. */
export function clockInputValue(
  raw: string | undefined | null,
  other?: string | null,
  role: 'bed' | 'wake' = 'bed'
): string {
  const chosen = chosenSleepMinutes(role === 'bed' ? raw : other, role === 'wake' ? raw : other)
  if (chosen) return formatClockInput(role === 'bed' ? chosen.bed : chosen.wake)
  const mins = parseClockToMinutes(raw)
  if (mins == null) return ''
  return formatClockInput(mins)
}

export function hasSleepLogged(sleep?: SleepCompletion | null): boolean {
  if (!sleep) return false
  if (sleep.hours != null && sleep.hours > 0) return true
  if (sleep.quality != null) return true
  if (sleep.qualityLabel) return true
  const bed = sleep.bedtime?.trim()
  const wake = sleep.wakeTime?.trim()
  return Boolean(bed && wake)
}

export function withDerivedSleepHours(sleep?: SleepCompletion): SleepCompletion | undefined {
  if (!sleep) return sleep
  const derived = sleepHoursFromBedAndWake(sleep.bedtime, sleep.wakeTime)
  if (derived == null) return sleep
  const hours = sleep.hours
  // Repair missing hours and the old AM/PM bug that stored a 19-hour night.
  // A nearby manual hour entry stays, so 6.5 is not replaced by 7.
  if (hours == null || hours <= 0 || Math.abs(hours - derived) >= 4) {
    return { ...sleep, hours: derived }
  }
  return sleep
}
