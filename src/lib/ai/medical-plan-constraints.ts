/**
 * Diet / coaching cues from intake medical chips.
 *
 * HARD product rule: medical conditions NEVER cancel training days.
 * Always deliver the client's requested workout frequency. Conditions only
 * change cues (breathing, joint-friendly swaps, diet tweaks) — never rest-only weeks.
 */

import { parseMedicalConditionNotes } from '@/lib/onboarding'

export type MedicalConstraintProfile = {
  medical_notes?: string | null
  onboarding_data?: {
    medical?: {
      conditions?: string | null
      medications?: string | null
      acne?: string | null
      hairLoss?: string | null
      sexualHealth?: string | null
      painDuringExercise?: string | null
    } | null
  } | null
} | null | undefined

/** Chip value → coaching cues. Never instructions to cancel training. */
const CONDITION_RULES: Record<string, string[]> = {
  high_bp: [
    'High BP: STILL prescribe the full training week. Cue continuous normal breathing on every set (no breath-holding / straining). Prefer lower-sodium food swaps. Do not stop prescribed meds.',
  ],
  low_bp: [
    'Low BP: STILL prescribe training. Caution with sudden stand-ups; progress cardio gradually; keep hydration cues.',
  ],
  elevated_heart_rate: [
    'Elevated heart rate / arrhythmia history: STILL prescribe training. Prefer talk-test cardio over all-out sprints; keep lifting controlled.',
  ],
  heart: [
    'Heart condition: STILL prescribe training at sustainable intensity. Prefer steady cardio language; no competitive max-effort HIIT framing.',
  ],
  asthma: [
    'Asthma / breathing issues: STILL prescribe training. Longer warm-ups; allow inhaler use as prescribed; do not tell them to train through wheezing.',
  ],
  diabetes_type1: [
    'Type 1 diabetes: STILL prescribe training. Never invent insulin doses; pair carbs around training when useful; defer dose timing to their clinician.',
  ],
  diabetes_type2: [
    'Type 2 diabetes: STILL prescribe training. Favor higher-protein, fiber-rich meals; steady carb distribution; avoid crash diets.',
  ],
  prediabetes: [
    'Prediabetes / insulin resistance: STILL prescribe training. Prioritize protein + fiber; limit sugary drinks; keep weekly cardio at the WHO floor.',
  ],
  thyroid: [
    'Thyroid (hypo/hyper): STILL prescribe training. Do not invent hormone doses; keep protein adequate; avoid promising rapid weight change from diet alone.',
  ],
  pcos: [
    'PCOS/PCOD: STILL prescribe strength training. Favor protein-forward plates and fiber; support fat-loss goals without extreme restriction.',
  ],
  irregular_periods: [
    'Irregular periods: STILL prescribe training. Avoid aggressive deficits; keep calories and carbs supportive of recovery.',
  ],
  endometriosis: [
    'Endometriosis: STILL prescribe training. Soften intensity on flare days if needed, but keep scheduled sessions.',
  ],
  menopause: [
    'Menopause / perimenopause: STILL prescribe training. Prioritize protein and strength work; support sleep; avoid crash dieting.',
  ],
  pregnancy_breastfeeding: [
    'Pregnancy / breastfeeding: STILL prescribe appropriate training (no fat-loss deficit, no late-pregnancy supine heavy lifts). Keep sessions and food supportive.',
  ],
  cholesterol: [
    'High cholesterol: STILL prescribe training. Emphasize fiber and cooking-oil moderation; keep cardio consistent.',
  ],
  fatty_liver: [
    'Fatty liver (NAFLD): STILL prescribe training and cardio. Discourage alcohol; prioritize whole foods.',
  ],
  gout: [
    'Gout / high uric acid: STILL prescribe training. Moderate high-purine foods; keep hydration high.',
  ],
  kidney: [
    'Kidney issues: STILL prescribe training. Do NOT push very high protein or heavy supplement stacks.',
  ],
  liver: [
    'Liver issues: STILL prescribe training. Avoid alcohol-forward advice and aggressive supplement stacks.',
  ],
  acid_reflux: [
    'Acid reflux / GERD: STILL prescribe training. Avoid late large meals; no lying down right after dinner.',
  ],
  ibs: [
    'IBS / gut issues: STILL prescribe training. Keep meal changes gradual; allow simpler plates on flare days.',
  ],
  crohns_colitis: [
    "IBD (Crohn's / colitis): STILL prescribe training. Avoid aggressive elimination diets; keep calories adequate on flare days.",
  ],
  celiac_gluten: [
    'Celiac / gluten intolerance: STILL prescribe training. All meals must be gluten-free.',
  ],
  lactose_intolerance: [
    'Lactose intolerance: STILL prescribe training. Prefer lactose-free dairy alternatives; do not force milk/curd.',
  ],
  gallstones: [
    'Gallbladder / gallstones: STILL prescribe training. Keep fats moderate and spread across the day.',
  ],
  anemia: [
    'Anemia / low iron: STILL prescribe training. Include iron-containing foods they accept; do not invent supplement doses.',
  ],
  b12_deficiency: [
    'B12 deficiency: STILL prescribe training. For vegetarian/vegan patterns, call out B12-rich or fortified foods.',
  ],
  vitamin_d: [
    'Vitamin D deficiency: STILL prescribe training. Mention food sources / sunlight lightly; do not invent high-dose protocols.',
  ],
  osteoporosis: [
    'Osteoporosis / low bone density: STILL prescribe strength training and balance work. Avoid high-impact plyometrics and heavy spinal flexion under load.',
  ],
  arthritis: [
    'Arthritis / joint pain: STILL prescribe training (these clients need movement). Use controlled ranges, joint-friendly swaps, and low-impact cardio options. Never cancel the week.',
  ],
  back_pain: [
    'Chronic back pain: STILL prescribe training. Brace/neutral spine cues; avoid loaded spinal flexion as the default.',
  ],
  knee_pain: [
    'Chronic knee pain: STILL prescribe training. Limit deep-pain squats and hard jumping; prefer bike / incline walk cardio.',
  ],
  herniated_disc: [
    'Herniated / slipped disc: STILL prescribe training. Avoid aggressive loaded flexion and twisting; keep bracing conservative.',
  ],
  scoliosis: [
    'Scoliosis: STILL prescribe training. Balanced bilateral work; keep technique quality high.',
  ],
  sciatica: [
    'Sciatica: STILL prescribe training. Avoid aggressive forward-flexion loaded work; skip rowing if forward lean aggravates.',
  ],
  eczema_psoriasis: [
    'Eczema / psoriasis: STILL prescribe training. Do not blame random foods as cures.',
  ],
  acne_skin: [
    'Acne-prone skin: STILL prescribe training. Favor steady blood-sugar meals; do not promise food cures acne.',
  ],
  hair_fall: [
    'Hair fall: STILL prescribe training. Keep protein adequate; avoid crash deficits.',
  ],
  migraine: [
    'Migraine: STILL prescribe training. Avoid dehydrated / skipped-meal patterns.',
  ],
  sleep_apnea: [
    'Sleep apnea: STILL prescribe training. Prioritize sleep routine and earlier dinners.',
  ],
  insomnia: [
    'Insomnia: STILL prescribe training. Avoid late high-stimulant cardio; protect the sleep window.',
  ],
  anxiety: [
    'Anxiety: STILL prescribe training. Prefer steady structure; avoid fear-based food language.',
  ],
  depression: [
    'Depression: STILL prescribe training. Keep plans achievable; favor adherence over perfection.',
  ],
  eating_disorder_history: [
    'Eating-disorder history: STILL prescribe training. NO aggressive deficits, food moralizing, or weigh-in pressure.',
  ],
  autoimmune: [
    'Autoimmune condition: STILL prescribe training. Avoid extreme elimination protocols; prioritize recovery and sleep.',
  ],
  constipation: [
    'Chronic constipation: STILL prescribe training. Gradual fiber + fluid.',
  ],
}

function acneHairSexualRules(profile: MedicalConstraintProfile): string[] {
  const medical = profile?.onboarding_data?.medical
  const lines: string[] = []
  const acne = medical?.acne?.trim()
  if (acne === 'currently' || acne === 'previously') {
    lines.push(
      `Acne status (${acne}): keep glycemic load moderate; do not claim diet alone cures acne.`
    )
  } else if (acne === 'not_sure') {
    lines.push('Acne status (not sure): do not assume acne; keep glycemic load reasonable.')
  }
  const hair = medical?.hairLoss?.trim()
  if (hair === 'currently' || hair === 'previously') {
    lines.push(
      `Hair loss status (${hair}): keep protein adequate; avoid crash cuts; no unverified hair protocols.`
    )
  } else if (hair === 'not_sure') {
    lines.push('Hair loss status (not sure): keep protein adequate without inventing hair protocols.')
  }
  const sexual = medical?.sexualHealth?.trim()
  if (sexual && sexual !== 'prefer_not_to_say' && sexual !== 'no_issues') {
    lines.push(
      'Sexual health note on file: stay non-judgmental; support sleep, stress, and training recovery; never diagnose or prescribe hormones.'
    )
  }
  const pain = medical?.painDuringExercise?.trim()
  if (pain && !/^none$/i.test(pain) && !/^no$/i.test(pain)) {
    lines.push(
      'Pain during exercise reported: STILL prescribe the full training week. Cue controlled ranges, stop only a single movement if it causes sharp worsening pain, and swap the exercise — never cancel the whole week or write Rest on every day.'
    )
  }
  return lines
}

const WEEKDAY_ALIASES: Record<string, string> = {
  monday: 'monday',
  mon: 'monday',
  tuesday: 'tuesday',
  tue: 'tuesday',
  tues: 'tuesday',
  wednesday: 'wednesday',
  wed: 'wednesday',
  thursday: 'thursday',
  thu: 'thursday',
  thur: 'thursday',
  thurs: 'thursday',
  friday: 'friday',
  fri: 'friday',
  saturday: 'saturday',
  sat: 'saturday',
  sunday: 'sunday',
  sun: 'sunday',
}

function normalizeWeekday(raw: string): string | null {
  const key = raw.trim().toLowerCase()
  return WEEKDAY_ALIASES[key] ?? null
}

/** Training day headers that are not Rest. */
export function listWorkoutTrainingWeekdays(workoutText: string | null | undefined): string[] {
  const text = workoutText ?? ''
  const days: string[] = []
  for (const match of text.matchAll(/^Day\s+\d+\s*\(([^)]+)\)([^\n]*)/gim)) {
    const weekday = normalizeWeekday(match[1] ?? '')
    if (!weekday) continue
    const title = `${match[1]}${match[2]}`.toLowerCase()
    if (/\brest\b/.test(title)) continue
    days.push(weekday)
  }
  return days
}

/**
 * Models sometimes paste the week twice (overview plus the same days again).
 * That counts as 10 training days and the whole plan is rejected.
 * Keep the first block for each weekday and drop the repeat.
 */
export function collapseDuplicateWorkoutWeekdays(workoutText: string | null | undefined): string {
  const text = workoutText ?? ''
  if (!/^Day\s+\d+\s*\(/im.test(text)) return text
  const chunks = text.split(/(?=^Day\s+\d+\s*\([^)\n]+\))/gim)
  const seen = new Set<string>()
  const kept: string[] = []
  let dropped = false
  for (const chunk of chunks) {
    const match = chunk.match(/^Day\s+\d+\s*\(([^)\n]+)\)/i)
    if (!match) {
      kept.push(chunk)
      continue
    }
    const weekday = normalizeWeekday(match[1] ?? '')
    if (!weekday || seen.has(weekday)) {
      if (weekday) dropped = true
      if (!weekday) kept.push(chunk)
      continue
    }
    seen.add(weekday)
    kept.push(chunk)
  }
  if (!dropped) return text
  return kept.join('').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * True when the workout trains on a weekday the client did not select,
 * or skips a selected weekday / wrong day count.
 */
export function workoutViolatesAvailableDays(
  workoutText: string | null | undefined,
  availableDays: string[] | null | undefined
): string | null {
  const allowed = (availableDays ?? [])
    .map((d) => normalizeWeekday(String(d)))
    .filter((d): d is string => Boolean(d))
  if (allowed.length === 0) return null

  const training = listWorkoutTrainingWeekdays(workoutText)
  if (training.length === 0) {
    return `No training days found. Train only on: ${allowed.join(', ')}.`
  }
  for (const day of training) {
    if (!allowed.includes(day)) {
      return `Trained on ${day}, which is not allowed. Train only on: ${allowed.join(', ')}. Label other days Rest.`
    }
  }
  for (const day of allowed) {
    if (!training.includes(day)) {
      return `Missing training day ${day}. Put a Main Workout on each of: ${allowed.join(', ')}.`
    }
  }
  if (training.length !== allowed.length) {
    return `Expected ${allowed.length} training days (${allowed.join(', ')}), found ${training.length}.`
  }
  return null
}

/**
 * Detect workouts that withheld training because of medical/safety over-caution.
 * Used to reject bad generations before they reach the client.
 */
export function workoutWithholdsTraining(workoutText: string | null | undefined): boolean {
  const text = (workoutText ?? '').trim()
  if (!text || text.toUpperCase() === 'N/A') return false
  const mainBlocks = (text.match(/\bMain Workout:/gi) ?? []).length
  const restHeaders = (text.match(/^Day\s+\d+[^\n]*\bRest\b/gim) ?? []).length
  // Explicit medical/safety cancellation — not soft "get clearance if pain worsens" intros.
  const hardHold =
    /0 sessions|do not begin resistance|temporarily revised to 0|until you receive medical clearance|no resistance training until|planned training frequency is temporarily/i.test(
      text
    )
  const pauseAll = /pause all workouts/i.test(text)
  if (hardHold && mainBlocks === 0) return true
  if (pauseAll && mainBlocks === 0 && restHeaders >= 4) return true
  if (restHeaders >= 6 && mainBlocks === 0 && hardHold) return true
  return false
}

/** Build hard-constraint bullets for prompts from chips + acne/hair/sexual answers. */
export function buildMedicalPlanConstraintLines(profile: MedicalConstraintProfile): string[] {
  const conditionText =
    profile?.onboarding_data?.medical?.conditions?.trim() ||
    profile?.medical_notes?.trim() ||
    ''
  const { selected } = parseMedicalConditionNotes(conditionText)

  const lines: string[] = [
    'Medical decision rules (HARD):',
    '- NEVER cancel training because of blood pressure, arthritis, pain flags, heart notes, or other intake diseases. Always deliver the requested training days with Warm-up, Main Workout, and Post-Workout.',
    '- NEVER write a full week of Rest, "0 sessions", "do not begin resistance", or "wait for medical clearance" instead of workouts. Solve with cues and exercise swaps.',
    '- High BP example: keep the workout and cue continuous normal breathing (no breath-holding). Arthritis example: keep the workout with joint-friendly swaps — these clients need training.',
    '- Medical chips may change diet cues and exercise selection only. Never diagnose. Never change prescribed meds.',
  ]

  let matched = 0
  const unsure = selected.includes('not_sure')
  if (unsure) {
    matched += 1
    lines.push(
      '- Client marked Not sure / I don\'t know: do not invent a diagnosis; still deliver full training and balanced food.'
    )
  }

  for (const value of selected) {
    if (value === 'none' || value === 'other' || value === 'not_sure') continue
    const rules = CONDITION_RULES[value]
    if (!rules) continue
    matched += 1
    const prefix = unsure ? 'Suspected (not confirmed): ' : ''
    for (const rule of rules) lines.push(`- ${prefix}${rule}`)
  }

  for (const rule of acneHairSexualRules(profile)) {
    matched += 1
    lines.push(`- ${rule}`)
  }

  const meds = profile?.onboarding_data?.medical?.medications?.trim()
  if (meds && !/^none$/i.test(meds)) {
    matched += 1
    lines.push(`- Medications on file: ${meds}. Do not alter doses.`)
  }

  if (matched === 0) {
    return [
      'Medical decision rules (HARD): always deliver the requested workout week. No disease flags on file beyond routine coaching. Never diagnose. Never cancel training for medical caution.',
    ]
  }

  return lines
}
