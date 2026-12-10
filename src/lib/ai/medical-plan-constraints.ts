/**
 * Diet / workout hard constraints derived from intake medical chips.
 * Informational coaching only — never diagnose or prescribe medication changes.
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

/** Chip value → plan-writing rules the model must respect. */
const CONDITION_RULES: Record<string, string[]> = {
  high_bp: [
    'High BP: prefer lower-sodium food swaps; avoid telling them to stop prescribed meds; keep lifting with controlled breathing (no extreme breath-holding / max Valsalva cues).',
  ],
  low_bp: [
    'Low BP: caution with sudden stand-ups and very hot environments; include hydration cues; progress cardio gradually.',
  ],
  elevated_heart_rate: [
    'Elevated heart rate / arrhythmia history: keep cardio moderate (talk-test); avoid all-out sprints and max-HR challenges; flag that medical clearance is ideal before hard intervals.',
  ],
  heart: [
    'Heart condition: conservative intensity; no competitive HIIT language; remind them to follow their clinician’s limits; prefer steady cardio.',
  ],
  asthma: [
    'Asthma / breathing issues: longer warm-ups; allow inhaler use as prescribed; avoid implying they should train through wheezing.',
  ],
  diabetes_type1: [
    'Type 1 diabetes: never invent insulin doses; pair carbs around training when useful; warn about hypo symptoms; defer dose timing to their clinician.',
  ],
  diabetes_type2: [
    'Type 2 diabetes: favor higher-protein, fiber-rich meals; steady carb distribution; avoid extreme very-low-calorie crash diets.',
  ],
  prediabetes: [
    'Prediabetes / insulin resistance: prioritize protein + fiber, limit sugary drinks and ultra-refined snacks; keep weekly cardio at the WHO floor.',
  ],
  thyroid: [
    'Thyroid (hypo/hyper): do not invent hormone doses; expect energy variability; keep protein adequate; avoid promising rapid weight change from diet alone.',
  ],
  pcos: [
    'PCOS/PCOD: favor protein-forward plates, fiber, and steady carbs; keep strength training; support fat-loss goals without extreme restriction.',
  ],
  irregular_periods: [
    'Irregular periods: avoid aggressive deficits; keep calories and carbs supportive of recovery; flag under-fueling risk if they push very low intake.',
  ],
  endometriosis: [
    'Endometriosis: allow lower-intensity days around pain flares; keep anti-inflammatory food patterns without claiming a cure.',
  ],
  menopause: [
    'Menopause / perimenopause: prioritize protein and strength training; support sleep; avoid crash dieting.',
  ],
  pregnancy_breastfeeding: [
    'Pregnancy / breastfeeding: do NOT push fat-loss deficits; no supine heavy lifts late pregnancy; defer intensity limits to their clinician; keep hydration and micronutrient-dense foods.',
  ],
  cholesterol: [
    'High cholesterol: emphasize fiber, vegetables, and cooking-oil moderation; keep cardio consistent.',
  ],
  fatty_liver: [
    'Fatty liver (NAFLD): discourage alcohol; prioritize whole foods and fat-loss-friendly adherence; keep weekly cardio at or above 150 minutes when medically cleared.',
  ],
  gout: [
    'Gout / high uric acid: moderate high-purine foods (organ meats, heavy alcohol); keep hydration high; do not invent medication changes.',
  ],
  kidney: [
    'Kidney issues: do NOT push very high protein or heavy supplement stacks; defer protein targets to their clinician if CKD is implied.',
  ],
  liver: [
    'Liver issues: avoid alcohol-forward advice and aggressive supplement stacks; keep food simple and clinician-aligned.',
  ],
  acid_reflux: [
    'Acid reflux / GERD: avoid late large meals; limit trigger cues (very spicy, heavy fried) unless they tolerate them; no lying down right after dinner.',
  ],
  ibs: [
    'IBS / gut issues: keep meal changes gradual; do not force large fiber jumps overnight; allow simpler plates on flare days.',
  ],
  crohns_colitis: [
    'IBD (Crohn’s / colitis): avoid aggressive elimination diets; keep calories adequate on flare days; defer specialty diets to their clinician.',
  ],
  celiac_gluten: [
    'Celiac / gluten intolerance: all meals must be gluten-free; never prescribe wheat/roti/seitan/barley unless marked gluten-free.',
  ],
  lactose_intolerance: [
    'Lactose intolerance: prefer lactose-free dairy alternatives or plant milks; do not force milk/curd if they avoid lactose.',
  ],
  gallstones: [
    'Gallbladder / gallstones: avoid very high-fat feast meals; keep fats moderate and spread across the day.',
  ],
  anemia: [
    'Anemia / low iron: include iron-containing foods they accept; pair plant iron with vitamin C when relevant; do not invent supplement doses.',
  ],
  b12_deficiency: [
    'B12 deficiency: for vegetarian/vegan patterns, call out B12-rich or fortified foods; do not invent injection schedules.',
  ],
  vitamin_d: [
    'Vitamin D deficiency: mention food sources / sunlight habits lightly; do not invent high-dose protocols.',
  ],
  osteoporosis: [
    'Osteoporosis / low bone density: prioritize strength training and balance; avoid high-impact plyometrics and heavy spinal flexion under load.',
  ],
  arthritis: [
    'Arthritis / joint pain: prefer controlled ranges; avoid bouncing into pain; favor low-impact cardio options.',
  ],
  back_pain: [
    'Chronic back pain: brace/neutral spine cues; avoid loaded spinal flexion as default; progress cautiously.',
  ],
  knee_pain: [
    'Chronic knee pain: limit deep-pain squats, jumping, and hard cutting; prefer bike / incline walk cardio.',
  ],
  herniated_disc: [
    'Herniated / slipped disc: avoid loaded flexion and aggressive twisting; keep core bracing conservative.',
  ],
  scoliosis: [
    'Scoliosis: balanced bilateral work; avoid forcing symmetry claims; keep technique quality high.',
  ],
  sciatica: [
    'Sciatica: avoid aggressive forward-flexion loaded work and long static sitting cues; no rowing machine if forward-lean aggravates.',
  ],
  eczema_psoriasis: [
    'Eczema / psoriasis: avoid blaming random foods as cures; keep diet balanced; note sweat/friction may irritate skin during workouts.',
  ],
  acne_skin: [
    'Acne-prone skin (medical chip): favor steady blood-sugar meals; do not promise food cures acne; keep dairy swaps optional not mandatory.',
  ],
  hair_fall: [
    'Hair fall (medical chip): keep protein adequate; avoid crash deficits; do not invent hair-drug protocols.',
  ],
  migraine: [
    'Migraine: avoid dehydrated / skipped-meal patterns; keep caffeine guidance conservative if they use it as a trigger.',
  ],
  sleep_apnea: [
    'Sleep apnea: prioritize sleep routine and earlier dinners; do not claim diet cures apnea; keep cardio sustainable.',
  ],
  insomnia: [
    'Insomnia: avoid late high-stimulant cardio; keep evening meals not overly heavy; protect sleep window.',
  ],
  anxiety: [
    'Anxiety: prefer steady training structure; avoid fear-based food language.',
  ],
  depression: [
    'Depression: keep plans achievable; favor adherence over perfection; no shame language around missed sessions.',
  ],
  eating_disorder_history: [
    'Eating-disorder history: NO aggressive deficits, food moralizing, or weigh-in pressure; keep language neutral; flag clinician support when relevant.',
  ],
  autoimmune: [
    'Autoimmune condition: avoid extreme elimination protocols; keep recovery and sleep prioritized; defer specialty protocols to their clinician.',
  ],
  constipation: [
    'Chronic constipation: gradual fiber + fluid; include vegetables/fruit they accept; avoid sudden huge fiber jumps.',
  ],
}

function acneHairSexualRules(profile: MedicalConstraintProfile): string[] {
  const medical = profile?.onboarding_data?.medical
  const lines: string[] = []
  const acne = medical?.acne?.trim()
  if (acne === 'currently' || acne === 'previously') {
    lines.push(
      `Acne status (${acne}): keep glycemic load moderate; do not claim diet alone cures acne; optional dairy reduction only if they already prefer it.`
    )
  } else if (acne === 'not_sure') {
    lines.push(
      'Acne status (not sure): do not assume acne; keep glycemic load reasonable without promising skin outcomes.'
    )
  }
  const hair = medical?.hairLoss?.trim()
  if (hair === 'currently' || hair === 'previously') {
    lines.push(
      `Hair loss status (${hair}): keep protein and overall calories adequate; avoid crash cuts; no unverified hair-supplement megadoses.`
    )
  } else if (hair === 'not_sure') {
    lines.push(
      'Hair loss status (not sure): do not assume hair loss; keep protein adequate without inventing hair protocols.'
    )
  }
  const sexual = medical?.sexualHealth?.trim()
  if (sexual && sexual !== 'prefer_not_to_say' && sexual !== 'no_issues') {
    lines.push(
      `Sexual health note on file: stay non-judgmental; support sleep, stress, and training recovery; never diagnose or prescribe ED/hormones.`
    )
  }
  return lines
}

/** Build hard-constraint bullets for prompts from chips + acne/hair/sexual answers. */
export function buildMedicalPlanConstraintLines(profile: MedicalConstraintProfile): string[] {
  const conditionText =
    profile?.onboarding_data?.medical?.conditions?.trim() ||
    profile?.medical_notes?.trim() ||
    ''
  const { selected } = parseMedicalConditionNotes(conditionText)
  const lines: string[] = [
    'Medical decision rules (HARD — adapt diet and workout; never diagnose; never change prescribed meds):',
  ]

  let matched = 0
  const unsure = selected.includes('not_sure')
  if (unsure) {
    matched += 1
    lines.push(
      '- Client marked Not sure / I don\'t know on medical intake. Do NOT invent a diagnosis. Keep the plan food-balanced and training conservative; soft micronutrient-aware food choices are OK without claiming deficiency treatment.'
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
    lines.push(
      `- Medications on file: ${meds}. Do not alter doses. Watch for hypo risk with diabetes meds and dehydration with diuretics when relevant.`
    )
  }

  if (matched === 0) {
    return [
      'Medical decision rules: no plan-changing conditions flagged beyond routine coaching caution. Still avoid diagnosing.',
    ]
  }

  lines.push(
    '- If a condition needs clinician clearance for hard intervals or aggressive deficits, say so briefly and keep the plan conservative.'
  )
  return lines
}
