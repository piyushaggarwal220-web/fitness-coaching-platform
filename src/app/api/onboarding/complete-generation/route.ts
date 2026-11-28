import { after, NextResponse } from 'next/server'
import { requireApiUser } from '@/lib/api-auth'
import { rejectIfPublicDemoMutation } from '@/lib/public-demo-guard'
import { invalidateForEvent } from '@/lib/ai/prompt-cache'
import { generateSupplementProtocol } from '@/lib/ai/supplement-protocol'
import { entitledAddonIds } from '@/lib/addon-protocols'
import { planIncludesTestosteroneBoost } from '@/lib/athletic-body-extras'
import {
  canRecoverInitialGenerationJob,
  enqueueInitialPlanGeneration,
  processInitialPlanGeneration,
  retryInitialPlanGeneration,
  shouldStartInitialGeneration,
  type InitialPlanGenerationJob,
  validatePersistedOnboardingAnswers,
} from '@/lib/initial-plan-generation'
import { shouldAutoEnqueueInitialPlan, shouldAutoJourneyAndDeliverInitialPlan } from '@/lib/coach-delivery-policy'
import { autoAssignCoachToClient } from '@/lib/coach-assignment'
import { clientSafePlanError } from '@/lib/client-plan-presence'
import {
  latestCoachingPurchase,
  latestDigitalPurchase,
} from '@/lib/payments/digital-purchase'
import { clientHasDeliveredPlanStrict } from '@/lib/plans-delivery-guard'
import { createAdminClient } from '@/lib/supabase/admin'
import type { OnboardingProfile } from '@/types/database'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

function clientPlanError(message: string, status: number) {
  return NextResponse.json(
    {
      error: clientSafePlanError(
        message,
        'Your plan could not be started yet. Please try again or message support.'
      ),
    },
    { status }
  )
}

export async function POST(request: Request) {
  const auth = rejectIfPublicDemoMutation(await requireApiUser())
  if (!auth.ok) return auth.response
  const body = await request.json().catch(() => null) as { termsAccepted?: boolean } | null

  const admin = createAdminClient()
  const { data: profile, error } = await admin
    .from('profiles')
    .select('*')
    .eq('id', auth.user.id)
    .maybeSingle()
  if (error || !profile) {
    if (error) {
      console.error('[onboarding/complete-generation] profile reread failed:', error.message)
      return NextResponse.json({ error: 'Completed onboarding could not be verified.' }, { status: 500 })
    }
    return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
  }

  let persistedProfile = profile as OnboardingProfile
  if (!persistedProfile.coach_id) {
    const assigned = await autoAssignCoachToClient(auth.user.id, admin)
    if (assigned.error) {
      console.error('[onboarding/complete-generation] coach assign failed:', assigned.error)
    } else if (assigned.coachId) {
      persistedProfile = { ...persistedProfile, coach_id: assigned.coachId }
    }
  }
  const termsAccepted = Boolean(profile.terms_accepted_at) || body?.termsAccepted === true

  const deliveredGuard = await clientHasDeliveredPlanStrict(admin, auth.user.id)
  if (deliveredGuard.error) {
    return clientPlanError(`Could not verify delivery history: ${deliveredGuard.error}`, 503)
  }
  const alreadyHasPlan = persistedProfile.plan_delivered === true || deliveredGuard.delivered

  // Clients who already received a plan do not need the first plan queued again.
  // Still require terms, but do not block completion on newly added intake fields.
  if (!alreadyHasPlan) {
    const validationError = validatePersistedOnboardingAnswers(persistedProfile, { termsAccepted })
    if (validationError) {
      return clientPlanError(validationError, 422)
    }
  } else if (!termsAccepted) {
    return NextResponse.json({ error: 'You must accept the terms to complete onboarding.' }, { status: 422 })
  }

  // Completion is privileged workflow state. Finalize it on the authenticated
  // server only after validating the answers already persisted by this user.
  // Repeating this request preserves the original completion timestamp.
  let completedProfile = persistedProfile
  if (!profile.onboarding_complete || !profile.onboarding_completed_at || !profile.terms_accepted_at) {
    const completedAt = profile.onboarding_completed_at ?? new Date().toISOString()
    const { data: updated, error: completionError } = await admin
      .from('profiles')
      .update({
        onboarding_complete: true,
        onboarding_completed_at: completedAt,
        terms_accepted_at: profile.terms_accepted_at ?? completedAt,
        updated_at: new Date().toISOString(),
      })
      .eq('id', auth.user.id)
      .select('*')
      .single()

    if (completionError || !updated) {
      return clientPlanError(completionError?.message ?? 'Could not persist onboarding completion', 500)
    }
    completedProfile = updated as OnboardingProfile
  }

  if (
    !completedProfile.onboarding_complete ||
    !completedProfile.onboarding_completed_at ||
    !completedProfile.terms_accepted_at
  ) {
    return NextResponse.json(
      { error: 'Onboarding completion could not be verified' },
      { status: 409 }
    )
  }

  await invalidateForEvent('onboarding_submitted', auth.user.id)

  if (alreadyHasPlan) {
    return NextResponse.json({
      success: true,
      status: 'skipped',
      reason: 'plan_already_delivered',
      deduplicated: true,
    })
  }

  const [digitalPurchase, coachingPurchase] = await Promise.all([
    latestDigitalPurchase(admin, auth.user.id),
    latestCoachingPurchase(admin, auth.user.id),
  ])
  if (
    planIncludesTestosteroneBoost(coachingPurchase?.planSlug, completedProfile.gender) &&
    completedProfile.supplement_protocol_entitled !== true
  ) {
    const { data: entitled, error: entitleError } = await admin
      .from('profiles')
      .update({ supplement_protocol_entitled: true, updated_at: new Date().toISOString() })
      .eq('id', auth.user.id)
      .select('*')
      .single()
    if (entitleError) {
      console.error('[onboarding/complete-generation] testo entitlement failed:', entitleError.message)
    } else if (entitled) {
      completedProfile = entitled as OnboardingProfile
    }
  }
  const hasDigital = Boolean(digitalPurchase)
  // Instant-only buyers must never enter the coaching auto-journey path.
  const isInstantOnly = hasDigital && !coachingPurchase

  if (
    !isInstantOnly &&
    shouldAutoJourneyAndDeliverInitialPlan(completedProfile.coach_id, completedProfile.created_at)
  ) {
    after(() =>
      import('@/lib/piyush-initial-plan-auto')
        .then(({ runPiyushInitialPlanForClient }) =>
          runPiyushInitialPlanForClient(admin, auth.user.id)
        )
        .catch((err) => {
          console.error(
            '[onboarding/complete-generation] Piyush auto initial plan failed:',
            err instanceof Error ? err.message : err
          )
        })
    )
    for (const addonId of entitledAddonIds(completedProfile)) {
      after(() =>
        generateSupplementProtocol({ clientId: auth.user.id, addonId }).catch((err) => {
          console.error(
            `[onboarding/complete-generation] ${addonId} protocol failed:`,
            err instanceof Error ? err.message : err
          )
        })
      )
    }
    return NextResponse.json({
      success: true,
      status: 'generating',
      deduplicated: false,
      message: 'Your plan shows up in My Plan. You’ll get an email when it is there.',
    }, { status: 202 })
  }

  if (!shouldAutoEnqueueInitialPlan(completedProfile, { digitalPurchase: hasDigital })) {
    return NextResponse.json({
      success: true,
      status: 'awaiting_coach_journey',
      deduplicated: false,
      message:
        'Your coach will review your intake and prepare your personalized plan. You will be notified when it is ready.',
    })
  }

  const result = await enqueueInitialPlanGeneration(admin, completedProfile)
  if (result.error || !result.job) {
    console.error(
      '[onboarding/complete-generation] queue rejected:',
      result.error ?? 'job unavailable'
    )
    return clientPlanError(result.error ?? 'Could not start the plan.', 422)
  }

  let job = result.job
  if (job.status === 'ready' && job.draft_plan_id) {
    return NextResponse.json({
      success: true,
      status: 'ready',
      deduplicated: result.deduplicated,
      draftPlanId: job.draft_plan_id,
    })
  }

  if (
    result.deduplicated &&
    canRecoverInitialGenerationJob(job as InitialPlanGenerationJob)
  ) {
    const retried = await retryInitialPlanGeneration(
      admin,
      job as InitialPlanGenerationJob
    )
    if (retried) job = retried
  }

  if (shouldStartInitialGeneration(job.status)) {
    after(() =>
      processInitialPlanGeneration(job.id).catch((err) => {
        console.error(
          '[onboarding/complete-generation] background generation failed:',
          err instanceof Error ? err.message : err
        )
      })
    )
  }

  // Paid add-on: build it now that the onboarding answers it depends on exist, so it is
  // waiting for them rather than generated on first open. No-ops if they did not buy it.
  for (const addonId of entitledAddonIds(completedProfile)) {
    after(() =>
      generateSupplementProtocol({ clientId: auth.user.id, addonId }).catch((err) => {
        console.error(
          `[onboarding/complete-generation] ${addonId} protocol failed:`,
          err instanceof Error ? err.message : err
        )
      })
    )
  }

  return NextResponse.json({
    success: true,
    status: job.status,
    deduplicated: result.deduplicated,
  }, { status: result.deduplicated ? 200 : 202 })
}
