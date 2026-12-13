import type { SupabaseClient } from '@supabase/supabase-js'
import { generatedCardioFormData, generatedDietFormData, generatedSupplementFormData, generatedWorkoutFormData } from '@/lib/ai/plan-format'
import { generatePlan, type GeneratePlanResult } from '@/lib/ai/generate-plan'
import { buildFallbackInitialWorkout } from '@/lib/ai/fallback-initial-workout'
import { loadClientJourneySnapshot } from '@/lib/ai/client-journey'
import { selectKnowledgeCategories } from '@/lib/ai/prompt-builder'
import { logAiGeneration } from '@/lib/ai/trace-log'
import { buildActionCoachInstructions, mergePlanForms } from '@/lib/coach/ai-actions'
import { profileBlocksAiPlanWork } from '@/lib/complexity/input-guards'
import {
  canRecoverInitialGenerationJob,
  canRetryInitialGeneration,
  draftHasRequiredCoreSections,
  INITIAL_GENERATION_CLAIM_STATUS,
  isReadyJobWithoutDraft,
  shouldDeliverExistingInitialDraft,
  shouldStartInitialGeneration,
  STALE_GENERATION_MS,
  validateAuthoritativeOnboarding,
  validatePersistedOnboardingAnswers,
  type InitialPlanGenerationStatus,
} from '@/lib/initial-plan-generation-policy'
import { getGenerationFailureGuidance } from '@/lib/generation-failure-guidance'
import { sendNotification } from '@/lib/notifications/dispatcher'
import { resolveVisionMediaType, type VisionSafeMediaType } from '@/lib/photo'
import { persistLifestyleGuidance } from '@/lib/lifestyle-guidance'
import { persistAiPlanDraft, updateAiPlanDraft } from '@/lib/plans'
import { shouldAutoEnqueueInitialPlan, shouldAutoJourneyAndDeliverInitialPlan } from '@/lib/coach-delivery-policy'
import {
  clientHasDigitalPurchase,
  clientLatestDigitalSections,
  latestCoachingPurchase,
  latestDigitalPurchase,
  latestPurchasePlanSlug,
} from '@/lib/payments/digital-purchase'
import { autoDeliverDigitalPlan } from '@/lib/payments/digital-delivery'
import { recheckAndRepairInitialPlan } from '@/lib/ai/plan-recheck'
import { deliverPiyushInitialPlan } from '@/lib/piyush-initial-plan-delivery'
import { clientHasDeliveredPlanStrict } from '@/lib/plans-delivery-guard'
import { digitalPlanSections, isDigitalPlanSlug } from '@/lib/payments/plans'
import { createAdminClient } from '@/lib/supabase/admin'
import { resolveProgressPhotoRefs } from '@/lib/onboarding'
import type { OnboardingProfile, PlanFormData } from '@/types/database'

export {
  canRecoverInitialGenerationJob,
  canRetryInitialGeneration,
  draftHasRequiredCoreSections,
  INITIAL_GENERATION_CLAIM_STATUS,
  isReadyJobWithoutDraft,
  shouldDeliverExistingInitialDraft,
  shouldStartInitialGeneration,
  STALE_GENERATION_MS,
  validateAuthoritativeOnboarding,
  validatePersistedOnboardingAnswers,
}
export type { InitialPlanGenerationStatus }

export type InitialPlanGenerationJob = {
  id: string
  client_id: string
  coach_id: string
  status: InitialPlanGenerationStatus
  attempt_count: number
  draft_plan_id: string | null
  error_code: string | null
  error_message: string | null
  queued_at: string
  started_at: string | null
  completed_at: string | null
  failed_at: string | null
  updated_at: string
  purchase_id?: string | null
  plan_slug?: string | null
  product_kind?: 'coaching' | 'digital' | null
}

export async function enqueueInitialPlanGeneration(
  admin: SupabaseClient,
  profile: OnboardingProfile
): Promise<{ job: InitialPlanGenerationJob | null; error: string | null; deduplicated: boolean }> {
  const gateError = validateAuthoritativeOnboarding(profile)
  if (gateError) return { job: null, error: gateError, deduplicated: false }

  const delivered = await clientHasDeliveredPlanStrict(admin, profile.id)
  if (delivered.error) {
    return {
      job: null,
      error: `Could not verify delivery history: ${delivered.error}`,
      deduplicated: false,
    }
  }
  if (delivered.delivered) {
    return {
      job: null,
      error: 'A delivered plan already exists. Use the explicit coach regeneration workflow.',
      deduplicated: false,
    }
  }

  const digital = await latestDigitalPurchase(admin, profile.id)
  const coaching = await latestCoachingPurchase(admin, profile.id)
  // Prefer Instant when that is the only paid product; otherwise stamp coaching.
  const bind =
    digital && !coaching
      ? { purchase_id: digital.id, plan_slug: digital.planSlug, product_kind: 'digital' as const }
      : coaching
        ? { purchase_id: coaching.id, plan_slug: coaching.planSlug, product_kind: 'coaching' as const }
        : digital
          ? { purchase_id: digital.id, plan_slug: digital.planSlug, product_kind: 'digital' as const }
          : { purchase_id: null, plan_slug: null, product_kind: null }

  const now = new Date().toISOString()
  const { data, error } = await admin
    .from('initial_plan_generation_jobs')
    .insert({
      client_id: profile.id,
      coach_id: profile.coach_id,
      status: 'queued',
      queued_at: now,
      updated_at: now,
      purchase_id: bind.purchase_id,
      plan_slug: bind.plan_slug,
      product_kind: bind.product_kind,
    })
    .select()
    .single()

  if (!error && data) {
    return { job: data as InitialPlanGenerationJob, error: null, deduplicated: false }
  }
  if (error?.code !== '23505') {
    return { job: null, error: error?.message ?? 'Could not start the plan.', deduplicated: false }
  }

  const { data: existing, error: existingError } = await admin
    .from('initial_plan_generation_jobs')
    .select('*')
    .eq('client_id', profile.id)
    .single()
  return {
    job: (existing as InitialPlanGenerationJob | null) ?? null,
    error: existingError?.message ?? null,
    deduplicated: true,
  }
}

async function loadProgressImages(
  admin: SupabaseClient,
  profile: OnboardingProfile
): Promise<{ mediaType: VisionSafeMediaType; data: string }[]> {
  const refs = resolveProgressPhotoRefs(profile)
  const ordered = [refs.front, refs.side, refs.back].filter(
    (ref): ref is NonNullable<typeof ref> => Boolean(ref)
  )
  const images: { mediaType: VisionSafeMediaType; data: string }[] = []

  for (const ref of ordered) {
    const { data, error } = await admin.storage.from(ref.bucket).download(ref.path)
    if (error || !data) {
      throw new Error(
        `An uploaded onboarding photo could not be loaded (${ref.path.split('/').pop() || 'photo'}). Ask the client to re-upload it in the app, then retry.`
      )
    }
    const buffer = await data.arrayBuffer()
    // Supabase often returns an empty Blob.type — sniff bytes / extension instead.
    const mediaType = resolveVisionMediaType(data.type, buffer, ref.path)
    images.push({
      mediaType,
      data: Buffer.from(buffer).toString('base64'),
    })
  }
  if (profile.gender !== 'female' && images.length !== 3) {
    throw new Error('All three onboarding photos are required.')
  }
  return images
}

function safeFailure(error: unknown): { code: string; message: string } {
  const text = error instanceof Error ? error.message : ''
  if (/not configured/i.test(text)) return { code: 'configuration', message: 'AI generation is not configured.' }
  if (/photo/i.test(text)) {
    return {
      code: 'photo_unavailable',
      message:
        text.trim() ||
        'A required onboarding photo could not be processed. Ask the client to re-upload, then retry.',
    }
  }
  // Metrics / onboarding gates — must run before the generic "validation" matcher,
  // because those messages also contain the word "validation".
  if (/coach review|height|weight|age|bmi|metrics/i.test(text)) {
    return {
      code: 'metrics_review',
      message:
        text.replace(/^Onboarding validation (failed|requires coach review):?\s*/i, '').trim() ||
        'Height, weight, or age looks incorrect. Fix metrics, then retry.',
    }
  }
  if (/onboarding is not complete/i.test(text)) {
    return { code: 'onboarding_incomplete', message: 'Onboarding is not complete.' }
  }
  if (/schema|json|did not pass validation|invalid generated/i.test(text)) {
    return { code: 'validation', message: 'The generated draft did not pass validation.' }
  }
  if (/validation failed/i.test(text)) {
    return {
      code: 'onboarding_incomplete',
      message: text.replace(/^Onboarding validation failed:\s*/i, '').trim() || 'Onboarding answers are incomplete.',
    }
  }
  return { code: 'generation_failed', message: 'AI draft generation failed. A coach can retry safely.' }
}

export async function processInitialPlanGeneration(jobId: string): Promise<void> {
  const admin = createAdminClient()
  const now = new Date().toISOString()
  const { data: claimed } = await admin
    .from('initial_plan_generation_jobs')
    .update({
      status: 'generating',
      started_at: now,
      failed_at: null,
      error_code: null,
      error_message: null,
      updated_at: now,
    })
    .eq('id', jobId)
    .eq('status', INITIAL_GENERATION_CLAIM_STATUS)
    .select('*')
    .maybeSingle()
  if (!claimed) return

  const job = claimed as InitialPlanGenerationJob
  let profileCreatedAt: string | null = null
  try {
    const { data: profileData } = await admin.from('profiles').select('*').eq('id', job.client_id).single()
    if (!profileData) throw new Error('Authoritative onboarding profile is unavailable.')
    const profile = profileData as OnboardingProfile
    profileCreatedAt = profile.created_at ?? null
    const gateError = validateAuthoritativeOnboarding(profile)
    if (gateError) throw new Error(`Onboarding validation failed: ${gateError}`)
    const metricsGate = profileBlocksAiPlanWork(profile)
    if (!metricsGate.blocked && profile.complexity_input_needs_review) {
      await admin
        .from('profiles')
        .update({
          complexity_input_needs_review: false,
          complexity_input_review_reasons: [],
          updated_at: new Date().toISOString(),
        })
        .eq('id', profile.id)
    }
    if (metricsGate.blocked) {
      const reasons =
        metricsGate.reasons.length > 0
          ? metricsGate.reasons.join(' ')
          : 'Height, weight, or age looks incorrect.'
      // Persist so coach UI shows the metrics banner even when the flag was never set at intake.
      await admin
        .from('profiles')
        .update({
          complexity_input_needs_review: true,
          complexity_input_review_reasons: metricsGate.reasons,
          updated_at: new Date().toISOString(),
        })
        .eq('id', profile.id)
      throw new Error(`Onboarding validation requires coach review: ${reasons}`)
    }

    const images = await loadProgressImages(admin, profile)
    const knowledgeRefs = selectKnowledgeCategories(profile)
    const clientJourney = await loadClientJourneySnapshot(admin, {
      clientId: profile.id,
      profile,
      currentCheckin: null,
    })
    const stampedSlug = job.plan_slug ?? null
    const stampedKind = job.product_kind ?? null
    const digitalSections =
      stampedKind === 'digital' && isDigitalPlanSlug(stampedSlug)
        ? digitalPlanSections(stampedSlug)
        : stampedKind === 'coaching'
          ? null
          : await clientLatestDigitalSections(admin, profile.id)
    const planSlug = stampedSlug ?? (await latestPurchasePlanSlug(admin, profile.id))
    const isDigital = digitalSections != null
    const needDiet = !digitalSections || digitalSections === 'diet' || digitalSections === 'both'
    const needWorkout =
      !digitalSections || digitalSections === 'workout' || digitalSections === 'both'

    const runSection = async (
      actionId: 'initial_diet' | 'initial_workout' | 'initial_cardio' | 'initial_supplements'
    ) => {
      const startedAt = Date.now()
      const validationMode =
        actionId === 'initial_diet'
          ? 'nutrition_focus'
          : actionId === 'initial_workout'
            ? 'workout_focus'
            : actionId === 'initial_cardio'
              ? 'cardio_focus'
              : 'supplements_focus'
      try {
        const result = await generatePlan({
          profile,
          actionId,
          validationMode,
          // Vision is expensive — send progress photos on diet only (macros/body-comp).
          // Workout still gets measurements + onboarding text.
          progressImages: actionId === 'initial_diet' ? images : undefined,
          coachInstructions: buildActionCoachInstructions(actionId, {}),
          clientJourney,
        })
        await logAiGeneration({
          clientId: profile.id,
          coachId: job.coach_id,
          action: `onboarding_background_${actionId}`,
          model: result.model,
          promptVersion: result.promptVersion,
          latencyMs: Date.now() - startedAt,
          promptTokens: result.inputTokens,
          completionTokens: result.outputTokens,
          retryCount: result.retryCount,
          validationResult: 'pass',
          success: true,
          knowledgeRefs,
        })
        return result
      } catch (error) {
        const safe = safeFailure(error)
        await logAiGeneration({
          clientId: profile.id,
          coachId: job.coach_id,
          action: `onboarding_background_${actionId}`,
          model: null,
          latencyMs: Date.now() - startedAt,
          promptTokens: null,
          completionTokens: null,
          retryCount: 1,
          validationResult: safe.code,
          success: false,
          knowledgeRefs,
          renderedOutput: {
            error: error instanceof Error ? error.message.slice(0, 800) : 'generation failed',
          },
        })
        throw error
      }
    }

    const runOptionalSection = async (
      actionId: 'initial_cardio' | 'initial_supplements'
    ) => {
      try {
        return await runSection(actionId)
      } catch {
        // Soft-fail: diet + workout drafts must still be saved for coach review.
        return null
      }
    }

    let dietResult: Awaited<ReturnType<typeof runSection>> | null = null
    let workoutResult: Awaited<ReturnType<typeof runSection>> | null = null
    let reusedDiet: PlanFormData | null = null

    const emptyDietForm = (): PlanFormData => ({
      client_id: profile.id,
      title: '',
      phase: '',
      workout_plan: '',
      nutrition_plan: '',
      cardio_plan: '',
      supplement_plan: '',
      coach_notes: '',
    })

    if (needDiet) {
      let existingDiet = ''
      if (job.draft_plan_id) {
        const { data: draft } = await admin
          .from('plans')
          .select('nutrition_plan')
          .eq('id', job.draft_plan_id)
          .maybeSingle()
        existingDiet = draft?.nutrition_plan?.trim() ?? ''
      }
      if (!existingDiet) {
        const { data: latestDiet } = await admin
          .from('plans')
          .select('nutrition_plan')
          .eq('client_id', profile.id)
          .not('nutrition_plan', 'is', null)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
        existingDiet = latestDiet?.nutrition_plan?.trim() ?? ''
      }
      if (existingDiet.length >= 200) {
        reusedDiet = { ...emptyDietForm(), nutrition_plan: existingDiet, title: 'Diet Plan (Draft)' }
      } else {
        dietResult = await runSection('initial_diet')
        const dietOnly = generatedDietFormData(dietResult.generatedPlan, profile.id)
        const saved = await persistAiPlanDraft(admin, {
          clientId: profile.id,
          coachId: job.coach_id,
          form: {
            ...dietOnly,
            workout_plan: '',
            cardio_plan: '',
            supplement_plan: '',
            coach_notes: '',
            title: 'Complete Coaching Plan (Draft)',
          },
          title: 'AI Draft · Partial (diet saved — workout pending)',
        })
        if (saved.data) {
          await admin
            .from('initial_plan_generation_jobs')
            .update({
              draft_plan_id: saved.data.id,
              updated_at: new Date().toISOString(),
            })
            .eq('id', job.id)
            .eq('status', 'generating')
          job.draft_plan_id = saved.data.id
        }
      }
    }
    if (needWorkout) {
      try {
        workoutResult = await runSection('initial_workout')
      } catch (workoutError) {
        const dietOnly = reusedDiet
          ?? (dietResult ? generatedDietFormData(dietResult.generatedPlan, profile.id) : null)
        if (dietOnly && !job.draft_plan_id) {
          const partial = await persistAiPlanDraft(admin, {
            clientId: profile.id,
            coachId: job.coach_id,
            form: {
              ...dietOnly,
              workout_plan: '',
              cardio_plan: '',
              supplement_plan: '',
              coach_notes: '',
              title: 'Complete Coaching Plan (Draft)',
            },
            title: 'AI Draft · Partial (diet only — retry workout)',
          })
          if (partial.data) {
            await admin
              .from('initial_plan_generation_jobs')
              .update({
                draft_plan_id: partial.data.id,
                updated_at: new Date().toISOString(),
              })
              .eq('id', job.id)
              .eq('status', 'generating')
            job.draft_plan_id = partial.data.id
          }
        }

        // A failed workout must not leave the client without a plan or restart a spend loop.
        // Use a deterministic starter week from the intake and continue delivery.
        const fallbackWorkout = buildFallbackInitialWorkout(profile).trim()
        if (!fallbackWorkout) throw workoutError
        workoutResult = {
          generatedPlan: {
            workout_plan: { overview: fallbackWorkout, days: [] },
            nutrition_plan: { calories: 0, protein: 0, carbs: 0, fat: 0, meals: [] },
            cardio_plan: { sessions: [] },
            supplement_plan: { items: [] },
            coach_notes: '',
          },
          model: 'fallback-initial-workout',
          complexityScore: { score: 0, recommendedModel: 'fallback' },
          estimatedTokens: 0,
          inputTokens: 0,
          outputTokens: 0,
          retryCount: 0,
          promptVersion: 'fallback-initial-workout',
        } as unknown as GeneratePlanResult
        await logAiGeneration({
          clientId: profile.id,
          coachId: job.coach_id,
          action: 'onboarding_background_initial_workout',
          model: null,
          latencyMs: 0,
          promptTokens: null,
          completionTokens: null,
          retryCount: 0,
          validationResult: 'fallback',
          success: true,
          knowledgeRefs: null,
          renderedOutput: {
            fallback: true,
            reason: workoutError instanceof Error ? workoutError.message.slice(0, 400) : 'workout generation failed',
          },
        })
      }

      const savedWorkout = workoutResult
        ? generatedWorkoutFormData(workoutResult.generatedPlan, profile.id).workout_plan.trim()
        : ''
      if (savedWorkout && job.draft_plan_id) {
        await updateAiPlanDraft(admin, job.draft_plan_id, {
          workout_plan: savedWorkout,
          title: 'AI Draft · Partial (diet and workout saved)',
        })
      } else if (savedWorkout) {
        const dietOnly = reusedDiet
          ?? (dietResult ? generatedDietFormData(dietResult.generatedPlan, profile.id) : null)
        if (dietOnly) {
          const saved = await persistAiPlanDraft(admin, {
            clientId: profile.id,
            coachId: job.coach_id,
            form: {
              ...dietOnly,
              workout_plan: savedWorkout,
              cardio_plan: '',
              supplement_plan: '',
              coach_notes: '',
              title: 'Complete Coaching Plan (Draft)',
            },
            title: 'AI Draft · Partial (diet and workout saved)',
          })
          if (saved.data) {
            await admin
              .from('initial_plan_generation_jobs')
              .update({
                draft_plan_id: saved.data.id,
                updated_at: new Date().toISOString(),
              })
              .eq('id', job.id)
              .eq('status', 'generating')
            job.draft_plan_id = saved.data.id
          }
        }
      }
    }

    const diet = reusedDiet
      ? reusedDiet
      : dietResult
        ? generatedDietFormData(dietResult.generatedPlan, profile.id)
        : emptyDietForm()
    const workout = workoutResult
      ? generatedWorkoutFormData(workoutResult.generatedPlan, profile.id)
      : { workout_plan: '' }

    const digitalCoachNotes =
      digitalSections === 'both'
        ? [
            'Your plan follows coach principles built around your goals, lifestyle, and answers.',
            '',
            'Sleep guidance: Aim for 7 to 8 hours each night. Keep a steady bedtime and wake time. Dim bright screens in the last hour before bed.',
            '',
            'Water intake guidance: Target about 3 to 4 litres across the day unless your notes say otherwise. Sip steadily from morning onward.',
            '',
            'Open Workout guidance, Diet chart, Cardio guidance, and Supplement guidance in My Plan. Supplements are optional.',
          ].join('\n')
        : digitalSections === 'workout'
          ? 'Your workout plan follows coach principles built around your goals and experience. Open My Plan to start.'
          : digitalSections === 'diet'
            ? 'Your diet chart follows coach principles built around your goals and food preferences. Open My Plan to start.'
            : ''

    // Persist a publishable core draft before optional cardio/supplement calls.
    // If the serverless isolate is killed mid-pipeline, coaches still get diet+workout.
    let coreForm: PlanFormData = mergePlanForms(diet, {
      workout_plan: workout.workout_plan,
      cardio_plan: '',
      supplement_plan: '',
      // Digital auto publish needs a client facing note. Coaching drafts stay empty
      // until a human coach reviews.
      coach_notes: isDigital ? digitalCoachNotes : '',
      title: isDigital ? 'Customised Plan' : 'Complete Coaching Plan (Draft)',
    })

    // Second AI coach recheck before ready / auto-delivery. One repair regen on fail.
    if (needDiet && needWorkout) {
      try {
        const repaired = await recheckAndRepairInitialPlan({
          profile,
          form: coreForm,
          clientJourney,
        })
        coreForm = repaired.form
        if (repaired.repaired) {
          console.info(
            '[initial-plan-generation] plan recheck repair applied',
            {
              clientId: profile.id,
              fixCount: repaired.recheck.fixes.length,
              postPass: repaired.postRepairRecheck?.pass ?? null,
            }
          )
        }
      } catch (recheckErr) {
        console.warn(
          '[initial-plan-generation] plan recheck skipped after error',
          recheckErr instanceof Error ? recheckErr.message : recheckErr
        )
      }
    }

    const deliveredGuard = await clientHasDeliveredPlanStrict(admin, profile.id)
    if (deliveredGuard.error) {
      throw new Error(`Could not verify delivery history: ${deliveredGuard.error}`)
    }
    if (deliveredGuard.delivered) {
      throw new Error('A plan was delivered while generation was running.')
    }

    const persisted = await persistAiPlanDraft(admin, {
      clientId: profile.id,
      coachId: job.coach_id,
      form: coreForm,
      title: isDigital
        ? 'Customised Plan · Ready'
        : 'AI Draft · Ready for coach note/review',
    })
    if (persisted.error || !persisted.data) {
      throw new Error(persisted.error ?? 'Draft persistence failed.')
    }

    // Link the core draft immediately so a later kill still leaves a recoverable job.
    await admin
      .from('initial_plan_generation_jobs')
      .update({
        draft_plan_id: persisted.data.id,
        updated_at: new Date().toISOString(),
      })
      .eq('id', job.id)
      .eq('status', 'generating')

    // Coaching drafts always get support sections for coach review.
    // Digital Complete (₹99) also gets cardio + optional supplements before auto publish.
    const needSupportSections = !isDigital || digitalSections === 'both'
    if (needSupportSections) {
      const cardioResult = await runOptionalSection('initial_cardio')
      const supplementResult = await runOptionalSection('initial_supplements')
      const cardio = cardioResult
        ? generatedCardioFormData(cardioResult.generatedPlan, profile.id, null, profile)
        : null
      const supplements = supplementResult
        ? generatedSupplementFormData(supplementResult.generatedPlan, profile.id, profile)
        : null

      if (cardio || supplements) {
        const updated = await updateAiPlanDraft(admin, persisted.data.id, {
          cardio_plan: cardio?.cardio_plan ?? '',
          supplement_plan: supplements?.supplement_plan ?? '',
        })
        if (updated.error) {
          // Core draft is already usable — do not fail the whole job for support sections.
          console.warn(
            '[initial-plan-generation] support section draft update failed:',
            updated.error
          )
        }
      }
    }

    const { data: draftForLifestyle } = await admin
      .from('plans')
      .select('id, cardio_plan, coach_notes, nutrition_plan, workout_plan')
      .eq('id', persisted.data.id)
      .maybeSingle()
    if (draftForLifestyle) {
      await persistLifestyleGuidance(admin, persisted.data.id, draftForLifestyle, profile)
    }

    const completedAt = new Date().toISOString()
    await admin
      .from('initial_plan_generation_jobs')
      .update({
        status: 'ready',
        draft_plan_id: persisted.data.id,
        completed_at: completedAt,
        failed_at: null,
        error_code: null,
        error_message: null,
        updated_at: completedAt,
      })
      .eq('id', job.id)
      .eq('status', 'generating')

    if (isDigital) {
      const delivered = await autoDeliverDigitalPlan(admin, {
        clientId: profile.id,
        coachId: job.coach_id,
        planId: persisted.data.id,
        planSlug,
      })
      if (delivered.error) {
        throw new Error(`Digital auto-delivery failed: ${delivered.error}`)
      }
    } else if (shouldAutoJourneyAndDeliverInitialPlan(job.coach_id, profile.created_at)) {
      const delivered = await deliverPiyushInitialPlan(admin, {
        clientId: profile.id,
        coachId: job.coach_id,
        planId: persisted.data.id,
        createdAt: profile.created_at,
      })
      if (delivered.error) {
        throw new Error(`Piyush auto-delivery failed: ${delivered.error}`)
      }
    } else {
      const { data: coach } = await admin.from('coaches').select('user_id').eq('id', job.coach_id).single()
      if (coach?.user_id) {
        await sendNotification({
          userId: coach.user_id,
          type: 'initial_plan_draft_ready',
          title: 'AI plan draft ready for review',
          body: 'Diet, workout, cardio, and supplement drafts are ready. Add your coach note, review, and explicitly deliver.',
          actionUrl: `/coach/plan/${persisted.data.id}`,
          metadata: { jobId: job.id, planId: persisted.data.id, clientId: profile.id },
        })
      }
    }
  } catch (error) {
    const safe = safeFailure(error)
    const failedAt = new Date().toISOString()

    // If a complete required core was already linked, treat the job as ready.
    // Diet-only (or workout-only) drafts must not auto-deliver for coaching / Complete.
    // Support-section / notification failures must not erase successful generation.
    const { data: latestJob } = await admin
      .from('initial_plan_generation_jobs')
      .select('draft_plan_id')
      .eq('id', job.id)
      .maybeSingle()
    const draftPlanId = latestJob?.draft_plan_id as string | null | undefined
    if (draftPlanId) {
      const [{ data: draft }, digitalSections] = await Promise.all([
        admin
          .from('plans')
          .select('id, nutrition_plan, workout_plan')
          .eq('id', draftPlanId)
          .maybeSingle(),
        clientLatestDigitalSections(admin, job.client_id),
      ])
      const hasCore = draftHasRequiredCoreSections({
        nutritionPlan: draft?.nutrition_plan,
        workoutPlan: draft?.workout_plan,
        digitalSections,
      })
      if (hasCore) {
        await admin
          .from('initial_plan_generation_jobs')
          .update({
            status: 'ready',
            draft_plan_id: draftPlanId,
            completed_at: failedAt,
            failed_at: null,
            error_code: null,
            error_message: null,
            updated_at: failedAt,
          })
          .eq('id', job.id)
          .eq('status', 'generating')

        if (digitalSections) {
          const planSlug = await latestPurchasePlanSlug(admin, job.client_id)
          const delivered = await autoDeliverDigitalPlan(admin, {
            clientId: job.client_id,
            coachId: job.coach_id,
            planId: draftPlanId,
            planSlug,
          })
          if (!delivered.error) return
        }

        if (shouldAutoJourneyAndDeliverInitialPlan(job.coach_id, profileCreatedAt)) {
          const delivered = await deliverPiyushInitialPlan(admin, {
            clientId: job.client_id,
            coachId: job.coach_id,
            planId: draftPlanId,
            createdAt: profileCreatedAt,
          })
          if (!delivered.error) return
        }

        const { data: coach } = await admin
          .from('coaches')
          .select('user_id')
          .eq('id', job.coach_id)
          .single()
        if (coach?.user_id) {
          await sendNotification({
            userId: coach.user_id,
            type: 'initial_plan_draft_ready',
            title: 'AI plan draft ready for review',
            body: 'Core diet and workout drafts are ready (support sections may be incomplete). Add your coach note, review, and explicitly deliver.',
            actionUrl: `/coach/plan/${draftPlanId}`,
            metadata: {
              jobId: job.id,
              planId: draftPlanId,
              clientId: job.client_id,
              partialOk: true,
              recoveredFrom: safe.code,
            },
          })
        }
        return
      }

      // Incomplete core (e.g. diet saved, workout failed): keep the draft, do not deliver.
      await admin
        .from('initial_plan_generation_jobs')
        .update({
          status: 'failed',
          draft_plan_id: draftPlanId,
          error_code: 'core_incomplete',
          error_message:
            'Required diet or workout is missing. The partial draft was kept — retry generation before delivering.',
          failed_at: failedAt,
          updated_at: failedAt,
        })
        .eq('id', job.id)
        .eq('status', 'generating')

      const { data: coachForIncomplete } = await admin
        .from('coaches')
        .select('user_id')
        .eq('id', job.coach_id)
        .single()
      if (coachForIncomplete?.user_id) {
        const guidance = getGenerationFailureGuidance(
          'core_incomplete',
          'Required diet or workout is missing from the draft.'
        )
        await sendNotification({
          userId: coachForIncomplete.user_id,
          type: 'initial_plan_generation_failed',
          title: 'AI plan draft needs a retry',
          body: `${guidance.summary} Next: ${guidance.nextSteps[0] ?? 'Open the client generate-plan page.'}`,
          actionUrl: `/coach/client/${job.client_id}/generate-plan`,
          metadata: {
            jobId: job.id,
            planId: draftPlanId,
            clientId: job.client_id,
            errorCode: 'core_incomplete',
            nextSteps: guidance.nextSteps,
            recoveredFrom: safe.code,
          },
        })
      }
      return
    }

    await admin
      .from('initial_plan_generation_jobs')
      .update({
        status: 'failed',
        error_code: safe.code,
        error_message: safe.message,
        failed_at: failedAt,
        updated_at: failedAt,
      })
      .eq('id', job.id)
      .eq('status', 'generating')

    const { data: coach } = await admin.from('coaches').select('user_id').eq('id', job.coach_id).single()
    if (coach?.user_id) {
      const guidance = getGenerationFailureGuidance(safe.code, safe.message)
      await sendNotification({
        userId: coach.user_id,
        type: 'initial_plan_generation_failed',
        title: 'AI plan draft needs a retry',
        body: `${guidance.summary} Next: ${guidance.nextSteps[0] ?? 'Open the client generate-plan page.'}`,
        actionUrl: `/coach/client/${job.client_id}/generate-plan`,
        metadata: {
          jobId: job.id,
          clientId: job.client_id,
          errorCode: safe.code,
          nextSteps: guidance.nextSteps,
        },
      })
    }
  }
}

async function markInitialJobReady(
  admin: SupabaseClient,
  jobId: string,
  draftPlanId: string
): Promise<boolean> {
  const now = new Date().toISOString()
  const { data } = await admin
    .from('initial_plan_generation_jobs')
    .update({
      status: 'ready',
      draft_plan_id: draftPlanId,
      completed_at: now,
      failed_at: null,
      error_code: null,
      error_message: null,
      updated_at: now,
    })
    .eq('id', jobId)
    .in('status', ['generating', 'failed'])
    .select('id')
    .maybeSingle()
  return Boolean(data)
}

/**
 * Publish a draft that already has the required sections.
 * Used when generation saved the plan and then died before delivery,
 * including after the auto-retry cap.
 */
export async function deliverSavedInitialDraftIfPending(
  admin: SupabaseClient,
  job: InitialPlanGenerationJob,
  profile: Pick<OnboardingProfile, 'id' | 'created_at' | 'coach_id'>
): Promise<{
  handled: boolean
  error: string | null
  heldForWindow?: boolean
  heldForReview?: boolean
}> {
  if (!job.draft_plan_id) return { handled: false, error: null }
  if (job.status !== 'generating' && job.status !== 'failed') return { handled: false, error: null }

  const { data: draft } = await admin
    .from('plans')
    .select('id, nutrition_plan, workout_plan, active, delivered_at')
    .eq('id', job.draft_plan_id)
    .maybeSingle()
  if (!draft) return { handled: false, error: null }

  const digitalSections =
    job.product_kind === 'digital' ? await clientLatestDigitalSections(admin, job.client_id) : null
  const hasCore = draftHasRequiredCoreSections({
    nutritionPlan: draft.nutrition_plan,
    workoutPlan: draft.workout_plan,
    digitalSections,
  })
  if (
    !shouldDeliverExistingInitialDraft({
      status: job.status,
      startedAt: job.started_at,
      hasDeliverableCore: hasCore,
    })
  ) {
    return { handled: false, error: null }
  }

  if (draft.delivered_at && draft.active) {
    await markInitialJobReady(admin, job.id, job.draft_plan_id)
    return { handled: true, error: null }
  }

  const marked = await markInitialJobReady(admin, job.id, job.draft_plan_id)
  if (!marked) return { handled: false, error: null }

  if (job.product_kind === 'digital') {
    const planSlug = job.plan_slug ?? (await latestPurchasePlanSlug(admin, job.client_id))
    const delivered = await autoDeliverDigitalPlan(admin, {
      clientId: profile.id,
      coachId: job.coach_id,
      planId: job.draft_plan_id,
      planSlug,
    })
    return {
      handled: true,
      error: delivered.error,
      heldForWindow: delivered.heldForWindow,
    }
  }

  const delivered = await deliverPiyushInitialPlan(admin, {
    clientId: profile.id,
    coachId: profile.coach_id ?? job.coach_id,
    planId: job.draft_plan_id,
    createdAt: profile.created_at,
  })
  return {
    handled: true,
    error: delivered.error,
    heldForWindow: delivered.heldForWindow,
    heldForReview: delivered.heldForReview,
  }
}

/** Deliver every stale job that already has a usable draft. Does not start new AI work. */
export async function finishStaleDeliverableInitialJobs(
  admin: SupabaseClient,
  limit = 8
): Promise<number> {
  const { data, error } = await admin
    .from('initial_plan_generation_jobs')
    .select('*')
    .in('status', ['generating', 'failed'])
    .not('draft_plan_id', 'is', null)
    .order('started_at', { ascending: true, nullsFirst: true })
    .limit(40)
  if (error || !data?.length) return 0

  let finished = 0
  for (const row of data as InitialPlanGenerationJob[]) {
    if (finished >= limit) break
    const { data: profile } = await admin
      .from('profiles')
      .select('id, created_at, coach_id, plan_delivered, email, name')
      .eq('id', row.client_id)
      .maybeSingle()
    if (!profile || profile.plan_delivered) continue
    if (String(profile.email ?? '').includes('@lurvox.test') || String(profile.email ?? '').includes('@trial.test.local')) {
      continue
    }
    if (!shouldAutoJourneyAndDeliverInitialPlan(profile.coach_id, profile.created_at) && row.product_kind !== 'digital') {
      continue
    }
    const result = await deliverSavedInitialDraftIfPending(admin, row, profile)
    if (result.handled && !result.error) finished += 1
  }
  return finished
}

export async function retryInitialPlanGeneration(
  admin: SupabaseClient,
  job: InitialPlanGenerationJob
): Promise<InitialPlanGenerationJob | null> {
  if (!canRecoverInitialGenerationJob(job)) return null
  const now = new Date().toISOString()
  const { data } = await admin
    .from('initial_plan_generation_jobs')
    .update({
      status: 'queued',
      attempt_count: job.attempt_count + 1,
      queued_at: now,
      started_at: null,
      failed_at: null,
      error_code: null,
      error_message: null,
      updated_at: now,
    })
    .eq('id', job.id)
    .eq('status', job.status)
    .eq('updated_at', job.updated_at)
    .select('*')
    .maybeSingle()
  return (data as InitialPlanGenerationJob | null) ?? null
}

/**
 * Clients can end up onboarded with no generation job when completion succeeded
 * but enqueue failed, or when an older completion path skipped the queue.
 * Backfill those so the coach queue can show generating → ready without a
 * manual AI click.
 */
export async function backfillMissingInitialPlanJobs(
  admin: SupabaseClient,
  limit = 5
): Promise<InitialPlanGenerationJob[]> {
  const { data: clients, error } = await admin
    .from('profiles')
    .select('*')
    .eq('onboarding_complete', true)
    .eq('plan_delivered', false)
    .not('coach_id', 'is', null)
    .order('onboarding_completed_at', { ascending: true })
    .limit(40)

  if (error || !clients?.length) return []

  const clientIds = clients.map((c) => c.id)
  const [{ data: existingJobs }, { data: deliveredPlans }] = await Promise.all([
    admin.from('initial_plan_generation_jobs').select('client_id').in('client_id', clientIds),
    admin
      .from('plans')
      .select('client_id')
      .in('client_id', clientIds)
      .not('delivered_at', 'is', null),
  ])
  const hasJob = new Set((existingJobs ?? []).map((j) => j.client_id))
  const hasDelivered = new Set((deliveredPlans ?? []).map((p) => p.client_id))

  const started: InitialPlanGenerationJob[] = []
  for (const row of clients) {
    if (started.length >= limit) break
    if (hasJob.has(row.id) || hasDelivered.has(row.id)) continue
    const digitalPurchase = await clientHasDigitalPurchase(admin, row.id)
    if (!shouldAutoEnqueueInitialPlan(row as OnboardingProfile, { digitalPurchase })) continue
    const profile = row as OnboardingProfile
    const result = await enqueueInitialPlanGeneration(admin, profile)
    if (!result.job || result.error) continue
    if (shouldStartInitialGeneration(result.job.status) || result.deduplicated) {
      started.push(result.job)
    }
  }
  return started
}
