import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { generateJourneyPlan } from '@/lib/ai/generate-journey-plan'
import {
  PIYUSH_COACH_ID,
  RAKSHIT_COACH_ID,
  shouldAutoJourneyAndDeliverInitialPlan,
} from '@/lib/coach-delivery-policy'
import { hasClientEntitlement } from '@/lib/entitlements'
import { queryInBatches } from '@/lib/supabase/chunked-in'
import {
  canRecoverInitialGenerationJob,
  canRetryInitialGeneration,
  deliverSavedInitialDraftIfPending,
  enqueueInitialPlanGeneration,
  processInitialPlanGeneration,
  retryInitialPlanGeneration,
  shouldStartInitialGeneration,
  type InitialPlanGenerationJob,
} from '@/lib/initial-plan-generation'
import { planIncludesTestosteroneBoost } from '@/lib/athletic-body-extras'
import { latestCoachingPurchase, latestDigitalPurchase } from '@/lib/payments/digital-purchase'
import { isDigitalPlanSlug } from '@/lib/payments/plans'
import { instantPlanWindowOpen } from '@/lib/plan-delivery-window'
import { fallbackPublishCoachNotes } from '@/lib/plan-metadata'
import { activatePlan, syncPlanDeliveredFlag } from '@/lib/plans'
import { clientHasDeliveredPlanStrict } from '@/lib/plans-delivery-guard'
import { deliverPiyushInitialPlan } from '@/lib/piyush-initial-plan-delivery'
import type { OnboardingProfile } from '@/types/database'

export { deliverPiyushInitialPlan } from '@/lib/piyush-initial-plan-delivery'

/** Internal coach-review notes that must never ship to the client as-is. */
function looksLikeInternalReviewNotes(notes: string | null | undefined): boolean {
  const text = (notes ?? '').trim()
  if (!text) return false
  return (
    /review carefully before delivering/i.test(text) ||
    /client requested edits \(locked in\)/i.test(text)
  )
}

/**
 * Clients can end up with delivered_at set but no active plan (and plan_delivered=false).
 * Cron used to skip them as "already delivered" forever — repair by reactivating the latest.
 */
async function repairOrphanDeliveredPlan(
  admin: SupabaseClient,
  input: { clientId: string; coachId: string; name: string }
): Promise<PiyushInitialPlanResult | null> {
  const { data: activeRow } = await admin
    .from('plans')
    .select('id')
    .eq('client_id', input.clientId)
    .eq('active', true)
    .limit(1)
    .maybeSingle()

  if (activeRow?.id) {
    await syncPlanDeliveredFlag(admin, input.clientId)
    return {
      clientId: input.clientId,
      name: input.name,
      status: 'skipped',
      detail: 'delivered plan exists',
      planId: activeRow.id,
    }
  }

  const { data: latest, error } = await admin
    .from('plans')
    .select('id, title, coach_notes, phase, coach_id')
    .eq('client_id', input.clientId)
    .not('delivered_at', 'is', null)
    .order('delivered_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (error) {
    return {
      clientId: input.clientId,
      name: input.name,
      status: 'failed',
      detail: `orphan repair lookup failed: ${error.message}`,
    }
  }
  if (!latest?.id) return null

  if (looksLikeInternalReviewNotes(latest.coach_notes)) {
    const { error: notesError } = await admin
      .from('plans')
      .update({
        coach_notes: fallbackPublishCoachNotes(latest),
        updated_at: new Date().toISOString(),
      })
      .eq('id', latest.id)
    if (notesError) {
      return {
        clientId: input.clientId,
        name: input.name,
        status: 'failed',
        detail: `orphan repair notes failed: ${notesError.message}`,
        planId: latest.id,
      }
    }
  }

  const activated = await activatePlan(
    admin,
    { id: latest.id, client_id: input.clientId, coach_id: input.coachId },
    { skipReplyWait: true }
  )
  if (activated.error) {
    return {
      clientId: input.clientId,
      name: input.name,
      status: 'failed',
      detail: `orphan repair activate failed: ${activated.error}`,
      planId: latest.id,
    }
  }

  try {
    const { ensurePiyushInitialPlanChatMessage } = await import('@/lib/piyush-initial-plan-chat')
    const chat = await ensurePiyushInitialPlanChatMessage(admin, {
      clientId: input.clientId,
      coachId: input.coachId,
    })
    if (chat.error) {
      console.error('[piyush-initial-plan] orphan repair chat message failed:', chat.error)
    }
  } catch (err) {
    console.error('[piyush-initial-plan] orphan repair chat message failed:', err)
  }

  return {
    clientId: input.clientId,
    name: input.name,
    status: 'sent',
    detail: 'repaired orphan delivered plan (reactivated)',
    planId: latest.id,
  }
}

export type PiyushInitialPlanResult = {
  clientId: string
  name: string
  status: 'sent' | 'skipped' | 'failed' | 'generating'
  detail: string
  planId?: string
  journeyCreated?: boolean
}

function initialDeliveryStatus(
  delivered: { error: string | null; heldForReview?: boolean; heldForWindow?: boolean },
  sentDetail: string
): { status: PiyushInitialPlanResult['status']; detail: string } {
  if (delivered.error) return { status: 'failed', detail: `deliver: ${delivered.error}` }
  if (delivered.heldForReview) {
    return { status: 'skipped', detail: 'held for coach review (calorie floor flag)' }
  }
  if (delivered.heldForWindow) {
    return { status: 'skipped', detail: 'waiting for the 1–2 hour delivery window' }
  }
  return { status: 'sent', detail: sentDetail }
}

async function ensureAiJourneyPlan(
  admin: SupabaseClient,
  profile: OnboardingProfile
): Promise<{ created: boolean; error: string | null }> {
  if (profile.journey_goal?.trim()) {
    return { created: false, error: null }
  }

  try {
    const journey = await generateJourneyPlan(profile)
    const now = new Date().toISOString()
    // CAS: only the first writer fills an empty journey. Concurrent callers lose and reload.
    const { data: updated, error } = await admin
      .from('profiles')
      .update({
        journey_goal: journey.journey_goal,
        journey_summary: journey.journey_summary,
        updated_at: now,
      })
      .eq('id', profile.id)
      .eq('coach_id', profile.coach_id)
      .is('journey_goal', null)
      .select('id')
      .maybeSingle()

    if (error) return { created: false, error: error.message }

    if (!updated) {
      const { data: fresh, error: reloadError } = await admin
        .from('profiles')
        .select('journey_goal, journey_summary, coach_id')
        .eq('id', profile.id)
        .maybeSingle()
      if (reloadError) return { created: false, error: reloadError.message }
      if (fresh?.coach_id !== profile.coach_id) {
        return { created: false, error: 'Coach assignment changed during journey generation.' }
      }
      if (fresh?.journey_goal?.trim()) {
        profile.journey_goal = fresh.journey_goal
        profile.journey_summary = fresh.journey_summary
        return { created: false, error: null }
      }
      return { created: false, error: 'Could not claim journey write.' }
    }

    profile.journey_goal = journey.journey_goal
    profile.journey_summary = journey.journey_summary
    return { created: true, error: null }
  } catch (err) {
    return {
      created: false,
      error: err instanceof Error ? err.message : 'Journey plan generation failed.',
    }
  }
}

/**
 * For one coaching client on an auto-initial coach (Piyush / Rakshit):
 * AI journey (if missing) → generate initial plan → deliver.
 * When processInBackground is true, generation is kicked off and the caller returns early.
 */
export async function runPiyushInitialPlanForClient(
  admin: SupabaseClient,
  clientId: string,
  options?: { processInBackground?: boolean }
): Promise<PiyushInitialPlanResult> {
  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('*')
    .eq('id', clientId)
    .maybeSingle()

  if (profileError || !profile) {
    return {
      clientId,
      name: clientId,
      status: 'failed',
      detail: profileError?.message ?? 'Client not found.',
    }
  }

  const typed = profile as OnboardingProfile
  const coachId = typed.coach_id
  if (!shouldAutoJourneyAndDeliverInitialPlan(coachId, typed.created_at)) {
    return {
      clientId,
      name: typed.name?.trim() || clientId,
      status: 'failed',
      detail: 'Coach/client is not on auto initial-plan delivery.',
    }
  }

  const name = typed.name?.trim() || clientId

  if (!typed.onboarding_complete) {
    return { clientId, name, status: 'skipped', detail: 'onboarding incomplete' }
  }
  if (!hasClientEntitlement(typed)) {
    return { clientId, name, status: 'skipped', detail: 'no entitlement' }
  }
  if (typed.email?.includes('@lurvox.test')) {
    return { clientId, name, status: 'skipped', detail: 'trial email' }
  }
  if (typed.plan_delivered) {
    return { clientId, name, status: 'skipped', detail: 'already delivered' }
  }

  // Instant-only buyers must use digital fulfillment, not coaching auto-journey.
  const digitalPurchase = await latestDigitalPurchase(admin, clientId)
  const coachingPurchase = await latestCoachingPurchase(admin, clientId)
  if (digitalPurchase && !coachingPurchase) {
    return {
      clientId,
      name,
      status: 'skipped',
      detail: 'digital Instant purchase — use Instant fulfillment',
    }
  }

  const deliveredGuard = await clientHasDeliveredPlanStrict(admin, clientId)
  if (deliveredGuard.error) {
    return {
      clientId,
      name,
      status: 'failed',
      detail: `delivery history lookup failed: ${deliveredGuard.error}`,
    }
  }
  if (deliveredGuard.delivered) {
    const repaired = await repairOrphanDeliveredPlan(admin, {
      clientId,
      coachId: coachId!,
      name,
    })
    if (repaired) return repaired
    return { clientId, name, status: 'skipped', detail: 'delivered plan exists' }
  }

  // Claim/create the generation job before paying for journey AI.
  const { data: existingJob } = await admin
    .from('initial_plan_generation_jobs')
    .select('*')
    .eq('client_id', clientId)
    .maybeSingle()

  let job = (existingJob as InitialPlanGenerationJob | null) ?? null
  const coaching = await latestCoachingPurchase(admin, clientId)
  const planSlug = coaching?.planSlug ?? null
  if (
    planIncludesTestosteroneBoost(planSlug, typed.gender) &&
    (profile as { supplement_protocol_entitled?: boolean | null }).supplement_protocol_entitled !== true
  ) {
    const { error: entitleError } = await admin
      .from('profiles')
      .update({ supplement_protocol_entitled: true, updated_at: new Date().toISOString() })
      .eq('id', clientId)
    if (entitleError) {
      return {
        clientId,
        name,
        status: 'failed',
        detail: `testosterone entitlement: ${entitleError.message}`,
      }
    }
  }

  if (job && (job.status === 'generating' || job.status === 'failed')) {
    const saved = await deliverSavedInitialDraftIfPending(admin, job, {
      id: clientId,
      created_at: typed.created_at,
      coach_id: coachId,
    })
    if (saved.handled) {
      const outcome = initialDeliveryStatus(saved, 'delivered saved draft after generation stopped')
      return {
        clientId,
        name,
        status: outcome.status,
        detail: outcome.detail,
        planId: job.draft_plan_id ?? undefined,
      }
    }
  }

  if (job?.status === 'ready' && job.draft_plan_id) {
    const delivered = await deliverPiyushInitialPlan(admin, {
      clientId,
      coachId: coachId!,
      planId: job.draft_plan_id,
      createdAt: typed.created_at,
    })
    const outcome = initialDeliveryStatus(delivered, 'delivered ready draft')
    return {
      clientId,
      name,
      status: outcome.status,
      detail: outcome.detail,
      planId: job.draft_plan_id,
    }
  }

  if (!job) {
    const enqueued = await enqueueInitialPlanGeneration(admin, typed)
    if (enqueued.error || !enqueued.job) {
      return {
        clientId,
        name,
        status: 'failed',
        detail: enqueued.error ?? 'Could not queue generation.',
      }
    }
    job = enqueued.job
  } else if (canRecoverInitialGenerationJob(job)) {
    const retried = await retryInitialPlanGeneration(admin, job)
    if (retried) job = retried
  }

  // Skip Instant-stamped jobs on the coaching auto path.
  if (job.product_kind === 'digital') {
    return {
      clientId,
      name,
      status: 'skipped',
      detail: 'job is stamped Instant digital — coaching auto path skipped',
    }
  }

  let journeyCreated = false
  if (planSlug !== 'offer_1_month') {
    const journey = await ensureAiJourneyPlan(admin, typed)
    if (journey.error) {
      return { clientId, name, status: 'failed', detail: `journey: ${journey.error}` }
    }
    journeyCreated = journey.created
  }

  if (job.status === 'ready' && job.draft_plan_id) {
    const delivered = await deliverPiyushInitialPlan(admin, {
      clientId,
      coachId: coachId!,
      planId: job.draft_plan_id,
      createdAt: typed.created_at,
    })
    const outcome = initialDeliveryStatus(delivered, 'delivered after enqueue')
    return {
      clientId,
      name,
      status: outcome.status,
      detail: outcome.detail,
      planId: job.draft_plan_id,
      journeyCreated,
    }
  }

  if (options?.processInBackground) {
    if (job.status === 'generating' && canRetryInitialGeneration(job.status, job.started_at)) {
      const retried = await retryInitialPlanGeneration(admin, job)
      if (retried) job = retried
    }
    if (shouldStartInitialGeneration(job.status)) {
      return {
        clientId,
        name,
        status: 'generating',
        detail: `job ${job.id} queued for background generation`,
        journeyCreated,
      }
    }
    if (job.status === 'generating') {
      return {
        clientId,
        name,
        status: 'generating',
        detail: `job ${job.id} already generating`,
        journeyCreated,
      }
    }
    return {
      clientId,
      name,
      status: 'failed',
      detail: `cannot queue background generation from status ${job.status}`,
      journeyCreated,
    }
  }

  if (job.status === 'generating' && canRetryInitialGeneration(job.status, job.started_at)) {
    const retried = await retryInitialPlanGeneration(admin, job)
    if (retried) job = retried
  }

  if (!shouldStartInitialGeneration(job.status)) {
    return {
      clientId,
      name,
      status: 'failed',
      detail: `cannot start generation from status ${job.status}`,
      journeyCreated,
    }
  }

  await processInitialPlanGeneration(job.id)

  const { data: refreshed } = await admin
    .from('initial_plan_generation_jobs')
    .select('*')
    .eq('id', job.id)
    .maybeSingle()
  const latest = (refreshed as InitialPlanGenerationJob | null) ?? job

  if (latest.status === 'ready' && latest.draft_plan_id) {
    const { data: plan } = await admin
      .from('plans')
      .select('id, delivered_at, active')
      .eq('id', latest.draft_plan_id)
      .maybeSingle()

    if (plan?.delivered_at && plan.active) {
      return {
        clientId,
        name,
        status: 'sent',
        detail: 'generated and delivered',
        planId: latest.draft_plan_id,
        journeyCreated,
      }
    }

    const delivered = await deliverPiyushInitialPlan(admin, {
      clientId,
      coachId: coachId!,
      planId: latest.draft_plan_id,
      createdAt: typed.created_at,
    })
    const outcome = initialDeliveryStatus(delivered, 'generated and delivered')
    return {
      clientId,
      name,
      status: outcome.status,
      detail: outcome.detail,
      planId: latest.draft_plan_id,
      journeyCreated,
    }
  }

  return {
    clientId,
    name,
    status: 'failed',
    detail:
      latest.error_message ??
      `generation ended as ${latest.status}${latest.error_code ? ` (${latest.error_code})` : ''}`,
    journeyCreated,
  }
}

/** List auto-initial coaches' clients still waiting on an initial plan (no delivery yet). */
export async function listPiyushPendingInitialPlanClients(
  admin: SupabaseClient,
  limit = 20
): Promise<OnboardingProfile[]> {
  const coachIds = [PIYUSH_COACH_ID, RAKSHIT_COACH_ID]
  // Over-fetch so we can filter Instant-only / expired / orphans before applying limit.
  const fetchLimit = Math.max(limit * 8, 80)
  const { data, error } = await admin
    .from('profiles')
    .select('*')
    .in('coach_id', coachIds)
    .eq('onboarding_complete', true)
    .eq('plan_delivered', false)
    .eq('payment_confirmed', true)
    .order('created_at', { ascending: true })
    .limit(fetchLimit)

  if (error || !data?.length) return []

  const entitled = (data as OnboardingProfile[]).filter((row) => hasClientEntitlement(row))
  if (!entitled.length) return []

  const clientIds = entitled.map((row) => row.id)
  let deliveredPlans: { client_id: string }[]
  let activePlans: { client_id: string }[]
  let readyJobs: { client_id: string }[]
  let purchaseRows: { user_id: string; plan_slug: string | null; status: string }[]
  try {
    ;[deliveredPlans, activePlans, readyJobs, purchaseRows] = await Promise.all([
      queryInBatches(clientIds, (batch) =>
        admin.from('plans').select('client_id').in('client_id', batch).not('delivered_at', 'is', null)
      ),
      queryInBatches(clientIds, (batch) =>
        admin.from('plans').select('client_id').in('client_id', batch).eq('active', true)
      ),
      queryInBatches(clientIds, (batch) =>
        admin
          .from('initial_plan_generation_jobs')
          .select('client_id, status')
          .in('client_id', batch)
          .eq('status', 'ready')
          // Ready jobs with no draft are recoverable now; only real drafts wait for the send window.
          .not('draft_plan_id', 'is', null)
      ),
      queryInBatches(clientIds, (batch) =>
        admin.from('purchases').select('user_id, plan_slug, status').in('user_id', batch)
      ),
    ])
  } catch {
    // Fail closed: if we cannot verify delivery history, return empty rather than over-queue.
    return []
  }

  const hasDelivered = new Set(deliveredPlans.map((p) => p.client_id))
  const hasActive = new Set(activePlans.map((p) => p.client_id))
  const hasReadyJob = new Set(readyJobs.map((p) => p.client_id))

  const hasDigital = new Set<string>()
  const hasCoaching = new Set<string>()
  for (const row of purchaseRows) {
    const status = (row.status || '').toLowerCase()
    const paid = status === 'paid' || status === 'captured' || status === 'completed' || !status
    if (!paid || !row.plan_slug) continue
    if (isDigitalPlanSlug(row.plan_slug)) hasDigital.add(row.user_id)
    else hasCoaching.add(row.user_id)
  }

  // Entitled + auto-delivery only. Orphans (delivered_at but inactive) stay in this list
  // because plan_delivered is false — repair path reactivates them instead of skipping forever.
  const candidates = entitled.filter((row) => {
    if (!shouldAutoJourneyAndDeliverInitialPlan(row.coach_id, row.created_at)) return false
    // Instant-only buyers belong on digital fulfillment, not coaching auto-deliver.
    if (hasDigital.has(row.id) && !hasCoaching.has(row.id)) return false
    // Ready drafts wait here until the shared 1–2 hour send time. The release
    // cron delivers them; keeping them in this list would block new generates.
    if (hasReadyJob.has(row.id) && !instantPlanWindowOpen(row.onboarding_completed_at, row.id)) {
      return false
    }
    return true
  })

  // Prefer orphans / ready drafts (seconds) over brand-new generates (minutes).
  candidates.sort((a, b) => {
    const score = (row: OnboardingProfile) => {
      const orphan = hasDelivered.has(row.id) && !hasActive.has(row.id) ? 0 : 1
      const ready = hasReadyJob.has(row.id) ? 0 : 1
      const flagSync = hasActive.has(row.id) ? 0 : 2
      return orphan * 10 + ready + flagSync
    }
    const diff = score(a) - score(b)
    if (diff !== 0) return diff
    return String(a.created_at ?? '').localeCompare(String(b.created_at ?? ''))
  })

  return candidates.slice(0, limit)
}

/**
 * Process up to `limit` clients stuck without a delivered initial plan.
 * Sequential — each full generate can take minutes.
 */
export async function processPiyushPendingInitialPlans(
  admin: SupabaseClient,
  limit = 3,
  options?: { processInBackground?: boolean }
): Promise<PiyushInitialPlanResult[]> {
  // Over-fetch so a fresh in-flight job at the front cannot starve everyone behind it.
  const clients = await listPiyushPendingInitialPlanClients(admin, Math.max(limit * 8, 24))
  const results: PiyushInitialPlanResult[] = []
  let progressed = 0
  for (const client of clients) {
    if (progressed >= limit) break
    const result = await runPiyushInitialPlanForClient(admin, client.id, options)
    results.push(result)
    const stillRunning = result.status === 'generating' && /already generating/i.test(result.detail)
    if (!stillRunning) progressed += 1
  }
  return results
}
