/**
 * Pain in check-ins is handled by the auto-reply itself, with direct guidance and no coach task.
 * Red flags are the only pain case that holds the reply and alerts the coach.
 */

export type CheckinPainTriage = 'none' | 'pain' | 'red_flag'

type PainSource = {
  pain_injuries?: string | null
  adherence_struggles?: string | null
  progress_notes?: string | null
  notes?: string | null
  questions_for_coach?: string | null
}

/** Symptoms that need a clinician or the coach, not a training tweak. */
const RED_FLAG =
  /\b(chest (?:pain|tightness|pressure)|short(?:ness)? of breath|can'?t breathe|breathless|fainted|passed out|numbness|numb (?:leg|foot|feet|arm|hand|legs)|tingling|pins and needles|can'?t feel my (?:leg|legs|foot|feet)|loss of (?:bladder|bowel) control|blood in (?:urine|stool|pee)|fell down|fell over|fell on|had a fall|took a fall|sudden (?:severe|sharp)|swelling in (?:one |my )?(?:calf|leg)|high fever|fever with|vomiting blood|weakness in (?:one |my )?(?:arm|leg)|(?:arm|leg) weakness)\b/i

const PAIN_WORD = /\b(pain|painful|ache|aching|sore|soreness|hurts?|stiff|stiffness|strain|strained|pulled|twinge|tight(?:ness)?)\b/i

const UPPER_BACK = /\b(upper back|shoulder blades?|between (?:my )?shoulders|mid back|thoracic|traps?|neck)\b/i
const LOWER_BACK = /\b(lower back|lumbar|lower spine|low back|sciatic\w*)\b/i

function painTexts(checkin: PainSource): string[] {
  return [checkin.pain_injuries, checkin.adherence_struggles, checkin.progress_notes, checkin.notes, checkin.questions_for_coach]
    .map((text) => text?.trim() ?? '')
    .filter(Boolean)
}

export function triageCheckinPain(checkin: PainSource): CheckinPainTriage {
  const texts = painTexts(checkin)
  if (texts.some((text) => RED_FLAG.test(text))) return 'red_flag'
  if (texts.some((text) => PAIN_WORD.test(text))) return 'pain'
  return 'none'
}

/**
 * Rules added to the reply prompt when a check-in mentions pain. They override the usual
 * one-action limit for the pain case. Empty when there is no pain.
 */
export function painReplyRules(checkin: PainSource): string[] {
  if (triageCheckinPain(checkin) !== 'pain') return []
  const text = painTexts(checkin).join(' ')
  const rules = [
    'PAIN RULES (these override the one action limit above):',
    'Say it straight. No soft filler, no "please be careful", no "consult a doctor" unless the client described a red flag.',
    'Never tell them to stop training altogether.',
  ]
  if (UPPER_BACK.test(text)) {
    rules.push(
      'Upper back or neck pain is usually posture from desk and phone work. Give exactly two specific posture habits and one mobility drill with sets and reps.'
    )
  }
  if (LOWER_BACK.test(text)) {
    rules.push(
      'Lower back pain is usually a weak lower back and glutes. Give exactly two strength moves with sets and reps, for example glute bridges, dead bugs, or bird dogs.'
    )
  }
  if (!UPPER_BACK.test(text) && !LOWER_BACK.test(text)) {
    rules.push(
      'For other pain, name the sore area and give one clear load change for it and one pain-free swap. Keep the rest of the plan.'
    )
  }
  return rules
}
