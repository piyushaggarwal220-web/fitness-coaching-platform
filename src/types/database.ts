export type Coach = {
  id: string
  user_id: string
  name: string | null
  hard_cap: number | null
  last_seen_at?: string | null
  bio?: string | null
  display_photo_path?: string | null
}

export type ClientProfile = {
  id: string
  name: string | null
  email: string | null
  phone?: string | null
  role?: 'client' | 'coach' | 'admin' | 'super_admin' | null
  coach_id: string | null
  fitness_goal: string | null
  onboarding_complete?: boolean | null
  checkin_awaiting: boolean | null
  checkin_overdue: boolean | null
  plan_delivered: boolean | null
  checkin_schedule_started_at?: string | null
  created_at?: string | null
  updated_at?: string | null
  last_seen_at?: string | null
  complexity_score?: number | null
  complexity_tier?: 'low' | 'medium' | 'high' | null
  complexity_previous_score?: number | null
  complexity_score_change?: number | null
  complexity_last_calculated_at?: string | null
}

export type CoachClientDetail = ClientProfile & {
  age: string | number | null
  weight: string | number | null
  height: string | number | null
  training_experience?: string | null
  activity_level?: string | null
  diet_preference?: string | null
  injuries?: string | null
  medical_notes?: string | null
  complexity_previous_score?: number | null
  complexity_last_calculated_at?: string | null
  complexity_input_needs_review?: boolean | null
  complexity_input_review_reasons?: string[] | null
  league_opt_in?: boolean | null
  payment_confirmed?: boolean | null
  access_source?: 'purchase' | 'admin_trial' | 'enrollment_code' | null
  subscription_expires_at?: string | null
  journey_goal?: string | null
  journey_summary?: string | null
  client_goal_details?: string | null
  profile_gallery_paths?: string[] | null
}

/** Structured coaching intake stored in profiles.onboarding_data */
export type OnboardingData = {
  version: 1
  resumeStep: number
  lastSavedAt?: string
  goals?: {
    targetWeight?: string | number | null
    deadline?: string | null
    biggestStruggle?: string | null
    /** weight_gain | skinny_fat | lose_fat_fast */
    startingBodyType?: string | null
    /** Client-selected plan goals (2–4). */
    selectedGoals?: string[] | null
    /** Free-text: what the client wants in their own words (journey / timeline / phases). */
    goalDetails?: string | null
    /** Multi-select coaching tone for AI coach (1–3). */
    coachPersonalities?: string[] | null
    goalSelectionMethod?: 'user' | 'ai'
    aiSelectedGoal?: boolean
    userIndicatedUnsure?: boolean
    inferredGoal?: string | null
  }
  lifestyle?: {
    occupation?: string | null
    workSchoolSchedule?: string | null
    /** no | yes | rotating. Null when the client finished intake before this question existed. */
    nightShift?: string | null
    nightShiftHours?: string | null
    dailySteps?: string | null
    stressLevel?: string | null
    waterIntake?: string | null
    /**
     * Willingness for higher energy-in + higher energy-out coaching.
     * steady | build_up | high_flux
     */
    fluxCapacity?: string | null
    /**
     * Diet variety preference across the week.
     * same_daily | fifty_fifty | different_daily
     */
    dietVariety?: string | null
  }
  measurements?: {
    chest?: string | null
    thigh?: string | null
    navel?: string | null
    /** Flexed left bicep circumference (cm). */
    leftBicep?: string | null
    /** Flexed right bicep circumference (cm). */
    rightBicep?: string | null
  }
  training?: {
    location?: string | null
    /** How long the client has been training consistently. */
    trainingDuration?: string | null
    daysPerWeek?: string | number | null
    /** Weekdays the client can train (e.g. monday). */
    availableDays?: string[] | null
    durationMinutes?: string | null
    preferredTime?: string | null
    /** Time for extra elevated-heart-rate cardio: plenty | limited | none. */
    cardioTime?: string | null
    /** Preferred elevated cardio modes (incline_walk, running, skipping, cycling, …). */
    cardioModes?: string[] | null
    /** yes | no | sometimes — incline walk after lifting when they have gym access. */
    inclineWalkAfterGym?: string | null
    /** yes | no — owns a smartwatch / HR monitor for cardio targets. */
    hasSmartwatch?: string | null
    equipmentAvailable?: string[] | null
    /** Named gym stations the client confirmed are in their gym. */
    gymStations?: string[] | null
    /** Heaviest dumbbell pair they can use, in kg. */
    dumbbellMaxKg?: string | null
    /** Broken, crowded, or refused machines. */
    gymLimits?: string | null
    /** Written description of a station they could not name. */
    gymUnnamedNote?: string | null
    gymMachinePhoto1?: string | null
    gymMachinePhoto2?: string | null
    favoriteExercises?: string | null
    exercisesDisliked?: string | null
    /** yes | with_modification | no */
    canSquat?: string | null
    /** Unbroken squat capacity band when they can squat. */
    squatReps?: string | null
    /** yes | with_modification | no */
    canPushup?: string | null
    /** Unbroken push-up capacity band when they can do push-ups. */
    pushupReps?: string | null
    /** yes | with_modification | no */
    canPullup?: string | null
    /** Unbroken pull-up capacity band when they can do pull-ups. */
    pullupReps?: string | null
    /** Recent or current workout program description (or "None"). */
    recentProgram?: string | null
    /**
     * Preferred workout split for initial programming.
     * system_decide | full_body | upper_lower | ppl
     */
    workoutSplitPreference?: string | null
    /** decide | comfortable | solid | tough. Optional. */
    workoutIntensity?: string | null
    /** decide | shorter | usual | fuller. Optional. */
    workoutVolume?: string | null
  }
  medical?: {
    conditions?: string | null
    painDuringExercise?: string | null
    medications?: string | null
    acne?: string | null
    hairLoss?: string | null
    sexualHealth?: string | null
  }
  diet?: {
    eggDaysPerWeek?: string | null
    chickenDaysPerWeek?: string | null
    fishDaysPerWeek?: string | null
    /** Weekdays the client can eat eggs (e.g. monday). */
    eggAllowedDays?: string[] | null
    /** Weekdays the client can eat chicken. */
    chickenAllowedDays?: string[] | null
    /** Weekdays the client can eat fish. */
    fishAllowedDays?: string[] | null
    wheyProtein?: string | null
    allergies?: string | null
    foodsDisliked?: string | null
    favoriteFoods?: string | null
    fruitsLiked?: string | null
    fruitsDisliked?: string | null
    vegetablesLiked?: string | null
    vegetablesDisliked?: string | null
    /** yes | no | sometimes */
    oatsOk?: string | null
    /** yes | no | sometimes */
    dairyOk?: string | null
    monthlyFoodBudget?: string | null
    cookingAbility?: string | null
    /** Free-text exceptions when chip/weekday options don't fit. */
    customNotes?: string | null
    /** Previous diets that did not work for the client. */
    previousDietsFailed?: string | null
    /** Daily kcal the client set in Smart Coach. Plans use this when it is at least the floor. */
    requestedCalories?: number | null
  }
  eatingPattern?: {
    breakfast?: string | null
    lunch?: string | null
    dinner?: string | null
    snacks?: string | null
    /** rice | roti | both */
    staple?: string | null
    /** Kept for older intakes. New intakes no longer ask hostel/fixed. */
    mealControl?: 'flexible' | 'fixed' | null
    /** self | family | tiffin | pg_hostel | eating_out | mix */
    whoCooks?: string | null
    /** Days per week they eat from a tiffin, canteen, or restaurant. */
    eatOutDays?: string | null
    /** Weekdays those meals fall on. */
    eatOutWeekdays?: string[] | null
    morningDrink?: string | null
    /** yes | sometimes | no — dinner is the shared family plate. */
    familyDinner?: string | null
    /** Region id used to pre-fill foods. Empty when they searched foods directly. */
    foodPlaceId?: string | null
    /** City or region label they picked. */
    foodPlaceLabel?: string | null
    /** home | city */
    foodSetting?: string | null
    /** Food ids they confirmed. This is the plate the plan must use. */
    confirmedFoods?: string[] | null
    /** Optional photo of one normal meal. */
    thaliPhoto?: string | null
    /** Meals the client chose to set times for (wizard step). */
    mealsForTiming?: Array<'breakfast' | 'lunch' | 'dinner' | 'snacks'> | null
    timings?: {
      breakfast?: string | null
      lunch?: string | null
      dinner?: string | null
      snacks?: string | null
    }
  }
  /** This week's fixed PG or hostel mess menu, written or photographed by the client. */
  messMenu?: {
    weekStart?: string | null
    text?: string | null
    photoPath?: string | null
    updatedAt?: string | null
  }
  supplements?: {
    /** yes | no. Null on older intakes that only had a free-text list. */
    takesSupplements?: string | null
    current?: string | null
  }
}

export type Profile = {
  id: string
  name: string | null
  email?: string | null
  phone?: string | null
  role?: 'client' | 'coach' | 'admin' | 'super_admin' | null
  age: string | number | null
  fitness_goal: string | null
  weight: string | number | null
  height: string | number | null
  gender?: string | null
  activity_level?: string | null
  training_experience?: string | null
  diet_preference?: string | null
  injuries?: string | null
  medical_notes?: string | null
  sleep_duration?: string | null
  onboarding_complete?: boolean | null
  onboarding_completed_at?: string | null
  onboarding_data?: OnboardingData | null
  payment_confirmed?: boolean | null
  access_source?: 'purchase' | 'admin_trial' | 'enrollment_code' | null
  subscription_expires_at?: string | null
  progress_photo_front?: string | null
  progress_photo_side?: string | null
  progress_photo_back?: string | null
  terms_accepted_at?: string | null
  created_at?: string | null
  updated_at?: string | null
  coach_id?: string | null
  checkin_awaiting?: boolean | null
  checkin_overdue?: boolean | null
  plan_delivered?: boolean | null
  checkin_schedule_started_at?: string | null
  /** Purchased the supplement protocol add-on, so the document is owed to them. */
  supplement_protocol_entitled?: boolean | null
  anxiety_protocol_entitled?: boolean | null
  face_maxxing_entitled?: boolean | null
  exercise_library_entitled?: boolean | null
  /** human = legacy coach chat; ai = in-app AI coach for new clients. */
  coach_service?: 'human' | 'ai' | null
  /** New Instant buyers must unlock tracker / journey / AI chat. */
  instant_gates_enabled?: boolean | null
  addon_tracker_entitled?: boolean | null
  addon_journey_entitled?: boolean | null
  addon_ai_chat_entitled?: boolean | null
  preferred_call_weekday?: number | null
  preferred_call_hour_ist?: number | null
  marketing_photo_consent_at?: string | null
  marketing_quote_consent_at?: string | null
  complexity_score?: number | null
  complexity_raw_score?: number | null
  complexity_tier?: 'low' | 'medium' | 'high' | null
  complexity_last_calculated_at?: string | null
  complexity_previous_score?: number | null
  complexity_previous_tier?: 'low' | 'medium' | 'high' | null
  complexity_score_change?: number | null
  complexity_input_needs_review?: boolean | null
  complexity_input_review_reasons?: string[] | null
  league_opt_in?: boolean | null
  league_division?: string | null
  avatar_path?: string | null
  profile_settings_edited_at?: string | null
  /** Long-term roadmap set by coach (e.g. fat loss then reverse). */
  journey_goal?: string | null
  /** Current phase summary — updated after coach calls. */
  journey_summary?: string | null
  /** Client-written goal description — onboarding + profile. */
  client_goal_details?: string | null
  /** Gallery paths in avatars bucket ({user_id}/gallery/*). */
  profile_gallery_paths?: string[] | null
}

export type OnboardingProfile = Profile

export type OnboardingFormData = {
  name: string
  age: string
  gender: string
  height: string
  weight: string
  chest: string
  thigh: string
  navel: string
  left_bicep: string
  right_bicep: string
  fitness_goal: string
  /** weight_gain | skinny_fat | lose_fat_fast */
  starting_body_type: string
  /** Multi-select plan goals (2–4). Primary coaching focus is derived for fitness_goal. */
  selected_goals: string[]
  /** Coaching styles for AI coach (1–3). */
  coach_personalities: string[]
  target_weight: string
  goal_deadline: string
  biggest_struggle: string
  /** Client describes goals, timeline, and ideal journey in their own words. */
  goal_details: string
  occupation: string
  work_school_schedule: string
  /** no | yes | rotating */
  night_shift: string
  night_shift_hours: string
  activity_level: string
  daily_steps: string
  sleep_duration: string
  stress_level: string
  water_intake: string
  /** steady | build_up | high_flux — how hard to push food + training together */
  flux_capacity: string
  /** same_daily | fifty_fifty | different_daily */
  diet_variety: string
  training_location: string
  training_experience: string
  training_duration: string
  training_days_per_week: string
  /** Weekdays the client can train (monday–sunday). */
  training_available_days: string[]
  workout_duration: string
  preferred_workout_time: string
  /** Extra elevated cardio time: plenty | limited | none. */
  cardio_time: string
  /** Preferred elevated cardio modes. */
  cardio_modes: string[]
  /** yes | no | sometimes */
  incline_walk_after_gym: string
  /** yes | no */
  has_smartwatch: string
  equipment_available: string[]
  gym_stations: string[]
  dumbbell_max_kg: string
  gym_limits: string
  gym_unnamed_note: string
  gym_machine_photo_1: string
  gym_machine_photo_2: string
  favorite_exercises: string
  exercises_disliked: string
  /** yes | with_modification | no — can comfortably squat */
  can_squat: string
  /** Unbroken squat capacity: 1_5 | 6_10 | 11_20 | 21_30 | 30_plus */
  squat_reps: string
  /** yes | with_modification | no — can comfortably do push-ups */
  can_pushup: string
  pushup_reps: string
  /** yes | with_modification | no — can comfortably do pull-ups */
  can_pullup: string
  pullup_reps: string
  /** Recent workout program description, or "None" */
  recent_program: string
  /**
   * Preferred workout split.
   * system_decide | full_body | upper_lower | ppl
   */
  workout_split_preference: string
  /** decide | comfortable | solid | tough. Optional. */
  workout_intensity: string
  /** decide | shorter | usual | fuller. Optional. */
  workout_volume: string
  injuries: string
  medical_notes: string
  pain_during_exercise: string
  medications: string
  acne_status: string
  hair_loss_status: string
  sexual_health_status: string
  diet_preference: string
  egg_days: string
  chicken_days: string
  fish_days: string
  egg_allowed_days: string[]
  chicken_allowed_days: string[]
  fish_allowed_days: string[]
  whey_protein: string
  food_allergies: string
  foods_disliked: string
  previous_diets_failed: string
  favorite_foods: string
  fruits_liked: string
  fruits_disliked: string
  vegetables_liked: string
  vegetables_disliked: string
  /** yes | no | sometimes */
  oats_ok: string
  /** yes | no | sometimes */
  dairy_ok: string
  diet_custom_notes: string
  monthly_food_budget: string
  cooking_ability: string
  breakfast: string
  lunch: string
  dinner: string
  snacks: string
  staple: string
  who_cooks: string
  /** Kept for older drafts. New intakes leave this empty. */
  meal_control: string
  eat_out_days: string
  eat_out_weekdays: string[]
  morning_drink: string
  family_dinner: string
  /** Region id, or empty when they skipped the place. */
  food_place_id: string
  /** City or region they started from. */
  food_place_label: string
  /** home | city | empty */
  food_setting: string
  /** Confirmed food ids from the Indian plate picker. */
  confirmed_foods: string[]
  thali_photo: string
  timing_breakfast: string
  timing_lunch: string
  timing_dinner: string
  timing_snacks: string
  /** yes | no */
  takes_supplements: string
  current_supplements: string
  terms_accepted: boolean
}

export type Purchase = {
  id: string
  user_id: string | null
  razorpay_payment_id: string
  razorpay_order_id: string
  plan_slug: string
  plan_name: string
  amount_paise: number
  currency: string
  status: string
  customer_email: string
  customer_name: string | null
  customer_phone?: string | null
  refund_policy_version?: string | null
  refund_policy_acknowledged_at?: string | null
  terms_policy_version?: string | null
  policy_acknowledged_at?: string | null
  policy_ack_ip_hash?: string | null
  failure_code?: string | null
  failure_description?: string | null
  refunded_amount_paise?: number
  razorpay_refund_id?: string | null
  refunded_at?: string | null
  subscription_status?: 'active' | 'cancelled' | 'refunded'
  subscription_cancelled_at?: string | null
  meta_purchase_status?: string | null
  meta_purchase_sent_at?: string | null
  meta_purchase_error?: string | null
  claim_token_hash?: string | null
  claim_token_expires_at?: string | null
  claimed_at?: string | null
  /** When set, claim assigns this coach instead of auto-assign. */
  preferred_coach_id?: string | null
  /** Client added the paid supplement protocol at checkout. */
  supplement_addon?: boolean
  /** Portion of amount_paise attributable to the supplement protocol add-on. */
  supplement_addon_paise?: number
  checkout_addon_ids?: string[]
  created_at: string
}

export type SupplementProtocolStatus = 'pending' | 'ready' | 'failed'

/** The paid, personalised supplement protocol document owed to a client. */
export type SupplementProtocol = {
  id: string
  client_id: string
  purchase_id: string | null
  version: number
  status: SupplementProtocolStatus
  content: string | null
  error_message: string | null
  generated_at: string | null
  addon_id?: string
  created_at: string
  updated_at: string
}

export type Workout = {
  id: string
  user_id: string
  name: string
  duration: number
  calories: number | null
  created_at: string
  date?: string
}

export type CoachStats = {
  total: number
  awaiting: number
  overdue: number
  new: number
}

export type ProfileForm = {
  name: string
  age: string
  fitness_goal: string
  weight: string
  height: string
  phone: string
  goal_details: string
}

export type NewWorkoutForm = {
  name: string
  duration: string
  calories: string
  date: string
}

export type ProgressStats = {
  total: number
  totalMinutes: number
  totalCalories: number
  avgDuration: number
}

export type CheckinType = 'mid_week' | 'weekly'

export type Checkin = {
  id: string
  client_id: string
  coach_id: string
  submitted_at: string
  checkin_type: CheckinType
  coaching_week: number | null
  coaching_day: number | null
  due_date: string | null
  due_at: string | null
  weight: number | null
  waist: number | null
  chest: number | null
  thigh: number | null
  navel: number | null
  progress_photo_front: string | null
  progress_photo_side: string | null
  progress_photo_back: string | null
  energy_level: number | null
  hunger_level: number | null
  training_performance: number | null
  adherence_score: number | null
  diet_adherence: number | null
  workout_adherence: number | null
  days_followed_diet: number | null
  days_followed_workout: number | null
  days_followed_sleep: number | null
  days_followed_water: number | null
  days_followed_steps: number | null
  sleep_quality: number | null
  stress_level: number | null
  motivation_level: number | null
  digestion: string | null
  pain_injuries: string | null
  questions_for_coach: string | null
  cardio_completed: string | null
  progress_rating: number | null
  progress_notes: string | null
  adherence_wins: string | null
  adherence_struggles: string | null
  extra_photos: string[] | null
  plan_version: number | null
  notes: string | null
  coach_response: string | null
  reviewed: boolean
  reviewed_at: string | null
  /** When the automated reply is scheduled to go out (26–28 minutes after submission). */
  auto_reply_at: string | null
  /** Set once the automated reply was actually delivered. */
  auto_replied_at: string | null
  /**
   * Weekly: keep | change_system | full_body | upper_lower | ppl
   */
  workout_split_preference: string | null
  /** Weekly: keep | easier | moderate | hard */
  workout_difficulty: string | null
  /** Weekly: decide | comfortable | solid | tough. Optional. */
  workout_intensity?: string | null
  /** Weekly: decide | shorter | usual | fuller. Optional. */
  workout_volume?: string | null
  /** 84-day Sunday check-in: true asks for a new plan, false keeps the current one. */
  wants_plan_update?: boolean | null
}

export type JourneyEntry = {
  id: string
  client_id: string
  checkin_id: string
  entry_date: string
  weight: number | null
  photo_front: string | null
  photo_side: string | null
  photo_back: string | null
  extra_photos: string[] | null
  checkin_summary: string | null
  plan_version: number | null
  created_at: string
}

export type ComplexityScoreHistory = {
  id: string
  client_id: string
  raw_score: number
  display_score: number
  tier: 'low' | 'medium' | 'high'
  previous_raw_score: number | null
  previous_display_score: number | null
  previous_tier: 'low' | 'medium' | 'high' | null
  score_change: number | null
  trigger_source:
    | 'onboarding_complete'
    | 'weekly_checkin'
    | 'profile_edit_client'
    | 'profile_edit_coach'
    | 'profile_edit_admin'
    | 'manual'
  reasoning: string[]
  checkin_id: string | null
  created_at: string
}

export type CheckinWithClient = Checkin & {
  profiles?: Pick<ClientProfile, 'name' | 'email'> | null
}

export type CheckinFormData = {
  weight: string
  waist: string
  energy_level: string
  hunger_level: string
  training_performance: string
  adherence_score: string
  notes: string
}

export type MidWeekCheckinFormData = {
  diet_adherence: string
  workout_adherence: string
  days_followed_diet: string
  days_followed_workout: string
  days_followed_sleep: string
  days_followed_water: string
  days_followed_steps: string
  energy_level: string
  sleep_quality: string
  stress_level: string
  hunger_level: string
  adherence_wins: string
  adherence_struggles: string
  pain_injuries: string
  questions_for_coach: string
  additional_comments: string
}

export type WeeklyCheckinFormData = {
  weight: string
  chest: string
  thigh: string
  navel: string
  diet_adherence: string
  workout_adherence: string
  days_followed_diet: string
  days_followed_workout: string
  days_followed_sleep: string
  days_followed_water: string
  days_followed_steps: string
  energy_level: string
  sleep_quality: string
  stress_level: string
  hunger_level: string
  motivation_level: string
  progress_rating: string
  progress_notes: string
  digestion: string
  pain_injuries: string
  cardio_completed: string
  /** plenty | limited | none. Empty until the client picks one. */
  cardio_time: '' | 'plenty' | 'limited' | 'none'
  additional_notes: string
  /** keep | change_system | full_body | upper_lower | ppl */
  workout_split_preference: string
  /** keep | easier | moderate | hard */
  workout_difficulty: string
  /** decide | comfortable | solid | tough */
  workout_intensity: string
  /** decide | shorter | usual | fuller */
  workout_volume: string
  /** 84-day Sunday check-in: yes asks for a new plan, no keeps the current one. */
  wants_plan_update: '' | 'yes' | 'no'
  /** keep | change — keep current diet vs change the plan. */
  diet_plan_preference: '' | 'keep' | 'change'
  /** same_every_day | mixed | different_every_day */
  diet_day_pattern: '' | 'same_every_day' | 'mixed' | 'different_every_day'
  /** Weekdays that should stay the same when pattern is mixed. */
  diet_same_days: string[]
  /** Weekdays that should vary when pattern is mixed. */
  diet_different_days: string[]
}

export type CoachCheckinResponse = {
  feedback: string
  action_items: string
}

export type Plan = {
  id: string
  client_id: string
  coach_id: string
  title: string
  phase: string | null
  workout_plan: string | null
  nutrition_plan: string | null
  cardio_plan: string | null
  supplement_plan: string | null
  coach_notes: string | null
  version: number
  active: boolean
  delivered_at: string | null
  diet_opened_at?: string | null
  workout_opened_at?: string | null
  updated_at: string
  created_at: string
}

export type PlanWithClient = Plan & {
  profiles?: Pick<ClientProfile, 'name' | 'email'> | null
}

export type PlanFormData = {
  client_id: string
  title: string
  phase: string
  workout_plan: string
  nutrition_plan: string
  cardio_plan: string
  supplement_plan: string
  coach_notes: string
}

export type AiKnowledgeCategory =
  | 'fat_loss'
  | 'muscle_gain'
  | 'recomposition'
  | 'strength'
  | 'nutrition'
  | 'cardio'
  | 'supplements'
  | 'recovery'
  | 'checkins'
  | 'injuries'
  | 'female'
  | 'beginner'
  | 'intermediate'
  | 'advanced'

export type AiKnowledge = {
  id: string
  title: string
  category: AiKnowledgeCategory
  content: string
  version: number
  active: boolean
  created_at: string
  updated_at: string
}

export type CreateAiKnowledgeInput = {
  title: string
  category: AiKnowledgeCategory
  content: string
  version?: number
  active?: boolean
}

export type UpdateAiKnowledgeInput = {
  title?: string
  category?: AiKnowledgeCategory
  content?: string
  version?: number
  active?: boolean
}

export type SupportRequestCategory =
  | 'question'
  | 'diet_update'
  | 'workout_update'
  | 'pain_injury'
  | 'general'
  | 'plan_complaint'
  | 'plan_review'
  | 'platform_feedback'

export type SupportRequestStatus = 'open' | 'claimed' | 'closed'

export type SupportRequestPriority = 'low' | 'normal' | 'high' | 'urgent'

export type SupportSenderType = 'client' | 'coach'

export type SupportRequest = {
  id: string
  client_id: string
  category: SupportRequestCategory
  title: string
  message: string
  status: SupportRequestStatus
  claimed_by: string | null
  claimed_at: string | null
  closed_at: string | null
  priority: SupportRequestPriority
  client_age?: string | null
  client_gender?: string | null
  client_goal?: string | null
  created_at: string
  updated_at: string
}

export type SupportMessage = {
  id: string
  request_id: string
  sender_type: SupportSenderType
  sender_id: string
  message: string
  created_at: string
}

export type SupportRequestWithClient = SupportRequest & {
  profiles?: Pick<Profile, 'name' | 'email' | 'age' | 'gender' | 'fitness_goal'> | null
  coaches?: Pick<Coach, 'name'> | null
}

export type SupportRequestFormData = {
  category: SupportRequestCategory
  title: string
  message: string
  priority: SupportRequestPriority
}

export type AiGenerationLog = {
  id: string
  client_id: string | null
  coach_id: string | null
  action: string
  model: string | null
  prompt_version: string
  latency_ms: number | null
  prompt_tokens: number | null
  completion_tokens: number | null
  retry_count: number
  validation_result: string | null
  success: boolean
  knowledge_refs: string[] | null
  input_cost_usd: number | null
  output_cost_usd: number | null
  total_cost_usd: number | null
  raw_output: unknown | null
  rendered_output: unknown | null
  created_at: string
}

export type PurchaseWithProfile = Purchase & {
  profiles?: Pick<Profile, 'id' | 'name' | 'email' | 'coach_id' | 'onboarding_complete' | 'plan_delivered'> | null
}

export type PurchaseDetail = PurchaseWithProfile & {
  coach?: Pick<Coach, 'id' | 'name'> | null
  plans: Plan[]
  support_requests: SupportRequest[]
  checkins: Checkin[]
  payment_operations: {
    id: string
    operation_type: string
    status: string
    requested_amount_paise: number | null
    razorpay_refund_id: string | null
    reason: string
    error_message: string | null
    created_at: string
    completed_at: string | null
    no_result_claimed?: boolean | null
    evidence_summary?: string | null
    eligibility_decision?: string | null
    eligibility_due_count?: number | null
    eligibility_on_time_count?: number | null
    eligibility_percentage?: number | null
  }[]
  lifecycle_deliveries: {
    id: string
    kind: string
    channel: string
    status: string
    attempt_count: number
    last_error: string | null
    sent_at: string | null
    created_at: string
  }[]
  refund_eligibility: {
    status: 'eligible' | 'ineligible' | 'pending'
    dueCount: number
    onTimeCount: number
    lateCount: number
    missingCount: number
    openWindowCount: number
    percentage: number
    thresholdPercent: number
    evaluatedAt: string
    reason: string
  }
}

export type AiGenerationLogWithRelations = AiGenerationLog & {
  profiles?: Pick<Profile, 'name' | 'email'> | null
  coaches?: Pick<Coach, 'name'> | null
}

export type PlatformNotificationChannel = 'email' | 'in_app' | 'sms'

export type PlatformNotificationStatus = 'draft' | 'scheduled' | 'sent' | 'failed'

export type PlatformNotification = {
  id: string
  template_key: string
  channel: PlatformNotificationChannel
  subject: string | null
  body: string
  status: PlatformNotificationStatus
  recipient_id: string | null
  metadata: Record<string, unknown> | null
  scheduled_at: string | null
  sent_at: string | null
  created_at: string
  updated_at: string
}

export type PromptLibraryCategory =
  | 'system_prompt'
  | 'initial_diet'
  | 'initial_workout'
  | 'initial_workout_home'
  | 'weekly_diet_update'
  | 'weekly_workout_update'
  | 'weekly_workout_update_home'
  | 'mid_week_analysis'
  | 'coach_message'
  | 'future_prompts'

export type PromptVersionStatus = 'draft' | 'published' | 'archived'

export type PromptLibrary = {
  id: string
  slug: string
  name: string
  category: PromptLibraryCategory
  description: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  archived_at: string | null
}

export type PromptLibraryVersion = {
  id: string
  prompt_id: string
  version: number
  status: PromptVersionStatus
  prompt_body: string
  description: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  published_at: string | null
}

export type PromptLibraryListItem = PromptLibrary & {
  current_version: number | null
  list_status: 'draft' | 'published' | 'archived'
  last_version_updated: string | null
  draft_version: PromptLibraryVersion | null
  published_version: PromptLibraryVersion | null
}

export type PromptLibraryWithVersions = PromptLibrary & {
  versions: PromptLibraryVersion[]
  draft_version: PromptLibraryVersion | null
  published_version: PromptLibraryVersion | null
}

export type PromptLibraryFormData = {
  name: string
  slug: string
  category: PromptLibraryCategory
  description: string
  prompt_body: string
}

export type PromptLibraryStats = {
  total: number
  drafts: number
  published: number
  lastUpdated: string | null
}

// ─── Launch sprint types ───

export type RedemptionCode = {
  id: string
  code: string
  plan_slug: string
  duration_months: number
  max_redemptions: number
  remaining_uses: number
  expires_at: string | null
  membership_expires_at: string | null
  member_label: string | null
  is_active: boolean
  is_reusable: boolean
  notes: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export type RedemptionUsage = {
  id: string
  code_id: string
  user_id: string
  redeemed_at: string
}

export type PromoCodeKind = 'discount' | 'referral'
export type PromoDiscountType = 'fixed' | 'percent' | 'plan_fixed'

export type PromoCode = {
  id: string
  code: string
  kind: PromoCodeKind
  discount_type: PromoDiscountType
  discount_paise: number
  discount_percent: number
  plan_discounts_paise: Record<string, number>
  applicable_plans: string[] | null
  first_timer_only: boolean
  max_redemptions: number
  remaining_uses: number
  expires_at: string | null
  is_active: boolean
  referrer_label: string | null
  notes: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  promo_code_usages?: {
    id: string
    customer_email: string
    plan_slug: string
    discount_paise: number
    used_at: string
  }[]
}

export type PromoCodeUsage = {
  id: string
  promo_code_id: string
  purchase_id: string | null
  customer_email: string
  plan_slug: string
  discount_paise: number
  used_at: string
}

export type ConversationStatus = 'connecting' | 'active' | 'closed'
export type MessageType = 'text' | 'image' | 'voice' | 'system'
export type MessageSender = 'client' | 'coach' | 'system'

export type CoachConversation = {
  id: string
  client_id: string
  coach_id: string
  status: ConversationStatus
  unread_by_client: number
  unread_by_coach: number
  last_message_at: string | null
  last_message_preview: string | null
  client_typing_at: string | null
  coach_typing_at: string | null
  created_at: string
  updated_at: string
}

export type ConversationMessage = {
  id: string
  conversation_id: string
  sender_type: MessageSender
  sender_id: string | null
  message_type: MessageType
  content: string | null
  media_url: string | null
  media_duration_seconds: number | null
  read_at: string | null
  created_at: string
}

export type CallRequestStatus =
  | 'requested'
  | 'scheduled'
  | 'completed'
  | 'declined'
  | 'cancelled'

export type CallRequest = {
  id: string
  conversation_id: string
  client_id: string
  coach_id: string
  status: CallRequestStatus
  source?: 'client_requested' | 'weekly_entitlement'
  requested_at: string
  scheduled_for: string | null
  coach_note: string | null
  updated_by: string
  resolved_at: string | null
  created_at: string
  updated_at: string
}

export type NotificationType =
  | 'plan_delivered'
  | 'coach_replied'
  | 'weekly_checkin_reminder'
  | 'mid_week_checkin_reminder'
  | 'tracker_reminder'
  | 'checkin_submitted'
  | 'support_reply'
  | 'coach_assigned'
  | 'welcome'
  | 'progress_milestone'
  | 'unread_chat'
  | 'issue_update'
  | 'plan_available'
  | 'missed_checkin'
  | 'onboarding_reminder'
  | 'photo_reminder'
  | 'membership_expiring'
  | 'membership_expired'
  | 'call_requested'
  | 'call_request_updated'
  | 'initial_plan_draft_ready'
  | 'initial_plan_generation_failed'
  | 'weekly_plan_draft_ready'

export type UserNotification = {
  id: string
  user_id: string
  type: NotificationType
  title: string
  body: string
  read_at: string | null
  action_url: string | null
  metadata: Record<string, unknown> | null
  created_at: string
}

export type IssueStatus = 'open' | 'investigating' | 'resolved' | 'closed'
export type IssueCategory =
  | 'bug'
  | 'feature'
  | 'account'
  | 'billing'
  | 'other'
  | 'plan_complaint'
  | 'plan_review'
  | 'platform_review'

export type IssueTopic = 'plan' | 'tracker' | 'platform'

export type IssueReport = {
  id: string
  client_id: string
  category: IssueCategory | null
  description: string
  screenshot_url: string | null
  system_info: Record<string, unknown> | null
  rating: number | null
  topic: IssueTopic | null
  status: IssueStatus
  admin_notes: string | null
  resolved_at: string | null
  created_at: string
  updated_at: string
}

export type CoachRatingValue = 'very_helpful' | 'helpful' | 'needs_improvement'

export type CoachReplyRating = {
  id: string
  message_id: string
  client_id: string
  coach_id: string
  rating: CoachRatingValue
  comment: string | null
  created_at: string
}
