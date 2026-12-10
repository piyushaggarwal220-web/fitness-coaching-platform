import { parseCardioTier } from '@/lib/ai/cardio-tiers'
import type { WeeklyCheckinFormData } from '@/types/database'

export type CheckinQuestion = {
  id: string
  section: string
  title: string
  hint?: string
  when?: (form: WeeklyCheckinFormData, options?: CheckinQuestionOptions) => boolean
}

export type CheckinQuestionOptions = {
  gender?: string | null
  requirePlanChoice?: boolean
}

export type CheckinPhotos = {
  front: File | null
  side: File | null
  back: File | null
}

export const CHECKIN_QUESTIONS: CheckinQuestion[] = [
  {
    id: 'wants_plan_update',
    section: 'Plan',
    title: 'Do you want a new plan this week?',
    hint: 'Your 84-day plan can change every Sunday.',
    when: (_form, options) => Boolean(options?.requirePlanChoice),
  },
  { id: 'weight', section: 'Measurements', title: 'What is your weight today?' },
  { id: 'chest', section: 'Measurements', title: 'Chest measurement' },
  { id: 'thigh', section: 'Measurements', title: 'Thigh measurement' },
  { id: 'navel', section: 'Measurements', title: 'Belly at navel' },
  { id: 'diet_adherence', section: 'Adherence', title: 'How well did you follow the diet?' },
  { id: 'workout_adherence', section: 'Adherence', title: 'How well did you follow the workouts?' },
  { id: 'days_followed_diet', section: 'Adherence', title: 'How many of the last 7 days did you follow the diet?' },
  { id: 'days_followed_workout', section: 'Adherence', title: 'How many of the last 7 days did you train?' },
  { id: 'days_followed_sleep', section: 'Adherence', title: 'How many of the last 7 days did you sleep well?' },
  { id: 'days_followed_water', section: 'Adherence', title: 'How many of the last 7 days did you hit your water?' },
  { id: 'days_followed_steps', section: 'Adherence', title: 'How many of the last 7 days did you hit your steps?' },
  { id: 'energy_level', section: 'Wellbeing', title: 'How was your energy this week?' },
  { id: 'sleep_quality', section: 'Wellbeing', title: 'How was your sleep?' },
  { id: 'stress_level', section: 'Wellbeing', title: 'How stressed did you feel?' },
  { id: 'hunger_level', section: 'Wellbeing', title: 'How was your hunger?' },
  { id: 'motivation_level', section: 'Wellbeing', title: 'How was your motivation?' },
  {
    id: 'digestion',
    section: 'Health',
    title: 'How has digestion been?',
    hint: 'Write none if it is fine.',
  },
  {
    id: 'pain_injuries',
    section: 'Health',
    title: 'Any pain or injuries this week?',
    hint: 'Write none if you have none.',
  },
  {
    id: 'cardio_completed',
    section: 'Cardio',
    title: 'What cardio did you complete?',
    hint: 'Write none if you did none.',
  },
  {
    id: 'cardio_time',
    section: 'Cardio',
    title: 'Can you keep 30 minutes of cardio most days next week?',
    hint: 'If you train at the gym, this can be after lifting. If not, do it at home.',
  },
  {
    id: 'diet_plan_preference',
    section: 'Diet',
    title: 'Do you want to keep this diet, or change the plan?',
  },
  {
    id: 'diet_day_pattern',
    section: 'Diet',
    title: 'Do you want to eat the same every day?',
    when: (form) => form.diet_plan_preference === 'change' || form.diet_plan_preference === 'keep',
  },
  {
    id: 'diet_same_days',
    section: 'Diet',
    title: 'Which days should stay the same?',
    hint: 'Pick the days that should repeat the same meals.',
    when: (form) => form.diet_day_pattern === 'mixed',
  },
  {
    id: 'diet_different_days',
    section: 'Diet',
    title: 'Which days should be different?',
    hint: 'Pick the days that should vary.',
    when: (form) => form.diet_day_pattern === 'mixed',
  },
  {
    id: 'additional_notes',
    section: 'Notes',
    title: 'Anything else for your coach?',
    hint: 'Wins, struggles, questions. Write none if you have nothing else.',
  },
  {
    id: 'workout_intensity',
    section: 'Training',
    title: 'How hard should each set feel next week?',
  },
  {
    id: 'workout_volume',
    section: 'Training',
    title: 'How much work do you want in each session?',
  },
  {
    id: 'workout_split_preference',
    section: 'Training',
    title: 'Next week’s workout split',
  },
  {
    id: 'progress_rating',
    section: 'Progress',
    title: 'Overall progress vs last week',
  },
  {
    id: 'progress_notes',
    section: 'Progress',
    title: 'What changed since last week?',
  },
  {
    id: 'photos',
    section: 'Photos',
    title: 'Progress photos',
    hint: 'Front, side, and back. Extra photos are optional.',
  },
]

export function activeCheckinQuestions(
  form: WeeklyCheckinFormData,
  options?: CheckinQuestionOptions
): CheckinQuestion[] {
  return CHECKIN_QUESTIONS.filter((question) =>
    question.when ? question.when(form, options) : true
  )
}

export function questionById(
  questions: CheckinQuestion[],
  questionId: string
): CheckinQuestion | undefined {
  return questions.find((question) => question.id === questionId)
}

export function questionIndexForId(questions: CheckinQuestion[], questionId: string): number {
  const index = questions.findIndex((question) => question.id === questionId)
  return index >= 0 ? index : 0
}

function isScoreValid(value: string): boolean {
  const n = Number(value)
  return !Number.isNaN(n) && n >= 1 && n <= 10
}

function isDaysValid(value: string, max: number): boolean {
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 && n <= max
}

export function validateCheckinQuestion(
  questionId: string,
  form: WeeklyCheckinFormData,
  photos: CheckinPhotos,
  options?: CheckinQuestionOptions & { photosOptional?: boolean }
): string | null {
  switch (questionId) {
    case 'wants_plan_update':
      return form.wants_plan_update === 'yes' || form.wants_plan_update === 'no'
        ? null
        : 'Choose whether you want a new plan this week.'
    case 'weight':
      return form.weight && Number(form.weight) > 0 ? null : 'Scroll to select your weight.'
    case 'chest':
      return form.chest && Number(form.chest) > 0 ? null : 'Scroll to select your chest measurement.'
    case 'thigh':
      return form.thigh && Number(form.thigh) > 0 ? null : 'Scroll to select your thigh measurement.'
    case 'navel':
      return form.navel && Number(form.navel) > 0
        ? null
        : 'Scroll to select your belly (navel) measurement.'
    case 'diet_adherence':
      return isScoreValid(form.diet_adherence) ? null : 'Diet adherence must be between 1 and 10.'
    case 'workout_adherence':
      return isScoreValid(form.workout_adherence)
        ? null
        : 'Workout adherence must be between 1 and 10.'
    case 'days_followed_diet':
      return isDaysValid(form.days_followed_diet, 7)
        ? null
        : 'How many of the last 7 days did you follow the diet? (0–7)'
    case 'days_followed_workout':
      return isDaysValid(form.days_followed_workout, 7)
        ? null
        : 'How many of the last 7 days did you train? (0–7)'
    case 'days_followed_sleep':
      return isDaysValid(form.days_followed_sleep, 7)
        ? null
        : 'How many of the last 7 days did you sleep well? (0–7)'
    case 'days_followed_water':
      return isDaysValid(form.days_followed_water, 7)
        ? null
        : 'How many of the last 7 days did you hit your water? (0–7)'
    case 'days_followed_steps':
      return isDaysValid(form.days_followed_steps, 7)
        ? null
        : 'How many of the last 7 days did you hit your steps? (0–7)'
    case 'energy_level':
      return isScoreValid(form.energy_level) ? null : 'Energy must be between 1 and 10.'
    case 'sleep_quality':
      return isScoreValid(form.sleep_quality) ? null : 'Sleep must be between 1 and 10.'
    case 'stress_level':
      return isScoreValid(form.stress_level) ? null : 'Stress must be between 1 and 10.'
    case 'hunger_level':
      return isScoreValid(form.hunger_level) ? null : 'Hunger must be between 1 and 10.'
    case 'motivation_level':
      return isScoreValid(form.motivation_level) ? null : 'Motivation must be between 1 and 10.'
    case 'digestion':
      return form.digestion.trim()
        ? null
        : 'Tell us how your digestion has been. Write "none" if it is fine.'
    case 'pain_injuries':
      return form.pain_injuries.trim()
        ? null
        : 'Tell us about pain or injuries. Write "none" if you have none.'
    case 'cardio_completed':
      return form.cardio_completed.trim()
        ? null
        : 'Tell us what cardio you completed. Write "none" if you did none.'
    case 'cardio_time':
      return parseCardioTier(form.cardio_time)
        ? null
        : 'Choose whether you can keep 30 minutes of cardio most days.'
    case 'diet_plan_preference':
      return form.diet_plan_preference === 'keep' || form.diet_plan_preference === 'change'
        ? null
        : 'Choose whether to keep this diet or change the plan.'
    case 'diet_day_pattern':
      return form.diet_day_pattern
        ? null
        : 'Choose whether you want the same meals every day, mixed days, or different most days.'
    case 'diet_same_days':
      return (form.diet_same_days ?? []).length > 0
        ? null
        : 'Pick at least one day that should stay the same.'
    case 'diet_different_days':
      return (form.diet_different_days ?? []).length > 0
        ? null
        : 'Pick at least one day that should be different.'
    case 'additional_notes':
      return form.additional_notes.trim()
        ? null
        : 'Add a note for your coach. Write "none" if you have nothing else.'
    case 'workout_intensity':
      return form.workout_intensity ? null : 'Choose how hard each set should feel.'
    case 'workout_volume':
      return form.workout_volume ? null : 'Choose how much work you want.'
    case 'workout_split_preference':
      return form.workout_split_preference
        ? null
        : 'Choose whether to keep or change your workout split.'
    case 'progress_rating':
      return isScoreValid(form.progress_rating) ? null : 'Rate your progress between 1 and 10.'
    case 'progress_notes':
      return form.progress_notes.trim()
        ? null
        : 'Describe your progress compared to last week.'
    case 'photos': {
      if (options?.photosOptional) return null
      if (!photos.front) return 'Front progress photo is required.'
      if (!photos.side) return 'Side progress photo is required.'
      if (!photos.back) return 'Back progress photo is required.'
      return null
    }
    default:
      return null
  }
}
