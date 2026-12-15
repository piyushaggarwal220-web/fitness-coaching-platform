import type { GeneratedNutritionPlan } from '@/lib/ai/generate-plan'
import {
  DIET_FLOOR_HARD_KCAL,
  DIET_FLOOR_TARGET_KCAL,
} from '@/lib/ai/plan-quality-rules'

export { DIET_FLOOR_TARGET_KCAL }

type MacroTotals = {
  calories: number
  protein: number
  carbs: number
  fat: number
}

const MEAL_MACRO_LINE =
  /\(P:\s*(\d+)\s*g\s*\|\s*C:\s*(\d+)\s*g\s*\|\s*F:\s*(\d+)\s*g\s*\|\s*~?\s*(\d+)\s*kcal\)/gi

const DAILY_SUMMARY_LINE =
  /~?\s*(\d{3,4})\s*kcal\s*\|\s*(\d+)\s*g\s*protein\s*\|\s*(\d+)\s*g\s*carbs\s*\|\s*(\d+)\s*g\s*fat/gi

/** "Daily averages: ~1850 kcal | P: 95g | C: 200g | F: 55g" */
const DAILY_P_SUMMARY_LINE =
  /daily\s+(?:total|totals|average|averages)\s*:?\s*~?\s*(\d{3,4})\s*kcal\s*\|\s*P:\s*(\d+)\s*g\s*\|\s*C:\s*(\d+)\s*g\s*\|\s*F:\s*(\d+)\s*g/gi

/** "Daily Total: P: 119g | C: 248g | F: 70g | ~2080 kcal" (kcal at end — common in AI output) */
const DAILY_TOTAL_P_END_KCAL =
  /daily\s+(?:total|totals)\s*:?\s*P:\s*(\d+)\s*g\s*\|\s*C:\s*(\d+)\s*g\s*\|\s*F:\s*(\d+)\s*g\s*\|\s*~?\s*(\d{3,4})\s*kcal/gi

/** "Daily averages across the 7 days: about 1980 kcal | P: 109g ..." */
const WEEKLY_AVERAGE_P_LINE =
  /daily\s+averages?\s+(?:across[^:\n]*)?:?\s*(?:about\s+)?~?\s*(\d{3,4})\s*kcal\s*\|\s*P:\s*(\d+)\s*g\s*\|\s*C:\s*(\d+)\s*g\s*\|\s*F:\s*(\d+)\s*g/gi

function isDailyTotalOrAverageLine(line: string): boolean {
  return /daily\s+(?:total|totals|average|averages)/i.test(line)
}

function isNewMealOrDayHeader(line: string): boolean {
  const t = line.replace(/^\*{1,2}|#{1,3}\s*/, '').trim()
  if (!t) return false
  if (/^(?:day\s*\d+|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(t)) {
    return true
  }
  return /^(breakfast|lunch|dinner|snack|late snack|evening snack|mid[- ]?morning|morning meal|evening meal|pre[- ]?workout|post[- ]?workout)\b/i.test(
    t
  )
}

const HEADER_CALORIES = /calories:\s*(\d+)/i
const HEADER_PROTEIN = /protein:\s*(\d+)\s*g/i
const HEADER_CARBS = /carbs:\s*(\d+)\s*g/i
const HEADER_FAT = /fat:\s*(\d+)\s*g/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mealText(meal: unknown): string {
  if (!isRecord(meal)) return ''
  const parts = [meal.example, meal.description, meal.content, meal.meal, meal.name]
  return parts
    .filter((p): p is string => typeof p === 'string')
    .join('\n')
}

function collectDietProse(meals: unknown[]): string {
  return meals.map(mealText).filter(Boolean).join('\n\n')
}

function averageMacros(totals: MacroTotals[]): MacroTotals | null {
  if (totals.length === 0) return null
  const sum = totals.reduce(
    (acc, m) => ({
      calories: acc.calories + m.calories,
      protein: acc.protein + m.protein,
      carbs: acc.carbs + m.carbs,
      fat: acc.fat + m.fat,
    }),
    { calories: 0, protein: 0, carbs: 0, fat: 0 }
  )
  const n = totals.length
  return {
    calories: Math.round(sum.calories / n),
    protein: Math.round(sum.protein / n),
    carbs: Math.round(sum.carbs / n),
    fat: Math.round(sum.fat / n),
  }
}

function parseMealMacroLines(text: string): MacroTotals[] {
  const perMeal: MacroTotals[] = []
  const lines = text.split(/\r?\n/)
  let acceptNextMacro = true
  for (const line of lines) {
    if (isNewMealOrDayHeader(line)) acceptNextMacro = true
    if (isDailyTotalOrAverageLine(line)) continue
    const pattern = new RegExp(MEAL_MACRO_LINE.source, 'gi')
    const match = pattern.exec(line)
    if (!match) continue
    if (!acceptNextMacro) continue
    perMeal.push({
      protein: parseInt(match[1]!, 10),
      carbs: parseInt(match[2]!, 10),
      fat: parseInt(match[3]!, 10),
      calories: parseInt(match[4]!, 10),
    })
    acceptNextMacro = false
  }
  return perMeal
}

function parseDailySummaryLines(text: string): MacroTotals[] {
  const daily: MacroTotals[] = []
  const push = (calories: string, protein: string, carbs: string, fat: string) => {
    daily.push({
      calories: parseInt(calories, 10),
      protein: parseInt(protein, 10),
      carbs: parseInt(carbs, 10),
      fat: parseInt(fat, 10),
    })
  }

  let match: RegExpExecArray | null
  const pEndFormat = new RegExp(DAILY_TOTAL_P_END_KCAL.source, 'gi')
  while ((match = pEndFormat.exec(text)) !== null) {
    push(match[4]!, match[1]!, match[2]!, match[3]!)
  }

  const weeklyAvg = new RegExp(WEEKLY_AVERAGE_P_LINE.source, 'gi')
  while ((match = weeklyAvg.exec(text)) !== null) {
    push(match[1]!, match[2]!, match[3]!, match[4]!)
  }

  const pFormat = new RegExp(DAILY_P_SUMMARY_LINE.source, 'gi')
  while ((match = pFormat.exec(text)) !== null) {
    push(match[1]!, match[2]!, match[3]!, match[4]!)
  }

  const proteinWord = new RegExp(DAILY_SUMMARY_LINE.source, 'gi')
  while ((match = proteinWord.exec(text)) !== null) {
    const around = text.slice(Math.max(0, match.index - 40), match.index + match[0].length)
    if (isDailyTotalOrAverageLine(around) && /P:\s*\d+/i.test(around)) continue
    push(match[1]!, match[2]!, match[3]!, match[4]!)
  }

  for (const line of text.split(/\r?\n/)) {
    if (!isDailyTotalOrAverageLine(line)) continue
    if (/daily\s+(?:total|totals|average|averages)\s*:?\s*~?\s*\d{3,4}\s*kcal\s*\|\s*P:/i.test(line)) {
      continue
    }
    const mealShape = new RegExp(MEAL_MACRO_LINE.source, 'i').exec(line)
    if (!mealShape) continue
    push(mealShape[4]!, mealShape[1]!, mealShape[2]!, mealShape[3]!)
  }

  return daily
}

/** Full-week daily totals or enough meal lines — safe to override a stale header. */
function hasReliableFoodTotals(text: string): boolean {
  const daily = parseDailySummaryLines(text)
  if (daily.length >= 7) return true
  if (daily.length >= 2) return true
  return parseMealMacroLines(text).length >= 14
}

function sumByDay(mealMacros: MacroTotals[]): MacroTotals | null {
  if (mealMacros.length === 0) return null

  const total = mealMacros.reduce(
    (acc, m) => ({
      calories: acc.calories + m.calories,
      protein: acc.protein + m.protein,
      carbs: acc.carbs + m.carbs,
      fat: acc.fat + m.fat,
    }),
    { calories: 0, protein: 0, carbs: 0, fat: 0 }
  )

  // Weekly plans: ~3-5 meals/day × 7 days — divide total by 7 for daily average
  const divisor = mealMacros.length >= 14 ? 7 : 1
  return {
    calories: Math.round(total.calories / divisor),
    protein: Math.round(total.protein / divisor),
    carbs: Math.round(total.carbs / divisor),
    fat: Math.round(total.fat / divisor),
  }
}

/** Infer daily macro averages from diet plan prose. */
export function inferMacrosFromDietText(text: string): MacroTotals | null {
  const dailySummaries = parseDailySummaryLines(text)
  if (dailySummaries.length > 0) {
    return averageMacros(dailySummaries)
  }

  const mealMacros = parseMealMacroLines(text)
  if (mealMacros.length > 0) {
    return sumByDay(mealMacros)
  }

  const headerCal = text.match(HEADER_CALORIES)
  if (headerCal && parseInt(headerCal[1]!, 10) > 0) {
    return {
      calories: parseInt(headerCal[1]!, 10),
      protein: parseInt(text.match(HEADER_PROTEIN)?.[1] ?? '0', 10),
      carbs: parseInt(text.match(HEADER_CARBS)?.[1] ?? '0', 10),
      fat: parseInt(text.match(HEADER_FAT)?.[1] ?? '0', 10),
    }
  }

  return null
}

/** Plausible daily-intake range — used so we never rewrite a "400 calorie deficit" style number. */
const MIN_DAILY_KCAL = 1000
const MAX_DAILY_KCAL = 5000
/** Tolerance before a conversational calorie claim is treated as a mismatch and rewritten. */
const KCAL_MISMATCH_TOLERANCE = 40

/** When a client only swaps foods, keep daily calories within this band of the prior plan. */
export const EDIT_CALORIE_PRESERVE_TOLERANCE = 75

/**
 * Week-to-week calorie moves. Cuts are tighter than raises — a 2100 → 1780 drop
 * (320 kcal) used to pass a ±450 band and land on the floor, which clients feel as
 * "suddenly too low". Prefer gradual trims of ~100–200 kcal.
 */
export const MAX_WEEKLY_KCAL_INCREASE = 300
export const MAX_WEEKLY_KCAL_DECREASE = 200

function clampCaloriesToWeeklyBand(
  target: number,
  previous: number,
  floorKcal: number = DIET_FLOOR_TARGET_KCAL,
  minRaiseTarget?: number
): number {
  const max = Math.max(previous + MAX_WEEKLY_KCAL_INCREASE, minRaiseTarget ?? 0)
  const min = Math.max(previous - MAX_WEEKLY_KCAL_DECREASE, floorKcal)
  return Math.min(Math.max(target, min), max)
}

const MEAL_MACRO_ONE =
  /\(P:\s*(\d+)\s*g\s*\|\s*C:\s*(\d+)\s*g\s*\|\s*F:\s*(\d+)\s*g\s*\|\s*~?\s*(\d+)\s*kcal\)/i

const DAILY_TOTAL_NUMBERS =
  /P:\s*\d+\s*g\s*\|\s*C:\s*\d+\s*g\s*\|\s*F:\s*\d+\s*g\s*\|\s*~?\s*\d+\s*kcal/i

const WEEKLY_AVERAGE_NUMBERS =
  /~?\s*\d+\s*kcal\s*\|\s*P:\s*\d+\s*g\s*\|\s*C:\s*\d+\s*g\s*\|\s*F:\s*\d+\s*g/i

function isDayHeaderLine(line: string): boolean {
  const t = line.replace(/^\*{1,2}|#{1,3}\s*/, '').trim()
  return /^(?:day\s*\d+|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(t)
}

function isSwapMarker(line: string): boolean {
  return /^(or|swap|alternative|option\s*[2-9])\b/i.test(line.trim())
}

function isWeeklyAverageLine(line: string): boolean {
  return /daily\s+averages?/i.test(line) && !/daily\s+totals?/i.test(line)
}

function kcalFromMacros(protein: number, carbs: number, fat: number, stated: number): number {
  const math = 4 * protein + 4 * carbs + 9 * fat
  if (math < 50 || stated <= 0) return stated
  const gap = Math.abs(math - stated)
  if (gap > 80 && gap / stated > 0.2) return math
  return stated
}

function averageDayTotals(days: MacroTotals[]): MacroTotals | null {
  return averageMacros(days)
}

/**
 * Make the numbers the client reads match the primary meals.
 * Swap lines are ignored. A daily total that disagrees with those meals is rewritten,
 * and the weekly average is the mean of the day totals.
 */
export function alignDietShownTotals(text: string | null | undefined): string {
  const raw = (text ?? '').replace(/^\uFEFF/, '')
  if (!raw.trim()) return raw

  const lines = raw.split(/\r?\n/)
  type DayBucket = { meals: MacroTotals[]; totalIndex: number | null }
  const days: DayBucket[] = []
  let day: DayBucket = { meals: [], totalIndex: null }
  let skipNextMeal = false
  const weeklyIndexes: number[] = []

  const startDay = () => {
    days.push(day)
    day = { meals: [], totalIndex: null }
    skipNextMeal = false
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    if (isDayHeaderLine(line)) {
      startDay()
      continue
    }
    if (isWeeklyAverageLine(line)) {
      weeklyIndexes.push(i)
      continue
    }
    if (isSwapMarker(line)) {
      if (!MEAL_MACRO_ONE.test(line)) skipNextMeal = true
      continue
    }
    if (isDailyTotalOrAverageLine(line)) {
      day.totalIndex = i
      continue
    }

    const match = line.match(MEAL_MACRO_ONE)
    if (!match) continue
    const protein = parseInt(match[1]!, 10)
    const carbs = parseInt(match[2]!, 10)
    const fat = parseInt(match[3]!, 10)
    const stated = parseInt(match[4]!, 10)
    const calories = kcalFromMacros(protein, carbs, fat, stated)
    if (calories !== stated) {
      lines[i] = line.replace(/~?\s*\d+\s*kcal/i, `~${calories} kcal`)
    }
    if (skipNextMeal) {
      skipNextMeal = false
      continue
    }
    day.meals.push({ protein, carbs, fat, calories })
  }
  days.push(day)

  const resolved: MacroTotals[] = []
  for (const bucket of days) {
    const fromMeals = bucket.meals.length >= 2 ? sumMacros(bucket.meals) : null
    if (fromMeals && bucket.totalIndex != null) {
      lines[bucket.totalIndex] = lines[bucket.totalIndex]!.replace(
        DAILY_TOTAL_NUMBERS,
        `P: ${fromMeals.protein}g | C: ${fromMeals.carbs}g | F: ${fromMeals.fat}g | ~${fromMeals.calories} kcal`
      )
    }
    if (fromMeals) {
      resolved.push(fromMeals)
      continue
    }
    if (bucket.totalIndex == null) continue
    const parsed = lines[bucket.totalIndex]!.match(
      /P:\s*(\d+)\s*g\s*\|\s*C:\s*(\d+)\s*g\s*\|\s*F:\s*(\d+)\s*g\s*\|\s*~?\s*(\d+)\s*kcal/i
    )
    if (!parsed) continue
    resolved.push({
      protein: parseInt(parsed[1]!, 10),
      carbs: parseInt(parsed[2]!, 10),
      fat: parseInt(parsed[3]!, 10),
      calories: parseInt(parsed[4]!, 10),
    })
  }

  const weekly = averageDayTotals(resolved)
  if (weekly) {
    for (const index of weeklyIndexes) {
      lines[index] = lines[index]!.replace(
        WEEKLY_AVERAGE_NUMBERS,
        `~${weekly.calories} kcal | P: ${weekly.protein}g | C: ${weekly.carbs}g | F: ${weekly.fat}g`
      )
    }
  }

  return lines.join('\n')
}

function sumMacros(meals: MacroTotals[]): MacroTotals {
  return meals.reduce(
    (acc, meal) => ({
      calories: acc.calories + meal.calories,
      protein: acc.protein + meal.protein,
      carbs: acc.carbs + meal.carbs,
      fat: acc.fat + meal.fat,
    }),
    { calories: 0, protein: 0, carbs: 0, fat: 0 }
  )
}

/** Leading Calories/Protein/Carbs/Fat lines at the top of a diet plan. */
const LEADING_MACRO_HEADER_LINE = /^\s*(calories|protein|carbs|fat)\s*:\s*.+$/i

/**
 * Remove the top-of-plan macro header block from diet text.
 * Meal-line kcal stay intact — those are the reliable numbers clients should follow.
 */
export function stripLeadingDietMacroHeader(text: string | null | undefined): string {
  const raw = (text ?? '').replace(/^\uFEFF/, '')
  if (!raw.trim()) return ''

  const lines = raw.split('\n')
  let i = 0
  while (i < lines.length && lines[i]!.trim() === '') i += 1

  let removed = 0
  while (i < lines.length && LEADING_MACRO_HEADER_LINE.test(lines[i]!)) {
    i += 1
    removed += 1
  }
  if (removed === 0) return raw.trimEnd()

  while (i < lines.length && lines[i]!.trim() === '') i += 1
  return lines.slice(i).join('\n').trim()
}

/**
 * Client-facing diet copy: never show the inaccurate top Calories/macros header.
 * Clients still see per-meal and daily-total lines in the plan body.
 */
export function clientFacingDietPlanText(text: string | null | undefined): string {
  return stripLeadingDietMacroHeader(alignDietShownTotals(text))
}

/** Read the "Calories: NNNN" header from a stored plan's nutrition string. */
export function parseHeaderCalories(text: string | null | undefined): number | null {
  if (!text) return null
  const match = text.match(HEADER_CALORIES)
  if (!match) return null
  const value = parseInt(match[1]!, 10)
  return Number.isFinite(value) && value > 0 ? value : null
}

export type DietSafetyResult = { ok: true } | { ok: false; error: string; hint: string }

export type DietSafetyOptions = {
  previousCalories?: number | null
  floorKcal?: number
  preferredMinKcal?: number
  maintenanceKcal?: number | null
  /** Portion foods to enlarge on a low-calorie retry. */
  calorieBumpFoods?: string | null
  /** Fasting / vrat weekdays — score Mifflin on the other days, not the weekly average. */
  skipWeekdays?: string[]
}

/** How far above the Mifflin preferred target is still accepted before retry. */
export const PREFERRED_MAX_SLACK_KCAL = 150

/** True when daily calories sit clearly above the Mifflin preferred target. */
export function isDietOverPreferredTarget(
  calories: number,
  preferredKcal: number | null | undefined,
  slackKcal: number = PREFERRED_MAX_SLACK_KCAL
): boolean {
  if (!Number.isFinite(calories) || calories <= 0) return false
  if (typeof preferredKcal !== 'number' || preferredKcal <= 0) return false
  return calories > preferredKcal + slackKcal
}

function splitDietDayBlocks(text: string): Array<{ weekday: string; body: string }> {
  const re = /Day\s*\d\s*\(([^)]+)\)/gi
  const matches = [...text.matchAll(re)]
  if (matches.length === 0) return []
  const days: Array<{ weekday: string; body: string }> = []
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i]!
    const start = (match.index ?? 0) + match[0].length
    const end = i + 1 < matches.length ? (matches[i + 1]!.index ?? text.length) : text.length
    days.push({
      weekday: (match[1] ?? '').trim().toLowerCase(),
      body: text.slice(start, end),
    })
  }
  return days
}

function parseDailyTotalKcal(body: string): number | null {
  for (const line of body.split(/\r?\n/)) {
    if (!isDailyTotalOrAverageLine(line)) continue
    if (/daily\s+averages?\s+across/i.test(line)) continue
    const match = line.match(/(\d{3,4})\s*kcal/i)
    if (!match) continue
    const n = parseInt(match[1]!, 10)
    if (n >= 400 && n <= 5000) return n
  }
  return null
}

export type NutritionCalorieOpts = {
  skipWeekdays?: string[]
}

/** Average Daily Total kcal, optionally skipping fasting weekdays. */
export function averageDayCaloriesFromPlan(
  plan: GeneratedNutritionPlan,
  skipWeekdays: string[] = []
): number | null {
  const prose = collectDietProse(plan.meals)
  const skip = new Set(skipWeekdays.map((d) => d.trim().toLowerCase()).filter(Boolean))
  const kcals = splitDietDayBlocks(prose)
    .filter((d) => !skip.has(d.weekday) && ![...skip].some((s) => d.weekday.includes(s)))
    .map((d) => parseDailyTotalKcal(d.body))
    .filter((n): n is number => n != null)
  if (kcals.length === 0) return null
  return Math.round(kcals.reduce((a, b) => a + b, 0) / kcals.length)
}

/** Daily average from meal / daily-total lines when present; otherwise JSON header field. */
export function getAuthoritativeNutritionCalories(
  plan: GeneratedNutritionPlan,
  opts?: NutritionCalorieOpts
): number {
  const skip = (opts?.skipWeekdays ?? []).map((d) => d.trim().toLowerCase()).filter(Boolean)
  if (skip.length > 0) {
    const dayAvg = averageDayCaloriesFromPlan(plan, skip)
    if (dayAvg != null) return dayAvg
  }

  const prose = collectDietProse(plan.meals)
  const inferred = inferMacrosFromDietText(prose)
  const mealLines = parseMealMacroLines(prose)
  const dailyLines = parseDailySummaryLines(prose)
  const trustFoodTotals = mealLines.length > 0 || dailyLines.length > 0

  if (trustFoodTotals && inferred && inferred.calories > 0) {
    return inferred.calories
  }

  if (typeof plan.calories === 'number' && Number.isFinite(plan.calories) && plan.calories > 0) {
    return plan.calories
  }

  return inferred?.calories ?? 0
}

function buildLowCalorieHint(
  cals: number,
  opts: DietSafetyOptions,
  floorKcal: number,
  reason: 'floor' | 'preferred'
): string {
  const target =
    reason === 'preferred' && typeof opts.preferredMinKcal === 'number'
      ? opts.preferredMinKcal
      : floorKcal
  const maintenance =
    typeof opts.maintenanceKcal === 'number' && opts.maintenanceKcal > 0
      ? ` Maintenance is ~${opts.maintenanceKcal} kcal — write the Mifflin target, not a round guess.`
      : ''
  const bumpFoods =
    opts.calorieBumpFoods?.trim() || 'roti, rice, dal, paneer, snacks, oil/ghee'
  return (
    `Meal math averages ~${cals} kcal/day but this client's Mifflin-St Jeor target is ~${target} kcal/day.${maintenance} ` +
    `Do not invent a crash diet below the floor. Rebuild all 7 days: adjust portions (${bumpFoods}) in whole/half household steps only (1, 1.5, 2, 2.5 roti or gram steps — never 2.55) so each Daily Total lands near ~${target} kcal — not padded above it. ` +
    'Prefer adding one normal snack or half-roti / +25 to 50g cooked rice nudges over oversized plates. Never write cup or cups — use grams or ml. ' +
    'The Calories header and weekly average must match those Daily Total lines — never a higher header with lower meals.'
  )
}

function buildHighCalorieHint(cals: number, target: number): string {
  return (
    `Meal math averages ~${cals} kcal/day but this client's Mifflin-St Jeor target is ~${target} kcal/day. ` +
    `That is too high — do not pad extra snacks or oversized portions. Rebuild all 7 days with followable whole/half portions (never odd decimals like 2.55 roti) so each Daily Total lands near ~${target} kcal (±100).`
  )
}

/**
 * Enforce the non-negotiable diet numbers AFTER generation: at least the floor, and no large
 * week-to-week calorie swing. Uses meal-line math when available (not the JSON header alone).
 */
export function enforceDietSafety(
  plan: GeneratedNutritionPlan,
  opts: DietSafetyOptions = {}
): DietSafetyResult {
  const skipWeekdays = opts.skipWeekdays ?? []
  const cals = getAuthoritativeNutritionCalories(plan, { skipWeekdays })
  if (!Number.isFinite(cals) || cals <= 0) {
    return { ok: true }
  }

  const floorKcal = opts.floorKcal ?? DIET_FLOOR_TARGET_KCAL
  const floorHardKcal = Math.max(DIET_FLOOR_HARD_KCAL, floorKcal - 20)

  const headerCals =
    typeof plan.calories === 'number' && Number.isFinite(plan.calories) && plan.calories > 0
      ? plan.calories
      : null
  if (
    skipWeekdays.length === 0 &&
    headerCals != null &&
    Math.abs(headerCals - cals) > KCAL_MISMATCH_TOLERANCE
  ) {
    return {
      ok: false,
      error: `Header calories ${headerCals} do not match meal totals (~${cals} kcal/day).`,
      hint: buildLowCalorieHint(cals, opts, floorKcal, 'preferred'),
    }
  }

  const preferredMin = opts.preferredMinKcal
  if (typeof preferredMin === 'number' && preferredMin > 0) {
    if (cals < preferredMin - 100) {
      return {
        ok: false,
        error: `Diet daily calories ${cals} are below this client's Mifflin-St Jeor target (~${preferredMin} kcal).`,
        hint: buildLowCalorieHint(cals, opts, preferredMin, 'preferred'),
      }
    }
    if (cals > preferredMin + PREFERRED_MAX_SLACK_KCAL) {
      return {
        ok: false,
        error: `Diet daily calories ${cals} are above this client's Mifflin-St Jeor target (~${preferredMin} kcal).`,
        hint: buildHighCalorieHint(cals, preferredMin),
      }
    }
    return { ok: true }
  }

  if (cals < floorHardKcal) {
    return {
      ok: false,
      error: `Diet daily calories ${cals} are below the ${floorKcal} kcal floor.`,
      hint: buildLowCalorieHint(cals, opts, floorKcal, 'floor'),
    }
  }

  const prev = opts.previousCalories
  if (typeof prev === 'number' && prev > 0) {
    const delta = cals - prev
    if (delta > MAX_WEEKLY_KCAL_INCREASE) {
      return {
        ok: false,
        error: `Weekly calorie increase of ${delta} kcal (${prev} → ${cals}) exceeds the ${MAX_WEEKLY_KCAL_INCREASE} kcal limit.`,
        hint:
          `Last week averaged about ${prev} kcal/day and this draft is about ${cals} kcal/day — a ${delta} kcal increase. ` +
          `Raise gradually: keep the new daily average within ${MAX_WEEKLY_KCAL_INCREASE} kcal above ${prev}.`,
      }
    }
    if (delta < -MAX_WEEKLY_KCAL_DECREASE) {
      const drop = Math.abs(delta)
      const safeFloor = Math.max(prev - MAX_WEEKLY_KCAL_DECREASE, floorKcal)
      return {
        ok: false,
        error: `Weekly calorie decrease of ${drop} kcal (${prev} → ${cals}) exceeds the ${MAX_WEEKLY_KCAL_DECREASE} kcal limit.`,
        hint:
          `Last week averaged about ${prev} kcal/day and this draft is about ${cals} kcal/day — a ${drop} kcal cut. ` +
          `That is too sharp (example: do not jump from ~2100 down to ~1780). Trim at most ${MAX_WEEKLY_KCAL_DECREASE} kcal ` +
          `(stay at about ${safeFloor}+ kcal) and only after raising steps/training. Never drop to the ${floorKcal} floor just because protein was hard to hit.`,
      }
    }
  }

  return { ok: true }
}

function rewriteNutritionHeader(text: string, macros: MacroTotals): string {
  const lines = text.split('\n')
  let touchedCal = false
  let touchedP = false
  let touchedC = false
  let touchedF = false

  const mapped = lines.map((line) => {
    if (HEADER_CALORIES.test(line)) {
      touchedCal = true
      return `Calories: ${macros.calories}`
    }
    if (HEADER_PROTEIN.test(line)) {
      touchedP = true
      return `Protein: ${macros.protein}g`
    }
    if (HEADER_CARBS.test(line)) {
      touchedC = true
      return `Carbs: ${macros.carbs}g`
    }
    if (HEADER_FAT.test(line)) {
      touchedF = true
      return `Fat: ${macros.fat}g`
    }
    return line
  })

  const prefix: string[] = []
  if (!touchedCal) prefix.push(`Calories: ${macros.calories}`)
  if (!touchedP) prefix.push(`Protein: ${macros.protein}g`)
  if (!touchedC) prefix.push(`Carbs: ${macros.carbs}g`)
  if (!touchedF) prefix.push(`Fat: ${macros.fat}g`)

  if (prefix.length === 0) return mapped.join('\n')
  return [...prefix, ...mapped].join('\n')
}

export type StabilizeDietCaloriesOptions = {
  previousCalories?: number | null
  /** When true, hold the prior daily average unless the client asked to change calories. */
  preserveCalories?: boolean
  floorKcal?: number
  /** Coach/client asked for this intake (e.g. maintenance) — enforce when food math supports it. */
  explicitTargetKcal?: number
}

/**
 * Sync header macros and conversational calorie claims to food-derived totals in stored plan text.
 * Always run after AI diet edits and when mapping generated JSON into editor fields.
 */
export function syncStoredDietText(text: string, opts: StabilizeDietCaloriesOptions = {}): string {
  return stabilizeDietCaloriesAfterEdit(text, opts)
}

/** Run before persisting a coach-edited nutrition plan so header macros match meal math. */
export function prepareNutritionPlanForSave(
  text: string | null | undefined,
  opts: { previousCalories?: number | null; floorKcal?: number } = {}
): string | null {
  const trimmed = text?.trim()
  if (!trimmed) return null
  return syncStoredDietText(trimmed, {
    previousCalories: opts.previousCalories ?? parseHeaderCalories(trimmed),
    preserveCalories: false,
    floorKcal: opts.floorKcal,
  })
}

/**
 * After an in-place diet edit, keep calories stable for food swaps and enforce floor / weekly caps.
 */
export function stabilizeDietCaloriesAfterEdit(
  text: string,
  opts: StabilizeDietCaloriesOptions = {}
): string {
  const trimmed = alignDietShownTotals(text).trim()
  if (!trimmed) return trimmed

  const floorKcal = opts.floorKcal ?? DIET_FLOOR_TARGET_KCAL
  const previous =
    (typeof opts.previousCalories === 'number' && opts.previousCalories > 0
      ? opts.previousCalories
      : null) ?? parseHeaderCalories(trimmed)
  const inferred = inferMacrosFromDietText(trimmed)
  const headerProtein = parseInt(trimmed.match(HEADER_PROTEIN)?.[1] ?? '0', 10)
  const headerCarbs = parseInt(trimmed.match(HEADER_CARBS)?.[1] ?? '0', 10)
  const headerFat = parseInt(trimmed.match(HEADER_FAT)?.[1] ?? '0', 10)

  let targetCalories: number

  if (hasReliableFoodTotals(trimmed) && inferred && inferred.calories > 0) {
    // Meal / daily-total lines are the source of truth — never keep a stale header when food changed.
    targetCalories = inferred.calories
    if (
      typeof previous === 'number' &&
      previous > 0 &&
      Math.abs(inferred.calories - previous) <= KCAL_MISMATCH_TOLERANCE
    ) {
      targetCalories = clampCaloriesToWeeklyBand(
        inferred.calories,
        previous,
        floorKcal,
        opts.explicitTargetKcal
      )
    }
  } else if (opts.preserveCalories && typeof previous === 'number' && previous > 0) {
    targetCalories = previous
  } else {
    targetCalories = inferred?.calories ?? previous ?? floorKcal
    if (typeof previous === 'number' && previous > 0) {
      targetCalories = clampCaloriesToWeeklyBand(
        targetCalories,
        previous,
        floorKcal,
        opts.explicitTargetKcal
      )
    }
  }

  if (
    typeof opts.explicitTargetKcal === 'number' &&
    opts.explicitTargetKcal > 0 &&
    !opts.preserveCalories &&
    !hasReliableFoodTotals(trimmed)
  ) {
    targetCalories = Math.round(opts.explicitTargetKcal)
  }

  const trustFoodTotals = hasReliableFoodTotals(trimmed) && inferred && inferred.calories > 0

  const macros: MacroTotals = {
    calories: targetCalories,
    protein: trustFoodTotals
      ? inferred!.protein
      : opts.preserveCalories && headerProtein > 0
        ? headerProtein
        : inferred?.protein ?? headerProtein,
    carbs: trustFoodTotals ? inferred!.carbs : inferred?.carbs ?? headerCarbs,
    fat: trustFoodTotals ? inferred!.fat : inferred?.fat ?? headerFat,
  }

  // A leftover snack line must not replace a real daily total (1842 → 150) or zero the protein header.
  // A real target under 1200, such as 1182, is allowed.
  const headerWouldCollapse =
    typeof previous === 'number' &&
    previous >= 1200 &&
    macros.calories < 800 &&
    previous - macros.calories > 80
  const proteinWouldZero = headerProtein > 0 && macros.protein <= 0
  if (headerWouldCollapse || proteinWouldZero) {
    return trimmed
  }

  let out = rewriteNutritionHeader(trimmed, macros)
  out = reconcileDietProseCalories(out, targetCalories)
  return out
}

/** Clamp generated JSON macros when safety retry is exhausted. */

/**
 * Proportionally scale meal / daily-total macro lines so food math lands on targetKcal.
 * Used to repair overfed delivered diets without an AI remake. Header + narrative claims
 * are rewritten to match the scaled food math.
 */
export function scaleDietTextToCalorieTarget(
  text: string,
  targetKcal: number
): string {
  const trimmed = text.trim()
  if (!trimmed) return trimmed
  if (!Number.isFinite(targetKcal) || targetKcal <= 0) return trimmed

  const current = getAuthoritativeNutritionCalories({
    calories: parseHeaderCalories(trimmed) ?? 0,
    protein: 0,
    carbs: 0,
    fat: 0,
    meals: [{ example: trimmed }],
  })
  if (!Number.isFinite(current) || current <= 0) return trimmed
  if (Math.abs(current - targetKcal) <= KCAL_MISMATCH_TOLERANCE) {
    return stabilizeDietCaloriesAfterEdit(trimmed, {
      previousCalories: current,
      floorKcal: Math.min(DIET_FLOOR_TARGET_KCAL, targetKcal),
      preserveCalories: false,
    })
  }

  const factor = targetKcal / current
  const scale = (n: number) => Math.max(0, Math.round(n * factor))

  // P/C/F/~kcal blocks in any order of wrappers (meal lines, Daily Total for Day N, etc.)
  const pcfKcal =
    /P:\s*(\d+)\s*g\s*\|\s*C:\s*(\d+)\s*g\s*\|\s*F:\s*(\d+)\s*g\s*\|\s*~?\s*(\d{3,4})\s*kcal/gi
  // ~kcal | P: … blocks (daily averages / weekly averages)
  const kcalThenP =
    /(?:about\s+)?~?\s*(\d{3,4})\s*kcal\s*\|\s*P:\s*(\d+)\s*g\s*\|\s*C:\s*(\d+)\s*g\s*\|\s*F:\s*(\d+)\s*g/gi
  // ~kcal | Ng protein | … word form
  const kcalWord =
    /~?\s*(\d{3,4})\s*kcal\s*\|\s*(\d+)\s*g\s*protein\s*\|\s*(\d+)\s*g\s*carbs\s*\|\s*(\d+)\s*g\s*fat/gi

  let out = trimmed
    .split('\n')
    .map((line) => {
      let next = line.replace(pcfKcal, (_m, p, c, f, k) => {
        return `P: ${scale(parseInt(p, 10))}g | C: ${scale(parseInt(c, 10))}g | F: ${scale(parseInt(f, 10))}g | ~${scale(parseInt(k, 10))} kcal`
      })
      next = next.replace(kcalThenP, (_m, k, p, c, f) => {
        const about = /about\s+~?\s*\d{3,4}\s*kcal/i.test(_m) ? 'about ' : ''
        return `${about}~${scale(parseInt(k, 10))} kcal | P: ${scale(parseInt(p, 10))}g | C: ${scale(parseInt(c, 10))}g | F: ${scale(parseInt(f, 10))}g`
      })
      if (isDailyTotalOrAverageLine(next) || /daily\s+averages?/i.test(next)) {
        next = next.replace(kcalWord, (_m, k, p, c, f) => {
          return `~${scale(parseInt(k, 10))} kcal | ${scale(parseInt(p, 10))}g protein | ${scale(parseInt(c, 10))}g carbs | ${scale(parseInt(f, 10))}g fat`
        })
      }
      return next
    })
    .join('\n')

  const inferred = inferMacrosFromDietText(out)
  const macros: MacroTotals = {
    calories: targetKcal,
    protein: inferred?.protein ?? 0,
    carbs: inferred?.carbs ?? 0,
    fat: inferred?.fat ?? 0,
  }
  out = rewriteNutritionHeader(out, macros)
  out = reconcileDietProseCalories(out, targetKcal)
  return out
}

export function clampGeneratedNutritionCalories(
  plan: GeneratedNutritionPlan,
  opts: {
    previousCalories?: number | null
    floorKcal?: number
    preferredMinKcal?: number
  } = {}
): GeneratedNutritionPlan {
  let cals = getAuthoritativeNutritionCalories(plan)
  if (!Number.isFinite(cals) || cals <= 0) {
    cals = typeof plan.calories === 'number' && Number.isFinite(plan.calories) ? plan.calories : 0
  }
  if (!Number.isFinite(cals) || cals <= 0) return plan

  const floorKcal = opts.floorKcal ?? DIET_FLOOR_TARGET_KCAL
  const preferred = opts.preferredMinKcal
  if (typeof preferred === 'number' && preferred > 0) {
    if (cals > preferred + PREFERRED_MAX_SLACK_KCAL || cals < preferred - 100) cals = preferred
  } else {
    cals = Math.max(cals, floorKcal)
    const prev = opts.previousCalories
    if (typeof prev === 'number' && prev > 0) {
      cals = clampCaloriesToWeeklyBand(cals, prev, floorKcal)
    }
  }

  if (cals === plan.calories) return plan
  return {
    ...plan,
    calories: cals,
    meals: reconcileMealsProse(plan.meals, cals),
  }
}

/** Lines that ARE the source of truth (meal macro lines / daily totals) must never be rewritten. */
function isSourceOfTruthLine(line: string): boolean {
  if (new RegExp(MEAL_MACRO_LINE.source, 'i').test(line)) return true
  if (new RegExp(DAILY_SUMMARY_LINE.source, 'i').test(line)) return true
  return /daily\s+(total|totals|average|averages)/i.test(line)
}

/**
 * Rewrite conversational daily-calorie claims (e.g. "I'm giving you 1700 calories this week")
 * so they match the authoritative food-derived total. Meal macro lines and daily total/average
 * lines are treated as the source of truth and left untouched. Numbers outside a plausible daily
 * range (deficits, protein grams, etc.) are ignored.
 */
export function reconcileDietProseCalories(text: string, targetCalories: number): string {
  if (!Number.isFinite(targetCalories) || targetCalories <= 0) return text

  const calorieClaim = /(\d[\d,]{2,4})(?:\*{1,2}|_){0,2}(\s*(?:k?cal\b|calories?\b|-calorie\b))/gi

  return text
    .split('\n')
    .map((line) => {
      if (isSourceOfTruthLine(line)) return line
      return line.replace(calorieClaim, (match, digits: string, unit: string) => {
        const value = parseInt(digits.replace(/,/g, ''), 10)
        if (!Number.isFinite(value)) return match
        if (value < MIN_DAILY_KCAL || value > MAX_DAILY_KCAL) return match
        if (Math.abs(value - targetCalories) <= KCAL_MISMATCH_TOLERANCE) return match
        return `${targetCalories}${unit}`
      })
    })
    .join('\n')
}

/**
 * Detects the "header says 1450 but the text says 1700" bug in an already-stored diet plan.
 * Used to force a fresh AI generation instead of carrying a broken plan forward on a stable week.
 */
export function dietTextHasCalorieConflict(text: string | null | undefined): boolean {
  if (!text?.trim()) return false

  const inferred = inferMacrosFromDietText(text)
  if (!inferred || inferred.calories <= 0) return false

  const mealLines = parseMealMacroLines(text)
  const dailyLines = parseDailySummaryLines(text)
  // Only food-derived totals are trustworthy enough to judge a conflict.
  if (mealLines.length === 0 && dailyLines.length === 0) return false

  const header = text.match(HEADER_CALORIES)
  if (header) {
    const headerCalories = parseInt(header[1]!, 10)
    if (
      Number.isFinite(headerCalories) &&
      headerCalories > 0 &&
      Math.abs(headerCalories - inferred.calories) > KCAL_MISMATCH_TOLERANCE
    ) {
      return true
    }
  }

  const calorieClaim = /(\d[\d,]{2,4})(?:\*{1,2}|_){0,2}(\s*(?:k?cal\b|calories?\b|-calorie\b))/gi
  for (const line of text.split('\n')) {
    if (isSourceOfTruthLine(line)) continue
    if (/^\s*calories:\s*\d+/i.test(line)) continue
    let match: RegExpExecArray | null
    const pattern = new RegExp(calorieClaim.source, 'gi')
    while ((match = pattern.exec(line)) !== null) {
      const value = parseInt(match[1]!.replace(/,/g, ''), 10)
      if (!Number.isFinite(value)) continue
      if (value < MIN_DAILY_KCAL || value > MAX_DAILY_KCAL) continue
      if (Math.abs(value - inferred.calories) > KCAL_MISMATCH_TOLERANCE) return true
    }
  }

  return false
}

function reconcileMealsProse(meals: unknown[], targetCalories: number): unknown[] {
  return meals.map((meal) => {
    if (!isRecord(meal)) return meal
    const next: Record<string, unknown> = { ...meal }
    for (const field of ['example', 'description', 'content'] as const) {
      const value = next[field]
      if (typeof value === 'string') {
        next[field] = reconcileDietProseCalories(value, targetCalories)
      }
    }
    return next
  })
}

/** Prefer macros summed from meal/day lines; never keep an inflated header when food totals exist. */
export function syncNutritionPlanMacros(plan: GeneratedNutritionPlan): GeneratedNutritionPlan {
  const prose = collectDietProse(plan.meals)
  const inferred = inferMacrosFromDietText(prose)
  if (!inferred || inferred.calories <= 0) return plan

  const mealLines = parseMealMacroLines(prose)
  const dailyLines = parseDailySummaryLines(prose)
  const trustFoodTotals = mealLines.length > 0 || dailyLines.length > 0

  if (trustFoodTotals) {
    return {
      ...plan,
      calories: inferred.calories,
      protein: inferred.protein,
      carbs: inferred.carbs,
      fat: inferred.fat,
      // Rewrite any conversational calorie claim in the prose to the food-derived total so the
      // narrative can never contradict the header ("1450 header / giving you 1700" bug).
      meals: reconcileMealsProse(plan.meals, inferred.calories),
    }
  }

  return {
    ...plan,
    calories: plan.calories > 0 ? plan.calories : inferred.calories,
    protein: plan.protein > 0 ? plan.protein : inferred.protein,
    carbs: plan.carbs > 0 ? plan.carbs : inferred.carbs,
    fat: plan.fat > 0 ? plan.fat : inferred.fat,
  }
}
