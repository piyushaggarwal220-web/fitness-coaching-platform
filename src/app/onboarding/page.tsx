'use client'

import { brandTitle } from '@/lib/brand'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { IntakeHelpChat } from '@/components/onboarding/IntakeHelpChat'
import { OnboardingReview } from '@/components/onboarding/OnboardingReview'
import { OneQuestionShell } from '@/components/onboarding/OneQuestionShell'
import {
  activeIntakeQuestions,
  firstQuestionForStep,
  questionById,
  questionIndexForId,
  validateIntakeQuestion,
  type IntakeQuestion,
} from '@/lib/onboarding/question-flow'
import { ChipGroup, Field, MultiChipGroup, RadioCards } from '@/components/onboarding/inputs'
import { PlanGoalSelector } from '@/components/onboarding/PlanGoalSelector'
import { CoachPersonalitySelector } from '@/components/onboarding/CoachPersonalitySelector'
import { onboardingStyles as s } from '@/components/onboarding/styles'
import { HeightInput } from '@/components/ui/HeightInput'
import { PhotoSourceControl } from '@/components/ui/PhotoSourceControl'
import { NotificationActivationGate } from '@/components/notifications/PushNotificationActivation'
import { validatePhotoFiles } from '@/lib/photo'
import {
  ACTIVITY_OPTIONS,
  ACNE_OPTIONS,
  authenticateClient,
  clearOnboardingWizardDraft,
  COOKING_OPTIONS,
  DAYS_PER_WEEK_OPTIONS,
  DIET_OPTIONS,
  DIET_VARIETY_OPTIONS,
  emptySavedPhotoUrls,
  EAT_OUT_DAY_OPTIONS,
  EQUIPMENT_OPTIONS,
  FAMILY_DINNER_OPTIONS,
  GYM_STATION_OPTIONS,
  GYM_STATIONS_UNSURE,
  findFirstIncompleteOnboardingStep,
  FLUX_CAPACITY_OPTIONS,
  formFromProfile,
  formatMealTime24,
  GENDER_OPTIONS,
  getOnboardingWizardSteps,
  getResumeStep,
  GOAL_DEADLINE_OPTIONS,
  HAIR_LOSS_OPTIONS,
  INITIAL_ONBOARDING_FORM,
  isOnboardingComplete,
  loadOnboardingWizardDraft,
  markOnboardingJustCompleted,
  MEAL_TIMING_OPTIONS,
  MEDICAL_CONDITION_OPTIONS,
  mergeSavedPhotoUrls,
  MOVEMENT_COMFORT_OPTIONS,
  MOVEMENT_REP_OPTIONS,
  CARDIO_MODE_OPTIONS,
  INCLINE_WALK_AFTER_GYM_OPTIONS,
  SMARTWATCH_OPTIONS,
  NIGHT_SHIFT_OPTIONS,
  formatMedicalConditionNotes,
  parseMedicalConditionNotes,
  toggleMedicalConditionSelection,
  toggleCardioModeSelection,
  movementNeedsRepCount,
  OCCUPATION_OPTIONS,
  YES_NO_OPTIONS,
  YES_NO_SOMETIMES_OPTIONS,
  ONBOARDING_SECTIONS,
  PAIN_OPTIONS,
  PROTEIN_DAYS_OPTIONS,
  proteinDaysNeedWeekdays,
  trainingDaysNeedWeekdays,
  parseTrainingDaysPerWeek,
  allWeekdayValues,
  saveOnboardingProgress,
  saveOnboardingWizardDraft,
  SEXUAL_HEALTH_OPTIONS,
  SLEEP_OPTIONS,
  shouldRequireOnboardingBodyMeasurements,
  STEPS_OPTIONS,
  STRUGGLE_OPTIONS,
  STAPLE_OPTIONS,
  STRESS_OPTIONS,
  TRAINING_LOCATION_OPTIONS,
  TRAINING_OPTIONS,
  TRAINING_DURATION_OPTIONS,
  uploadOnboardingPhoto,
  validateOnboardingStep,
  waitForOnboardingCompletion,
  trainsAtGym,
  WATER_OPTIONS,
  WHO_COOKS_OPTIONS,
  WEEKDAY_OPTIONS,
  WHEY_OPTIONS,
  WORKOUT_DURATION_OPTIONS,
  WORKOUT_TIME_OPTIONS,
  CARDIO_TIME_OPTIONS,
  ONBOARDING_SPLIT_PREFERENCE_OPTIONS,
  WORKOUT_INTENSITY_OPTIONS,
  WORKOUT_VOLUME_OPTIONS,
} from '@/lib/onboarding'
import { isSessionLostMessage, refreshAuthSessionIfExpiring } from '@/lib/session-restore'
import { intakePlanStartError } from '@/lib/client-plan-presence'
import { isDigitalPlanSlug } from '@/lib/payments/plans'
import { isGoalVisibleForGender, resolveGoalPlanTier } from '@/lib/plan-goals'
import { requestComplexityRecalculation } from '@/lib/complexity/client'
import {
  CHUNK_LOAD_USER_MESSAGE,
  isChunkLoadError,
  reloadForNewDeployment,
} from '@/lib/chunk-load-recovery'
import type { OnboardingFormData } from '@/types/database'
import type { SavedPhotoUrls } from '@/lib/onboarding'
import { MeasurementScroller, NumberScroller } from '@/components/ui/MeasurementScroller'

const supabase = createClient()

type PhotoKey = 'front' | 'side' | 'back'
type MealTimingKey = 'breakfast' | 'lunch' | 'dinner' | 'snacks'

const MEAL_TIMING_FIELD: Record<MealTimingKey, keyof OnboardingFormData> = {
  breakfast: 'timing_breakfast',
  lunch: 'timing_lunch',
  dinner: 'timing_dinner',
  snacks: 'timing_snacks',
}

function formatMealTime(value: string): string {
  return formatMealTime24(value)
}

function defaultMealsForTiming(form: OnboardingFormData): MealTimingKey[] {
  const meals: MealTimingKey[] = ['breakfast', 'lunch', 'dinner']
  if (form.snacks.trim() && !/^none$/i.test(form.snacks.trim())) {
    meals.push('snacks')
  }
  return meals
}

/**
 * Questions that validateOnboardingStep only requires for new clients
 * (requireWorkSchoolSchedule / requireFluxCapacity / requirePlateDetail etc.).
 */
const NEW_CLIENT_ONLY_QUESTIONS = new Set([
  'schedule',
  'night_shift',
  'flux',
  'can_squat',
  'squat_reps',
  'can_pushup',
  'pushup_reps',
  'can_pullup',
  'pullup_reps',
  'cardio_modes',
  'incline_walk_after_gym',
  'has_smartwatch',
  'recent_program',
  'diet_variety',
  'staple',
  'who_cooks',
  'eat_out',
  'eat_out_days',
  'morning_drink',
  'family_dinner',
])

function intakeQuestionsFor(
  form: OnboardingFormData,
  requireBodyMeasurements: boolean
): IntakeQuestion[] {
  const questions = activeIntakeQuestions(form)
  return requireBodyMeasurements
    ? questions
    : questions.filter((question) => question.id !== 'measurements')
}

function resolveQuestionIdForStep(
  questions: IntakeQuestion[],
  step: number,
  preferredId?: string | null
): string {
  const preferred = preferredId ? questionById(questions, preferredId) : undefined
  if (preferred && preferred.step === step) return preferred.id
  return firstQuestionForStep(questions, step).id
}

const PHOTO_STEP_WAIT_MS = 25_000

function waitForPhotoUpload<T>(work: Promise<T>, optional: boolean): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(
        new Error(
          optional
            ? 'That photo is taking too long. Skip it and press Continue.'
            : 'That photo is taking too long. Try a smaller photo, or take one with the camera.'
        )
      )
    }, PHOTO_STEP_WAIT_MS)
    work.then(
      (value) => {
        window.clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        window.clearTimeout(timer)
        reject(error)
      }
    )
  })
}

export default function OnboardingPage() {
  const router = useRouter()
  const [step, setStep] = useState(0)
  const [questionId, setQuestionId] = useState<string>('name')
  const [form, setForm] = useState<OnboardingFormData>(INITIAL_ONBOARDING_FORM)
  const [photos, setPhotos] = useState<Record<PhotoKey, File | null>>({
    front: null,
    side: null,
    back: null,
  })
  const [photoUrls, setPhotoUrls] = useState<SavedPhotoUrls>(emptySavedPhotoUrls)
  const [referenceUploading, setReferenceUploading] = useState<string | null>(null)
  const [uploadingPhotos, setUploadingPhotos] = useState<Record<PhotoKey, boolean>>({
    front: false,
    side: false,
    back: false,
  })
  const [photoSlotErrors, setPhotoSlotErrors] = useState<Record<PhotoKey, string | null>>({
    front: null,
    side: null,
    back: null,
  })
  const [userId, setUserId] = useState<string | null>(null)
  const [userEmail, setUserEmail] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [signedOut, setSignedOut] = useState(false)
  const initStarted = useRef(false)
  const [submitting, setSubmitting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [mealsForTiming, setMealsForTiming] = useState<MealTimingKey[]>(['breakfast', 'lunch', 'dinner'])
  const [confirmedMealTimes, setConfirmedMealTimes] = useState<MealTimingKey[]>([])
  const [confirmedScrollers, setConfirmedScrollers] = useState<string[]>([])
  const [requireBodyMeasurements, setRequireBodyMeasurements] = useState(true)
  const [planSlug, setPlanSlug] = useState<string>('3_months')

  const stateRef = useRef({
    userId,
    userEmail,
    step,
    questionId,
    form,
    photoUrls,
    mealsForTiming,
  })
  useEffect(() => {
    stateRef.current = { userId, userEmail, step, questionId, form, photoUrls, mealsForTiming }
  }, [userId, userEmail, step, questionId, form, photoUrls, mealsForTiming])

  useEffect(() => {
    if (initStarted.current) return
    initStarted.current = true
    const init = async () => {
      const result = await authenticateClient(supabase, router, {
        redirectIfOnboarded: true,
        requirePayment: true,
        deferLoginRedirect: true,
        keepPaidClients: true,
      })
      if (!result) return

      if (result.profileError === 'signed_out') {
        setSignedOut(true)
        setLoading(false)
        return
      }

      if (result.profileError) {
        setUserId(result.user.id)
        setUserEmail(result.user.email ?? null)
        const draft = loadOnboardingWizardDraft(result.user.id)
        if (draft != null) {
          setStep(draft.step)
          setQuestionId(
            resolveQuestionIdForStep(
              activeIntakeQuestions(INITIAL_ONBOARDING_FORM),
              draft.step,
              draft.questionId
            )
          )
        }
        if (draft?.photoUrls) setPhotoUrls(mergeSavedPhotoUrls(emptySavedPhotoUrls(), draft.photoUrls))
        setError('Could not load your profile. Please refresh the page.')
        setLoading(false)
        return
      }

      if (result.profile && isOnboardingComplete(result.profile)) {
        clearOnboardingWizardDraft()
        router.replace('/dashboard')
        return
      }

      setUserId(result.user.id)
      setUserEmail(result.user.email ?? null)

      const { data: purchase } = await supabase
        .from('purchases')
        .select('plan_slug, status, created_at')
        .eq('user_id', result.user.id)
        .eq('status', 'captured')
        .not('plan_slug', 'in', '(exercise_library,exercise_videos_monthly)')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()

      const purchaseSlug = purchase?.plan_slug as string | undefined
      // Keep Instant (digital) SKUs as-is so goal UI stays flat — no coaching lock/upgrade path.
      setPlanSlug(
        isDigitalPlanSlug(purchaseSlug)
          ? purchaseSlug
          : resolveGoalPlanTier(purchaseSlug, {
              accessSource: result.profile?.access_source,
            })
      )

      if (result.profile) {
        const needsMeasurements = shouldRequireOnboardingBodyMeasurements(result.profile)
        setRequireBodyMeasurements(needsMeasurements)
        const resumed = formFromProfile(result.profile)
        setForm(resumed)
        const resumeStep = getResumeStep(result.profile, {
          requireBodyMeasurements: needsMeasurements,
        })
        const wizardSteps = getOnboardingWizardSteps(resumed)
        // Mobile camera remounts can restore a later draft step (e.g. photos/review).
        // Never skip past the first incomplete required step (e.g. missing biceps).
        const draft = loadOnboardingWizardDraft(result.user.id)
        let restoredStep = resumeStep
        if (draft != null && wizardSteps.includes(draft.step)) {
          const resumeIdx = wizardSteps.indexOf(resumeStep)
          const draftIdx = wizardSteps.indexOf(draft.step)
          restoredStep = draftIdx <= resumeIdx || resumeIdx < 0 ? draft.step : resumeStep
        }
        const restoredQuestionId = resolveQuestionIdForStep(
          intakeQuestionsFor(resumed, needsMeasurements),
          restoredStep,
          draft?.questionId
        )
        setStep(restoredStep)
        setQuestionId(restoredQuestionId)
        const profilePhotos = {
          front: result.profile.progress_photo_front ?? null,
          side: result.profile.progress_photo_side ?? null,
          back: result.profile.progress_photo_back ?? null,
        }
        const restoredPhotos = mergeSavedPhotoUrls(profilePhotos, draft?.photoUrls)
        setPhotoUrls(restoredPhotos)
        saveOnboardingWizardDraft(result.user.id, restoredStep, restoredPhotos, restoredQuestionId)
        const preConfirmed: string[] = []
        if (resumed.age) preConfirmed.push('age')
        if (resumed.height) preConfirmed.push('height')
        if (resumed.weight) preConfirmed.push('weight')
        if (resumed.chest) preConfirmed.push('chest')
        if (resumed.thigh) preConfirmed.push('thigh')
        if (resumed.navel) preConfirmed.push('navel')
        if (resumed.left_bicep) preConfirmed.push('left_bicep')
        if (resumed.right_bicep) preConfirmed.push('right_bicep')
        if (resumed.monthly_food_budget) preConfirmed.push('monthly_food_budget')
        setConfirmedScrollers(preConfirmed)
        const savedMeals = result.profile.onboarding_data?.eatingPattern?.mealsForTiming
        if (savedMeals && savedMeals.length > 0) {
          setMealsForTiming(savedMeals)
          setConfirmedMealTimes(
            savedMeals.filter((meal) => {
              const timing =
                meal === 'breakfast'
                  ? result.profile!.onboarding_data?.eatingPattern?.timings?.breakfast
                  : meal === 'lunch'
                    ? result.profile!.onboarding_data?.eatingPattern?.timings?.lunch
                    : meal === 'dinner'
                      ? result.profile!.onboarding_data?.eatingPattern?.timings?.dinner
                      : result.profile!.onboarding_data?.eatingPattern?.timings?.snacks
              return Boolean(timing)
            })
          )
        }
      }
      setLoading(false)
    }
    init()
  }, [router])

  useEffect(() => {
    if (!userId) return
    saveOnboardingWizardDraft(userId, step, stateRef.current.photoUrls, questionId)
  }, [userId, step, questionId])

  // Checkpoint wizard position before the OS camera kills this page.
  useEffect(() => {
    const flushDraft = () => {
      const current = stateRef.current
      if (!current.userId) return
      saveOnboardingWizardDraft(current.userId, current.step, current.photoUrls, current.questionId)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushDraft()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', flushDraft)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', flushDraft)
    }
  }, [])

  const updateForm = useCallback((patch: Partial<OnboardingFormData>) => {
    setForm((prev) => ({ ...prev, ...patch }))
    setError('')
    const scrollerKeys = [
      'age',
      'height',
      'weight',
      'chest',
      'thigh',
      'navel',
      'left_bicep',
      'right_bicep',
      'monthly_food_budget',
    ] as const
    const cleared = scrollerKeys.filter((key) => key in patch)
    if (cleared.length > 0) {
      setConfirmedScrollers((prev) => prev.filter((key) => !cleared.includes(key as typeof cleared[number])))
    }
  }, [])

  const confirmScroller = useCallback((key: string) => {
    setConfirmedScrollers((prev) => (prev.includes(key) ? prev : [...prev, key]))
    setError('')
  }, [])

  const persistProgress = useCallback(
    async (nextStep: number, complete = false, nextQuestionId?: string) => {
      if (!userId) return
      setSaving(true)
      try {
        // Photos are normally uploaded as soon as they are selected. Re-upload any
        // leftover local files (e.g. if an earlier upload was interrupted).
        const latest = stateRef.current
        const urls = mergeSavedPhotoUrls(latest.photoUrls)
        if (photos.front) {
          urls.front = await waitForPhotoUpload(
            uploadOnboardingPhoto(supabase, userId, photos.front, 'front'),
            false
          )
        }
        if (photos.side) {
          urls.side = await waitForPhotoUpload(
            uploadOnboardingPhoto(supabase, userId, photos.side, 'side'),
            false
          )
        }
        if (photos.back) {
          urls.back = await waitForPhotoUpload(
            uploadOnboardingPhoto(supabase, userId, photos.back, 'back'),
            false
          )
        }

        await saveOnboardingProgress(supabase, userId, form, {
          email: userEmail,
          step: nextStep,
          photoUrls: urls,
          complete,
          mealsForTiming,
        })

        setPhotoUrls(urls)
        stateRef.current = { ...stateRef.current, photoUrls: urls }
        saveOnboardingWizardDraft(
          userId,
          nextStep,
          urls,
          nextQuestionId ?? stateRef.current.questionId
        )
        if (photos.front || photos.side || photos.back) {
          setPhotos({ front: null, side: null, back: null })
        }
        setSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
      } finally {
        setSaving(false)
      }
    },
    [userId, userEmail, form, photos, mealsForTiming]
  )

  const checkpointBeforeCamera = useCallback(async () => {
    const current = stateRef.current
    if (!current.userId) return
    saveOnboardingWizardDraft(current.userId, current.step, current.photoUrls, current.questionId)
    await refreshAuthSessionIfExpiring(supabase).catch(() => undefined)
    try {
      await saveOnboardingProgress(supabase, current.userId, current.form, {
        email: current.userEmail,
        step: current.step,
        photoUrls: current.photoUrls,
        mealsForTiming: current.mealsForTiming,
      })
      setSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
    } catch {
      // Draft is already in sessionStorage; continue into the camera.
    }
  }, [])

  const handlePhotoChange = useCallback(
    (key: PhotoKey) => (files: File[]) => {
      const file = files[0] ?? null
      if (!file) return
      const validationError = validatePhotoFiles([file])
      if (validationError) {
        setPhotoSlotErrors((prev) => ({ ...prev, [key]: validationError }))
        setError(validationError)
        return
      }
      const current = stateRef.current
      if (!current.userId) {
        setError('Please wait for your session to load, then try the photo again.')
        return
      }

      setPhotos((prev) => ({ ...prev, [key]: file }))
      setPhotoSlotErrors((prev) => ({ ...prev, [key]: null }))
      setError('')
      setUploadingPhotos((prev) => ({ ...prev, [key]: true }))
      saveOnboardingWizardDraft(current.userId, current.step, current.photoUrls, current.questionId)

      void (async () => {
        try {
          // Camera return often happens after the WebView was suspended — refresh auth first.
          await refreshAuthSessionIfExpiring(supabase).catch(() => undefined)
          const path = await waitForPhotoUpload(
            uploadOnboardingPhoto(supabase, current.userId!, file, key),
            false
          )
          // Merge against the live ref so concurrent side/back uploads cannot wipe front.
          const nextUrls = mergeSavedPhotoUrls(stateRef.current.photoUrls, { [key]: path })
          stateRef.current = { ...stateRef.current, photoUrls: nextUrls }
          setPhotoUrls(nextUrls)
          setPhotos((prev) => ({ ...prev, [key]: null }))
          setPhotoSlotErrors((prev) => ({ ...prev, [key]: null }))
          saveOnboardingWizardDraft(
            stateRef.current.userId ?? current.userId!,
            stateRef.current.step,
            nextUrls,
            stateRef.current.questionId
          )
          // Keep profile paths in sync immediately so later steps / resume never miss photos.
          const latest = stateRef.current
          await saveOnboardingProgress(supabase, latest.userId ?? current.userId!, latest.form, {
            email: latest.userEmail,
            step: latest.step,
            photoUrls: nextUrls,
            mealsForTiming: latest.mealsForTiming,
          })
          setSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
        } catch (err) {
          // Stale `/_next/static` hashes after a deploy surface here because the
          // photo compress/upload modules are loaded lazily on first upload.
          if (isChunkLoadError(err) && reloadForNewDeployment('onboarding-photo')) return
          const rawMessage = err instanceof Error ? err.message : ''
          if (isSessionLostMessage(rawMessage)) {
            setSignedOut(true)
            return
          }
          // Keep the local pick so Continue can retry upload from persistProgress.
          const message = isChunkLoadError(err)
            ? CHUNK_LOAD_USER_MESSAGE
            : err instanceof Error
              ? err.message
              : `Could not upload the ${key} photo. Please try again or use “Take photo now”.`
          setPhotoSlotErrors((prev) => ({ ...prev, [key]: message }))
          setError(message)
        } finally {
          setUploadingPhotos((prev) => ({ ...prev, [key]: false }))
        }
      })()
    },
    []
  )

  const handleReferencePhoto = useCallback(
    (slot: 'gym_machine_photo_1' | 'gym_machine_photo_2' | 'thali_photo') => (files: File[]) => {
      const file = files[0]
      if (!file) return
      const validationError = validatePhotoFiles([file])
      if (validationError) {
        setError(validationError)
        return
      }
      const current = stateRef.current
      if (!current.userId) {
        setError('Please wait for your session to load, then try the photo again.')
        return
      }
      const label = slot === 'thali_photo' ? 'thali' : slot === 'gym_machine_photo_1' ? 'machine1' : 'machine2'
      setReferenceUploading(slot)
      setError('')
      void (async () => {
        try {
          await refreshAuthSessionIfExpiring(supabase).catch(() => undefined)
          const path = await waitForPhotoUpload(
            uploadOnboardingPhoto(supabase, current.userId!, file, label),
            true
          )
          const nextForm = { ...stateRef.current.form, [slot]: path }
          stateRef.current = { ...stateRef.current, form: nextForm }
          setForm(nextForm)
          await saveOnboardingProgress(supabase, current.userId!, nextForm, {
            email: current.userEmail,
            step: stateRef.current.step,
            photoUrls: stateRef.current.photoUrls ?? undefined,
            mealsForTiming: stateRef.current.mealsForTiming,
          })
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Could not upload that photo. Please try again.'
          if (isSessionLostMessage(message)) {
            setSignedOut(true)
            return
          }
          setError(message)
        } finally {
          setReferenceUploading(null)
        }
      })()
    },
    [supabase]
  )

  useEffect(() => {
    if (step === 19 && mealsForTiming.length === 0) {
      queueMicrotask(() => setMealsForTiming(defaultMealsForTiming(form)))
    }
  }, [step, form, mealsForTiming.length])

  // Warm the photo compress/upload chunks before the first pick so a mid-flow
  // deploy is less likely to fail the first upload attempt.
  useEffect(() => {
    if (step !== 21 || typeof window === 'undefined') return
    void import('@/lib/photo').catch(() => undefined)
    void import('@/lib/checkin').catch(() => undefined)
    void import('heic2any').catch(() => undefined)
  }, [step])

  // Each step should start at the top; otherwise the previous step's scroll
  // position carries over and new steps open scrolled below the heading.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== document.body) {
      active.blur()
    }
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
  }, [step, questionId])

  const mealTimingContext = { mealsForTiming, confirmedMeals: confirmedMealTimes }
  const stepOptions = {
    requireBodyMeasurements,
    requireWorkSchoolSchedule: requireBodyMeasurements,
    requireNightShift: requireBodyMeasurements,
    requireFluxCapacity: requireBodyMeasurements,
    requireDietVariety: requireBodyMeasurements,
    requireMovementAssessment: requireBodyMeasurements,
    requireGymDetail: requireBodyMeasurements,
    requirePlateDetail: requireBodyMeasurements,
    planSlug,
    requireMultiGoals: true,
  }

  const questionContext = {
    mealsForTiming,
    confirmedMeals: confirmedMealTimes,
    requireBodyMeasurements,
    planSlug,
  }

  const jumpToIncompleteStep = (
    targetStep: number,
    measurementsRequired: boolean = requireBodyMeasurements
  ) => {
    const questions = intakeQuestionsFor(form, measurementsRequired)
    const target =
      questions.find(
        (question) =>
          question.step === targetStep &&
          validateIntakeQuestion(question.id, form, {
            ...questionContext,
            requireBodyMeasurements: measurementsRequired,
            photos,
            savedPhotoUrls: photoUrls,
          }) != null
      ) ?? firstQuestionForStep(questions, targetStep)
    setStep(target.step)
    setQuestionId(target.id)
  }

  const handleNext = async () => {
    const currentPhotos = photos
    let currentPhotoUrls = mergeSavedPhotoUrls(stateRef.current.photoUrls, photoUrls)
    const questions = intakeQuestionsFor(form, requireBodyMeasurements)
    const current = questionById(questions, questionId) ?? firstQuestionForStep(questions, step)

    // If Continue thinks a photo is missing, re-read profile + draft once — mobile
    // remounts can leave React state behind a successful storage upload.
    if (current.id === 'photos' && userId) {
      const missingBefore = validateIntakeQuestion(current.id, form, {
        photos: currentPhotos,
        savedPhotoUrls: currentPhotoUrls,
      })
      if (missingBefore) {
        try {
          const { data: profile } = await supabase
            .from('profiles')
            .select('progress_photo_front, progress_photo_side, progress_photo_back')
            .eq('id', userId)
            .maybeSingle()
          const draft = loadOnboardingWizardDraft(userId)
          currentPhotoUrls = mergeSavedPhotoUrls(
            {
              front: profile?.progress_photo_front ?? null,
              side: profile?.progress_photo_side ?? null,
              back: profile?.progress_photo_back ?? null,
            },
            mergeSavedPhotoUrls(currentPhotoUrls, draft?.photoUrls)
          )
          setPhotoUrls(currentPhotoUrls)
          stateRef.current = { ...stateRef.current, photoUrls: currentPhotoUrls }
          saveOnboardingWizardDraft(userId, step, currentPhotoUrls, current.id)
        } catch {
          // Fall through to the normal validation error.
        }
      }
    }

    const skipQuestionCheck =
      !requireBodyMeasurements && NEW_CLIENT_ONLY_QUESTIONS.has(current.id)
    let validationError = skipQuestionCheck
      ? null
      : validateIntakeQuestion(current.id, form, {
          ...questionContext,
          photos: currentPhotos,
          savedPhotoUrls: currentPhotoUrls,
        })
    const currentIndex = questionIndexForId(questions, current.id)
    const next = questions[Math.min(currentIndex + 1, questions.length - 1)] ?? current
    // Leaving a step: also run the step-level rules (height format, BMI guard)
    // that the server checks on completion.
    if (!validationError && next.step !== current.step) {
      validationError = validateOnboardingStep(
        current.step,
        form,
        currentPhotos,
        currentPhotoUrls,
        mealTimingContext,
        stepOptions
      )
    }
    if (validationError) {
      setError(validationError)
      return
    }
    setError('')
    try {
      await persistProgress(next.step, false, next.id)
      setStep(next.step)
      setQuestionId(next.id)
    } catch (err) {
      if (isChunkLoadError(err) && reloadForNewDeployment('onboarding-next')) return
      const message = err instanceof Error ? err.message : 'Failed to save progress'
      if (isSessionLostMessage(message)) {
        setSignedOut(true)
        return
      }
      setError(isChunkLoadError(err) ? CHUNK_LOAD_USER_MESSAGE : message)
    }
  }

  const handleBack = () => {
    setError('')
    const questions = intakeQuestionsFor(form, requireBodyMeasurements)
    const current = questionById(questions, questionId) ?? firstQuestionForStep(questions, step)
    const currentIndex = questionIndexForId(questions, current.id)
    const prev = questions[Math.max(currentIndex - 1, 0)] ?? current
    setStep(prev.step)
    setQuestionId(prev.id)
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const incomplete = findFirstIncompleteOnboardingStep(
      form,
      photoUrls,
      mealTimingContext,
      stepOptions
    )
    if (incomplete) {
      setError(incomplete.error)
      jumpToIncompleteStep(incomplete.step)
      return
    }
    if (!userId) return

    setSubmitting(true)
    setError('')
    try {
      // Persist the final answers first, but let the authenticated server route
      // own the completion flags and generation queue transition.
      await persistProgress(22)
      const generationResponse = await fetch('/api/onboarding/complete-generation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ termsAccepted: form.terms_accepted }),
      })
      const generationResult = await generationResponse.json()
      if (!generationResponse.ok) {
        const serverError =
          typeof generationResult.error === 'string' ? generationResult.error : ''
        // If server still sees missing answers (e.g. new required tape fields),
        // jump the client to that step so the inputs are visible.
        const incompleteAfterSave = findFirstIncompleteOnboardingStep(
          form,
          photoUrls,
          mealTimingContext,
          stepOptions
        )
        if (incompleteAfterSave) {
          const measurementsMissing = /bicep|chest|thigh|navel|measurement/i.test(
            incompleteAfterSave.error
          )
          if (measurementsMissing) {
            setRequireBodyMeasurements(true)
          }
          setError(serverError || incompleteAfterSave.error)
          jumpToIncompleteStep(
            incompleteAfterSave.step,
            measurementsMissing || requireBodyMeasurements
          )
          setSubmitting(false)
          return
        }
        if (/bicep|chest|thigh|navel|measurement/i.test(serverError)) {
          setRequireBodyMeasurements(true)
          setError(serverError)
          setStep(1)
          setQuestionId('measurements')
          setSubmitting(false)
          return
        }
        throw new Error(intakePlanStartError(serverError))
      }
      await requestComplexityRecalculation({ trigger: 'onboarding_complete' })
      // Wait until the browser can see the server-written completion flag so the
      // dashboard guard does not bounce the client back to these questions.
      await waitForOnboardingCompletion(supabase, userId)
      clearOnboardingWizardDraft()
      markOnboardingJustCompleted()
      router.replace('/dashboard')
    } catch (err) {
      if (isChunkLoadError(err) && reloadForNewDeployment('onboarding-submit')) return
      setError(isChunkLoadError(err) ? CHUNK_LOAD_USER_MESSAGE : err instanceof Error ? err.message : 'Failed to complete onboarding')
      setSubmitting(false)
    }
  }

  const handleEditSection = (targetStep: number) => {
    setError('')
    const target = firstQuestionForStep(
      intakeQuestionsFor(form, requireBodyMeasurements),
      targetStep
    )
    setStep(target.step)
    setQuestionId(target.id)
  }

  if (loading) {
    return <div style={s.loading}>Loading your coaching intake...</div>
  }

  if (signedOut) {
    return (
      <div style={s.page}>
        <div style={s.card}>
          <h1 style={s.title}>Sign in to keep going</h1>
          <p style={s.subtitle}>
            Your sign-in dropped while these questions were open. Answers already saved stay on
            your account. Sign in again and you will return to this intake.
          </p>
          <a href="/login?expired=1&redirect=%2Fonboarding" style={{ ...s.nextBtn, display: 'inline-flex', marginTop: 20, textDecoration: 'none' }}>
            Sign in
          </a>
        </div>
        <IntakeHelpChat section="Sign-in" step={step} userId={userId} />
      </div>
    )
  }

  const questions = intakeQuestionsFor(form, requireBodyMeasurements)
  const currentQuestion = questionById(questions, questionId) ?? firstQuestionForStep(questions, step)
  const questionIndex = questionIndexForId(questions, currentQuestion.id)
  const questionCount = questions.length
  const isReviewQuestion = currentQuestion.id === 'review'
  const progress = ((questionIndex + 1) / questionCount) * 100
  const currentSection = currentQuestion.section
  const photoUploadInFlight =
    uploadingPhotos.front || uploadingPhotos.side || uploadingPhotos.back
  const busy = submitting || saving || photoUploadInFlight

  return (
    <div style={s.page}>
      <NotificationActivationGate />
      <div style={s.card}>
        <div style={s.header}>
          <h1 style={s.title}>{brandTitle('Coaching intake')}</h1>
          <p style={s.subtitle}>
            Basics from checkout are saved. Continue with the details your coach needs for diet,
            workout, cardio, and sleep guidance on the platform.
          </p>
        </div>

        <div style={s.progressMeta}>
          <span>
            Question {questionIndex + 1} of {questionCount} · {currentSection}
          </span>
          {(saving || savedAt) && (
            <span style={s.saved}>{saving ? 'Saving…' : savedAt ? `Saved ${savedAt}` : ''}</span>
          )}
        </div>
        <div style={s.progressBar}>
          <div style={{ ...s.progressFill, width: `${progress}%` }} />
        </div>
        <div style={s.sectionPills}>
          {ONBOARDING_SECTIONS.map((label) => (
            <span
              key={label}
              style={{
                ...s.sectionPill,
                ...(label === currentSection ? s.sectionPillActive : {}),
              }}
            >
              {label}
            </span>
          ))}
        </div>

        <p style={s.progressSavedNotice}>
          You can always come back later — your progress is saved automatically.
        </p>

        <form
          id="onboarding-form"
          style={{ marginTop: 24 }}
          onSubmit={isReviewQuestion ? handleSubmit : (ev) => { ev.preventDefault(); void handleNext() }}
        >
          <OneQuestionShell
            questionKey={currentQuestion.id}
            title={currentQuestion.title}
            hint={currentQuestion.hint}
          >
            {renderQuestionFields(
              currentQuestion.id,
              form,
              updateForm,
              photos,
              photoUrls,
              uploadingPhotos,
              photoSlotErrors,
              handlePhotoChange,
              handleReferencePhoto,
              referenceUploading,
              handleEditSection,
              mealsForTiming,
              setMealsForTiming,
              confirmedMealTimes,
              setConfirmedMealTimes,
              requireBodyMeasurements,
              confirmedScrollers,
              confirmScroller,
              planSlug,
              checkpointBeforeCamera
            )}
          </OneQuestionShell>

          <div style={{ height: error ? 168 : 88 }} />
        </form>
      </div>

      <IntakeHelpChat section={currentSection} step={step} blockedReason={error} userId={userId} />

      <div style={s.fixedActions}>
        <div style={s.actionsInner}>
          {error && (
            <div id="onboarding-step-error" style={{ ...s.error, width: '100%', marginBottom: 0 }}>
              {error}
            </div>
          )}
          {questionIndex > 0 && (
            <button type="button" onClick={handleBack} style={s.backBtn} disabled={busy}>
              Back
            </button>
          )}
          {!isReviewQuestion ? (
            <button
              type="submit"
              form="onboarding-form"
              style={s.nextBtn}
              disabled={busy}
            >
              {photoUploadInFlight ? 'Uploading photos…' : saving ? 'Saving…' : 'Continue'}
            </button>
          ) : (
            <button
              type="submit"
              form="onboarding-form"
              style={s.nextBtn}
              disabled={busy}
            >
              {submitting ? 'Submitting…' : 'Complete intake'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function renderQuestionFields(
  questionId: string,
  form: OnboardingFormData,
  update: (patch: Partial<OnboardingFormData>) => void,
  photos: Record<PhotoKey, File | null>,
  photoUrls: SavedPhotoUrls,
  uploadingPhotos: Record<PhotoKey, boolean>,
  photoSlotErrors: Record<PhotoKey, string | null>,
  onPhotoChange: (key: PhotoKey) => (files: File[]) => void,
  onReferencePhoto: (
    slot: 'gym_machine_photo_1' | 'gym_machine_photo_2' | 'thali_photo'
  ) => (files: File[]) => void,
  referenceUploading: string | null,
  onEditSection: (step: number) => void,
  mealsForTiming: MealTimingKey[],
  setMealsForTiming: (meals: MealTimingKey[]) => void,
  confirmedMealTimes: MealTimingKey[],
  setConfirmedMealTimes: (meals: MealTimingKey[] | ((prev: MealTimingKey[]) => MealTimingKey[])) => void,
  requireBodyMeasurements: boolean,
  confirmedScrollers: string[],
  confirmScroller: (key: string) => void,
  planSlug: string,
  onBeforeCameraOpen: () => void | Promise<void>
) {
  switch (questionId) {
    case 'name':
      return (
        <div style={s.stepContent}>
          <input
            type="text"
            value={form.name}
            onChange={(e) => update({ name: e.target.value })}
            style={s.input}
            autoComplete="name"
            aria-label="Full name"
          />
        </div>
      )

    case 'age':
      return (
        <div style={s.stepContent}>
          <NumberScroller
            label="Age"
            preset="age"
            value={form.age}
            onChange={(age) => update({ age })}
            required
          />
        </div>
      )

    case 'gender':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={GENDER_OPTIONS}
            value={form.gender}
            onChange={(v) => {
              const nextGoals = form.selected_goals.filter((goal) =>
                isGoalVisibleForGender(goal, v)
              )
              update({
                gender: v,
                selected_goals: nextGoals,
                fitness_goal: nextGoals[0] ?? (
                  form.fitness_goal && isGoalVisibleForGender(form.fitness_goal, v)
                    ? form.fitness_goal
                    : ''
                ),
              })
            }}
          />
        </div>
      )

    case 'height':
      return (
        <div style={s.stepContent}>
          <HeightInput
            value={form.height}
            onChange={(height) => update({ height })}
            required
            fieldStyle={s.field}
            inputStyle={s.input}
          />
        </div>
      )

    case 'weight':
      return (
        <div style={s.stepContent}>
          <NumberScroller
            label="Weight"
            preset="weight"
            value={form.weight}
            onChange={(weight) => update({ weight })}
            required
          />
        </div>
      )

    case 'measurements':
      if (!requireBodyMeasurements) {
        return (
          <div style={s.stepContent}>
            <p style={s.stepHint}>
              Tape measurements are not needed here — you already have a plan. Log chest, thigh, and belly at navel on your weekly check-in instead.
            </p>
          </div>
        )
      }
      return (
        <div style={s.stepContent}>
          <p style={s.stepHint}>
            Use a soft tape, whole numbers. Belly = waist at navel. Left and right biceps are flexed.
          </p>
          <div style={{ display: 'grid', gap: 16 }}>
            <MeasurementScroller
              label="Chest"
              kind="chest"
              value={form.chest}
              onChange={(chest) => update({ chest })}
              required
            />
            <MeasurementScroller
              label="Thigh"
              kind="thigh"
              value={form.thigh}
              onChange={(thigh) => update({ thigh })}
              required
            />
            <MeasurementScroller
              label="Belly at navel"
              kind="navel"
              value={form.navel}
              onChange={(navel) => update({ navel })}
              required
            />
            <MeasurementScroller
              label="Left bicep (flexed)"
              kind="bicep"
              value={form.left_bicep}
              onChange={(left_bicep) => update({ left_bicep })}
              required
            />
            <MeasurementScroller
              label="Right bicep (flexed)"
              kind="bicep"
              value={form.right_bicep}
              onChange={(right_bicep) => update({ right_bicep })}
              required
            />
          </div>
        </div>
      )

    case 'goals':
      return (
        <div style={s.stepContent}>
          <PlanGoalSelector
            planSlug={planSlug}
            gender={form.gender}
            bodyType={form.starting_body_type}
            values={form.selected_goals}
            onBodyTypeChange={(starting_body_type) => update({ starting_body_type })}
            onChange={(selected_goals) =>
              update({
                selected_goals,
                fitness_goal: selected_goals[0] ?? '',
              })
            }
          />
        </div>
      )

    case 'coach_style':
      return (
        <div style={s.stepContent}>
          <CoachPersonalitySelector
            values={form.coach_personalities}
            onChange={(coach_personalities) => update({ coach_personalities })}
          />
        </div>
      )

    case 'goal_details':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.goal_details}
            onChange={(e) => update({ goal_details: e.target.value })}
            placeholder="e.g. I want to cut aggressively for a wedding in 10 weeks, then slowly reverse so I don't regain. I've dieted before and rebound — need a structured plan."
            style={s.textarea}
            rows={5}
            aria-label="Goal details"
          />
        </div>
      )

    case 'deadline':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={GOAL_DEADLINE_OPTIONS}
            value={form.goal_deadline}
            onChange={(v) => update({ goal_deadline: v })}
          />
        </div>
      )

    case 'struggle':
      return (
        <div style={s.stepContent}>
          <p style={s.stepHint}>Pick the closest match, then add detail if you like.</p>
          <ChipGroup
            options={STRUGGLE_OPTIONS}
            value={form.biggest_struggle.split('|')[0] ?? ''}
            onChange={(v) => {
              const detail = form.biggest_struggle.includes('|') ? form.biggest_struggle.split('|').slice(1).join('|') : ''
              update({ biggest_struggle: detail ? `${v}|${detail}` : v })
            }}
          />
          <textarea
            value={form.biggest_struggle.includes('|') ? form.biggest_struggle.split('|').slice(1).join('|') : ''}
            onChange={(e) => {
              const chip = form.biggest_struggle.split('|')[0] ?? ''
              const selectedChip = STRUGGLE_OPTIONS.some((o) => o.value === chip) ? chip : ''
              update({ biggest_struggle: selectedChip ? `${selectedChip}|${e.target.value}` : e.target.value })
            }}
            placeholder="Optional — tell your coach more about this…"
            style={{ ...s.textarea, marginTop: 12 }}
            aria-label="Struggle details"
          />
        </div>
      )

    case 'occupation':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={OCCUPATION_OPTIONS} value={form.occupation} onChange={(v) => update({ occupation: v })} />
        </div>
      )

    case 'schedule':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.work_school_schedule}
            onChange={(e) => update({ work_school_schedule: e.target.value })}
            placeholder="e.g. College Mon–Fri 9am–2pm, commute until 3pm. Free evenings after 6. Sundays off."
            rows={5}
            style={s.textarea}
            aria-label="Work, school, or college schedule"
          />
        </div>
      )

    case 'night_shift':
      return (
        <div style={s.stepContent}>
          <p style={s.stepHint}>Night shift means you are at work overnight and sleep during the day.</p>
          <ChipGroup
            options={NIGHT_SHIFT_OPTIONS}
            value={form.night_shift}
            onChange={(v) =>
              update(v === 'yes' || v === 'rotating' ? { night_shift: v } : { night_shift: v, night_shift_hours: '' })
            }
          />
        </div>
      )

    case 'night_shift_hours':
      return (
        <div style={s.stepContent}>
          <p style={s.stepHint}>Include when the shift runs and when you usually sleep.</p>
          <textarea
            value={form.night_shift_hours}
            onChange={(e) => update({ night_shift_hours: e.target.value })}
            placeholder="e.g. 10pm to 6am, Monday to Friday. I sleep 8am to 3pm."
            rows={3}
            style={s.textarea}
            aria-label="Night shift hours"
          />
        </div>
      )

    case 'activity':
      return (
        <div style={s.stepContent}>
          <p style={s.stepHint}>A desk day with little walking is sedentary or lightly active.</p>
          <ChipGroup options={ACTIVITY_OPTIONS} value={form.activity_level} onChange={(v) => update({ activity_level: v })} />
        </div>
      )

    case 'steps':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={STEPS_OPTIONS} value={form.daily_steps} onChange={(v) => update({ daily_steps: v })} />
        </div>
      )

    case 'sleep':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={SLEEP_OPTIONS} value={form.sleep_duration} onChange={(v) => update({ sleep_duration: v })} />
        </div>
      )

    case 'stress':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={STRESS_OPTIONS} value={form.stress_level} onChange={(v) => update({ stress_level: v })} />
        </div>
      )

    case 'water':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={WATER_OPTIONS} value={form.water_intake} onChange={(v) => update({ water_intake: v })} />
        </div>
      )

    case 'flux':
      return (
        <div style={s.stepContent}>
          <p style={s.stepHint}>
            Best results usually come from eating more food while also training and walking more (higher energy in + higher energy out). How hard should we push that for you?
          </p>
          <RadioCards
            name="flux_capacity"
            options={FLUX_CAPACITY_OPTIONS}
            value={form.flux_capacity}
            onChange={(v) => update({ flux_capacity: v })}
          />
        </div>
      )

    case 'train_where':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={TRAINING_LOCATION_OPTIONS} value={form.training_location} onChange={(v) => update({ training_location: v })} />
        </div>
      )

    case 'experience':
      return (
        <div style={s.stepContent}>
          <RadioCards
            name="training_experience"
            options={TRAINING_OPTIONS}
            value={form.training_experience}
            onChange={(v) => update({ training_experience: v })}
          />
        </div>
      )

    case 'train_duration':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={TRAINING_DURATION_OPTIONS}
            value={form.training_duration}
            onChange={(v) => update({ training_duration: v })}
          />
        </div>
      )

    case 'days_week':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={DAYS_PER_WEEK_OPTIONS}
            value={form.training_days_per_week}
            onChange={(v) => {
              const expected = parseTrainingDaysPerWeek(v)
              let nextDays = v === '7' ? allWeekdayValues() : form.training_available_days ?? []
              if (expected && nextDays.length > expected) nextDays = nextDays.slice(0, expected)
              update({
                training_days_per_week: v,
                training_available_days: nextDays,
              })
            }}
          />
        </div>
      )

    case 'train_days':
      return (
        <div style={s.stepContent}>
          {trainingDaysNeedWeekdays(form.training_days_per_week) && (
            <>
              <p style={s.stepHint}>
                Select exactly {form.training_days_per_week} day{form.training_days_per_week === '1' ? '' : 's'}.
              </p>
              <MultiChipGroup
                options={WEEKDAY_OPTIONS}
                values={form.training_available_days ?? []}
                max={parseTrainingDaysPerWeek(form.training_days_per_week) ?? undefined}
                onChange={(training_available_days) => update({ training_available_days })}
              />
            </>
          )}
        </div>
      )

    case 'session_length':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={WORKOUT_DURATION_OPTIONS} value={form.workout_duration} onChange={(v) => update({ workout_duration: v })} />
        </div>
      )

    case 'train_time':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={WORKOUT_TIME_OPTIONS} value={form.preferred_workout_time} onChange={(v) => update({ preferred_workout_time: v })} />
        </div>
      )

    case 'cardio_time':
      return (
        <div style={s.stepContent}>
          <p style={s.stepHint}>
            Elevated heart-rate cardio is brisk work that keeps you breathing hard, on top of your strength training and daily steps.
          </p>
          <ChipGroup options={CARDIO_TIME_OPTIONS} value={form.cardio_time} onChange={(v) => update({ cardio_time: v })} />
        </div>
      )

    case 'cardio_modes':
      return (
        <div style={s.stepContent}>
          <MultiChipGroup
            options={CARDIO_MODE_OPTIONS}
            values={form.cardio_modes}
            onChange={(values) => {
              const added = values.find((value) => !form.cardio_modes.includes(value))
              const removed = form.cardio_modes.find((value) => !values.includes(value))
              const toggled = added ?? removed
              if (!toggled) return
              update({ cardio_modes: toggleCardioModeSelection(form.cardio_modes, toggled) })
            }}
          />
        </div>
      )

    case 'incline_walk_after_gym':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={INCLINE_WALK_AFTER_GYM_OPTIONS}
            value={form.incline_walk_after_gym}
            onChange={(incline_walk_after_gym) => update({ incline_walk_after_gym })}
          />
        </div>
      )

    case 'has_smartwatch':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={SMARTWATCH_OPTIONS}
            value={form.has_smartwatch}
            onChange={(has_smartwatch) => update({ has_smartwatch })}
          />
        </div>
      )

    case 'workout_split':
      return (
        <div style={s.stepContent}>
          <p style={s.stepHint}>
            Not sure? Pick Decide for me — we use upper/lower, or push/pull/legs when you train 3 or 6 days.
          </p>
          <ChipGroup
            options={ONBOARDING_SPLIT_PREFERENCE_OPTIONS}
            value={form.workout_split_preference}
            onChange={(v) => update({ workout_split_preference: v })}
          />
        </div>
      )

    case 'workout_intensity':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={WORKOUT_INTENSITY_OPTIONS}
            value={form.workout_intensity}
            onChange={(v) => update({ workout_intensity: v })}
          />
        </div>
      )

    case 'workout_volume':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={WORKOUT_VOLUME_OPTIONS}
            value={form.workout_volume}
            onChange={(v) => update({ workout_volume: v })}
          />
        </div>
      )

    case 'equipment': {
      const atGym = trainsAtGym(form.training_location)
      const atHome = form.training_location === 'home' || form.training_location === 'both'
      return (
        <div style={s.stepContent}>
          <p style={s.stepHint}>
            {atGym
              ? 'Optional. Tick stations you are sure about, or leave this blank and press Continue. Dumbbell weight and machine photos are optional too.'
              : 'Optional. Select what you have at home, or leave this blank and press Continue.'}
          </p>
          {atHome && (
            <Field label="Home equipment">
              <MultiChipGroup
                options={EQUIPMENT_OPTIONS.filter((option) => option.value !== 'full_gym')}
                values={form.equipment_available}
                onChange={(v) => update({ equipment_available: v })}
              />
            </Field>
          )}
          {atGym && (
            <>
              <Field label="Stations in your gym">
                <MultiChipGroup
                  options={GYM_STATION_OPTIONS}
                  values={form.gym_stations}
                  onChange={(next) => {
                    const turnedUnsureOn =
                      next.includes(GYM_STATIONS_UNSURE) && !form.gym_stations.includes(GYM_STATIONS_UNSURE)
                    const gym_stations = turnedUnsureOn
                      ? [GYM_STATIONS_UNSURE]
                      : next.filter((value) => value !== GYM_STATIONS_UNSURE)
                    update({
                      gym_stations,
                      ...(gym_stations.includes('dumbbells') ? null : { dumbbell_max_kg: '' }),
                    })
                  }}
                />
              </Field>
              {form.gym_stations.includes('dumbbells') && (
                <Field
                  label="Heaviest dumbbell pair you use (kg)"
                  hint="Optional. Example: 20. Leave this blank if you do not know the weight."
                >
                  <input
                    type="text"
                    inputMode="decimal"
                    value={form.dumbbell_max_kg}
                    onChange={(e) => update({ dumbbell_max_kg: e.target.value })}
                    placeholder="Leave blank if you are not sure"
                    style={s.input}
                  />
                </Field>
              )}
              <Field label="Machines that are broken, always taken, or you will not use" hint="Optional">
                <textarea
                  value={form.gym_limits}
                  onChange={(e) => update({ gym_limits: e.target.value })}
                  placeholder="e.g. smith machine is broken, leg press queue is too long"
                  style={s.textarea}
                />
              </Field>
              <Field
                label="A station you cannot name"
                hint="Optional. Write what it looks like, and add one or two photos if that helps."
              >
                <textarea
                  value={form.gym_unnamed_note}
                  onChange={(e) => update({ gym_unnamed_note: e.target.value })}
                  placeholder="e.g. a seated machine with a chest pad and two handles"
                  style={s.textarea}
                />
              </Field>
              <PhotoSourceControl
                label="Photo of an unnamed machine (optional)"
                onFiles={onReferencePhoto('gym_machine_photo_1')}
                selectedText={
                  referenceUploading === 'gym_machine_photo_1'
                    ? 'Uploading…'
                    : form.gym_machine_photo_1
                      ? 'Uploaded — select a new photo to replace.'
                      : undefined
                }
                disabled={referenceUploading != null}
                onBeforeCameraOpen={onBeforeCameraOpen}
              />
              <PhotoSourceControl
                label="Second unnamed machine, if needed (optional)"
                onFiles={onReferencePhoto('gym_machine_photo_2')}
                selectedText={
                  referenceUploading === 'gym_machine_photo_2'
                    ? 'Uploading…'
                    : form.gym_machine_photo_2
                      ? 'Uploaded — select a new photo to replace.'
                      : undefined
                }
                disabled={referenceUploading != null}
                onBeforeCameraOpen={onBeforeCameraOpen}
              />
            </>
          )}
        </div>
      )
    }

    case 'can_squat':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={MOVEMENT_COMFORT_OPTIONS}
            value={form.can_squat}
            onChange={(can_squat) =>
              update({
                can_squat,
                squat_reps: movementNeedsRepCount(can_squat) ? form.squat_reps : '',
              })
            }
          />
        </div>
      )

    case 'squat_reps':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={MOVEMENT_REP_OPTIONS}
            value={form.squat_reps}
            onChange={(squat_reps) => update({ squat_reps })}
          />
        </div>
      )

    case 'can_pushup':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={MOVEMENT_COMFORT_OPTIONS}
            value={form.can_pushup}
            onChange={(can_pushup) =>
              update({
                can_pushup,
                pushup_reps: movementNeedsRepCount(can_pushup) ? form.pushup_reps : '',
              })
            }
          />
        </div>
      )

    case 'pushup_reps':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={MOVEMENT_REP_OPTIONS}
            value={form.pushup_reps}
            onChange={(pushup_reps) => update({ pushup_reps })}
          />
        </div>
      )

    case 'can_pullup':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={MOVEMENT_COMFORT_OPTIONS}
            value={form.can_pullup}
            onChange={(can_pullup) =>
              update({
                can_pullup,
                pullup_reps: movementNeedsRepCount(can_pullup) ? form.pullup_reps : '',
              })
            }
          />
        </div>
      )

    case 'pullup_reps':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={MOVEMENT_REP_OPTIONS}
            value={form.pullup_reps}
            onChange={(pullup_reps) => update({ pullup_reps })}
          />
        </div>
      )

    case 'recent_program':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.recent_program}
            onChange={(e) => update({ recent_program: e.target.value })}
            placeholder='e.g. PPL 4 days/week for 2 months, or "None"'
            style={s.textarea}
            aria-label="Recent workout program"
          />
          <Field label="Favourite exercises" hint="Optional — helps your coach program what you enjoy.">
            <textarea
              value={form.favorite_exercises}
              onChange={(e) => update({ favorite_exercises: e.target.value })}
              placeholder="e.g. squats, lat pulldowns, walking"
              style={s.textarea}
            />
          </Field>
          <Field label="Exercises you dislike or want to avoid" hint="Optional">
            <textarea
              value={form.exercises_disliked}
              onChange={(e) => update({ exercises_disliked: e.target.value })}
              placeholder="e.g. burpees, running"
              style={s.textarea}
            />
          </Field>
        </div>
      )

    case 'injuries':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.injuries}
            onChange={(e) => update({ injuries: e.target.value })}
            placeholder="e.g. old shoulder injury, or None"
            style={s.textarea}
            aria-label="Current or past injuries"
          />
        </div>
      )

    case 'medical': {
      const parsed = parseMedicalConditionNotes(form.medical_notes)
      const showOther = parsed.selected.includes('other') || parsed.other.length > 0
      return (
        <div style={s.stepContent}>
          <MultiChipGroup
            options={MEDICAL_CONDITION_OPTIONS}
            values={parsed.selected}
            onChange={(values) => {
              const added = values.find((value) => !parsed.selected.includes(value))
              const removed = parsed.selected.find((value) => !values.includes(value))
              const toggled = added ?? removed
              if (!toggled) return
              const next = toggleMedicalConditionSelection(parsed.selected, toggled)
              update({
                medical_notes: formatMedicalConditionNotes(
                  next,
                  next.includes('other') ? parsed.other : ''
                ),
              })
            }}
          />
          {showOther && (
            <textarea
              value={parsed.other}
              onChange={(e) =>
                update({
                  medical_notes: formatMedicalConditionNotes(
                    parsed.selected.includes('other')
                      ? parsed.selected
                      : [...parsed.selected.filter((value) => value !== 'none'), 'other'],
                    e.target.value
                  ),
                })
              }
              placeholder="Describe any other condition…"
              style={{ ...s.textarea, marginTop: 12 }}
              aria-label="Other medical conditions"
            />
          )}
        </div>
      )
    }

    case 'acne':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={ACNE_OPTIONS} value={form.acne_status} onChange={(v) => update({ acne_status: v })} />
        </div>
      )

    case 'hair_loss':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={HAIR_LOSS_OPTIONS} value={form.hair_loss_status} onChange={(v) => update({ hair_loss_status: v })} />
        </div>
      )

    case 'sexual_health':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={SEXUAL_HEALTH_OPTIONS} value={form.sexual_health_status} onChange={(v) => update({ sexual_health_status: v })} />
        </div>
      )

    case 'pain':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={PAIN_OPTIONS} value={form.pain_during_exercise} onChange={(v) => update({ pain_during_exercise: v })} />
        </div>
      )

    case 'medications':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.medications}
            onChange={(e) => update({ medications: e.target.value })}
            placeholder="List any medications or write None"
            style={s.textarea}
            aria-label="Current medications"
          />
        </div>
      )

    case 'diet_type':
      return (
        <div style={s.stepContent}>
          <RadioCards
            name="diet_preference"
            options={DIET_OPTIONS}
            value={form.diet_preference}
            onChange={(v) =>
              update({
                diet_preference: v,
                ...(v !== 'non_vegetarian'
                  ? {
                      chicken_days: '',
                      fish_days: '',
                      chicken_allowed_days: [],
                      fish_allowed_days: [],
                    }
                  : null),
                ...(v !== 'eggetarian' && v !== 'non_vegetarian'
                  ? { egg_allowed_days: [] }
                  : null),
              })
            }
          />
        </div>
      )

    case 'diet_variety':
      return (
        <div style={s.stepContent}>
          <p style={s.stepHint}>
            Should your diet chart stay the same each day, mix repeat + variety days, or change every day?
          </p>
          <RadioCards
            name="diet_variety"
            options={DIET_VARIETY_OPTIONS}
            value={form.diet_variety}
            onChange={(v) => update({ diet_variety: v })}
          />
        </div>
      )

    case 'protein_days':
      return (
        <div style={s.stepContent}>
          <Field label="Egg days per week">
            <ChipGroup
              options={PROTEIN_DAYS_OPTIONS}
              value={form.egg_days}
              onChange={(v) =>
                update({
                  egg_days: v,
                  egg_allowed_days: proteinDaysNeedWeekdays(v)
                    ? v === '7'
                      ? allWeekdayValues()
                      : form.egg_allowed_days
                    : [],
                })
              }
            />
          </Field>
          {proteinDaysNeedWeekdays(form.egg_days) &&
            (form.diet_preference === 'eggetarian' || form.diet_preference === 'non_vegetarian') && (
              <Field label="Which days can you eat eggs?" required hint="Select all days that work for you">
                <MultiChipGroup
                  options={WEEKDAY_OPTIONS}
                  values={form.egg_allowed_days}
                  onChange={(egg_allowed_days) => update({ egg_allowed_days })}
                />
              </Field>
            )}
          {form.diet_preference === 'non_vegetarian' && (
            <>
              <Field label="Chicken days per week">
                <ChipGroup
                  options={PROTEIN_DAYS_OPTIONS}
                  value={form.chicken_days}
                  onChange={(v) =>
                    update({
                      chicken_days: v,
                      chicken_allowed_days: proteinDaysNeedWeekdays(v)
                        ? v === '7'
                          ? allWeekdayValues()
                          : form.chicken_allowed_days
                        : [],
                    })
                  }
                />
              </Field>
              {proteinDaysNeedWeekdays(form.chicken_days) && (
                <Field label="Which days can you eat chicken?" required hint="Select all days that work for you">
                  <MultiChipGroup
                    options={WEEKDAY_OPTIONS}
                    values={form.chicken_allowed_days}
                    onChange={(chicken_allowed_days) => update({ chicken_allowed_days })}
                  />
                </Field>
              )}
              <Field label="Fish days per week">
                <ChipGroup
                  options={PROTEIN_DAYS_OPTIONS}
                  value={form.fish_days}
                  onChange={(v) =>
                    update({
                      fish_days: v,
                      fish_allowed_days: proteinDaysNeedWeekdays(v)
                        ? v === '7'
                          ? allWeekdayValues()
                          : form.fish_allowed_days
                        : [],
                    })
                  }
                />
              </Field>
              {proteinDaysNeedWeekdays(form.fish_days) && (
                <Field label="Which days can you eat fish?" required hint="Select all days that work for you">
                  <MultiChipGroup
                    options={WEEKDAY_OPTIONS}
                    values={form.fish_allowed_days}
                    onChange={(fish_allowed_days) => update({ fish_allowed_days })}
                  />
                </Field>
              )}
            </>
          )}
          <Field
            label="Any days or situations where you can’t follow the options above?"
            hint="Optional — e.g. Tue office lunch is veg only, travel on weekends, can’t cook Thu"
          >
            <textarea
              value={form.diet_custom_notes}
              onChange={(e) => update({ diet_custom_notes: e.target.value })}
              rows={3}
              placeholder="Write exceptions here…"
              style={s.textarea}
            />
          </Field>
        </div>
      )

    case 'whey':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={WHEY_OPTIONS} value={form.whey_protein} onChange={(v) => update({ whey_protein: v })} />
        </div>
      )

    case 'allergies':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.food_allergies}
            onChange={(e) => update({ food_allergies: e.target.value })}
            placeholder="e.g. nuts, dairy, gluten"
            style={s.textarea}
            aria-label="Food allergies"
          />
        </div>
      )

    case 'dislikes':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.foods_disliked}
            onChange={(e) => update({ foods_disliked: e.target.value })}
            placeholder="e.g. bitter gourd, mushrooms"
            style={s.textarea}
            aria-label="Foods you dislike"
          />
          <Field
            label="Any previous diets you followed that didn't work?"
            hint="Optional — helps your coach avoid repeating what hasn't worked for you."
          >
            <textarea
              value={form.previous_diets_failed}
              onChange={(e) => update({ previous_diets_failed: e.target.value })}
              placeholder="e.g. keto for 2 months, very low calorie, intermittent fasting only..."
              style={s.textarea}
            />
          </Field>
        </div>
      )

    case 'fruits_liked':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.fruits_liked}
            onChange={(e) => update({ fruits_liked: e.target.value })}
            placeholder="e.g. banana, apple, papaya"
            style={s.textarea}
            aria-label="Fruits you like"
          />
        </div>
      )

    case 'fruits_disliked':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.fruits_disliked}
            onChange={(e) => update({ fruits_disliked: e.target.value })}
            placeholder="e.g. banana, citrus"
            style={s.textarea}
            aria-label="Fruits you do not want"
          />
        </div>
      )

    case 'veg_liked':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.vegetables_liked}
            onChange={(e) => update({ vegetables_liked: e.target.value })}
            placeholder="e.g. bhindi, lauki, beans, cucumber"
            style={s.textarea}
            aria-label="Vegetables you like"
          />
        </div>
      )

    case 'veg_disliked':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.vegetables_disliked}
            onChange={(e) => update({ vegetables_disliked: e.target.value })}
            placeholder="e.g. bitter gourd, brinjal"
            style={s.textarea}
            aria-label="Vegetables you do not want"
          />
        </div>
      )

    case 'oats':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={YES_NO_SOMETIMES_OPTIONS} value={form.oats_ok} onChange={(oats_ok) => update({ oats_ok })} />
        </div>
      )

    case 'dairy':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={YES_NO_SOMETIMES_OPTIONS} value={form.dairy_ok} onChange={(dairy_ok) => update({ dairy_ok })} />
        </div>
      )

    case 'favorites':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.favorite_foods}
            onChange={(e) => update({ favorite_foods: e.target.value })}
            placeholder="Foods you enjoy and eat often"
            style={s.textarea}
            aria-label="Favourite foods"
          />
        </div>
      )

    case 'budget':
      return (
        <div style={s.stepContent}>
          <NumberScroller
            label="Monthly food budget"
            preset="food_budget"
            value={form.monthly_food_budget}
            onChange={(monthly_food_budget) => update({ monthly_food_budget })}
            required
            hint="Type your monthly food budget in rupees."
          />
        </div>
      )

    case 'cooking':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={COOKING_OPTIONS} value={form.cooking_ability} onChange={(v) => update({ cooking_ability: v })} />
        </div>
      )

    case 'breakfast':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.breakfast}
            onChange={(e) => update({ breakfast: e.target.value })}
            placeholder="e.g. 2 slices of bread and chai, or 1 bowl poha"
            style={s.textarea}
            aria-label="Typical breakfast"
          />
        </div>
      )

    case 'lunch':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.lunch}
            onChange={(e) => update({ lunch: e.target.value })}
            placeholder="e.g. 2 rotis, 1 katori dal, and sabzi"
            style={s.textarea}
            aria-label="Typical lunch"
          />
        </div>
      )

    case 'staple':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={STAPLE_OPTIONS} value={form.staple} onChange={(staple) => update({ staple })} />
        </div>
      )

    case 'who_cooks':
      return (
        <div style={s.stepContent}>
          <ChipGroup options={WHO_COOKS_OPTIONS} value={form.who_cooks} onChange={(who_cooks) => update({ who_cooks })} />
        </div>
      )

    case 'eat_out':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={EAT_OUT_DAY_OPTIONS}
            value={form.eat_out_days}
            onChange={(eat_out_days) =>
              update({
                eat_out_days,
                eat_out_weekdays: eat_out_days === '0' ? [] : form.eat_out_weekdays,
              })
            }
          />
        </div>
      )

    case 'eat_out_days':
      return (
        <div style={s.stepContent}>
          <p style={s.stepHint}>
            Select {form.eat_out_days} day{form.eat_out_days === '1' ? '' : 's'}.
          </p>
          <MultiChipGroup
            options={WEEKDAY_OPTIONS}
            values={form.eat_out_weekdays}
            onChange={(eat_out_weekdays) => update({ eat_out_weekdays })}
          />
        </div>
      )

    case 'dinner':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.dinner}
            onChange={(e) => update({ dinner: e.target.value })}
            placeholder="e.g. 1 bowl rice, dal, and sabzi"
            style={s.textarea}
            aria-label="Typical dinner"
          />
        </div>
      )

    case 'snacks':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.snacks}
            onChange={(e) => update({ snacks: e.target.value })}
            placeholder="e.g. chai and 2 biscuits at 5pm, or None"
            style={s.textarea}
            aria-label="Snacks"
          />
        </div>
      )

    case 'morning_drink':
      return (
        <div style={s.stepContent}>
          <p style={s.stepHint}>Include how many cups.</p>
          <textarea
            value={form.morning_drink}
            onChange={(e) => update({ morning_drink: e.target.value })}
            placeholder="e.g. 2 cups chai with milk and sugar"
            style={s.textarea}
            aria-label="Morning drink"
          />
        </div>
      )

    case 'family_dinner':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={FAMILY_DINNER_OPTIONS}
            value={form.family_dinner}
            onChange={(family_dinner) => update({ family_dinner })}
          />
          <PhotoSourceControl
            label="Photo of one normal meal"
            onFiles={onReferencePhoto('thali_photo')}
            selectedText={
              referenceUploading === 'thali_photo'
                ? 'Uploading…'
                : form.thali_photo
                  ? 'Uploaded — select a new photo to replace.'
                  : undefined
            }
            disabled={referenceUploading != null}
            onBeforeCameraOpen={onBeforeCameraOpen}
          />
        </div>
      )

    case 'meal_times':
      return (
        <div style={s.stepContent}>
          <p style={s.stepHint}>Select which meals you want to set times for, enter approximate times, then confirm each one.</p>

          <Field label="Which meals should we time?" required>
            <MultiChipGroup
              options={MEAL_TIMING_OPTIONS}
              values={mealsForTiming}
              onChange={(values) => {
                const next = values as MealTimingKey[]
                setMealsForTiming(next)
                setConfirmedMealTimes((prev) => prev.filter((meal) => next.includes(meal)))
              }}
            />
          </Field>

          {mealsForTiming.includes('breakfast') && (
            <Field label="Breakfast time" required>
              <input
                type="time"
                value={form.timing_breakfast}
                onChange={(e) => {
                  update({ timing_breakfast: e.target.value })
                  setConfirmedMealTimes((prev) => prev.filter((meal) => meal !== 'breakfast'))
                }}
                style={s.input}
              />
            </Field>
          )}
          {mealsForTiming.includes('lunch') && (
            <Field label="Lunch time" required>
              <input
                type="time"
                value={form.timing_lunch}
                onChange={(e) => {
                  update({ timing_lunch: e.target.value })
                  setConfirmedMealTimes((prev) => prev.filter((meal) => meal !== 'lunch'))
                }}
                style={s.input}
              />
            </Field>
          )}
          {mealsForTiming.includes('dinner') && (
            <Field label="Dinner time" required>
              <input
                type="time"
                value={form.timing_dinner}
                onChange={(e) => {
                  update({ timing_dinner: e.target.value })
                  setConfirmedMealTimes((prev) => prev.filter((meal) => meal !== 'dinner'))
                }}
                style={s.input}
              />
            </Field>
          )}
          {mealsForTiming.includes('snacks') && (
            <Field label="Snack time" required>
              <input
                type="time"
                value={form.timing_snacks}
                onChange={(e) => {
                  update({ timing_snacks: e.target.value })
                  setConfirmedMealTimes((prev) => prev.filter((meal) => meal !== 'snacks'))
                }}
                style={s.input}
              />
            </Field>
          )}

          {mealsForTiming.length > 0 && (
            <div>
              <p style={{ ...s.stepHint, marginBottom: 12 }}>Confirm each meal time before continuing.</p>
              <div style={s.timingConfirmList}>
                {mealsForTiming.map((meal) => {
                  const label = MEAL_TIMING_OPTIONS.find((option) => option.value === meal)?.label ?? meal
                  const timeValue = String(form[MEAL_TIMING_FIELD[meal]] ?? '')
                  const confirmed = confirmedMealTimes.includes(meal)
                  return (
                    <div
                      key={meal}
                      style={{ ...s.timingConfirmRow, ...(confirmed ? s.timingConfirmRowDone : {}) }}
                    >
                      <div>
                        <div style={s.timingConfirmLabel}>{label}</div>
                        <div style={s.timingConfirmTime}>{formatMealTime(timeValue)}</div>
                      </div>
                      <button
                        type="button"
                        disabled={!timeValue || confirmed}
                        style={{ ...s.timingConfirmBtn, ...(confirmed ? s.timingConfirmBtnDone : {}) }}
                        onClick={() => {
                          if (!timeValue) return
                          setConfirmedMealTimes((prev) => (prev.includes(meal) ? prev : [...prev, meal]))
                        }}
                      >
                        {confirmed ? 'Confirmed ✓' : 'Confirm time'}
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )

    case 'takes_supplements':
      return (
        <div style={s.stepContent}>
          <ChipGroup
            options={YES_NO_OPTIONS}
            value={form.takes_supplements}
            onChange={(takes_supplements) =>
              update(
                takes_supplements === 'no'
                  ? { takes_supplements, current_supplements: 'None' }
                  : { takes_supplements, current_supplements: form.current_supplements === 'None' ? '' : form.current_supplements }
              )
            }
          />
        </div>
      )

    case 'supplement_list':
      return (
        <div style={s.stepContent}>
          <textarea
            value={form.current_supplements}
            onChange={(e) => update({ current_supplements: e.target.value })}
            placeholder="e.g. creatine 5g, multivitamin, vitamin D 2000 IU"
            style={s.textarea}
            aria-label="Supplements you take"
          />
        </div>
      )

    case 'photos': {
      const photosOptional = form.gender === 'female'
      return (
        <div style={s.stepContent}>
          <div style={s.privacyNotice}>
            Please upload clear upper-body progress photos — front, side, and back. These help your
            coach assess posture, muscle development, and changes over time.
            {' '}
            Form-fitting athletic wear works well; if you are comfortable, shirtless or upper-body
            bare photos give the clearest view for coaching assessment. Choose whatever you are
            comfortable with.
            {' '}
            Your photos are completely private and are never shared or published anywhere without
            your explicit permission. They are used only by your assigned coach to create more
            accurate recommendations.
            {!photosOptional &&
              ' Front, side, and back photos are required. After you submit, your diet and workout show up in My Plan.'}
            {photosOptional && ' Photos are optional for female clients, and you can continue without uploading them.'}
          </div>
          <div style={s.photoGrid}>
            {(['front', 'side', 'back'] as PhotoKey[]).map((key) => {
              const uploading = uploadingPhotos[key]
              const slotError = photoSlotErrors[key]
              const selectedText = uploading
                ? `Uploading ${photos[key]?.name || `${key} photo`}…`
                : photos[key]
                  ? `${photos[key]!.name} selected — tap Continue to finish if upload stalled`
                  : photoUrls[key]
                    ? 'Uploaded — select a new file to replace.'
                    : undefined
              return (
                <div key={key} style={s.field}>
                  <PhotoSourceControl
                    label={`${key.charAt(0).toUpperCase()}${key.slice(1)} photo`}
                    required={!photosOptional}
                    onFiles={onPhotoChange(key)}
                    selectedText={selectedText}
                    disabled={uploading}
                    onBeforeCameraOpen={onBeforeCameraOpen}
                  />
                  {slotError && (
                    <p style={{ ...s.error, marginTop: 8, marginBottom: 0 }} role="alert">
                      {slotError}
                    </p>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )
    }

    case 'review':
      return (
        <OnboardingReview
          form={form}
          photoUrls={photoUrls}
          onEditSection={onEditSection}
          termsAccepted={form.terms_accepted}
          onTermsChange={(accepted) => update({ terms_accepted: accepted })}
        />
      )

    default:
      return null
  }
}
