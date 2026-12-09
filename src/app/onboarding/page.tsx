'use client'

import { brandTitle } from '@/lib/brand'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { IntakeHelpChat } from '@/components/onboarding/IntakeHelpChat'
import { OnboardingReview } from '@/components/onboarding/OnboardingReview'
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
  MEAL_CONTROL_OPTIONS,
  mealsAreFixed,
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
  getSectionForStep,
  getWizardIndexForStep,
  GOAL_DEADLINE_OPTIONS,
  HAIR_LOSS_OPTIONS,
  INITIAL_ONBOARDING_FORM,
  isOnboardingComplete,
  loadOnboardingWizardDraft,
  markOnboardingJustCompleted,
  MEAL_TIMING_OPTIONS,
  mergeSavedPhotoUrls,
  MOVEMENT_COMFORT_OPTIONS,
  NIGHT_SHIFT_OPTIONS,
  OCCUPATION_OPTIONS,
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
    form,
    photoUrls,
    mealsForTiming,
  })
  useEffect(() => {
    stateRef.current = { userId, userEmail, step, form, photoUrls, mealsForTiming }
  }, [userId, userEmail, step, form, photoUrls, mealsForTiming])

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
        if (draft != null) setStep(draft.step)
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
        setStep(restoredStep)
        const profilePhotos = {
          front: result.profile.progress_photo_front ?? null,
          side: result.profile.progress_photo_side ?? null,
          back: result.profile.progress_photo_back ?? null,
        }
        const restoredPhotos = mergeSavedPhotoUrls(profilePhotos, draft?.photoUrls)
        setPhotoUrls(restoredPhotos)
        saveOnboardingWizardDraft(result.user.id, restoredStep, restoredPhotos)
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
    saveOnboardingWizardDraft(userId, step, stateRef.current.photoUrls)
  }, [userId, step])

  // Checkpoint wizard position before the OS camera kills this page.
  useEffect(() => {
    const flushDraft = () => {
      const current = stateRef.current
      if (!current.userId) return
      saveOnboardingWizardDraft(current.userId, current.step, current.photoUrls)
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
    async (nextStep: number, complete = false) => {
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
        saveOnboardingWizardDraft(userId, nextStep, urls)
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
    saveOnboardingWizardDraft(current.userId, current.step, current.photoUrls)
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
      saveOnboardingWizardDraft(current.userId, current.step, current.photoUrls)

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
            nextUrls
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
  }, [step])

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

  const handleNext = async () => {
    let currentPhotos = photos
    let currentPhotoUrls = mergeSavedPhotoUrls(stateRef.current.photoUrls, photoUrls)

    // If Continue thinks a photo is missing, re-read profile + draft once — mobile
    // remounts can leave React state behind a successful storage upload.
    if (step === 21 && userId) {
      const missingBefore = validateOnboardingStep(
        step,
        form,
        currentPhotos,
        currentPhotoUrls,
        mealTimingContext,
        stepOptions
      )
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
          saveOnboardingWizardDraft(userId, step, currentPhotoUrls)
        } catch {
          // Fall through to the normal validation error.
        }
      }
    }

    const validationError = validateOnboardingStep(
      step,
      form,
      currentPhotos,
      currentPhotoUrls,
      mealTimingContext,
      stepOptions
    )
    if (validationError) {
      setError(validationError)
      return
    }
    setError('')
    const wizardSteps = getOnboardingWizardSteps(form)
    let wizardIndex = wizardSteps.indexOf(step)
    if (wizardIndex < 0) {
      // Left the day-1 path (e.g. review edit) — rejoin at the next must-have screen.
      const rejoined = wizardSteps.find((s) => s > step) ?? wizardSteps[wizardSteps.length - 1] ?? 22
      try {
        await persistProgress(rejoined)
        setStep(rejoined)
      } catch (err) {
        if (isChunkLoadError(err) && reloadForNewDeployment('onboarding-next')) return
        const message = err instanceof Error ? err.message : 'Failed to save progress'
        if (isSessionLostMessage(message)) {
          setSignedOut(true)
          return
        }
        setError(isChunkLoadError(err) ? CHUNK_LOAD_USER_MESSAGE : message)
      }
      return
    }
    const nextStep = wizardSteps[Math.min(wizardIndex + 1, wizardSteps.length - 1)] ?? step
    try {
      await persistProgress(nextStep)
      setStep(nextStep)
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
    const wizardSteps = getOnboardingWizardSteps(form)
    const wizardIndex = wizardSteps.indexOf(step)
    if (wizardIndex < 0) {
      const prev = [...wizardSteps].reverse().find((s) => s < step) ?? wizardSteps[0] ?? 0
      setStep(prev)
      return
    }
    const prevStep = wizardSteps[Math.max(wizardIndex - 1, 0)] ?? 0
    setStep(prevStep)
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
      setStep(incomplete.step)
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
          if (/bicep|chest|thigh|navel|measurement/i.test(incompleteAfterSave.error)) {
            setRequireBodyMeasurements(true)
          }
          setError(serverError || incompleteAfterSave.error)
          setStep(incompleteAfterSave.step)
          setSubmitting(false)
          return
        }
        if (/bicep|chest|thigh|navel|measurement/i.test(serverError)) {
          setRequireBodyMeasurements(true)
          setError(serverError)
          setStep(1)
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
    setStep(targetStep)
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

  const wizardSteps = getOnboardingWizardSteps(form)
  const wizardIndex = getWizardIndexForStep(step, wizardSteps)
  const wizardCount = wizardSteps.length
  const isLastWizardStep = step === 22 || wizardIndex >= wizardCount - 1
  const progress = ((wizardIndex + 1) / wizardCount) * 100
  const currentSection = getSectionForStep(step)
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
            Step {wizardIndex + 1} of {wizardCount} · {currentSection}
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
          onSubmit={isLastWizardStep ? handleSubmit : (ev) => { ev.preventDefault(); void handleNext() }}
        >
          {renderStep(
            step,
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
          {wizardIndex > 0 && (
            <button type="button" onClick={handleBack} style={s.backBtn} disabled={busy}>
              Back
            </button>
          )}
          {!isLastWizardStep ? (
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

function renderStep(
  step: number,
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
  switch (step) {
    case 0:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Basic information</h2>
          <p style={s.stepHint}>Let&apos;s start with the essentials.</p>
          <Field label="Full name" required>
            <input
              type="text"
              value={form.name}
              onChange={(e) => update({ name: e.target.value })}
              style={s.input}
              autoComplete="name"
            />
          </Field>
          <NumberScroller
            label="Age"
            preset="age"
            value={form.age}
            onChange={(age) => update({ age })}
            required
          />
        </div>
      )

    case 1:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>About you</h2>
          <p style={s.stepHint}>
            Include height, weight, and tape measurements (chest, thigh, belly, and both flexed biceps).
          </p>
          <Field label="Gender" required>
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
          </Field>
          <div style={{ display: 'grid', gap: 12 }}>
            <HeightInput
              value={form.height}
              onChange={(height) => update({ height })}
              required
              fieldStyle={s.field}
              inputStyle={s.input}
            />
            <NumberScroller
              label="Weight"
              preset="weight"
              value={form.weight}
              onChange={(weight) => update({ weight })}
              required
            />
            {requireBodyMeasurements ? (
              <Field
                label="Body measurements"
                required
                hint="Type each soft-tape reading in cm (whole numbers). Belly = waist at navel. Left and right biceps are flexed."
              >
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
              </Field>
            ) : (
              <p style={s.stepHint}>
                Tape measurements are not needed here — you already have a plan. Log chest, thigh, and belly at navel on your weekly check-in instead.
              </p>
            )}
          </div>
        </div>
      )

    case 2:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Your goals</h2>
          <Field label="What do you want to achieve?" required>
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
            <CoachPersonalitySelector
              values={form.coach_personalities}
              onChange={(coach_personalities) => update({ coach_personalities })}
            />
          </Field>
          <Field
            label="Describe your goals in detail"
            hint="Optional but helps your coach plan the right journey — timeline, events, fat loss vs muscle, reverse diet, etc."
          >
            <textarea
              value={form.goal_details}
              onChange={(e) => update({ goal_details: e.target.value })}
              placeholder="e.g. I want to cut aggressively for a wedding in 10 weeks, then slowly reverse so I don't regain. I've dieted before and rebound — need a structured plan."
              style={s.textarea}
              rows={5}
            />
          </Field>
        </div>
      )

    case 3:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Goal timeline</h2>
          <Field label="Target deadline" required>
            <ChipGroup
              options={GOAL_DEADLINE_OPTIONS}
              value={form.goal_deadline}
              onChange={(v) => update({ goal_deadline: v })}
            />
          </Field>
          <Field label="Biggest struggle right now" required hint="Pick the closest match, then add detail if you like.">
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
            />
          </Field>
        </div>
      )

    case 4:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Daily life</h2>
          <Field label="Occupation" required>
            <ChipGroup options={OCCUPATION_OPTIONS} value={form.occupation} onChange={(v) => update({ occupation: v })} />
          </Field>
          <Field
            label="Work, school, or college schedule"
            required
            hint="Tell us your typical day — class timings, office hours, shifts, commute, or free days."
          >
            <textarea
              value={form.work_school_schedule}
              onChange={(e) => update({ work_school_schedule: e.target.value })}
              placeholder="e.g. College Mon–Fri 9am–2pm, commute until 3pm. Free evenings after 6. Sundays off."
              rows={5}
              style={s.textarea}
            />
          </Field>
          <Field
            label="Do you work a night shift?"
            required
            hint="Night shift means you are at work overnight and sleep during the day."
          >
            <ChipGroup
              options={NIGHT_SHIFT_OPTIONS}
              value={form.night_shift}
              onChange={(v) =>
                update(v === 'yes' || v === 'rotating' ? { night_shift: v } : { night_shift: v, night_shift_hours: '' })
              }
            />
          </Field>
          {form.night_shift === 'yes' || form.night_shift === 'rotating' ? (
            <Field label="Night shift hours" required hint="Include when the shift runs and when you usually sleep.">
              <textarea
                value={form.night_shift_hours}
                onChange={(e) => update({ night_shift_hours: e.target.value })}
                placeholder="e.g. 10pm to 6am, Monday to Friday. I sleep 8am to 3pm."
                rows={3}
                style={s.textarea}
              />
            </Field>
          ) : null}
          <Field label="Daily activity level" required>
            <ChipGroup options={ACTIVITY_OPTIONS} value={form.activity_level} onChange={(v) => update({ activity_level: v })} />
          </Field>
        </div>
      )

    case 5:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Movement & sleep</h2>
          <Field label="Daily steps (estimate)" required>
            <ChipGroup options={STEPS_OPTIONS} value={form.daily_steps} onChange={(v) => update({ daily_steps: v })} />
          </Field>
          <Field label="Sleep duration" required>
            <ChipGroup options={SLEEP_OPTIONS} value={form.sleep_duration} onChange={(v) => update({ sleep_duration: v })} />
          </Field>
        </div>
      )

    case 6:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Recovery habits</h2>
          <Field label="Stress level" required>
            <ChipGroup options={STRESS_OPTIONS} value={form.stress_level} onChange={(v) => update({ stress_level: v })} />
          </Field>
          <Field label="Water intake per day" required>
            <ChipGroup options={WATER_OPTIONS} value={form.water_intake} onChange={(v) => update({ water_intake: v })} />
          </Field>
          <Field
            label="Food + training push"
            required
            hint="Best results usually come from eating more food while also training and walking more (higher energy in + higher energy out). How hard should we push that for you?"
          >
            <RadioCards
              name="flux_capacity"
              options={FLUX_CAPACITY_OPTIONS}
              value={form.flux_capacity}
              onChange={(v) => update({ flux_capacity: v })}
            />
          </Field>
        </div>
      )

    case 7:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Training setup</h2>
          <Field label="Where do you train?" required>
            <ChipGroup options={TRAINING_LOCATION_OPTIONS} value={form.training_location} onChange={(v) => update({ training_location: v })} />
          </Field>
          <Field label="Training experience" required>
            <RadioCards
              name="training_experience"
              options={TRAINING_OPTIONS}
              value={form.training_experience}
              onChange={(v) => update({ training_experience: v })}
            />
          </Field>
          <Field label="How long have you been training?" required>
            <ChipGroup
              options={TRAINING_DURATION_OPTIONS}
              value={form.training_duration}
              onChange={(v) => update({ training_duration: v })}
            />
          </Field>
          <Field
            label="Daily activity outside the workout"
            required
            hint="A desk day with little walking is sedentary or lightly active."
          >
            <ChipGroup
              options={ACTIVITY_OPTIONS}
              value={form.activity_level}
              onChange={(v) => update({ activity_level: v })}
            />
          </Field>
        </div>
      )

    case 8:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Training schedule</h2>
          <Field label="Days available per week" required>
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
          </Field>
          {trainingDaysNeedWeekdays(form.training_days_per_week) && (
            <Field
              label="Which days can you train?"
              required
              hint={`Select exactly ${form.training_days_per_week} day${form.training_days_per_week === '1' ? '' : 's'}`}
            >
              <MultiChipGroup
                options={WEEKDAY_OPTIONS}
                values={form.training_available_days ?? []}
                max={parseTrainingDaysPerWeek(form.training_days_per_week) ?? undefined}
                onChange={(training_available_days) => update({ training_available_days })}
              />
            </Field>
          )}
          <Field label="Workout duration" required>
            <ChipGroup options={WORKOUT_DURATION_OPTIONS} value={form.workout_duration} onChange={(v) => update({ workout_duration: v })} />
          </Field>
          <Field label="Preferred workout time" required>
            <ChipGroup options={WORKOUT_TIME_OPTIONS} value={form.preferred_workout_time} onChange={(v) => update({ preferred_workout_time: v })} />
          </Field>
          <Field
            label="How much time can you give to extra cardio?"
            hint="Extra cardio is on top of your strength training and daily steps. Pick what you can keep up every week, not your best week."
            required
          >
            <ChipGroup options={CARDIO_TIME_OPTIONS} value={form.cardio_time} onChange={(v) => update({ cardio_time: v })} />
          </Field>
          <Field
            label="How hard should each set feel?"
            hint="Optional. Decide for me matches your experience."
          >
            <ChipGroup
              options={WORKOUT_INTENSITY_OPTIONS}
              value={form.workout_intensity}
              onChange={(v) => update({ workout_intensity: v })}
            />
          </Field>
          <Field
            label="How much work in each session?"
            hint="Optional. This is the number of sets, not how heavy they feel."
          >
            <ChipGroup
              options={WORKOUT_VOLUME_OPTIONS}
              value={form.workout_volume}
              onChange={(v) => update({ workout_volume: v })}
            />
          </Field>
          <Field
            label="Workout split preference"
            required
            hint="Not sure? Pick Decide for me — we use upper/lower, or push/pull/legs when you train 3 or 6 days."
          >
            <ChipGroup
              options={ONBOARDING_SPLIT_PREFERENCE_OPTIONS}
              value={form.workout_split_preference}
              onChange={(v) => update({ workout_split_preference: v })}
            />
          </Field>
        </div>
      )

    case 9: {
      const atGym = trainsAtGym(form.training_location)
      const atHome = form.training_location === 'home' || form.training_location === 'both'
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>{atGym && !atHome ? 'Your gym' : 'Equipment'}</h2>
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

    case 10:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Movement & recent training</h2>
          <p style={s.stepHint}>
            These help your coach choose the right starting point and avoid movements that cause problems.
          </p>
          <Field label="Can you comfortably perform squats?" required>
            <ChipGroup
              options={MOVEMENT_COMFORT_OPTIONS}
              value={form.can_squat}
              onChange={(v) => update({ can_squat: v })}
            />
          </Field>
          <Field label="Can you comfortably perform push-ups?" required>
            <ChipGroup
              options={MOVEMENT_COMFORT_OPTIONS}
              value={form.can_pushup}
              onChange={(v) => update({ can_pushup: v })}
            />
          </Field>
          <Field label="Can you comfortably perform pull-ups?" required>
            <ChipGroup
              options={MOVEMENT_COMFORT_OPTIONS}
              value={form.can_pullup}
              onChange={(v) => update({ can_pullup: v })}
            />
          </Field>
          <Field
            label="Have you been following any workout program recently?"
            required
            hint='Briefly describe it, or write "None".'
          >
            <textarea
              value={form.recent_program}
              onChange={(e) => update({ recent_program: e.target.value })}
              placeholder='e.g. PPL 4 days/week for 2 months, or "None"'
              style={s.textarea}
            />
          </Field>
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

    case 11:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Medical background</h2>
          <Field label="Current or past injuries" required>
            <textarea
              value={form.injuries}
              onChange={(e) => update({ injuries: e.target.value })}
              placeholder="e.g. old shoulder injury, or None"
              style={s.textarea}
            />
          </Field>
          <Field label="Medical conditions" hint="Optional — diabetes, thyroid, PCOS, etc.">
            <textarea
              value={form.medical_notes}
              onChange={(e) => update({ medical_notes: e.target.value })}
              style={s.textarea}
            />
          </Field>
          <Field label="Acne" required>
            <ChipGroup options={ACNE_OPTIONS} value={form.acne_status} onChange={(v) => update({ acne_status: v })} />
          </Field>
          <Field label="Hair loss" required>
            <ChipGroup options={HAIR_LOSS_OPTIONS} value={form.hair_loss_status} onChange={(v) => update({ hair_loss_status: v })} />
          </Field>
          <Field label="Sexual health" required>
            <ChipGroup options={SEXUAL_HEALTH_OPTIONS} value={form.sexual_health_status} onChange={(v) => update({ sexual_health_status: v })} />
          </Field>
        </div>
      )

    case 12:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Health & medications</h2>
          <Field label="Pain during exercise?" required>
            <ChipGroup options={PAIN_OPTIONS} value={form.pain_during_exercise} onChange={(v) => update({ pain_during_exercise: v })} />
          </Field>
          <Field label="Current medications" hint="Optional">
            <textarea
              value={form.medications}
              onChange={(e) => update({ medications: e.target.value })}
              placeholder="List any medications or write None"
              style={s.textarea}
            />
          </Field>
        </div>
      )

    case 13:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Diet type</h2>
          <Field label="Which best describes your diet?" required>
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
          </Field>
          <Field
            label="Meal variety across the week"
            required
            hint="Should your diet chart stay the same each day, mix repeat + variety days, or change every day?"
          >
            <RadioCards
              name="diet_variety"
              options={DIET_VARIETY_OPTIONS}
              value={form.diet_variety}
              onChange={(v) => update({ diet_variety: v })}
            />
          </Field>
        </div>
      )

    case 14:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Protein sources</h2>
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
          <Field label="Do you use whey protein?" required>
            <ChipGroup options={WHEY_OPTIONS} value={form.whey_protein} onChange={(v) => update({ whey_protein: v })} />
          </Field>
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

    case 15:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Food preferences</h2>
          <Field label="Allergies" hint="Optional">
            <textarea
              value={form.food_allergies}
              onChange={(e) => update({ food_allergies: e.target.value })}
              placeholder="e.g. nuts, dairy, gluten"
              style={s.textarea}
            />
          </Field>
          <Field label="Foods you dislike" hint="Optional">
            <textarea
              value={form.foods_disliked}
              onChange={(e) => update({ foods_disliked: e.target.value })}
              style={s.textarea}
            />
          </Field>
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

    case 16:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Budget & cooking</h2>
          <Field label="Favourite foods" hint="Optional">
            <textarea
              value={form.favorite_foods}
              onChange={(e) => update({ favorite_foods: e.target.value })}
              placeholder="Foods you enjoy and eat often"
              style={s.textarea}
            />
          </Field>
          <NumberScroller
            label="Monthly food budget"
            preset="food_budget"
            value={form.monthly_food_budget}
            onChange={(monthly_food_budget) => update({ monthly_food_budget })}
            required
            hint="Type your monthly food budget in rupees."
          />
          <Field label="Cooking ability" required>
            <ChipGroup options={COOKING_OPTIONS} value={form.cooking_ability} onChange={(v) => update({ cooking_ability: v })} />
          </Field>
        </div>
      )

    case 17:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>What you eat now</h2>
          <Field
            label="Can you change breakfast, lunch, and dinner?"
            required
            hint="Hostel, PG, dorm, and mess meals stay as they are served."
          >
            <RadioCards
              name="meal_control"
              options={MEAL_CONTROL_OPTIONS}
              value={form.meal_control}
              onChange={(meal_control) =>
                update(
                  mealsAreFixed(meal_control)
                    ? { meal_control, who_cooks: 'pg_hostel', family_dinner: 'no' }
                    : {
                        meal_control,
                        who_cooks: form.who_cooks === 'pg_hostel' ? '' : form.who_cooks,
                        family_dinner: '',
                      }
                )
              }
            />
          </Field>
          <Field
            label={mealsAreFixed(form.meal_control) ? 'Breakfast that is served' : 'Typical breakfast'}
            required
            hint={
              mealsAreFixed(form.meal_control)
                ? 'Write the meal as it is served. Do not change it into a different plate.'
                : 'Include the usual amount, such as 2 rotis or 1 bowl.'
            }
          >
            <textarea
              value={form.breakfast}
              onChange={(e) => update({ breakfast: e.target.value })}
              placeholder={
                mealsAreFixed(form.meal_control)
                  ? 'e.g. 4 idli, sambar, and chai'
                  : 'e.g. 2 slices of bread and chai, or 1 bowl poha'
              }
              style={s.textarea}
            />
          </Field>
          <Field
            label={mealsAreFixed(form.meal_control) ? 'Lunch that is served' : 'Typical lunch'}
            required
            hint={mealsAreFixed(form.meal_control) ? 'Write what is put on the plate.' : 'Include the usual amount.'}
          >
            <textarea
              value={form.lunch}
              onChange={(e) => update({ lunch: e.target.value })}
              placeholder={
                mealsAreFixed(form.meal_control)
                  ? 'e.g. rice, dal, a vegetable, and curd'
                  : 'e.g. 2 rotis, 1 katori dal, and sabzi'
              }
              style={s.textarea}
            />
          </Field>
          <Field label={mealsAreFixed(form.meal_control) ? 'What is usually served?' : 'Usual staple'} required>
            <ChipGroup options={STAPLE_OPTIONS} value={form.staple} onChange={(staple) => update({ staple })} />
          </Field>
          {!mealsAreFixed(form.meal_control) && (
            <Field label="Who cooks?" required>
              <ChipGroup options={WHO_COOKS_OPTIONS} value={form.who_cooks} onChange={(who_cooks) => update({ who_cooks })} />
            </Field>
          )}
          <Field
            label={
              mealsAreFixed(form.meal_control)
                ? 'Days you eat away from the mess'
                : 'Days you eat out, from a tiffin, or at a canteen'
            }
            required
          >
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
          </Field>
          {Number(form.eat_out_days) > 0 && (
            <Field
              label="Which days are those?"
              required
              hint={`Select ${form.eat_out_days} day${form.eat_out_days === '1' ? '' : 's'}.`}
            >
              <MultiChipGroup
                options={WEEKDAY_OPTIONS}
                values={form.eat_out_weekdays}
                onChange={(eat_out_weekdays) => update({ eat_out_weekdays })}
              />
            </Field>
          )}
        </div>
      )

    case 18:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Evening eating</h2>
          <Field
            label={mealsAreFixed(form.meal_control) ? 'Dinner that is served' : 'Typical dinner'}
            required
            hint={
              mealsAreFixed(form.meal_control)
                ? 'Write the dinner as it is served.'
                : 'Include the usual amount.'
            }
          >
            <textarea
              value={form.dinner}
              onChange={(e) => update({ dinner: e.target.value })}
              placeholder={
                mealsAreFixed(form.meal_control)
                  ? 'e.g. 3 chapati, a vegetable, and dal'
                  : 'e.g. 1 bowl rice, dal, and sabzi'
              }
              style={s.textarea}
            />
          </Field>
          <Field label="Snacks" required hint='Include the amount, or write "None".'>
            <textarea
              value={form.snacks}
              onChange={(e) => update({ snacks: e.target.value })}
              placeholder="e.g. chai and 2 biscuits at 5pm, or None"
              style={s.textarea}
            />
          </Field>
          <Field label="Morning drink" required hint='How many cups, or write "None".'>
            <textarea
              value={form.morning_drink}
              onChange={(e) => update({ morning_drink: e.target.value })}
              placeholder="e.g. 2 cups chai with milk and sugar"
              style={s.textarea}
            />
          </Field>
          {!mealsAreFixed(form.meal_control) && (
            <Field label="Is dinner a shared family plate?" required>
              <ChipGroup
                options={FAMILY_DINNER_OPTIONS}
                value={form.family_dinner}
                onChange={(family_dinner) => update({ family_dinner })}
              />
            </Field>
          )}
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

    case 19:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Meal timings</h2>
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

    case 20:
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Supplements</h2>
          <Field label="Current supplements" required hint='List everything you take, or write "None".'>
            <textarea
              value={form.current_supplements}
              onChange={(e) => update({ current_supplements: e.target.value })}
              placeholder="e.g. creatine, multivitamin, vitamin D"
              style={s.textarea}
            />
          </Field>
        </div>
      )

    case 21: {
      const photosOptional = form.gender === 'female'
      return (
        <div style={s.stepContent}>
          <h2 style={s.stepTitle}>Progress photos</h2>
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

    case 22:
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
