import { hasAuthoritativeOnboardingCompletion } from '@/lib/plans'
import { validateOnboardingAnswersForProfile } from '@/lib/onboarding'
import type { OnboardingProfile } from '@/types/database'

export type InitialPlanGenerationStatus = 'queued' | 'generating' | 'ready' | 'failed'
export const INITIAL_GENERATION_CLAIM_STATUS: InitialPlanGenerationStatus = 'queued'
export const STALE_GENERATION_MS = 10 * 60 * 1000
/** Auto recovery stops after this many attempts so a stuck job cannot regenerate every 15 minutes. */
export const MAX_AUTO_INITIAL_GENERATION_ATTEMPTS = 5

export function shouldStartInitialGeneration(status: InitialPlanGenerationStatus): boolean {
  return status === INITIAL_GENERATION_CLAIM_STATUS
}

export function canRetryInitialGeneration(
  status: InitialPlanGenerationStatus,
  startedAt?: string | null,
  now = Date.now()
): boolean {
  if (status === 'failed') return true
  return status === 'generating' &&
    Boolean(startedAt) &&
    now - new Date(startedAt!).getTime() >= STALE_GENERATION_MS
}

/**
 * A `ready` job with no draft_plan_id has nothing to deliver. Restarting it is safe
 * (no draft exists to lose). Without this, the job blocks every future generation
 * because ensure/auto paths only restart failed or stale generating jobs.
 */
export function isReadyJobWithoutDraft(job: {
  status: InitialPlanGenerationStatus
  draft_plan_id?: string | null
}): boolean {
  return job.status === 'ready' && !job.draft_plan_id
}

/** Single rule for every caller that may re-queue an existing generation job. */
export function canRecoverInitialGenerationJob(
  job: {
    status: InitialPlanGenerationStatus
    started_at?: string | null
    draft_plan_id?: string | null
    attempt_count?: number | null
  },
  options?: { ignoreAttemptCap?: boolean }
): boolean {
  if (
    !options?.ignoreAttemptCap &&
    (job.attempt_count ?? 0) >= MAX_AUTO_INITIAL_GENERATION_ATTEMPTS
  ) {
    return false
  }
  return canRetryInitialGeneration(job.status, job.started_at) || isReadyJobWithoutDraft(job)
}

/**
 * A run that already saved the required sections must be delivered.
 * The attempt cap stops another paid generation. It must not leave the
 * client unpublished, and it must not keep that job at the front of the queue.
 * A generating job younger than the stale window is still in flight.
 */
export function shouldDeliverExistingInitialDraft(input: {
  status: InitialPlanGenerationStatus
  startedAt?: string | null
  hasDeliverableCore: boolean
  now?: number
}): boolean {
  if (!input.hasDeliverableCore) return false
  if (input.status === 'failed') return true
  if (input.status !== 'generating') return false
  return canRetryInitialGeneration(input.status, input.startedAt, input.now)
}

export function validatePersistedOnboardingAnswers(
  profile: OnboardingProfile,
  options?: { termsAccepted?: boolean; requireCoach?: boolean }
): string | null {
  if (options?.requireCoach !== false && !profile.coach_id) {
    return 'A coach must be assigned before the plan can start.'
  }
  return validateOnboardingAnswersForProfile(profile, {
    termsAccepted: options?.termsAccepted ?? Boolean(profile.terms_accepted_at),
  })
}

export function validateAuthoritativeOnboarding(profile: OnboardingProfile): string | null {
  if (!hasAuthoritativeOnboardingCompletion(profile)) {
    return 'Onboarding is not complete.'
  }
  return validatePersistedOnboardingAnswers(profile, {
    // Older completions sometimes lack terms_accepted_at even though onboarding_complete is true.
    termsAccepted:
      Boolean(profile.terms_accepted_at) || Boolean(profile.onboarding_complete),
  })
}

/**
 * A draft is deliverable only when every required section is present.
 * Coaching and digital Complete need diet + workout. Diet-only / workout-only SKUs need that one.
 * Diet alone must never count as a full coaching core (that shipped empty workouts).
 */
export function draftHasRequiredCoreSections(input: {
  nutritionPlan?: string | null
  workoutPlan?: string | null
  digitalSections?: 'diet' | 'workout' | 'both' | null
}): boolean {
  const diet = Boolean(input.nutritionPlan?.trim())
  const workout = Boolean(input.workoutPlan?.trim())
  if (input.digitalSections === 'diet') return diet
  if (input.digitalSections === 'workout') return workout
  return diet && workout
}
