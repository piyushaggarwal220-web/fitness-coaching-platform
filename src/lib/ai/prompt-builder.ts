import { dietPreferenceBannedListForPrompt } from '@/lib/ai/diet-preference-guard'
import { formatCalorieTargetPrompt } from '@/lib/ai/calorie-targets'
import type { ComplexityScoreResult } from '@/lib/ai/complexity-score'
import { buildMesocyclePromptBlock } from '@/lib/ai/mesocycle'
import {
  checkinSplitPreferenceLabel,
  onboardingSplitPreferenceLabel,
  workoutDifficultyLabel,
  workoutIntensityLabel,
  workoutVolumeLabel,
} from '@/lib/ai/workout-split'
import { buildMetabolicFluxSection, shouldApplyHighFluxRules } from '@/lib/ai/metabolic-flux'
import type { CoachAiActionId } from '@/lib/coach/ai-actions'
import { mixedGymHomeConstraintLines, resolveWorkoutEnvironment } from '@/lib/ai/workout-prompt-selection'
import { getOnboardingLabel, gymEquipmentConstraintLines, nightShiftHardConstraint } from '@/lib/onboarding'
import { clientCoachNotes } from '@/lib/plan-metadata'
import {
  DAY_HEADER_PROMPT_RULES,
  DIET_LIFESTYLE_RESPECT_RULES,
  DIET_PREFERENCE_ENFORCEMENT_RULES,
  EXERCISE_NAME_PROMPT_RULES,
  HIGH_FLUX_OUTPUT_PAIRING_RULES,
  HIGH_FLUX_PHILOSOPHY_RULES,
  PROTEIN_CALORIE_PROMPT_RULES,
  WORKOUT_SECTION_PROMPT_RULES,
  WORKOUT_VOLUME_PROMPT_RULES,
} from '@/lib/ai/plan-quality-rules'
import type {
  AiKnowledge,
  AiKnowledgeCategory,
  Checkin,
  OnboardingData,
  OnboardingProfile,
  Plan,
} from '@/types/database'

/**
 * Goal → knowledge category mapping.
 * Add new goals here without changing prompt assembly logic.
 */
export const GOAL_KNOWLEDGE_CATEGORIES: Record<string, readonly AiKnowledgeCategory[]> = {
  fat_loss: ['fat_loss', 'nutrition', 'cardio', 'recovery'],
  muscle_gain: ['muscle_gain', 'nutrition', 'supplements', 'recovery'],
  recomposition: ['recomposition', 'nutrition', 'cardio', 'recovery'],
  strength: ['strength', 'nutrition', 'recovery'],
  athletic_performance: ['strength', 'cardio', 'nutrition', 'recovery'],
  // Plan-goal values (also mapped via PLAN_GOAL_COACHING_CATEGORY where needed)
  hourglass_physique: ['recomposition', 'nutrition', 'female', 'recovery'],
  tone_and_firm: ['recomposition', 'nutrition', 'female', 'recovery'],
  slim_waist: ['fat_loss', 'nutrition', 'female', 'cardio'],
  lifted_glutes: ['muscle_gain', 'nutrition', 'female', 'recovery'],
  sculpted_curves: ['recomposition', 'nutrition', 'female', 'recovery'],
  lean_toned_physique: ['recomposition', 'nutrition', 'female', 'cardio'],
  strong_glutes_and_legs: ['muscle_gain', 'strength', 'female', 'recovery'],
  healthy_weight_gain: ['muscle_gain', 'nutrition', 'recovery'],
  soft_bulk_start: ['muscle_gain', 'nutrition', 'recovery'],
  lose_fat_build_muscle: ['recomposition', 'nutrition', 'cardio', 'recovery'],
  drop_belly_fat_fast: ['fat_loss', 'nutrition', 'cardio', 'recovery'],
  v_taper_start: ['muscle_gain', 'nutrition', 'recovery'],
  classic_v_taper: ['recomposition', 'nutrition', 'recovery'],
}

/** Default categories when fitness goal is missing or unmapped. */
export const DEFAULT_GOAL_KNOWLEDGE_CATEGORIES: readonly AiKnowledgeCategory[] = [
  'nutrition',
  'recovery',
]

/** Training experience value → knowledge category (1:1). */
export const TRAINING_KNOWLEDGE_CATEGORY: Record<string, AiKnowledgeCategory> = {
  beginner: 'beginner',
  intermediate: 'intermediate',
  advanced: 'advanced',
}

export type PromptBuilderInput = {
  profile: OnboardingProfile
  latestCheckin?: Checkin | null
  /** Same-week Day 3 check-in. Used with the Sunday weekly check-in for next-week plans. */
  sameWeekMidWeekCheckin?: Checkin | null
  complexityScore: ComplexityScoreResult
  knowledgeEntries: AiKnowledge[]
  coachInstructions?: string | null
  activePlan?: Plan | null
  /** Newly generated diet for weekly workout updates (nutrition only). */
  updatedDietPlan?: Plan | null
  actionId?: CoachAiActionId
  /** Published Prompt Library template for the action (user prompt). */
  actionTemplate?: string | null
  /** Published Prompt Library system template. */
  systemTemplate?: string | null
}

export type PromptBuilderResult = {
  systemPrompt: string
  userPrompt: string
  selectedKnowledge: string[]
  estimatedTokens: number
}

type ProfileForSelection = Pick<
  OnboardingProfile,
  'fitness_goal' | 'gender' | 'training_experience' | 'injuries'
>

function hasMeaningfulText(value: string | null | undefined): boolean {
  return Boolean(value?.trim())
}

/**
 * Determine which knowledge categories apply to a client profile.
 * Pure, deterministic, and unit-testable.
 */
export function selectKnowledgeCategories(profile: ProfileForSelection): AiKnowledgeCategory[] {
  const selected = new Set<AiKnowledgeCategory>()

  const goal = profile.fitness_goal ?? ''
  const goalCategories = GOAL_KNOWLEDGE_CATEGORIES[goal] ?? DEFAULT_GOAL_KNOWLEDGE_CATEGORIES
  for (const category of goalCategories) {
    selected.add(category)
  }

  if (hasMeaningfulText(profile.injuries)) {
    selected.add('injuries')
  }

  if (profile.gender === 'female') {
    selected.add('female')
  }

  const trainingCategory = profile.training_experience
    ? TRAINING_KNOWLEDGE_CATEGORY[profile.training_experience]
    : undefined
  if (trainingCategory) {
    selected.add(trainingCategory)
  }

  return Array.from(selected).sort()
}

/** Filter and order knowledge entries to match selected categories.
 * When multiple active versions share the same title+category, keep the highest version only.
 */
export function filterKnowledgeEntries(
  entries: AiKnowledge[],
  categories: AiKnowledgeCategory[]
): AiKnowledge[] {
  const categorySet = new Set(categories)

  const sorted = entries
    .filter((entry) => entry.active && categorySet.has(entry.category))
    .sort((a, b) => {
      const categoryCompare = a.category.localeCompare(b.category)
      if (categoryCompare !== 0) return categoryCompare
      const titleCompare = a.title.localeCompare(b.title)
      if (titleCompare !== 0) return titleCompare
      return b.version - a.version
    })

  const seen = new Set<string>()
  const deduped: AiKnowledge[] = []
  for (const entry of sorted) {
    const key = `${entry.category}::${entry.title.trim().toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    deduped.push(entry)
  }

  return deduped.sort((a, b) => {
    const categoryCompare = a.category.localeCompare(b.category)
    if (categoryCompare !== 0) return categoryCompare
    return b.version - a.version
  })
}

/** Rough token estimate (~4 characters per token for English prose). */
export function estimateTokens(...texts: string[]): number {
  const combined = texts.join('')
  if (!combined) return 0
  return Math.ceil(combined.length / 4)
}

function formatValue(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'Not provided'
  return String(value)
}

function buildClientProfileSection(profile: OnboardingProfile): string {
  const lines = [
    '## Client Profile',
    `- Name: ${formatValue(profile.name)}`,
    `- Age: ${formatValue(profile.age)}`,
    `- Gender: ${getOnboardingLabel('gender', profile.gender)}`,
    `- Height: ${formatValue(profile.height)} cm`,
    `- Weight: ${formatValue(profile.weight)} kg`,
    `- Chest: ${formatValue(profile.onboarding_data?.measurements?.chest)} cm`,
    `- Thigh: ${formatValue(profile.onboarding_data?.measurements?.thigh)} cm`,
    `- Belly (navel): ${formatValue(profile.onboarding_data?.measurements?.navel)} cm`,
    `- Left bicep (flexed): ${formatValue(profile.onboarding_data?.measurements?.leftBicep)} cm`,
    `- Right bicep (flexed): ${formatValue(profile.onboarding_data?.measurements?.rightBicep)} cm`,
    `- Fitness goal: ${
      profile.onboarding_data?.goals?.selectedGoals &&
      profile.onboarding_data.goals.selectedGoals.length > 0
        ? profile.onboarding_data.goals.selectedGoals
            .map((goal) => getOnboardingLabel('fitness_goal', goal))
            .join(', ')
        : getOnboardingLabel('fitness_goal', profile.fitness_goal)
    }`,
    `- Training experience: ${getOnboardingLabel('training_experience', profile.training_experience)}`,
    `- Activity level: ${getOnboardingLabel('activity_level', profile.activity_level)}`,
    `- Diet preference: ${getOnboardingLabel('diet_preference', profile.diet_preference)}`,
    `- Sleep duration: ${getOnboardingLabel('sleep_duration', profile.sleep_duration)}`,
    `- Injuries: ${hasMeaningfulText(profile.injuries) ? profile.injuries!.trim() : 'None reported'}`,
    `- Medical notes: ${hasMeaningfulText(profile.medical_notes) ? profile.medical_notes!.trim() : 'None reported'}`,
  ]
  const calorieTarget = formatCalorieTargetPrompt(profile)
  if (calorieTarget) lines.push('', calorieTarget)
  return lines.join('\n')
}

function buildCheckinSection(
  checkin: Checkin,
  heading = '## Latest Check-In'
): string {
  const lines = [
    heading,
    `- Submitted: ${checkin.submitted_at}`,
    `- Coaching week: ${formatValue(checkin.coaching_week)}`,
    `- Coaching day: ${formatValue(checkin.coaching_day)}`,
    `- Check-in type: ${formatValue(checkin.checkin_type)}`,
    `- Weight: ${formatValue(checkin.weight)} kg`,
    `- Chest: ${formatValue(checkin.chest)} cm`,
    `- Thigh: ${formatValue(checkin.thigh)} cm`,
    `- Belly (navel): ${formatValue(checkin.navel ?? checkin.waist)} cm`,
    `- Progress rating: ${formatValue(checkin.progress_rating)}/10`,
    `- Progress notes: ${hasMeaningfulText(checkin.progress_notes) ? checkin.progress_notes!.trim() : 'None'}`,
    `- Energy level: ${formatValue(checkin.energy_level)}/10`,
    `- Sleep quality: ${formatValue(checkin.sleep_quality)}/10`,
    `- Stress level: ${formatValue(checkin.stress_level)}/10`,
    `- Hunger level: ${formatValue(checkin.hunger_level)}/10`,
    `- Motivation: ${formatValue(checkin.motivation_level)}/10`,
    `- Diet adherence: ${formatValue(checkin.diet_adherence)}/10`,
    `- Workout adherence: ${formatValue(checkin.workout_adherence)}/10`,
    `- Days followed diet: ${formatValue(checkin.days_followed_diet)}`,
    `- Days trained: ${formatValue(checkin.days_followed_workout)}`,
    `- Days sleep on target: ${formatValue(checkin.days_followed_sleep)}`,
    `- Days water on target: ${formatValue(checkin.days_followed_water)}`,
    `- Days steps on target: ${formatValue(checkin.days_followed_steps)}`,
    `- Training performance: ${formatValue(checkin.training_performance)}/10`,
    `- Adherence score: ${formatValue(checkin.adherence_score)}/10`,
    `- Adherence wins: ${hasMeaningfulText(checkin.adherence_wins) ? checkin.adherence_wins!.trim() : 'None'}`,
    `- Adherence struggles: ${hasMeaningfulText(checkin.adherence_struggles) ? checkin.adherence_struggles!.trim() : 'None'}`,
    `- Pain / injuries: ${hasMeaningfulText(checkin.pain_injuries) ? checkin.pain_injuries!.trim() : 'None'}`,
    `- Digestion: ${hasMeaningfulText(checkin.digestion) ? checkin.digestion!.trim() : 'None'}`,
    `- Cardio completed: ${hasMeaningfulText(checkin.cardio_completed) ? checkin.cardio_completed!.trim() : 'None'}`,
    `- Questions for coach: ${hasMeaningfulText(checkin.questions_for_coach) ? checkin.questions_for_coach!.trim() : 'None'}`,
    `- Workout split preference: ${checkinSplitPreferenceLabel(checkin.workout_split_preference)}`,
    `- Workout difficulty: ${workoutDifficultyLabel(checkin.workout_difficulty)}`,
    `- Workout intensity: ${workoutIntensityLabel(checkin.workout_intensity)}`,
    `- Workout volume: ${workoutVolumeLabel(checkin.workout_volume)}`,
    `- Notes: ${hasMeaningfulText(checkin.notes) ? checkin.notes!.trim() : 'None'}`,
  ]
  return lines.join('\n')
}

function buildSameWeekMidWeekSection(checkin: Checkin): string {
  return [
    buildCheckinSection(
      checkin,
      '## Same-week mid-week check-in (Day 3 — fold this into Sunday\'s next-week plan; do not send the client a mid-week reply)'
    ),
  ].join('\n')
}

function buildLatestAndMidWeekCheckinSection(
  latestCheckin: Checkin | null | undefined,
  sameWeekMidWeekCheckin: Checkin | null | undefined
): string {
  const weekly = latestCheckin
    ? buildCheckinSection(
        latestCheckin,
        latestCheckin.checkin_type === 'weekly' ? '## Weekly Check-In' : '## Latest Check-In'
      )
    : '## Latest Check-In\nNo check-in provided for this request.'
  if (!sameWeekMidWeekCheckin) return weekly
  return `${weekly}\n\n${buildSameWeekMidWeekSection(sameWeekMidWeekCheckin)}`
}

function buildMesocycleSection(
  checkin: Checkin | null | undefined,
  activePlan: Plan | null | undefined,
  profile?: OnboardingProfile | null
): string {
  return buildMesocyclePromptBlock({
    coachingWeek: checkin?.coaching_week ?? 1,
    priorWorkout: activePlan?.workout_plan,
    profile,
    checkinSplitPreference: checkin?.workout_split_preference,
    workoutDifficulty: checkin?.workout_difficulty,
    workoutIntensity: checkin?.workout_intensity,
    workoutVolume: checkin?.workout_volume,
  })
}

function buildComplexitySection(complexityScore: ComplexityScoreResult): string {
  const lines = [
    '## Complexity Assessment',
    `- Score: ${complexityScore.score}`,
    `- Tier: ${complexityScore.tier}`,
    `- Factors:`,
    ...complexityScore.reasoning.map((reason) => `  - ${reason}`),
  ]
  return lines.join('\n')
}

function buildKnowledgeSection(entries: AiKnowledge[]): string {
  if (entries.length === 0) {
    return '## Coaching Knowledge Base\nNo matching knowledge entries were provided.'
  }

  const sections = entries.map((entry) => {
    return [
      `### ${entry.title} (${entry.category}, v${entry.version})`,
      entry.content.trim(),
    ].join('\n')
  })

  return ['## Coaching Knowledge Base', ...sections].join('\n\n')
}

function buildSystemPrompt(
  complexityScore: ComplexityScoreResult,
  knowledgeEntries: AiKnowledge[]
): string {
  const sections = [
    [
      '# Role',
      'You are an expert fitness coaching assistant for an online coaching platform.',
      'Provide evidence-based, practical guidance aligned with the coaching knowledge base.',
      'Prioritize client safety, sustainability, and adherence.',
    ].join('\n'),
    [
      '# Complexity Context',
      `This client is classified as ${complexityScore.tier} complexity (score: ${complexityScore.score}).`,
      complexityScore.tier === 'HIGH'
        ? 'Apply extra caution with medical considerations, progressive adjustments, and clear rationale.'
        : complexityScore.tier === 'MEDIUM'
          ? 'Balance personalization with clear, actionable recommendations.'
          : 'Keep recommendations straightforward and easy to follow.',
    ].join('\n'),
    [
      '# Response Guidelines',
      '- Use the coaching knowledge base as your primary reference.',
      '- Tailor advice to the client profile and latest check-in data.',
      '- Be specific and actionable; avoid generic filler.',
      '- Flag when professional medical clearance may be needed.',
      '- Do not invent facts not supported by the provided context.',
    ].join('\n'),
    buildKnowledgeSection(knowledgeEntries),
  ]

  return sections.join('\n\n')
}

function buildOnboardingSection(data: OnboardingData | null | undefined): string {
  if (!data) {
    return '## Onboarding Answers\nNo extended onboarding data on file.'
  }

  const lines: string[] = ['## Onboarding Answers']

  if (data.goals) {
    const selected =
      data.goals.selectedGoals && data.goals.selectedGoals.length > 0
        ? data.goals.selectedGoals.join(', ')
        : null
    const bodyType = data.goals.startingBodyType
      ? `starting point ${data.goals.startingBodyType.replace(/_/g, ' ')}, `
      : ''
    const goalLine = data.goals.aiSelectedGoal
      ? `Goals: ${bodyType}AI-selected goal (${data.goals.inferredGoal ?? 'pending'}), deadline ${data.goals.deadline ?? '—'}, struggle ${data.goals.biggestStruggle ?? '—'}`
      : selected
        ? `Goals: ${bodyType}${selected}, deadline ${data.goals.deadline ?? '—'}, struggle ${data.goals.biggestStruggle ?? '—'}`
        : `Goals: ${bodyType}deadline ${data.goals.deadline ?? '—'}, struggle ${data.goals.biggestStruggle ?? '—'}`
    lines.push(goalLine)
    if (data.goals.goalDetails?.trim()) {
      lines.push(`Client goal description (use to infer journey type and phase): ${data.goals.goalDetails.trim()}`)
    }
  }
  if (data.lifestyle) {
    lines.push(
      `Lifestyle: occupation ${data.lifestyle.occupation ?? '—'}, schedule ${data.lifestyle.workSchoolSchedule ?? '—'}, night shift ${data.lifestyle.nightShift ?? 'not asked'}${data.lifestyle.nightShiftHours ? ` (${data.lifestyle.nightShiftHours})` : ''}, steps ${data.lifestyle.dailySteps ?? '—'}, stress ${data.lifestyle.stressLevel ?? '—'}, water ${data.lifestyle.waterIntake ?? '—'}, flux capacity ${data.lifestyle.fluxCapacity ?? '—'}, diet variety ${data.lifestyle.dietVariety ?? '—'}`
    )
  }
  if (data.measurements) {
    lines.push(
      `Body measurements: chest ${data.measurements.chest ?? '—'} cm, thigh ${data.measurements.thigh ?? '—'} cm, belly at navel ${data.measurements.navel ?? '—'} cm, left bicep ${data.measurements.leftBicep ?? '—'} cm, right bicep ${data.measurements.rightBicep ?? '—'} cm`
    )
  }
  if (data.training) {
    const favorite = data.training.favoriteExercises?.trim()
    const disliked = data.training.exercisesDisliked?.trim()
    const recentProgram = data.training.recentProgram?.trim()
    const durationLabel = data.training.trainingDuration
      ? getOnboardingLabel('training_duration', data.training.trainingDuration)
      : '—'
    const squat = data.training.canSquat
      ? getOnboardingLabel('can_squat', data.training.canSquat)
      : '—'
    const pushup = data.training.canPushup
      ? getOnboardingLabel('can_pushup', data.training.canPushup)
      : '—'
    const pullup = data.training.canPullup
      ? getOnboardingLabel('can_pullup', data.training.canPullup)
      : '—'
    lines.push(
      `Training: location ${data.training.location ?? '—'}, training history ${durationLabel}, days/week ${data.training.daysPerWeek ?? '—'}${(data.training.availableDays ?? []).filter(Boolean).length ? ` on ${(data.training.availableDays ?? []).filter(Boolean).join(', ')}` : ''}, duration ${data.training.durationMinutes ?? '—'}, preferred time ${data.training.preferredTime ?? '—'}, equipment ${(data.training.equipmentAvailable ?? []).join(', ') || '—'}, squat comfort ${squat}, push-up comfort ${pushup}, pull-up comfort ${pullup}${recentProgram ? `, recent program ${recentProgram}` : ''}${favorite ? `, favorite exercises ${favorite}` : ''}${disliked ? `, exercises to avoid ${disliked}` : ''}${data.training.workoutSplitPreference ? `, split preference ${onboardingSplitPreferenceLabel(data.training.workoutSplitPreference)}` : ''}`
    )
  }
  if (data.medical) {
    lines.push(
      `Medical intake: conditions ${data.medical.conditions ?? '—'}, pain ${data.medical.painDuringExercise ?? '—'}, medications ${data.medical.medications ?? '—'}, acne ${data.medical.acne ?? '—'}, hair loss ${data.medical.hairLoss ?? '—'}, sexual health ${data.medical.sexualHealth ?? '—'}`
    )
    lines.push(
      'Note: Medical intake is informational only. Never diagnose conditions. Consider acne, hair loss, and sexual health when suggesting diet, supplements, recovery, or hormone-related recommendations.'
    )
  }
  if (data.diet) {
    const previousDiets = data.diet.previousDietsFailed?.trim()
    lines.push(
      `Diet habits: allergies ${data.diet.allergies ?? '—'}, dislikes ${data.diet.foodsDisliked ?? '—'}, favorites ${data.diet.favoriteFoods ?? '—'}, budget ${data.diet.monthlyFoodBudget ?? '—'}, meal variety preference ${data.lifestyle?.dietVariety ?? '—'}${previousDiets ? `, previous diets that failed ${previousDiets}` : ''}`
    )
  }
  if (data.eatingPattern) {
    const ep = data.eatingPattern
    const timings = ep.timings
    const timingParts = [
      timings?.breakfast?.trim() ? `breakfast ${timings.breakfast}` : null,
      timings?.lunch?.trim() ? `lunch ${timings.lunch}` : null,
      timings?.dinner?.trim() ? `dinner ${timings.dinner}` : null,
      timings?.snacks?.trim() ? `snacks ${timings.snacks}` : null,
    ].filter(Boolean)
    lines.push(
      `CURRENT DIET (copy these meals; change portions only): breakfast ${ep.breakfast ?? '—'}, lunch ${ep.lunch ?? '—'}, dinner ${ep.dinner ?? '—'}, snacks ${ep.snacks ?? '—'}`
    )
    if (timingParts.length > 0) {
      lines.push(`Meal timings (MUST match in the plan): ${timingParts.join('; ')}`)
    }
    if (ep.mealsForTiming?.length) {
      lines.push(`Meal slots they set times for: ${ep.mealsForTiming.join(', ')}`)
    }
    const plate = [
      ep.staple?.trim() ? `staple ${ep.staple}` : null,
      ep.whoCooks?.trim() ? `who cooks ${ep.whoCooks}` : null,
      ep.mealControl === 'fixed' ? 'main meals are served and cannot be changed' : ep.mealControl === 'flexible' ? 'main meals can be changed' : null,
      ep.eatOutDays?.trim() ? `eat-out or tiffin days per week ${ep.eatOutDays}` : null,
      ep.eatOutWeekdays?.length ? `those days are ${ep.eatOutWeekdays.join(', ')}` : null,
      ep.morningDrink?.trim() ? `morning drink ${ep.morningDrink}` : null,
      ep.familyDinner?.trim() ? `shared family dinner ${ep.familyDinner}` : null,
    ].filter(Boolean)
    if (plate.length > 0) {
      lines.push(`Current plate (MUST start the diet here): ${plate.join('; ')}`)
    }
    if (ep.thaliPhoto?.trim()) {
      lines.push('They uploaded a photo of one normal meal. Stay with foods they wrote above. Do not invent a different cuisine from the photo path.')
    }
  }
  const mess = data.messMenu
  if (mess?.text?.trim()) {
    lines.push(
      `FIXED MESS MENU for the week of ${mess.weekStart ?? 'this week'} (PG, hostel, or canteen). Copy these served meals. Do not replace them with a home-cooked chart. A small bought snack is the only change allowed.`
    )
    lines.push(mess.text.trim())
  }
  if (data.supplements?.current) {
    lines.push(`Current supplements: ${data.supplements.current}`)
  }

  return lines.join('\n')
}

export function buildDietHardConstraintsSection(profile: OnboardingProfile): string {
  const data = profile.onboarding_data
  const diet = data?.diet

  const lines = [
    '## Diet Hard Constraints (MUST obey — never violate)',
    DIET_PREFERENCE_ENFORCEMENT_RULES,
    `- Diet preference: ${getOnboardingLabel('diet_preference', profile.diet_preference)} — non-negotiable for ALL meals including swaps.`,
  ]

  if (profile.diet_preference === 'vegetarian') {
    lines.push(
      '- VEGETARIAN: No chicken, fish, mutton, prawn, or eggs in any meal. Use dal, paneer, soya, chana, dairy, nuts only.'
    )
  } else if (profile.diet_preference === 'vegan') {
    lines.push(
      '- VEGAN: No animal products — no chicken, fish, eggs, dairy, whey, honey. Use plant proteins only.',
      '- VEGAN cooking fat: oil only (mustard/groundnut/coconut/olive). Never ghee or butter.',
      '- VEGAN banned words: ghee, butter, milk, curd, dahi, yogurt, paneer, cheese, cream, whey, honey, egg, eggs.'
    )
  } else if (profile.diet_preference === 'eggetarian') {
    const eggDays = diet?.eggDaysPerWeek ?? '0'
    const eggWeekdays = (diet?.eggAllowedDays ?? []).filter(Boolean)
    lines.push(
      `- EGGETARIAN: Eggs only as animal protein — no chicken, fish, mutton, or prawn. Eggs ${eggDays} days/week${
        eggWeekdays.length > 0 ? ` on: ${eggWeekdays.join(', ')}` : ''
      } — schedule egg meals only on those weekdays.`
    )
  } else   if (profile.diet_preference === 'non_vegetarian') {
    const eggDays = diet?.eggDaysPerWeek ?? '0'
    const chickenDays = diet?.chickenDaysPerWeek ?? '0'
    const fishDays = diet?.fishDaysPerWeek ?? '0'
    const eggWeekdays = (diet?.eggAllowedDays ?? []).filter(Boolean)
    const chickenWeekdays = (diet?.chickenAllowedDays ?? []).filter(Boolean)
    const fishWeekdays = (diet?.fishAllowedDays ?? []).filter(Boolean)
    lines.push(
      `- NON-VEGETARIAN day counts: eggs ${eggDays}/week, chicken ${chickenDays}/week, fish ${fishDays}/week — respect exactly.`
    )
    if (eggWeekdays.length > 0) {
      lines.push(`- Eggs allowed only on: ${eggWeekdays.join(', ')}.`)
    }
    if (chickenWeekdays.length > 0) {
      lines.push(`- Chicken allowed only on: ${chickenWeekdays.join(', ')}. Do not schedule chicken on other weekdays.`)
    }
    if (fishWeekdays.length > 0) {
      lines.push(`- Fish allowed only on: ${fishWeekdays.join(', ')}. Do not schedule fish on other weekdays.`)
    }
  }

  const bannedList = dietPreferenceBannedListForPrompt(profile.diet_preference)
  if (bannedList) {
    lines.push(bannedList)
  }

  if (diet?.allergies?.trim() && diet.allergies.toLowerCase() !== 'none') {
    lines.push(`- Allergies (NEVER include): ${diet.allergies.trim()}`)
  }
  if (diet?.foodsDisliked?.trim()) {
    lines.push(`- Foods disliked (NEVER include): ${diet.foodsDisliked.trim()}`)
  }
  if (diet?.monthlyFoodBudget?.trim()) {
    lines.push(`- Monthly food budget: ₹${diet.monthlyFoodBudget} — stay within this; prioritize affordable staples.`)
  }
  if (diet?.customNotes?.trim()) {
    lines.push(
      `- Diet day exceptions (MUST respect): ${diet.customNotes.trim()} — adjust meals on those days/situations; do not ignore.`
    )
  }

  const lifestyle = data?.lifestyle
  if (lifestyle) {
    lines.push(
      `- Lifestyle (MUST respect): occupation ${lifestyle.occupation ?? '—'}, work/school schedule ${lifestyle.workSchoolSchedule ?? '—'}, night shift ${lifestyle.nightShift ?? 'not asked'}${lifestyle.nightShiftHours ? ` (${lifestyle.nightShiftHours})` : ''}, daily steps habit ${lifestyle.dailySteps ?? '—'}, stress ${lifestyle.stressLevel ?? '—'}, water intake ${lifestyle.waterIntake ?? '—'}, diet variety ${lifestyle.dietVariety ?? '—'}`
    )
  }
  const currentMeals = [
    data?.eatingPattern?.breakfast?.trim() ? `breakfast: ${data.eatingPattern.breakfast.trim()}` : null,
    data?.eatingPattern?.lunch?.trim() ? `lunch: ${data.eatingPattern.lunch.trim()}` : null,
    data?.eatingPattern?.dinner?.trim() ? `dinner: ${data.eatingPattern.dinner.trim()}` : null,
    data?.eatingPattern?.snacks?.trim() ? `snacks: ${data.eatingPattern.snacks.trim()}` : null,
  ].filter((line): line is string => Boolean(line))
  if (currentMeals.length > 0) {
    lines.push(
      `- CURRENT DIET: ${currentMeals.join('; ')}. Write the plan from these meals. Adjust portions for the calorie target. Do not add a food that is not in this list, their favorites, or their staple.`
    )
  }
  if (diet?.favoriteFoods?.trim()) {
    lines.push(`- Favorite foods (may be used as a swap inside the current diet): ${diet.favoriteFoods.trim()}`)
  }
  if (diet?.cookingAbility?.trim()) {
    lines.push(`- Cooking ability: ${diet.cookingAbility.trim()} — match meal complexity.`)
  }
  if (data?.eatingPattern?.mealControl === 'fixed' || data?.eatingPattern?.whoCooks === 'pg_hostel') {
    const away = (data.eatingPattern?.eatOutWeekdays ?? []).filter(Boolean)
    lines.push(
      '- FIXED SERVED MEALS: breakfast, lunch, and dinner are whatever the hostel, PG, dorm, or mess serves. Copy those meals as written. Do not change the food or the portion. Do not replace them with a home-cooked menu.'
    )
    lines.push(
      away.length > 0
        ? `- On ${away.join(', ')} they eat away from the mess. Those days can use the outside meal. Every other day keeps the served meals.`
        : '- Every day keeps the served breakfast, lunch, and dinner.'
    )
    lines.push(
      '- If calories are short or high, change only a snack or a small item they can buy, such as fruit, curd, roasted chana, or whey when they use whey.'
    )
  }
  if (diet?.previousDietsFailed?.trim()) {
    lines.push(`- Previous diets that failed (never repeat): ${diet.previousDietsFailed.trim()}`)
  }
  const training = data?.training
  if (training?.preferredTime?.trim()) {
    lines.push(`- Preferred workout time: ${training.preferredTime.trim()} — align post-workout / whey meals.`)
  }

  return lines.join('\n')
}

function buildHardConstraintsSection(profile: OnboardingProfile): string {
  const data = profile.onboarding_data
  const training = data?.training
  const environment = resolveWorkoutEnvironment(profile)
  const equipment = (training?.equipmentAvailable ?? []).filter(Boolean)
  const location = training?.location ?? 'gym'

  const lines = [
    '## Hard Constraints (MUST obey — never violate)',
    buildDietHardConstraintsSection(profile).replace('## Diet Hard Constraints (MUST obey — never violate)\n', ''),
  ]
  const nightShift = nightShiftHardConstraint(data?.lifestyle)
  if (nightShift) lines.push(nightShift)

  if (environment === 'home') {
    lines.push(
      `- HOME WORKOUT ONLY: Use only equipment listed — ${equipment.length > 0 ? equipment.join(', ') : 'bodyweight only'}. NEVER prescribe barbell, smith machine, leg press, cable machines, or commercial gym equipment unless listed.`
    )
  } else if (environment === 'both') {
    lines.push(...mixedGymHomeConstraintLines(equipment))
    lines.push(
      ...gymEquipmentConstraintLines({
        stations: training?.gymStations,
        dumbbellMaxKg: training?.dumbbellMaxKg,
        gymLimits: training?.gymLimits,
        gymUnnamedNote: training?.gymUnnamedNote,
      })
    )
  } else if (location === 'gym') {
    lines.push(
      ...gymEquipmentConstraintLines({
        stations: training?.gymStations,
        dumbbellMaxKg: training?.dumbbellMaxKg,
        gymLimits: training?.gymLimits,
        gymUnnamedNote: training?.gymUnnamedNote,
      })
    )
  }

  const heightCm = Number(profile.height)
  if (Number.isFinite(heightCm) && heightCm > 0) {
    const rounded = Math.round(heightCm)
    if (rounded <= 120) {
      lines.push(
        '- Height is 120 cm, the old form minimum. It is not a trusted measurement. Do not choose exercises as if the client is 120 cm tall.'
      )
    } else if (rounded < 165) {
      lines.push(
        `- Height is ${rounded} cm. They are shorter than average. Say how to set the seat or bench, and do not assume a long range of motion.`
      )
    } else if (rounded >= 185) {
      lines.push(
        `- Height is ${rounded} cm. They are tall. Do not prescribe a cramped machine or a range they cannot fit. Say how to set the seat or bench.`
      )
    } else {
      lines.push(
        `- Height is ${rounded} cm. Use that height when you choose the setup and whether a machine will fit.`
      )
    }
  }

  if (training?.daysPerWeek) {
    lines.push(`- Training days per week: ${training.daysPerWeek} — program must match this exactly, not more.`)
  }
  const availableDays = (training?.availableDays ?? []).filter(Boolean)
  if (availableDays.length > 0) {
    lines.push(
      `- Training weekdays (HARD): ${availableDays.join(', ')}. Put working sessions on these days only. Every other weekday must be Rest / recovery — never move a workout to an unlisted day.`
    )
  }
  if (training?.canSquat) {
    lines.push(`- Squats: ${getOnboardingLabel('can_squat', training.canSquat)}`)
  }
  if (training?.canPushup) {
    lines.push(`- Push-ups: ${getOnboardingLabel('can_pushup', training.canPushup)}`)
  }
  if (training?.canPullup) {
    lines.push(`- Pull-ups: ${getOnboardingLabel('can_pullup', training.canPullup)}`)
  }
  if (training?.recentProgram?.trim()) {
    lines.push(`- Recent workout program: ${training.recentProgram.trim()}`)
  }
  if (training?.favoriteExercises?.trim()) {
    lines.push(`- Include preferred exercises where appropriate: ${training.favoriteExercises.trim()}`)
  }
  if (training?.exercisesDisliked?.trim()) {
    lines.push(`- Exercises to AVOID entirely (do not mention or prescribe): ${training.exercisesDisliked.trim()}`)
  }
  if (hasMeaningfulText(profile.injuries)) {
    lines.push(`- Injury/limitation (modify all exercises accordingly): ${profile.injuries!.trim()}`)
  }
  if (hasMeaningfulText(profile.medical_notes)) {
    lines.push(`- Medical notes: ${profile.medical_notes!.trim()}`)
  }

  lines.push(DAY_HEADER_PROMPT_RULES)
  if (shouldApplyHighFluxRules(profile)) {
    lines.push(HIGH_FLUX_PHILOSOPHY_RULES)
    lines.push(HIGH_FLUX_OUTPUT_PAIRING_RULES)
  }
  lines.push(PROTEIN_CALORIE_PROMPT_RULES)
  lines.push(WORKOUT_VOLUME_PROMPT_RULES)
  lines.push(EXERCISE_NAME_PROMPT_RULES)
  lines.push(WORKOUT_SECTION_PROMPT_RULES)
  lines.push(
    'If any knowledge-base or library line conflicts with these hard constraints, obey the hard constraints.'
  )

  return lines.join('\n')
}

function buildTrainingPreferencesSection(profile: OnboardingProfile): string {
  const data = profile.onboarding_data
  const training = data?.training
  const environment = resolveWorkoutEnvironment(profile)
  const location = training?.location ?? null
  const equipment = (training?.equipmentAvailable ?? []).filter(Boolean)

  const lines = [
    '## Training Preferences',
    `- Workout environment: ${environment === 'both' ? 'Gym and home' : environment === 'gym' ? 'Full Gym' : 'Home Workout'}`,
    `- Training location: ${location ? getOnboardingLabel('training_location', location) : 'Not provided'}`,
    `- How long training: ${training?.trainingDuration ? getOnboardingLabel('training_duration', training.trainingDuration) : 'Not provided'}`,
    `- Days per week: ${training?.daysPerWeek ?? 'Not provided'}`,
    `- Available training days: ${(training?.availableDays ?? []).filter(Boolean).length > 0 ? (training?.availableDays ?? []).filter(Boolean).join(', ') : 'Not provided'}`,
    `- Session duration: ${training?.durationMinutes ? `${training.durationMinutes} min` : 'Not provided'}`,
    `- Preferred workout time: ${training?.preferredTime ? getOnboardingLabel('preferred_workout_time', training.preferredTime) : 'Not provided'}`,
    `- Extra cardio time: ${training?.cardioTime ? getOnboardingLabel('cardio_time', training.cardioTime) : 'Not provided'}`,
    `- Available equipment: ${equipment.length > 0 ? equipment.join(', ') : location === 'home' ? 'None / bodyweight only' : 'Gym stations listed above'}`,
    `- Squats: ${training?.canSquat ? getOnboardingLabel('can_squat', training.canSquat) : 'Not provided'}`,
    `- Push-ups: ${training?.canPushup ? getOnboardingLabel('can_pushup', training.canPushup) : 'Not provided'}`,
    `- Pull-ups: ${training?.canPullup ? getOnboardingLabel('can_pullup', training.canPullup) : 'Not provided'}`,
    `- Recent workout program: ${training?.recentProgram?.trim() || 'Not provided'}`,
    `- Favorite exercises / exercises to include: ${training?.favoriteExercises?.trim() || 'None specified'}`,
    `- Exercises to avoid: ${training?.exercisesDisliked?.trim() || 'None specified'}`,
    `- Workout split preference: ${onboardingSplitPreferenceLabel(training?.workoutSplitPreference)}`,
    `- How hard each set should feel: ${workoutIntensityLabel(training?.workoutIntensity)}`,
    `- How much work in each session: ${workoutVolumeLabel(training?.workoutVolume)}`,
    `- Training experience: ${getOnboardingLabel('training_experience', profile.training_experience)}`,
  ]

  return lines.join('\n')
}

function buildActivePlanSection(plan: Plan | null | undefined): string {
  if (!plan) {
    return '## Current Active Plan\nNo active plan on file.'
  }

  const sections = [
    '## Current Active Plan',
    `- Title: ${plan.title}`,
    plan.phase ? `- Phase: ${plan.phase}` : null,
    `- Version: ${plan.version}`,
    plan.nutrition_plan ? `### Nutrition\n${plan.nutrition_plan.trim()}` : null,
    plan.workout_plan ? `### Workout\n${plan.workout_plan.trim()}` : null,
    plan.cardio_plan ? `### Cardio\n${plan.cardio_plan.trim()}` : null,
    plan.supplement_plan ? `### Supplements\n${plan.supplement_plan.trim()}` : null,
    plan.coach_notes ? `### Coach Notes\n${clientCoachNotes(plan.coach_notes)}` : null,
  ].filter((section): section is string => Boolean(section))

  return sections.join('\n\n')
}

function buildActiveDietSection(plan: Plan | null | undefined): string {
  if (!plan) {
    return '## Current Active Diet\nNo active diet on file.'
  }

  const sections = [
    '## Current Active Diet',
    `- Title: ${plan.title}`,
    plan.phase ? `- Phase: ${plan.phase}` : null,
    `- Version: ${plan.version}`,
    plan.nutrition_plan
      ? `### Nutrition\n${plan.nutrition_plan.trim()}`
      : '### Nutrition\nNo nutrition plan on file.',
    plan.cardio_plan ? `### Cardio\n${plan.cardio_plan.trim()}` : null,
    plan.supplement_plan ? `### Supplements\n${plan.supplement_plan.trim()}` : null,
  ].filter((section): section is string => Boolean(section))

  return sections.join('\n\n')
}

function buildActiveWorkoutSection(plan: Plan | null | undefined): string {
  if (!plan) {
    return '## Current Active Workout\nNo active workout on file.'
  }

  const sections = [
    '## Current Active Workout',
    `- Title: ${plan.title}`,
    plan.phase ? `- Phase: ${plan.phase}` : null,
    `- Version: ${plan.version}`,
    plan.workout_plan
      ? `### Workout\n${plan.workout_plan.trim()}`
      : '### Workout\nNo workout plan on file.',
    plan.cardio_plan ? `### Cardio\n${plan.cardio_plan.trim()}` : null,
  ].filter((section): section is string => Boolean(section))

  return sections.join('\n\n')
}

function buildUpdatedDietSection(plan: Plan | null | undefined): string {
  if (!plan?.nutrition_plan?.trim()) {
    return '## Newly Generated Updated Diet\nNo updated diet is available. Generate the diet update before the workout update.'
  }

  const sections = [
    '## Newly Generated Updated Diet',
    `- Title: ${plan.title}`,
    plan.phase ? `- Phase: ${plan.phase}` : null,
    `### Nutrition\n${plan.nutrition_plan.trim()}`,
    plan.cardio_plan ? `### Cardio\n${plan.cardio_plan.trim()}` : null,
    plan.supplement_plan ? `### Supplements\n${plan.supplement_plan.trim()}` : null,
    plan.coach_notes ? `### Coach Notes\n${clientCoachNotes(plan.coach_notes)}` : null,
  ].filter((section): section is string => Boolean(section))

  return sections.join('\n\n')
}

export type PromptContextSections = {
  clientDetails: string
  onboarding: string
  metabolicFlux: string
  hardConstraints: string
  trainingPreferences: string
  activePlan: string
  activeDiet: string
  activeWorkout: string
  updatedDiet: string
  checkin: string
  mesocycle: string
  coachNotes: string
  knowledge: string
  complexity: string
}

export type PromptContextSectionKey = keyof PromptContextSections

const SECTION_LABELS: Record<PromptContextSectionKey, string> = {
  clientDetails: 'Client Profile',
  onboarding: 'Onboarding',
  metabolicFlux: 'Metabolic Flux Bias',
  hardConstraints: 'Hard Constraints',
  trainingPreferences: 'Training Preferences',
  activePlan: 'Current Active Plan',
  activeDiet: 'Current Active Diet',
  activeWorkout: 'Current Active Workout',
  updatedDiet: 'Newly Generated Updated Diet',
  checkin: 'Weekly Check-in',
  mesocycle: 'Training Mesocycle',
  coachNotes: 'Coach Notes',
  knowledge: 'Knowledge Base',
  complexity: 'Complexity Score',
}

/** Inspect which context sections appear in assembled prompts (for audits). */
export function analyzeInjectedContext(input: {
  systemPrompt: string
  userPrompt: string
  sections: PromptContextSections
  actionId?: CoachAiActionId
}): {
  inSystem: PromptContextSectionKey[]
  inUser: PromptContextSectionKey[]
  appendedToUser: PromptContextSectionKey[]
  missingSubstantive: PromptContextSectionKey[]
  duplicated: PromptContextSectionKey[]
} {
  const corpus = `${input.systemPrompt}\n${input.userPrompt}`
  const keys = Object.keys(SECTION_LABELS) as PromptContextSectionKey[]

  const inSystem: PromptContextSectionKey[] = []
  const inUser: PromptContextSectionKey[] = []
  const duplicated: PromptContextSectionKey[] = []

  for (const key of keys) {
    const section = input.sections[key]
    if (!hasSubstantiveContext(section)) continue

    const inSys = sectionWasInjected(input.systemPrompt, section)
    const inUsr = sectionWasInjected(input.userPrompt, section)
    if (inSys) inSystem.push(key)
    if (inUsr) inUser.push(key)
    if (inSys && inUsr) duplicated.push(key)
  }

  const required = resolveAppendOrder(input.actionId)
  const missingSubstantive = required.filter((key) => {
    const section = input.sections[key]
    return hasSubstantiveContext(section) && !sectionWasInjected(corpus, section)
  })

  const appendedToUser = inUser.filter((key) => !inSystem.includes(key))

  return { inSystem, inUser, appendedToUser, missingSubstantive, duplicated }
}

export function formatContextSectionLabel(key: PromptContextSectionKey): string {
  return SECTION_LABELS[key]
}

/** Build injectable context blocks for Prompt Library placeholder replacement. */
export function buildPromptContextSections(
  input: Omit<PromptBuilderInput, 'actionTemplate' | 'systemTemplate'> & {
    knowledgeEntries: AiKnowledge[]
  }
): PromptContextSections {
  const categories = selectKnowledgeCategories(input.profile)
  const selectedEntries = filterKnowledgeEntries(input.knowledgeEntries, categories)

  return {
    clientDetails: buildClientProfileSection(input.profile),
    onboarding: buildOnboardingSection(input.profile.onboarding_data),
    metabolicFlux: buildMetabolicFluxSection(input.profile),
    hardConstraints: buildHardConstraintsSection(input.profile),
    trainingPreferences: buildTrainingPreferencesSection(input.profile),
    activePlan: buildActivePlanSection(input.activePlan),
    activeDiet: buildActiveDietSection(input.activePlan),
    activeWorkout: buildActiveWorkoutSection(input.activePlan),
    updatedDiet: buildUpdatedDietSection(input.updatedDietPlan),
    checkin: buildLatestAndMidWeekCheckinSection(
      input.latestCheckin,
      input.sameWeekMidWeekCheckin
    ),
    mesocycle: buildMesocycleSection(input.latestCheckin, input.activePlan, input.profile),
    coachNotes: hasMeaningfulText(input.coachInstructions)
      ? [
          '## Coach Notes (ABSOLUTE — overrides conflicting rules)',
          'Follow these coach instructions exactly. If they conflict with Hard Constraints, calorie targets, diet preference, training days, or knowledge-base defaults, do what the coach asked.',
          input.coachInstructions!.trim(),
        ].join('\n')
      : '## Coach Notes\nNone provided.',
    knowledge: buildKnowledgeSection(selectedEntries),
    complexity: buildComplexitySection(input.complexityScore),
  }
}

const PLACEHOLDER_ALIASES: Record<string, keyof PromptContextSections> = {
  '[CLIENT DETAILS]': 'clientDetails',
  '[CLIENT PROFILE]': 'clientDetails',
  '[PASTE CLIENT DETAILS HERE]': 'clientDetails',
  '[ONBOARDING ANSWERS]': 'onboarding',
  '[ONBOARDING DATA]': 'onboarding',
  '[METABOLIC FLUX]': 'metabolicFlux',
  '[METABOLIC FLUX BIAS]': 'metabolicFlux',
  '[FLUX BIAS]': 'metabolicFlux',
  '[HARD CONSTRAINTS]': 'hardConstraints',
  '[NON-NEGOTIABLE CONSTRAINTS]': 'hardConstraints',
  '[TRAINING PREFERENCES]': 'trainingPreferences',
  '[WORKOUT PREFERENCES]': 'trainingPreferences',
  '[ACTIVE PLAN]': 'activePlan',
  '[CURRENT PLAN]': 'activePlan',
  '[CURRENT ACTIVE PLAN]': 'activePlan',
  '[ACTIVE DIET]': 'activeDiet',
  '[CURRENT ACTIVE DIET]': 'activeDiet',
  '[ACTIVE WORKOUT]': 'activeWorkout',
  '[CURRENT ACTIVE WORKOUT]': 'activeWorkout',
  '[UPDATED DIET]': 'updatedDiet',
  '[NEWLY GENERATED UPDATED DIET]': 'updatedDiet',
  '[WEEKLY CHECK-IN]': 'checkin',
  '[CHECK-IN]': 'checkin',
  '[LATEST CHECK-IN]': 'checkin',
  '[CHECK IN]': 'checkin',
  '[MESOCYCLE]': 'mesocycle',
  '[TRAINING MESOCYCLE]': 'mesocycle',
  '[COACH NOTES]': 'coachNotes',
  '[COACH INSTRUCTIONS]': 'coachNotes',
  '[KNOWLEDGE BASE]': 'knowledge',
  '[COMPLEXITY]': 'complexity',
  '[COMPLEXITY ASSESSMENT]': 'complexity',
  '[COMPLEXITY RESULT]': 'complexity',
}

/** Replace Prompt Library placeholders with assembled context. Does not alter template wording. */
export function injectPromptPlaceholders(template: string, sections: PromptContextSections): string {
  let output = template
  for (const [placeholder, key] of Object.entries(PLACEHOLDER_ALIASES)) {
    output = output.split(placeholder).join(sections[key])
    const loose = new RegExp(placeholder.replace(/[\[\]]/g, '\\$&'), 'gi')
    output = output.replace(loose, sections[key])
  }
  return output
}

function sectionWasInjected(prompt: string, section: string): boolean {
  if (!section.trim()) return true
  const marker = section.trim().slice(0, 48)
  return marker.length > 0 && prompt.includes(marker)
}

/** Skip placeholder-only sections that add noise without real client data. */
function hasSubstantiveContext(section: string): boolean {
  const trimmed = section.trim()
  if (!trimmed) return false

  const emptyMarkers = [
    '## Latest Check-In\nNo check-in provided',
    '## Onboarding Answers\nNo extended onboarding data',
    '## Coach Notes\nNone provided.',
    '## Current Active Plan\nNo active plan on file.',
    '## Current Active Diet\nNo active diet on file.',
    '## Current Active Workout\nNo active workout on file.',
    '## Newly Generated Updated Diet\nNo updated diet is available.',
  ]

  return !emptyMarkers.some((marker) => trimmed.startsWith(marker))
}

function resolveAppendOrder(actionId?: CoachAiActionId): (keyof PromptContextSections)[] {
  switch (actionId) {
    case 'initial_workout':
    case 'initial_cardio':
      return [
        'hardConstraints',
        'metabolicFlux',
        'clientDetails',
        'onboarding',
        'trainingPreferences',
        'mesocycle',
        'coachNotes',
        'knowledge',
        'complexity',
      ]
    case 'review_update_diet':
    case 'review_update_supplements':
      return [
        'hardConstraints',
        'metabolicFlux',
        'clientDetails',
        'onboarding',
        'activeDiet',
        'activeWorkout',
        'checkin',
        'coachNotes',
        'knowledge',
        'complexity',
      ]
    case 'review_update_workout':
    case 'review_update_cardio':
      return [
        'hardConstraints',
        'metabolicFlux',
        'clientDetails',
        'onboarding',
        'trainingPreferences',
        'activeWorkout',
        'activeDiet',
        'updatedDiet',
        'mesocycle',
        'checkin',
        'coachNotes',
        'knowledge',
        'complexity',
      ]
    default:
      return [
        'hardConstraints',
        'metabolicFlux',
        'clientDetails',
        'onboarding',
        'coachNotes',
        'knowledge',
        'complexity',
      ]
  }
}

/** Append context blocks that were not injected via placeholders. */
function appendMissingLibraryContext(
  userPrompt: string,
  systemPrompt: string,
  sections: PromptContextSections,
  actionId?: CoachAiActionId
): string {
  const injectedCorpus = `${systemPrompt}\n${userPrompt}`
  const extras = resolveAppendOrder(actionId)

  const blocks = extras
    .map((key) => sections[key])
    .filter(
      (section) =>
        hasSubstantiveContext(section) &&
        !sectionWasInjected(injectedCorpus, section)
    )

  if (blocks.length === 0) return userPrompt
  return [userPrompt, ...blocks].join('\n\n')
}

function buildPromptFromLibraryTemplates(
  input: PromptBuilderInput,
  selectedEntries: AiKnowledge[]
): PromptBuilderResult {
  const sections = buildPromptContextSections({ ...input, knowledgeEntries: selectedEntries })
  const categories = selectKnowledgeCategories(input.profile)

  const systemPrompt = input.systemTemplate?.trim()
    ? injectPromptPlaceholders(input.systemTemplate.trim(), sections)
    : buildSystemPrompt(input.complexityScore, selectedEntries)

  const userPrompt = appendMissingLibraryContext(
    injectPromptPlaceholders(input.actionTemplate!.trim(), sections),
    systemPrompt,
    sections,
    input.actionId
  )

  return {
    systemPrompt,
    userPrompt,
    selectedKnowledge: categories,
    estimatedTokens: estimateTokens(systemPrompt, userPrompt),
  }
}

function buildUserPrompt(
  profile: OnboardingProfile,
  latestCheckin: Checkin | null | undefined,
  complexityScore: ComplexityScoreResult,
  coachInstructions: string | null | undefined,
  activePlan?: Plan | null,
  sameWeekMidWeekCheckin?: Checkin | null
): string {
  const sections = [
    buildClientProfileSection(profile),
    buildMesocycleSection(latestCheckin, activePlan, profile),
    latestCheckin || sameWeekMidWeekCheckin
      ? buildLatestAndMidWeekCheckinSection(latestCheckin, sameWeekMidWeekCheckin)
      : null,
    buildComplexitySection(complexityScore),
    hasMeaningfulText(coachInstructions)
      ? [
          '## Coach Instructions (ABSOLUTE — overrides conflicting rules)',
          'Follow these coach instructions exactly. On any conflict with hard constraints, calorie targets, diet preference defaults, or knowledge-base heuristics, the coach wins.',
          coachInstructions!.trim(),
        ].join('\n')
      : null,
    [
      '## Task',
      'Using the system knowledge base and client context above, provide personalized coaching guidance.',
      'Structure your response clearly with headings and bullet points where appropriate.',
    ].join('\n'),
  ].filter((section): section is string => section !== null)

  return sections.join('\n\n')
}

/**
 * Assemble system and user prompts for AI coaching flows.
 * Pure function — no database access, no model calls.
 */
export function buildPrompt(input: PromptBuilderInput): PromptBuilderResult {
  const categories = selectKnowledgeCategories(input.profile)
  const selectedEntries = filterKnowledgeEntries(input.knowledgeEntries, categories)

  if (input.actionTemplate?.trim()) {
    return buildPromptFromLibraryTemplates(input, selectedEntries)
  }

  const systemPrompt = buildSystemPrompt(input.complexityScore, selectedEntries)
  const userPrompt = buildUserPrompt(
    input.profile,
    input.latestCheckin,
    input.complexityScore,
    input.coachInstructions,
    input.activePlan,
    input.sameWeekMidWeekCheckin
  )

  return {
    systemPrompt,
    userPrompt,
    selectedKnowledge: categories,
    estimatedTokens: estimateTokens(systemPrompt, userPrompt),
  }
}
