import type { SupabaseClient } from '@supabase/supabase-js'
import { isCheckinPendingAutoReply } from '@/lib/checkin-pending-auto-reply'
import {
  coachRequiresManualPlanDelivery,
  coachUsesFifoWorkQueue,
  isAutoDeliveryCoach,
  clientRequiresJourneySetup,
  shouldAutoProcessCoachWorkQueue,
} from '@/lib/coach-delivery-policy'
import { isTrialClientHiddenFromCoaches } from '@/lib/coach-roster-visibility'
import { formatGenerationFailureSubtitle, getGenerationFailureGuidance } from '@/lib/generation-failure-guidance'
import { buildPlanSlugByClient } from '@/lib/client-plan-tier'
import { hasClientEntitlement, type AccessSource } from '@/lib/entitlements'
import { listPendingLeagueCertificateWinners } from '@/lib/league/service'
import { buildLeagueCertificateChatGptPrompt } from '@/lib/league/certificate-prompt'
import { LEAGUE_TIER_LABELS } from '@/lib/league/scoring'
import { isUnfinishedCoachReviewDraftTitle, parsePlanMeta } from '@/lib/plan-metadata'
import { DRAFT_GENERATING_WINDOW_MS } from '@/lib/ai/draft-status'
import {
  isWorkQueueChatVisibleAt,
  WORK_QUEUE_CHAT_VISIBLE_FROM_ISO,
} from '@/lib/coach-chat-attention'
import { loadWaitingSinceByConversation } from '@/lib/coach-chat-waiting'
import { fetchAllRows } from '@/lib/supabase/fetch-all-rows'

export { isWorkQueueChatVisibleAt, WORK_QUEUE_CHAT_VISIBLE_FROM_ISO } from '@/lib/coach-chat-attention'

/** Unfinished auto drafts that should not count as a real prior delivery or ready review item. */
function isUnfinishedQueueDraftTitle(title: string | null | undefined): boolean {
  return isUnfinishedCoachReviewDraftTitle(title)
}

export type WorkQueueTaskType =
  | 'initial_plan'
  | 'journey_setup'
  | 'plan_change_request'
  | 'checkin_review'
  | 'call_request'
  | 'unread_chat'
  | 'issue_report'
  | 'league_certificate'
  | 'other'

export type WorkQueueTask = {
  id: string
  type: WorkQueueTaskType
  title: string
  subtitle: string
  href: string
  clientId?: string
  clientName?: string
  /** @deprecated Queue order is oldest received first — kept for API compatibility. */
  priority: number
  /** Latest source activity. Completions compare against this so new activity re-queues a task. */
  createdAt: string
  /** Unread chats: oldest unread message. Used for order only. */
  waitingSince?: string
  /** Coach-facing next steps when a task needs recovery (e.g. failed AI generation). */
  coachNextSteps?: string[]
  /** Paste-ready ChatGPT prompt (virtual certificate). */
  copyPrompt?: string
  /** Latest purchased plan slug, used to colour the card by commitment length. */
  planSlug?: string | null
  /** Distinguishes paying clients from enrollment-code seats. */
  accessSource?: AccessSource | null
}

/** Equal numeric priority for API compatibility — display order is FIFO or type/tier. */
const QUEUE_PRIORITY = 1

/** New-client first plans before check-ins, chat, and certificates. */
function taskTypeRank(type: WorkQueueTaskType): number {
  if (type === 'initial_plan' || type === 'journey_setup') return 0
  if (type === 'plan_change_request') return 1
  return 2
}

type GenerationJobRow = {
  id: string
  client_id: string
  status: string
  draft_plan_id: string | null
  error_code: string | null
  error_message: string | null
  queued_at: string | null
  started_at: string | null
}

/** Match manual-plan stale window — hide queue items only while generation is still live. */
const ACTIVE_GENERATION_STALE_MS = 20 * 60 * 1000

function isActivelyGenerating(job: GenerationJobRow | undefined): boolean {
  if (!job) return false
  if (job.status !== 'queued' && job.status !== 'generating') return false
  const anchor = job.started_at ?? job.queued_at
  if (!anchor) return true
  const age = Date.now() - new Date(anchor).getTime()
  return Number.isFinite(age) ? age < ACTIVE_GENERATION_STALE_MS : true
}

/** 12-month clients first, then FIFO within each tier. */
function planTierRank(planSlug: string | null | undefined): number {
  if (planSlug === '12_months') return 0
  if (planSlug === '6_months') return 1
  if (planSlug === '3_months') return 2
  return 3
}

/**
 * Oldest received first for everyone, so new messages and calls join at the bottom.
 * Chats use their oldest unread message, so a follow-up keeps the client's place.
 * Non-auto coaches additionally see plan work first.
 */
function sortTasks(tasks: WorkQueueTask[], fifo: boolean): WorkQueueTask[] {
  return [...tasks].sort((a, b) => {
    if (!fifo) {
      const typeDiff = taskTypeRank(a.type) - taskTypeRank(b.type)
      if (typeDiff !== 0) return typeDiff
      const tierDiff = planTierRank(a.planSlug) - planTierRank(b.planSlug)
      if (tierDiff !== 0) return tierDiff
    }
    const aTime = Date.parse(a.waitingSince ?? a.createdAt)
    const bTime = Date.parse(b.waitingSince ?? b.createdAt)
    const safeA = Number.isFinite(aTime) ? aTime : 0
    const safeB = Number.isFinite(bTime) ? bTime : 0
    if (safeA !== safeB) return safeA - safeB
    // Stable tie-break so order does not jump between refreshes.
    return a.id.localeCompare(b.id)
  })
}

/**
 * Ready active plans without downloading nutrition/workout text blobs.
 * Prefers the has_core_content flag (migration); falls back to NULL checks only.
 */
async function fetchReadyActivePlanClientIds(
  supabase: SupabaseClient,
  coachId: string,
  pendingClientIds: Set<string>
): Promise<Set<string>> {
  if (pendingClientIds.size === 0) return new Set()

  const primary = await supabase
    .from('plans')
    .select('client_id')
    .eq('coach_id', coachId)
    .eq('active', true)
    .eq('has_core_content', true)
    .not('delivered_at', 'is', null)

  if (!primary.error) {
    return new Set(
      (primary.data ?? [])
        .map((row) => row.client_id as string)
        .filter((id) => pendingClientIds.has(id))
    )
  }

  // Pre-migration fallback: IS NOT NULL does not detoast large plan text.
  const fallback = await supabase
    .from('plans')
    .select('client_id')
    .eq('coach_id', coachId)
    .eq('active', true)
    .not('delivered_at', 'is', null)
    .not('nutrition_plan', 'is', null)
    .not('workout_plan', 'is', null)

  return new Set(
    (fallback.data ?? [])
      .map((row) => row.client_id as string)
      .filter((id) => pendingClientIds.has(id))
  )
}

/**
 * Build the coach work queue.
 *
 * Performance notes:
 * - Two parallel query waves (coach-scoped, then plan/issue scoped)
 * - Prefer coach_id filters over giant client_id IN lists (those inflate GET URLs and hang)
 * - Never download nutrition/workout plan text just to check readiness
 */
export async function getCoachWorkQueue(
  supabase: SupabaseClient,
  coachId: string
): Promise<WorkQueueTask[]> {
  const tasks: WorkQueueTask[] = []

  // Wave 1 — all coach-scoped reads in parallel (indexed coach_id paths).
  const [
    clientsResult,
    { data: planChangeRequests },
    { data: pendingCheckins },
    { data: callRequests },
    { data: unreadChats },
    { data: completedRows },
    waitingSinceByConversation,
  ] = await Promise.all([
    // One unpaged select stops at 1000. This coach already has more clients than that,
    // and unread chats for the rest were dropped from the queue.
    fetchAllRows((from, to) =>
      supabase
        .from('profiles')
        .select('id, name, email, plan_delivered, onboarding_complete, created_at, payment_confirmed, access_source, subscription_expires_at, journey_goal, coach_service')
        .eq('coach_id', coachId)
        .order('id', { ascending: true })
        .range(from, to)
    ),
    supabase
      .from('plan_change_requests')
      .select('id, client_id, status, draft_plan_id, scope, locked_at, draft_ready_at, error_message, request_text')
      .eq('coach_id', coachId)
      .in('status', ['generating', 'draft_ready', 'in_review', 'awaiting_planner'])
      .order('locked_at', { ascending: true }),
    supabase
      .from('checkins')
      .select('id, client_id, submitted_at, checkin_type, coaching_week, auto_reply_at, auto_replied_at, reviewed')
      .eq('coach_id', coachId)
      .eq('reviewed', false)
      .order('submitted_at', { ascending: true }),
    supabase
      .from('call_requests')
      .select('id, conversation_id, client_id, status, requested_at, scheduled_for, source')
      .eq('coach_id', coachId)
      .in('status', ['requested', 'scheduled'])
      .order('requested_at', { ascending: true }),
    // Only unread chats — opening a thread clears unread and must not re-queue it.
    // Pre-1 Dec 2026 backlog stays out of the attention queue.
    supabase
      .from('coach_conversations')
      .select('id, client_id, unread_by_coach, last_message_at, last_message_preview')
      .eq('coach_id', coachId)
      .gt('unread_by_coach', 0)
      .gte('last_message_at', WORK_QUEUE_CHAT_VISIBLE_FROM_ISO)
      .neq('status', 'closed')
      .order('last_message_at', { ascending: true }),
    supabase
      .from('coach_work_queue_completions')
      .select('task_id, task_created_at')
      .eq('coach_id', coachId),
    loadWaitingSinceByConversation(supabase, coachId),
  ])

  if (clientsResult.error) {
    throw new Error(clientsResult.error)
  }
  const clients = clientsResult.data

  const visibleClients = (clients ?? []).filter(
    (c) => !isTrialClientHiddenFromCoaches(c) && (c as { coach_service?: string | null }).coach_service !== 'ai'
  )
  const clientNameById = new Map(
    visibleClients.map((c) => [c.id, c.name || c.email || 'Client'])
  )
  const aiPlanChangeNames = new Map<string, string>()
  if (isAutoDeliveryCoach(coachId)) {
    for (const client of clients ?? []) {
      if ((client as { coach_service?: string | null }).coach_service !== 'ai') continue
      if (isTrialClientHiddenFromCoaches(client)) continue
      aiPlanChangeNames.set(client.id, client.name || client.email || 'Client')
    }
  }
  const pendingClientIds = new Set(
    visibleClients
      .filter((c) => !c.plan_delivered && c.onboarding_complete)
      .map((c) => c.id)
  )

  // Wave 2 — still coach_id scoped (no giant .in(clientIds) URL payloads).
  const [
    { data: generationJobs },
    { data: undeliveredDrafts },
    activePlanReadyByClient,
    { data: issueRows },
    { data: purchases },
    { data: weeklyCheckinRows },
    { data: priorDeliveredRows },
  ] = await Promise.all([
    pendingClientIds.size > 0
      ? supabase
          .from('initial_plan_generation_jobs')
          .select('id, client_id, status, draft_plan_id, error_code, error_message, queued_at, started_at')
          .eq('coach_id', coachId)
          .in('status', ['queued', 'generating', 'ready', 'failed'])
          .order('queued_at', { ascending: false })
      : Promise.resolve({ data: [] as GenerationJobRow[] }),
    pendingClientIds.size > 0
      ? supabase
          .from('plans')
          .select('id, client_id, created_at, title')
          .eq('coach_id', coachId)
          .is('delivered_at', null)
          .order('created_at', { ascending: false })
      : Promise.resolve({ data: [] as { id: string; client_id: string; created_at: string; title: string | null }[] }),
    fetchReadyActivePlanClientIds(supabase, coachId, pendingClientIds),
    // Join profiles so we never ship a huge client_id=in.(...) query string.
    supabase
      .from('issue_reports')
      .select('id, client_id, description, created_at, status, profiles!inner(coach_id)')
      .eq('profiles.coach_id', coachId)
      .in('status', ['open', 'investigating'])
      .order('created_at', { ascending: true }),
    supabase
      .from('purchases')
      .select('user_id, plan_slug, status, created_at, profiles!inner(coach_id)')
      .eq('profiles.coach_id', coachId)
      .in('status', ['captured', 'redeemed']),
    // Used with first-plan exception below for journey / cold initial-plan gating.
    pendingClientIds.size > 0
      ? supabase
          .from('checkins')
          .select('client_id')
          .eq('coach_id', coachId)
          .eq('checkin_type', 'weekly')
      : Promise.resolve({ data: [] as { client_id: string }[] }),
    pendingClientIds.size > 0
      ? supabase
          .from('plans')
          .select('client_id, title')
          .eq('coach_id', coachId)
          .not('delivered_at', 'is', null)
      : Promise.resolve({ data: [] as { client_id: string; title: string | null }[] }),
  ])

  const clientsWithWeeklyCheckin = new Set<string>()
  for (const row of weeklyCheckinRows ?? []) {
    if (pendingClientIds.has(row.client_id)) clientsWithWeeklyCheckin.add(row.client_id)
  }

  const clientsWithPriorDelivery = new Set<string>()
  for (const row of priorDeliveredRows ?? []) {
    if (!pendingClientIds.has(row.client_id)) continue
    // Auto-published unfinished AI drafts do not count as a real prior delivery.
    if (isUnfinishedQueueDraftTitle(row.title)) continue
    clientsWithPriorDelivery.add(row.client_id)
  }

  const planSlugByClient = buildPlanSlugByClient(purchases ?? [])

  const latestDraftByClient = new Map<string, { id: string; created_at: string }>()
  for (const draft of undeliveredDrafts ?? []) {
    if (!pendingClientIds.has(draft.client_id)) continue
    // Undelivered AI drafts (including "AI Draft · Ready for coach note/review")
    // are the review queue — do not filter them out by title.
    if (!latestDraftByClient.has(draft.client_id)) {
      latestDraftByClient.set(draft.client_id, { id: draft.id, created_at: draft.created_at })
    }
  }

  const generationByClient = new Map<string, GenerationJobRow>()
  for (const job of (generationJobs ?? []) as GenerationJobRow[]) {
    if (!pendingClientIds.has(job.client_id)) continue
    // Newest first from query order — keep the latest job per pending client.
    if (!generationByClient.has(job.client_id)) {
      generationByClient.set(job.client_id, job)
    }
  }

  const issues = (issueRows ?? []).filter((issue) => clientNameById.has(issue.client_id))

  const manualPlanDelivery = coachRequiresManualPlanDelivery(coachId)

  for (const client of visibleClients) {
    // Only surface plan work after onboarding completion is persisted.
    // Incomplete clients never reach the dashboard, so they are not queue work.
    if (client.plan_delivered || !client.onboarding_complete) continue
    // Content is authoritative: diet + workout on the active plan means the queue item is done.
    if (activePlanReadyByClient.has(client.id)) continue

    const generation = generationByClient.get(client.id)
    const draft = latestDraftByClient.get(client.id)
    const clientName = clientNameById.get(client.id) ?? 'Client'
    // While AI is writing, keep this client off the queue — even if a partial diet draft already exists.
    if (isActivelyGenerating(generation)) continue

    const generationFailed =
      generation?.status === 'failed' ||
      ((generation?.status === 'queued' || generation?.status === 'generating') &&
        !isActivelyGenerating(generation))

    const readyDraftId =
      generation?.status === 'ready'
        ? generation.draft_plan_id || draft?.id || null
        : generationFailed
          ? null
          : draft?.id || null
    const hasWeeklyCheckin = clientsWithWeeklyCheckin.has(client.id)
    // New clients (never received a plan) must still appear for first journey/plan work.
    // Re-queued / prior-delivery clients only return after a weekly check-in.
    const canShowColdPlanWork =
      hasWeeklyCheckin || !clientsWithPriorDelivery.has(client.id)

    // Journey setup only for new clients (joined on/after cutoff). Old roster
    // without a journey goal must not flood the queue.
    const needsJourneySetup = clientRequiresJourneySetup(client.created_at)
    if (
      manualPlanDelivery &&
      needsJourneySetup &&
      !client.journey_goal?.trim() &&
      !readyDraftId &&
      !generationFailed
    ) {
      if (!canShowColdPlanWork) continue
      tasks.push({
        id: `journey-${client.id}`,
        type: 'journey_setup',
        title: 'Set client journey plan',
        subtitle: hasWeeklyCheckin
          ? `${clientName} · weekly check-in in — define the coaching roadmap before generating a draft`
          : `${clientName} · define the coaching roadmap before generating a draft`,
        href: `/coach/client/${client.id}#journey-plan`,
        clientId: client.id,
        clientName,
        priority: QUEUE_PRIORITY,
        createdAt: client.created_at ?? new Date().toISOString(),
        coachNextSteps: [
          'Open the client profile and write the journey goal (multi-phase roadmap).',
          'Save the journey plan, then generate an AI draft for your review.',
        ],
      })
      continue
    }

    // Old clients (pre-journey cutoff) do not need a journey plan. Still queue
    // them for initial generate / ready draft / failure recovery when they have
    // never received a plan — otherwise never-delivered clients disappear.

    const title =
      generation?.status === 'ready' || readyDraftId
        ? 'Initial plan generated — ready for review'
        : generationFailed
          ? 'AI plan generation failed'
          : manualPlanDelivery && !readyDraftId && !generation
            ? 'Generate initial plan draft'
            : 'AI plan is generating'
    const isColdStart =
      !readyDraftId && !generationFailed && !generation
    if (isColdStart && !canShowColdPlanWork) continue
    const href = readyDraftId
      ? `/coach/plan/${readyDraftId}`
      : generationFailed
        ? `/coach/client/${client.id}/generate-plan?intent=initial`
        : manualPlanDelivery && needsJourneySetup && !readyDraftId && !generation
          ? `/coach/client/${client.id}#journey-plan`
          : manualPlanDelivery && !readyDraftId && !generation
            ? `/coach/client/${client.id}/generate-plan?intent=initial`
            : `/coach/client/${client.id}`
    const failedGuidance =
      generationFailed
        ? getGenerationFailureGuidance(generation?.error_code, generation?.error_message)
        : null
    tasks.push({
      id: `plan-${client.id}`,
      type: 'initial_plan',
      title,
      subtitle: failedGuidance
        ? formatGenerationFailureSubtitle(clientName, generation?.error_code, generation?.error_message)
        : clientName,
      href,
      clientId: client.id,
      clientName,
      priority: QUEUE_PRIORITY,
      createdAt: generation?.queued_at ?? draft?.created_at ?? client.created_at ?? new Date().toISOString(),
      coachNextSteps:
        failedGuidance?.nextSteps ??
        (manualPlanDelivery && !readyDraftId && !generation
          ? needsJourneySetup
            ? [
                'Journey plan is saved. Generate an AI draft from the client profile.',
                'Review the draft, add a coach note, then Deliver to client from the plan page.',
                'Mark complete only after the plan is already delivered — it does not send the plan.',
              ]
            : [
                'Generate an AI draft from the client profile (journey plan is optional for this client).',
                'Review the draft, add a coach note, then Deliver to client from the plan page.',
                'Mark complete only after the plan is already delivered — it does not send the plan.',
              ]
          : manualPlanDelivery && readyDraftId
            ? [
                'Open Start, review the draft, and add a coach note for the client.',
                'Use Deliver to client on the plan page — Mark complete will not publish.',
              ]
            : undefined),
    })
  }

  for (const change of planChangeRequests ?? []) {
    if (change.status === 'generating') continue
    const name = clientNameById.get(change.client_id) ?? aiPlanChangeNames.get(change.client_id)
    if (!name) continue
    const forPlanner = change.status === 'awaiting_planner'
    const ready = change.status === 'draft_ready' || change.status === 'in_review'
    const requestLine = typeof change.request_text === 'string' ? change.request_text.trim() : ''
    tasks.push({
      id: `plan-change-${change.id}`,
      type: 'plan_change_request',
      title: forPlanner
        ? change.error_message
          ? 'Plan check failed'
          : 'Client plan change'
        : ready
          ? 'Client plan change ready for review'
          : change.status === 'generating'
            ? 'Client plan change generating'
            : 'Client plan change request',
      subtitle: `${name} · ${change.scope}${requestLine ? ` · ${requestLine.slice(0, 80)}` : ''}${change.error_message ? ` · ${change.error_message}` : ''}`,
      href: forPlanner
        ? `/coach/client/${change.client_id}/planner?request=${change.id}`
        : change.draft_plan_id
          ? `/coach/plan/${change.draft_plan_id}`
          : `/coach/client/${change.client_id}`,
      clientId: change.client_id,
      clientName: name,
      priority: QUEUE_PRIORITY,
      createdAt: change.locked_at ?? change.draft_ready_at ?? new Date().toISOString(),
      coachNextSteps: forPlanner
        ? change.error_message
          ? [
              'The planner failed its check 3 times. Nothing was published.',
              'Open the planner and describe the change again.',
            ]
          : [
              'Open the planner for this client. Their request is already in the chat.',
              'Tell the planner what to change. It publishes after its own check passes.',
            ]
        : manualPlanDelivery
          ? [
              'Open the draft, review changes, and add a coach note.',
              'Deliver from the plan page. Mark complete only clears the queue after delivery.',
            ]
          : undefined,
    })
  }

  // Weekly draft in-flight / ready state (same pattern as initial plan generation).
  const weeklyCheckinIds = new Set(
    (pendingCheckins ?? [])
      .filter((c) => c.checkin_type === 'weekly' && clientNameById.has(c.client_id))
      .map((c) => c.id as string)
  )
  const weeklyDraftByCheckinId = new Map<string, { id: string; updated_at: string }>()
  const weeklyDraftGenerating = new Set<string>()

  if (weeklyCheckinIds.size > 0) {
    const sinceIso = new Date(Date.now() - DRAFT_GENERATING_WINDOW_MS).toISOString()
    const [{ data: weeklyDraftRows }, { data: weeklyDraftLogs }] = await Promise.all([
      supabase
        .from('plans')
        .select('id, client_id, title, coach_notes, updated_at')
        .eq('coach_id', coachId)
        .eq('active', false)
        .is('delivered_at', null)
        .ilike('title', 'AI Draft%')
        .order('updated_at', { ascending: false })
        .limit(120),
      supabase
        .from('ai_generation_logs')
        .select('action, success, created_at, rendered_output, validation_result')
        .eq('coach_id', coachId)
        .in('action', [
          'weekly_draft_started',
          'weekly_draft_manual',
          'weekly_draft_retry',
          'weekly_draft_auto',
        ])
        .gte('created_at', sinceIso)
        .order('created_at', { ascending: false })
        .limit(120),
    ])

    for (const plan of weeklyDraftRows ?? []) {
      const checkinId = parsePlanMeta(plan).checkinId
      if (!checkinId || !weeklyCheckinIds.has(checkinId)) continue
      if (weeklyDraftByCheckinId.has(checkinId)) continue
      weeklyDraftByCheckinId.set(checkinId, {
        id: plan.id as string,
        updated_at: (plan.updated_at as string) ?? new Date().toISOString(),
      })
    }

    const latestLogByCheckin = new Map<
      string,
      { phase: 'started' | 'finished' | 'failed'; createdAt: string }
    >()
    for (const row of weeklyDraftLogs ?? []) {
      const output = row.rendered_output as { checkinId?: string; phase?: string } | null
      const checkinId = output?.checkinId
      if (!checkinId || !weeklyCheckinIds.has(checkinId)) continue
      if (latestLogByCheckin.has(checkinId)) continue
      const isStarted =
        row.action === 'weekly_draft_started' ||
        output?.phase === 'started' ||
        row.validation_result === 'started'
      let phase: 'started' | 'finished' | 'failed' = 'finished'
      if (isStarted) phase = 'started'
      else if (!row.success) phase = 'failed'
      latestLogByCheckin.set(checkinId, {
        phase,
        createdAt: row.created_at as string,
      })
    }

    for (const [checkinId, log] of latestLogByCheckin) {
      if (log.phase !== 'started') continue
      if (weeklyDraftByCheckinId.has(checkinId)) continue
      const age = Date.now() - new Date(log.createdAt).getTime()
      if (Number.isFinite(age) && age < DRAFT_GENERATING_WINDOW_MS) {
        weeklyDraftGenerating.add(checkinId)
      }
    }
  }

  for (const checkin of pendingCheckins ?? []) {
    if (isCheckinPendingAutoReply(checkin)) continue
    if (!clientNameById.has(checkin.client_id)) continue
    const name = clientNameById.get(checkin.client_id) ?? 'Client'
    if (checkin.checkin_type === 'mid_week') continue
    const isWeekly = checkin.checkin_type === 'weekly'

    // Hide weekly check-in while AI draft is generating (mirrors initial plan).
    if (isWeekly && weeklyDraftGenerating.has(checkin.id)) continue

    const readyDraft = isWeekly ? weeklyDraftByCheckinId.get(checkin.id) : null
    tasks.push({
      id: `checkin-${checkin.id}`,
      type: 'checkin_review',
      title: readyDraft
        ? 'Weekly AI draft ready for review'
        : checkin.checkin_type === 'mid_week'
          ? 'Review Mid-Week Check-in'
          : 'Review Weekly Check-in',
      subtitle: readyDraft ? `${name} · open the draft, then deliver when ready` : name,
      href: readyDraft ? `/coach/plan/${readyDraft.id}` : `/coach/checkin/${checkin.id}`,
      clientId: checkin.client_id,
      clientName: name,
      priority: QUEUE_PRIORITY,
      createdAt: readyDraft?.updated_at ?? checkin.submitted_at,
      coachNextSteps: readyDraft
        ? [
            'Open Start to review the AI draft.',
            'Add a coach note if needed, then Publish / Deliver to the client.',
            'Mark complete only after the plan is delivered — it does not send the plan.',
          ]
        : undefined,
    })
  }

  const callNameById = new Map(clientNameById)
  for (const client of clients ?? []) {
    if (isTrialClientHiddenFromCoaches(client)) continue
    if (!callNameById.has(client.id)) {
      callNameById.set(client.id, client.name || client.email || 'Client')
    }
  }

  for (const request of callRequests ?? []) {
    if (!callNameById.has(request.client_id)) continue
    const name = callNameById.get(request.client_id) ?? 'Client'
    tasks.push({
      id: `call-${request.id}`,
      type: 'call_request',
      title: `Weekly call with ${name}`,
      subtitle: 'Client started this call — call when ready',
      href: `/coach/chat/${request.conversation_id}`,
      clientId: request.client_id,
      clientName: name,
      priority: QUEUE_PRIORITY,
      createdAt: request.requested_at,
    })
  }

  for (const conv of unreadChats ?? []) {
    if (!clientNameById.has(conv.client_id)) continue
    if (!isWorkQueueChatVisibleAt(conv.last_message_at)) continue
    if ((conv.unread_by_coach ?? 0) <= 0) continue
    const name = clientNameById.get(conv.client_id) ?? 'Client'
    tasks.push({
      id: `chat-${conv.id}`,
      type: 'unread_chat',
      title: `Reply to ${name}`,
      subtitle: conv.last_message_preview ?? 'New message',
      href: `/coach/chat/${conv.id}`,
      clientId: conv.client_id,
      clientName: name,
      priority: QUEUE_PRIORITY,
      createdAt: conv.last_message_at ?? new Date().toISOString(),
      waitingSince: waitingSinceByConversation.get(conv.id),
    })
  }

  for (const issue of issues) {
    const name = clientNameById.get(issue.client_id) ?? 'Client'
    tasks.push({
      id: `issue-${issue.id}`,
      type: 'issue_report',
      title: 'Issue Report',
      subtitle: `${name}: ${issue.description.slice(0, 60)}`,
      href: `/coach/client/${issue.client_id}`,
      clientId: issue.client_id,
      clientName: name,
      priority: QUEUE_PRIORITY,
      createdAt: issue.created_at,
    })
  }

  try {
    const certificateWinners = await listPendingLeagueCertificateWinners(supabase, coachId)
    for (const winner of certificateWinners) {
      if (!clientNameById.has(winner.clientId)) continue
      const name = clientNameById.get(winner.clientId) ?? winner.displayName
      const monthLabel = new Date(`${winner.endsOn}T00:00:00.000Z`).toLocaleString('en-IN', {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      })
      tasks.push({
        id: `league-cert-${winner.seasonKey}-${winner.clientId}`,
        type: 'league_certificate',
        title: 'Send virtual certificate',
        subtitle: `${name} · ${LEAGUE_TIER_LABELS[winner.tier]} top 10% · ${monthLabel}`,
        href: `/coach/client/${winner.clientId}`,
        clientId: winner.clientId,
        clientName: name,
        priority: QUEUE_PRIORITY,
        createdAt: `${winner.endsOn}T23:59:59.000Z`,
        coachNextSteps: [
          `Issue the virtual certificate for finishing top 10% of ${LEAGUE_TIER_LABELS[winner.tier]} in ${monthLabel}.`,
          'Copy the ChatGPT prompt, generate the certificate image, send it to the client, then mark this complete.',
        ],
        copyPrompt: buildLeagueCertificateChatGptPrompt({
          displayName: name,
          tier: winner.tier,
          rank: winner.rank,
          points: winner.points,
          monthLabel,
        }),
      })
    }
  } catch (error) {
    console.error('[work-queue] league certificate leftovers failed', error)
  }

  const completionByTaskId = new Map(
    (completedRows ?? []).map((row) => [
      row.task_id as string,
      row.task_created_at as string | null,
    ])
  )

  const endedClientIds = new Set(
    visibleClients.filter((client) => !hasClientEntitlement(client)).map((client) => client.id)
  )
  const accessSourceByClient = new Map(
    visibleClients.map((client) => [client.id, (client.access_source ?? null) as AccessSource | null])
  )

  const visibleTasks = tasks.filter((task) => {
    if (task.clientId && endedClientIds.has(task.clientId)) return false
    // Query only returns unread_by_coach > 0 after the Dec-1 cutoff. A prior
    // Complete must not hide a thread the coach still has not read.
    if (task.type === 'unread_chat') return true
    if (!completionByTaskId.has(task.id)) return true
    const completedSourceAt = completionByTaskId.get(task.id)
    if (!completedSourceAt) return false
    const taskAt = Date.parse(task.createdAt)
    const completedAt = Date.parse(completedSourceAt)
    return Number.isFinite(taskAt) && Number.isFinite(completedAt) && taskAt > completedAt
  })

  return sortTasks(
    visibleTasks.map((task) => ({
      ...task,
      planSlug: task.clientId ? planSlugByClient.get(task.clientId) ?? null : null,
      accessSource: task.clientId ? accessSourceByClient.get(task.clientId) ?? null : null,
    })),
    coachUsesFifoWorkQueue(coachId)
  )
}

export type WorkQueueFilter = Exclude<WorkQueueTaskType, 'journey_setup'> | 'all'

export type WorkQueueCounts = {
  initial_plan: number
  plan_change_request: number
  checkin_review: number
  call_request: number
  unread_chat: number
  issue_report: number
  league_certificate: number
  other: number
  total: number
}

export function getWorkQueueCounts(tasks: WorkQueueTask[]): WorkQueueCounts {
  const counts: WorkQueueCounts = {
    initial_plan: 0,
    plan_change_request: 0,
    checkin_review: 0,
    call_request: 0,
    unread_chat: 0,
    issue_report: 0,
    league_certificate: 0,
    other: 0,
    total: tasks.length,
  }
  for (const task of tasks) {
    if (task.type === 'journey_setup') {
      counts.initial_plan += 1
    } else {
      counts[task.type] += 1
    }
  }
  return counts
}

export function filterWorkQueue(tasks: WorkQueueTask[], filter: WorkQueueFilter): WorkQueueTask[] {
  if (filter === 'all') return tasks
  if (filter === 'initial_plan') {
    return tasks.filter((t) => t.type === 'initial_plan' || t.type === 'journey_setup')
  }
  return tasks.filter((t) => t.type === filter)
}

/** Auto-delivery coaches see client-started calls and unread coach chats. AI handles the rest. */
export function visibleCoachWorkQueueTasks(
  tasks: WorkQueueTask[],
  coachId: string
): WorkQueueTask[] {
  if (!shouldAutoProcessCoachWorkQueue(coachId)) return tasks
  return tasks.filter((task) => task.type === 'call_request' || task.type === 'unread_chat')
}
