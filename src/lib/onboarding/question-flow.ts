import type { OnboardingFormData } from '@/types/database'
import { parseCardioTier } from '@/lib/ai/cardio-tiers'
import { validateCoachPersonalities } from '@/lib/coach-personality'
import { validateSelectedPlanGoals } from '@/lib/plan-goals'
import {
  dietAllowsDairyQuestion,
  dietAllowsEggs,
  dietAllowsMeat,
  movementNeedsRepCount,
  parseTrainingDaysPerWeek,
  proteinDaysNeedWeekdays,
  STRUGGLE_OPTIONS,
  trainingDaysNeedWeekdays,
  trainsAtGym,
  type SavedPhotoUrls,
} from '@/lib/onboarding'

/** One screen in the intake. Several screens can share a validation step. */
export type IntakeQuestion = {
  id: string
  /** Existing validateOnboardingStep bucket. */
  step: number
  section: string
  title: string
  hint?: string
  when?: (form: OnboardingFormData) => boolean
}

/**
 * Flat intake order. Multi-field wizard steps are split so the client sees
 * one question at a time. Photos and review stay as full screens.
 */
export const INTAKE_QUESTIONS: IntakeQuestion[] = [
  { id: 'name', step: 0, section: 'Basic', title: 'What should we call you?' },
  { id: 'age', step: 0, section: 'Basic', title: 'How old are you?' },
  { id: 'gender', step: 1, section: 'Basic', title: 'What is your gender?' },
  { id: 'height', step: 1, section: 'Basic', title: 'What is your height?' },
  { id: 'weight', step: 1, section: 'Basic', title: 'What is your current weight?' },
  {
    id: 'measurements',
    step: 1,
    section: 'Basic',
    title: 'Body measurements',
    hint: 'Chest, thigh, belly at navel, and both flexed biceps. Type each one in cm.',
  },
  {
    id: 'goals',
    step: 2,
    section: 'Goals',
    title: 'What are you working toward?',
    hint: 'Pick your goals and the starting body type that fits you best.',
  },
  { id: 'coach_style', step: 2, section: 'Goals', title: 'How should your coach talk to you?' },
  {
    id: 'goal_details',
    step: 2,
    section: 'Goals',
    title: 'Anything else about your goal?',
    hint: 'Optional. Timeline, events, or what has failed before.',
  },
  { id: 'deadline', step: 3, section: 'Goals', title: 'When do you want to see results?' },
  { id: 'struggle', step: 3, section: 'Goals', title: 'What is the biggest struggle right now?' },
  { id: 'occupation', step: 4, section: 'Lifestyle', title: 'What do you do for work or school?' },
  {
    id: 'schedule',
    step: 4,
    section: 'Lifestyle',
    title: 'What does a normal day look like?',
    hint: 'Class times, office hours, commute, or free evenings.',
  },
  { id: 'night_shift', step: 4, section: 'Lifestyle', title: 'Do you work a night shift?' },
  {
    id: 'night_shift_hours',
    step: 4,
    section: 'Lifestyle',
    title: 'When is the night shift, and when do you sleep?',
    when: (form) => form.night_shift === 'yes' || form.night_shift === 'rotating',
  },
  {
    id: 'activity',
    step: 4,
    section: 'Lifestyle',
    title: 'How active is a normal day outside the gym?',
  },
  { id: 'steps', step: 5, section: 'Lifestyle', title: 'About how many steps do you walk each day?' },
  { id: 'sleep', step: 5, section: 'Lifestyle', title: 'How long do you usually sleep?' },
  { id: 'stress', step: 6, section: 'Lifestyle', title: 'How stressed do you feel most days?' },
  { id: 'water', step: 6, section: 'Lifestyle', title: 'How much water do you drink in a day?' },
  {
    id: 'flux',
    step: 6,
    section: 'Lifestyle',
    title: 'How hard should we push food and training together?',
  },
  { id: 'train_where', step: 7, section: 'Training', title: 'Where do you train?' },
  { id: 'experience', step: 7, section: 'Training', title: 'How experienced are you in the gym?' },
  { id: 'train_duration', step: 7, section: 'Training', title: 'How long have you been training?' },
  { id: 'days_week', step: 8, section: 'Training', title: 'How many days a week can you train?' },
  {
    id: 'train_days',
    step: 8,
    section: 'Training',
    title: 'Which days can you train?',
    when: (form) => trainingDaysNeedWeekdays(form.training_days_per_week),
  },
  { id: 'session_length', step: 8, section: 'Training', title: 'How long is each session?' },
  { id: 'train_time', step: 8, section: 'Training', title: 'When do you prefer to train?' },
  {
    id: 'cardio_time',
    step: 8,
    section: 'Training',
    title: 'Do you have 30 minutes for cardio after the gym?',
    hint: 'This is after your lifting session. If you cannot stay, we still plan cardio at home.',
    when: (form) => trainsAtGym(form.training_location),
  },
  {
    id: 'has_smartwatch',
    step: 8,
    section: 'Training',
    title: 'Do you have a smartwatch or heart-rate monitor?',
    hint: 'If yes, we can set a target heart-rate zone. If no, we use simple breathing cues.',
  },
  {
    id: 'workout_split',
    step: 8,
    section: 'Training',
    title: 'Any preferred workout split?',
    hint: 'Optional. Decide for me is fine.',
  },
  {
    id: 'workout_intensity',
    step: 8,
    section: 'Training',
    title: 'How hard should each set feel?',
    hint: 'Optional. Decide for me matches your experience.',
  },
  {
    id: 'workout_volume',
    step: 8,
    section: 'Training',
    title: 'How much work in each session?',
    hint: 'Optional. This is the number of sets, not how heavy they feel.',
  },
  { id: 'equipment', step: 9, section: 'Training', title: 'What equipment do you have?' },
  {
    id: 'can_squat',
    step: 10,
    section: 'Training',
    title: 'Can you do squats?',
    hint: 'Bodyweight or with a bar — what you can do today.',
  },
  {
    id: 'squat_reps',
    step: 10,
    section: 'Training',
    title: 'How many unbroken squats can you do?',
    when: (form) => movementNeedsRepCount(form.can_squat),
  },
  {
    id: 'can_pushup',
    step: 10,
    section: 'Training',
    title: 'Can you do push-ups?',
  },
  {
    id: 'pushup_reps',
    step: 10,
    section: 'Training',
    title: 'How many unbroken push-ups can you do?',
    when: (form) => movementNeedsRepCount(form.can_pushup),
  },
  {
    id: 'can_pullup',
    step: 10,
    section: 'Training',
    title: 'Can you do pull-ups?',
  },
  {
    id: 'pullup_reps',
    step: 10,
    section: 'Training',
    title: 'How many unbroken pull-ups can you do?',
    when: (form) => movementNeedsRepCount(form.can_pullup),
  },
  {
    id: 'recent_program',
    step: 10,
    section: 'Training',
    title: 'What have you been following lately?',
    hint: 'Or write None.',
  },
  {
    id: 'injuries',
    step: 11,
    section: 'Medical',
    title: 'Any injuries we should work around?',
    hint: 'Or write None.',
  },
  {
    id: 'medical',
    step: 11,
    section: 'Medical',
    title: 'Any medical conditions?',
    hint: 'Tick what you know. Choose None if you have none. Choose Not sure / I don\'t know if you are unsure (for example vitamin B12). Use Other to describe.',
  },
  { id: 'acne', step: 11, section: 'Medical', title: 'Have you dealt with acne?' },
  { id: 'hair_loss', step: 11, section: 'Medical', title: 'Have you dealt with hair loss?' },
  { id: 'sexual_health', step: 11, section: 'Medical', title: 'Any sexual health concerns to note?' },
  { id: 'pain', step: 12, section: 'Medical', title: 'Do you feel pain during exercise?' },
  {
    id: 'medications',
    step: 12,
    section: 'Medical',
    title: 'Any medications?',
    hint: 'Optional. Or write None.',
  },
  { id: 'diet_type', step: 13, section: 'Diet', title: 'What is your diet type?' },
  {
    id: 'diet_variety',
    step: 13,
    section: 'Diet',
    title: 'How much meal variety do you want across the week?',
  },
  {
    id: 'protein_days',
    step: 14,
    section: 'Diet',
    title: 'Which protein sources can you eat, and on which days?',
    // Vegetarian / vegan must not see egg (or meat) day chips — including N/A.
    when: (form) => dietAllowsEggs(form.diet_preference) || dietAllowsMeat(form.diet_preference),
  },
  {
    id: 'diet_notes',
    step: 14,
    section: 'Diet',
    title: 'Any diet exceptions we should know?',
    hint: 'Optional — e.g. office lunch is veg only on Tue, travel weekends, can’t cook Thu.',
  },
  { id: 'whey', step: 14, section: 'Diet', title: 'Do you use whey protein?' },
  {
    id: 'allergies',
    step: 15,
    section: 'Diet',
    title: 'Any food allergies?',
    hint: 'Optional.',
  },
  {
    id: 'dislikes',
    step: 15,
    section: 'Diet',
    title: 'Which foods do you dislike?',
    hint: 'Write None if nothing stands out.',
  },
  {
    id: 'fruits_liked',
    step: 15,
    section: 'Diet',
    title: 'Which fruits do you like?',
    hint: 'Write None if you skip fruit.',
  },
  {
    id: 'fruits_disliked',
    step: 15,
    section: 'Diet',
    title: 'Which fruits do you not want?',
    hint: 'Write None if all fruit is fine.',
  },
  {
    id: 'veg_liked',
    step: 15,
    section: 'Diet',
    title: 'Which vegetables do you like?',
    hint: 'Write None if you are open to most.',
  },
  {
    id: 'veg_disliked',
    step: 15,
    section: 'Diet',
    title: 'Which vegetables do you not want?',
    hint: 'Write None if nothing is off limits.',
  },
  { id: 'oats', step: 15, section: 'Diet', title: 'Do you eat oats?' },
  {
    id: 'dairy',
    step: 15,
    section: 'Diet',
    title: 'Do you take dairy?',
    hint: 'Milk, curd, paneer. Allergies stay on the allergy answer.',
    // Vegan already means no dairy — asking yes/no/sometimes is contradictory.
    when: (form) => dietAllowsDairyQuestion(form.diet_preference),
  },
  {
    id: 'favorites',
    step: 16,
    section: 'Diet',
    title: 'Favourite foods you want in the plan?',
    hint: 'Optional.',
  },
  { id: 'budget', step: 16, section: 'Diet', title: 'What is your monthly food budget?' },
  { id: 'cooking', step: 16, section: 'Diet', title: 'How comfortable are you cooking?' },
  {
    id: 'breakfast',
    step: 17,
    section: 'Eating',
    title: 'What do you usually eat for breakfast?',
    hint: 'Include the amount.',
  },
  {
    id: 'lunch',
    step: 17,
    section: 'Eating',
    title: 'What do you usually eat for lunch?',
    hint: 'Include the amount.',
  },
  { id: 'staple', step: 17, section: 'Eating', title: 'Is your usual staple roti, rice, or both?' },
  { id: 'who_cooks', step: 17, section: 'Eating', title: 'Who cooks your meals?' },
  {
    id: 'eat_out',
    step: 17,
    section: 'Eating',
    title: 'How many days do you eat out, from a tiffin, or at a canteen?',
  },
  {
    id: 'eat_out_days',
    step: 17,
    section: 'Eating',
    title: 'Which days are those?',
    when: (form) => Number(form.eat_out_days) > 0,
  },
  {
    id: 'dinner',
    step: 18,
    section: 'Eating',
    title: 'What do you usually eat for dinner?',
    hint: 'Include the amount.',
  },
  {
    id: 'snacks',
    step: 18,
    section: 'Eating',
    title: 'What about snacks?',
    hint: 'Include the amount, or write None.',
  },
  {
    id: 'morning_drink',
    step: 18,
    section: 'Eating',
    title: 'What is your morning drink?',
    hint: 'Or write None.',
  },
  { id: 'family_dinner', step: 18, section: 'Eating', title: 'Is dinner a shared family plate?' },
  { id: 'meal_times', step: 19, section: 'Eating', title: 'Set your meal times' },
  { id: 'takes_supplements', step: 20, section: 'Diet', title: 'Do you take any supplements right now?' },
  {
    id: 'supplement_list',
    step: 20,
    section: 'Diet',
    title: 'Which supplements do you take?',
    hint: 'Name each one. Add the dose if you know it.',
    when: (form) => form.takes_supplements === 'yes',
  },
  { id: 'photos', step: 21, section: 'Photos', title: 'Progress photos' },
  { id: 'review', step: 22, section: 'Review', title: 'Review and finish' },
]

export function activeIntakeQuestions(form: OnboardingFormData): IntakeQuestion[] {
  return INTAKE_QUESTIONS.filter((question) => (question.when ? question.when(form) : true))
}

export function questionIndexForId(questions: IntakeQuestion[], questionId: string): number {
  const index = questions.findIndex((question) => question.id === questionId)
  return index >= 0 ? index : 0
}

export function firstQuestionForStep(questions: IntakeQuestion[], step: number): IntakeQuestion {
  return questions.find((question) => question.step === step) ?? questions[0]!
}

export function questionById(
  questions: IntakeQuestion[],
  questionId: string
): IntakeQuestion | undefined {
  return questions.find((question) => question.id === questionId)
}

export type IntakeQuestionValidationContext = {
  photos?: { front: File | null; side: File | null; back: File | null } | null
  savedPhotoUrls?: SavedPhotoUrls | null
  mealsForTiming?: string[]
  confirmedMeals?: string[]
  confirmedScrollers?: Set<string> | string[]
  requireBodyMeasurements?: boolean
  planSlug?: string
}

export function validateIntakeQuestion(
  questionId: string,
  form: OnboardingFormData,
  context: IntakeQuestionValidationContext = {}
): string | null {
  const confirmedScrollers = new Set(
    Array.isArray(context.confirmedScrollers)
      ? context.confirmedScrollers
      : context.confirmedScrollers
        ? [...context.confirmedScrollers]
        : []
  )

  switch (questionId) {
    case 'name':
      return form.name.trim() ? null : 'Please enter your name.'
    case 'age': {
      const age = Number(form.age)
      if (!form.age || !Number.isFinite(age) || age < 13 || age > 100) {
        return 'Enter a valid age between 13 and 100.'
      }
      return null
    }
    case 'gender':
      return form.gender ? null : 'Please select your gender.'
    case 'height':
      return form.height.trim() ? null : 'Please enter your height.'
    case 'weight': {
      const weight = Number(form.weight)
      if (!form.weight || !Number.isFinite(weight) || weight <= 0) {
        return 'Enter a valid weight.'
      }
      return null
    }
    case 'measurements': {
      if (context.requireBodyMeasurements === false) return null
      if (!form.chest.trim()) return 'Enter your chest measurement.'
      if (!form.thigh.trim()) return 'Enter your thigh measurement.'
      if (!form.navel.trim()) return 'Enter your belly-at-navel measurement.'
      if (!form.left_bicep.trim()) return 'Enter your left bicep measurement.'
      if (!form.right_bicep.trim()) return 'Enter your right bicep measurement.'
      return null
    }
    case 'goals':
      return validateSelectedPlanGoals(form.selected_goals, context.planSlug, {
        gender: form.gender,
        bodyType: form.starting_body_type,
        requireBodyType: true,
      })
    case 'coach_style':
      return validateCoachPersonalities(form.coach_personalities)
    case 'goal_details': {
      const details = form.goal_details.trim()
      if (details.length > 0 && details.length < 15) {
        return 'Goal description is too short — add a bit more detail (at least 15 characters) or leave blank for now.'
      }
      return null
    }
    case 'deadline':
      return form.goal_deadline ? null : 'Please select a goal deadline.'
    case 'struggle': {
      const struggle = form.biggest_struggle.trim()
      if (!struggle) return 'Please share your biggest struggle.'
      const chip = struggle.split('|')[0]
      if (!STRUGGLE_OPTIONS.some((o) => o.value === chip) && struggle.length < 3) {
        return 'Please select a struggle or describe it briefly.'
      }
      return null
    }
    case 'occupation':
      return form.occupation ? null : 'Please select your occupation.'
    case 'schedule':
      return form.work_school_schedule.trim()
        ? null
        : 'Please describe your work, school, or college schedule.'
    case 'night_shift':
      return form.night_shift ? null : 'Please say whether you work a night shift.'
    case 'night_shift_hours':
      return form.night_shift_hours.trim().length >= 3
        ? null
        : 'Please write your night shift hours, including when you sleep.'
    case 'activity':
      return form.activity_level ? null : 'Please select your activity level.'
    case 'steps':
      return form.daily_steps ? null : 'Please estimate your daily steps.'
    case 'sleep':
      return form.sleep_duration ? null : 'Please select your sleep duration.'
    case 'stress':
      return form.stress_level ? null : 'Please select your stress level.'
    case 'water':
      return form.water_intake ? null : 'Please select your water intake.'
    case 'flux':
      return form.flux_capacity
        ? null
        : 'Please choose how hard we should push food and training together.'
    case 'train_where':
      return form.training_location ? null : 'Please select where you train.'
    case 'experience':
      return form.training_experience ? null : 'Please select your training experience.'
    case 'train_duration':
      return form.training_duration ? null : 'Please select how long you have been training.'
    case 'days_week':
      return form.training_days_per_week ? null : 'Please select training days per week.'
    case 'train_days': {
      const expected = parseTrainingDaysPerWeek(form.training_days_per_week)
      const selected = form.training_available_days ?? []
      if (!expected || selected.length === 0) {
        return 'Select which days of the week you can train.'
      }
      if (selected.length !== expected) {
        return `Select exactly ${expected} day${expected === 1 ? '' : 's'} you can train.`
      }
      return null
    }
    case 'session_length':
      return form.workout_duration ? null : 'Please select workout duration.'
    case 'train_time':
      return form.preferred_workout_time ? null : 'Please select preferred workout time.'
    case 'cardio_time':
      if (!trainsAtGym(form.training_location)) return null
      return parseCardioTier(form.cardio_time)
        ? null
        : 'Please say whether you have 30 minutes for cardio after the gym.'
    case 'cardio_modes':
    case 'incline_walk_after_gym':
      return null
    case 'has_smartwatch':
      return form.has_smartwatch
        ? null
        : 'Please say whether you have a smartwatch or heart-rate monitor.'
    case 'workout_split':
      return form.workout_split_preference
        ? null
        : 'Please choose a workout split preference (or Decide for me).'
    case 'workout_intensity':
    case 'workout_volume':
    case 'equipment':
    case 'allergies':
    case 'favorites':
      return null
    case 'medical': {
      const notes = form.medical_notes.trim()
      if (!notes) {
        return 'Tick any conditions that apply, choose None, or choose Not sure / I don\'t know.'
      }
      if (/^other$/i.test(notes) || /^other:\s*$/i.test(notes)) {
        return 'Describe the other condition, or untick Other.'
      }
      return null
    }
    case 'can_squat':
      return form.can_squat ? null : 'Please answer whether you can do squats.'
    case 'squat_reps':
      return form.squat_reps ? null : 'How many unbroken squats can you do?'
    case 'can_pushup':
      return form.can_pushup ? null : 'Please answer whether you can do push-ups.'
    case 'pushup_reps':
      return form.pushup_reps ? null : 'How many unbroken push-ups can you do?'
    case 'can_pullup':
      return form.can_pullup ? null : 'Please answer whether you can do pull-ups.'
    case 'pullup_reps':
      return form.pullup_reps ? null : 'How many unbroken pull-ups can you do?'
    case 'recent_program':
      return form.recent_program.trim()
        ? null
        : 'Describe any recent workout program, or write "None".'
    case 'injuries':
      return form.injuries.trim() ? null : 'List current or past injuries, or write None.'
    case 'acne':
      return form.acne_status ? null : 'Please answer the acne question.'
    case 'hair_loss':
      return form.hair_loss_status ? null : 'Please answer the hair loss question.'
    case 'sexual_health':
      return form.sexual_health_status ? null : 'Please answer the sexual health question.'
    case 'pain':
      return form.pain_during_exercise
        ? null
        : 'Please indicate if you experience pain during exercise.'
    case 'medications':
      return null
    case 'diet_type':
      return form.diet_preference ? null : 'Please select your diet type.'
    case 'diet_variety':
      return form.diet_variety
        ? null
        : 'Please choose how much meal variety you want across the week.'
    case 'protein_days': {
      if (dietAllowsEggs(form.diet_preference)) {
        if (form.diet_preference === 'eggetarian') {
          if (!form.egg_days || form.egg_days === 'na' || form.egg_days === '0') {
            return 'Choose how many days per week you can eat eggs.'
          }
        } else if (!form.egg_days || form.egg_days === 'na') {
          return 'Choose how many days per week you can eat eggs (use 0 if none).'
        }
        if (proteinDaysNeedWeekdays(form.egg_days) && form.egg_allowed_days.length === 0) {
          return 'Select which days of the week you can eat eggs.'
        }
      }
      if (dietAllowsMeat(form.diet_preference)) {
        if (!form.chicken_days || form.chicken_days === 'na') {
          return 'Choose how many days per week you can eat chicken (use 0 if none).'
        }
        if (!form.fish_days || form.fish_days === 'na') {
          return 'Choose how many days per week you can eat fish (use 0 if none).'
        }
        if (proteinDaysNeedWeekdays(form.chicken_days) && form.chicken_allowed_days.length === 0) {
          return 'Select which days of the week you can eat chicken.'
        }
        if (proteinDaysNeedWeekdays(form.fish_days) && form.fish_allowed_days.length === 0) {
          return 'Select which days of the week you can eat fish.'
        }
      }
      return null
    }
    case 'diet_notes':
      return null
    case 'whey':
      return form.whey_protein ? null : 'Please indicate whey protein usage.'
    case 'dislikes':
      return null
    case 'fruits_liked':
      return form.fruits_liked.trim()
        ? null
        : 'List the fruits you like, or write "None".'
    case 'fruits_disliked':
      return form.fruits_disliked.trim()
        ? null
        : 'List fruits you do not want, or write "None".'
    case 'veg_liked':
      return form.vegetables_liked.trim()
        ? null
        : 'List the vegetables you like, or write "None".'
    case 'veg_disliked':
      return form.vegetables_disliked.trim()
        ? null
        : 'List vegetables you do not want, or write "None".'
    case 'oats':
      return form.oats_ok ? null : 'Please say whether you eat oats.'
    case 'dairy':
      if (!dietAllowsDairyQuestion(form.diet_preference)) return null
      return form.dairy_ok ? null : 'Please say whether you take dairy.'
    case 'budget':
      if (!form.monthly_food_budget.trim()) return 'Scroll to select your monthly food budget.'
      if (confirmedScrollers.size > 0 && !confirmedScrollers.has('monthly_food_budget')) {
        return 'Confirm your monthly food budget after scrolling.'
      }
      return null
    case 'cooking':
      return form.cooking_ability ? null : 'Please select your cooking ability.'
    case 'breakfast':
      return form.breakfast.trim()
        ? null
        : 'Please describe your typical breakfast, including the usual amount.'
    case 'lunch':
      return form.lunch.trim()
        ? null
        : 'Please describe your typical lunch, including the usual amount.'
    case 'staple':
      return form.staple ? null : 'Please choose whether you usually eat roti, rice, or both.'
    case 'who_cooks':
      return form.who_cooks ? null : 'Please say who cooks your meals.'
    case 'eat_out':
      return form.eat_out_days
        ? null
        : 'Please say how many days you eat out, from a tiffin, or at a canteen.'
    case 'eat_out_days': {
      const away = Number(form.eat_out_days)
      if (Number.isFinite(away) && away > 0 && (form.eat_out_weekdays ?? []).length !== away) {
        return `Select the ${away} day${away === 1 ? '' : 's'} you eat out, from a tiffin, or at a canteen.`
      }
      return null
    }
    case 'dinner':
      return form.dinner.trim()
        ? null
        : 'Please describe your typical dinner, including the usual amount.'
    case 'snacks':
      return form.snacks.trim() ? null : 'Please describe your snacks (or write "None").'
    case 'morning_drink':
      return form.morning_drink.trim()
        ? null
        : 'Describe your morning drink, or write "None".'
    case 'family_dinner':
      return form.family_dinner ? null : 'Please say whether dinner is a shared family plate.'
    case 'meal_times': {
      const meals = context.mealsForTiming ?? ['breakfast', 'lunch', 'dinner']
      const confirmed = new Set(context.confirmedMeals ?? [])
      if (meals.length === 0) return 'Please select at least one meal to set a time for.'
      const timingFields: Record<string, keyof OnboardingFormData> = {
        breakfast: 'timing_breakfast',
        lunch: 'timing_lunch',
        dinner: 'timing_dinner',
        snacks: 'timing_snacks',
      }
      for (const meal of meals) {
        const field = timingFields[meal]
        const value = field ? String(form[field] ?? '') : ''
        if (!value) return `Please set your ${meal} time.`
        if (!confirmed.has(meal)) return `Please confirm your ${meal} time.`
      }
      return null
    }
    case 'takes_supplements':
      return form.takes_supplements ? null : 'Please say whether you take any supplements.'
    case 'supplement_list':
      return form.current_supplements.trim().length >= 2
        ? null
        : 'List the supplements you take.'
    case 'photos': {
      if (form.gender === 'female') return null
      const hasFront = context.photos?.front || context.savedPhotoUrls?.front
      const hasSide = context.photos?.side || context.savedPhotoUrls?.side
      const hasBack = context.photos?.back || context.savedPhotoUrls?.back
      if (!hasFront) return 'Front progress photo is required.'
      if (!hasSide) return 'Side progress photo is required.'
      if (!hasBack) return 'Back progress photo is required.'
      return null
    }
    case 'review':
      return form.terms_accepted ? null : 'You must accept the terms to complete onboarding.'
    default:
      return null
  }
}
