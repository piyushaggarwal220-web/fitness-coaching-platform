import { NextResponse } from 'next/server'
import { queryInBatches } from '@/lib/supabase/chunked-in'
import { createAdminClient } from '@/lib/supabase/admin'
import { hasClientEntitlement } from '@/lib/entitlements'
import { getClientCheckinSchedule, getCoachingDateKey, hasCoachingDayStarted } from '@/lib/checkin-schedule'
import { NotificationTemplates, sendNotification, type NotificationPayload } from '@/lib/notifications/service'
import { processNotificationJobs } from '@/lib/notifications/worker'
import { IMMEDIATE_DRAIN_LIMIT } from '@/lib/notifications/drain-policy'
import { rotateDaily, runWithDeadline } from '@/lib/run-with-deadline'
import { fetchAllRows } from '@/lib/supabase/fetch-all-rows'
import type { Checkin, NotificationType, UserNotification } from '@/types/database'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** Stop creating reminders, then stop pushing them to phones, before the platform kills the run. */
const CREATE_BUDGET_MS = 200_000
const DELIVER_BUDGET_MS = 270_000
const CREATE_CONCURRENCY = 16
const DELIVER_CONCURRENCY = 8

/** Vercel cron: 30 2 * * * (02:30 UTC = 08:00 IST). */

function authorizeCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim()
  if (!secret) {
    // Fail closed in production; allow local/dev without secret for smoke tests.
    if (process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production') {
      return false
    }
    return true
  }

  const auth = request.headers.get('authorization')
  if (auth === `Bearer ${secret}`) return true

  const url = new URL(request.url)
  if (url.searchParams.get('secret') === secret) return true

  return false
}

/** Start/end of the current calendar day in Asia/Kolkata, as UTC ISO strings. */
function getIstDayBoundsUtc(now = new Date()): { startIso: string; endIso: string } {
  const istParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)

  const year = Number(istParts.find((p) => p.type === 'year')?.value)
  const month = Number(istParts.find((p) => p.type === 'month')?.value)
  const day = Number(istParts.find((p) => p.type === 'day')?.value)

  // IST = UTC+05:30 → midnight IST = 18:30 previous UTC day
  const startUtcMs = Date.UTC(year, month - 1, day, 0, 0, 0) - (5 * 60 + 30) * 60 * 1000
  const endUtcMs = startUtcMs + 24 * 60 * 60 * 1000

  return {
    startIso: new Date(startUtcMs).toISOString(),
    endIso: new Date(endUtcMs).toISOString(),
  }
}

type EligibleClient = {
  id: string
  name: string | null
  phone: string | null
  checkin_schedule_started_at: string
  payment_confirmed: boolean | null
  access_source: 'purchase' | 'admin_trial' | 'enrollment_code' | null
  subscription_expires_at: string | null
}

type TrackerDaySummary = {
  client_id: string
  log_date: string
  overall_percent: number | null
  coaching_day: number | null
  coaching_week: number | null
}

type DueReminder = {
  type: NotificationType
  payload: NotificationPayload
}

export async function GET(request: Request) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const startedAt = Date.now()
  /** Counts who is due without creating or sending anything. */
  const dryRun = new URL(request.url).searchParams.get('dryRun') === '1'
  const admin = createAdminClient()
  const now = new Date()
  const { startIso, endIso } = getIstDayBoundsUtc(now)
  const todayKey = getCoachingDateKey(now)

  // Paged: one select stops at 1000 rows and the later clients would never get a reminder.
  const { data: profiles, error: profilesError } = await fetchAllRows((from, to) =>
    admin
      .from('profiles')
      .select(
        'id, name, phone, checkin_schedule_started_at, payment_confirmed, access_source, subscription_expires_at'
      )
      .eq('role', 'client')
      .not('checkin_schedule_started_at', 'is', null)
      .order('id', { ascending: true })
      .range(from, to)
  )

  if (profilesError) {
    console.error('[cron/checkin-reminders] profiles query failed:', profilesError)
    return NextResponse.json({ error: profilesError }, { status: 500 })
  }

  const clients = (profiles as EligibleClient[]).filter((p) => {
    if (!p.checkin_schedule_started_at) return false
    return hasClientEntitlement(p)
  })

  const clientIds = clients.map((c) => c.id)
  let checkinsByClient = new Map<string, Pick<Checkin, 'checkin_type' | 'coaching_week' | 'coaching_day' | 'id' | 'reviewed'>[]>()

  if (clientIds.length > 0) {
    let checkins: Pick<Checkin, 'id' | 'client_id' | 'checkin_type' | 'coaching_week' | 'coaching_day' | 'reviewed'>[]
    try {
      checkins = await queryInBatches(clientIds, (batch) =>
        admin
          .from('checkins')
          .select('id, client_id, checkin_type, coaching_week, coaching_day, reviewed')
          .in('client_id', batch)
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : 'checkins query failed'
      console.error('[cron/checkin-reminders] checkins query failed:', message)
      return NextResponse.json({ error: message }, { status: 500 })
    }

    checkinsByClient = new Map()
    for (const row of checkins) {
      const c = row as Pick<Checkin, 'id' | 'client_id' | 'checkin_type' | 'coaching_week' | 'coaching_day' | 'reviewed'>
      const list = checkinsByClient.get(c.client_id) ?? []
      list.push(c)
      checkinsByClient.set(c.client_id, list)
    }
  }

  const activePlanClientIds = new Set<string>()
  if (clientIds.length > 0) {
    let activePlans: { client_id?: string | null }[]
    try {
      activePlans = await queryInBatches(clientIds, (batch) =>
        admin.from('plans').select('client_id').in('client_id', batch).eq('active', true)
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : 'active plans query failed'
      console.error('[cron/checkin-reminders] active plans query failed:', message)
      return NextResponse.json({ error: message }, { status: 500 })
    }

    for (const row of activePlans) {
      const clientId = (row as { client_id?: string | null }).client_id
      if (clientId) activePlanClientIds.add(clientId)
    }
  }

  const trackerByClient = new Map<string, TrackerDaySummary>()
  if (clientIds.length > 0) {
    let trackerDays: TrackerDaySummary[]
    try {
      trackerDays = await queryInBatches(clientIds, (batch) =>
        admin
          .from('daily_tracker_days')
          .select('client_id, log_date, overall_percent, coaching_day, coaching_week')
          .in('client_id', batch)
          .eq('log_date', todayKey)
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : 'tracker query failed'
      console.error('[cron/checkin-reminders] tracker query failed:', message)
      return NextResponse.json({ error: message }, { status: 500 })
    }

    for (const row of trackerDays) {
      trackerByClient.set(row.client_id, row)
    }
  }

  const sentToday = new Set<string>()
  const pushUserIds = new Set<string>()
  try {
    const [sentRows, pushRows] = await Promise.all([
      queryInBatches(clientIds, (batch) =>
        admin
          .from('user_notifications')
          .select('user_id, type')
          .in('user_id', batch)
          .in('type', ['mid_week_checkin_reminder', 'weekly_checkin_reminder', 'tracker_reminder'])
          .gte('created_at', startIso)
          .lt('created_at', endIso)
      ),
      queryInBatches(clientIds, (batch) =>
        admin.from('push_subscriptions').select('user_id').in('user_id', batch).is('disabled_at', null)
      ),
    ])
    for (const row of sentRows) sentToday.add(`${row.user_id}:${row.type}`)
    for (const row of pushRows) pushUserIds.add(row.user_id as string)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'sent reminders query failed'
    console.error('[cron/checkin-reminders] sent reminders query failed:', message)
    return NextResponse.json({ error: message }, { status: 500 })
  }

  let skipped = 0
  const checkinReminders: DueReminder[] = []
  const trackerReminders: DueReminder[] = []

  for (const client of rotateDaily(clients, todayKey)) {
    const firstName = client.name?.trim()?.split(/\s+/)[0] ?? undefined
    const schedule = getClientCheckinSchedule(
      client.checkin_schedule_started_at,
      checkinsByClient.get(client.id) ?? [],
      now
    )

    for (const task of schedule.weekCheckins.filter((t) => t.status === 'available')) {
      const type: NotificationType =
        task.type === 'mid_week' ? 'mid_week_checkin_reminder' : 'weekly_checkin_reminder'
      if (sentToday.has(`${client.id}:${type}`)) {
        skipped += 1
        continue
      }

      const template =
        task.type === 'mid_week'
          ? NotificationTemplates.midWeekCheckinReminder({
              checkinLabel: task.label,
              coachingWeek: task.coachingWeek,
            })
          : NotificationTemplates.weeklyCheckinReminder({
              checkinLabel: task.label,
              coachingWeek: task.coachingWeek,
            })

      checkinReminders.push({
        type,
        payload: {
          userId: client.id,
          ...template,
          idempotencyKey: `checkin-due:${client.id}:${task.type}:${task.coachingWeek}:${startIso}`,
          metadata: { ...template.metadata, firstName },
        },
      })
    }

    const trackerDay = trackerByClient.get(client.id) ?? null
    const trackerIncomplete = !trackerDay || (trackerDay.overall_percent ?? 0) < 100
    if (
      !hasCoachingDayStarted(client.checkin_schedule_started_at, now) ||
      !activePlanClientIds.has(client.id) ||
      !trackerIncomplete
    ) {
      continue
    }
    if (sentToday.has(`${client.id}:tracker_reminder`)) {
      skipped += 1
      continue
    }

    const template = NotificationTemplates.trackerReminder({
      overallPercent: trackerDay?.overall_percent ?? null,
      coachingDay: trackerDay?.coaching_day ?? null,
      coachingWeek: trackerDay?.coaching_week ?? null,
    })
    trackerReminders.push({
      type: 'tracker_reminder',
      payload: {
        userId: client.id,
        ...template,
        idempotencyKey: `tracker-due:${client.id}:${todayKey}`,
        metadata: { ...template.metadata, firstName, logDate: todayKey },
      },
    })
  }

  // Check-ins matter more than the daily tracker nudge, so everyone's check-in goes first.
  const due = [...checkinReminders, ...trackerReminders]

  if (dryRun) {
    return NextResponse.json({
      dryRun: true,
      checked: clients.length,
      dueCheckins: checkinReminders.length,
      dueTrackers: trackerReminders.length,
      alreadySent: skipped,
      pushClients: pushUserIds.size,
      prepareMs: Date.now() - startedAt,
    })
  }

  const eventIds: { eventId: string; hasPush: boolean }[] = []
  const created = await runWithDeadline(
    due,
    { concurrency: CREATE_CONCURRENCY, deadlineMs: startedAt + CREATE_BUDGET_MS },
    async ({ payload }) => {
      const notification = await sendNotification(payload)
      if (!notification) throw new Error('insert_failed')
      const eventId = (notification as UserNotification & { delivery_event_id?: string | null }).delivery_event_id
      if (eventId) eventIds.push({ eventId, hasPush: pushUserIds.has(payload.userId) })
    }
  )

  // Deliver only this run's events, a few at a time. Whatever is left stays queued for the normal drain.
  const delivered = await runWithDeadline(
    [...eventIds.filter((e) => e.hasPush), ...eventIds.filter((e) => !e.hasPush)],
    { concurrency: DELIVER_CONCURRENCY, deadlineMs: startedAt + DELIVER_BUDGET_MS },
    async ({ eventId }) => {
      await processNotificationJobs(IMMEDIATE_DRAIN_LIMIT, eventId)
    }
  )

  const summary = {
    checked: clients.length,
    due: due.length,
    sent: created.done,
    failed: created.failed,
    skipped,
    notStarted: created.notStarted,
    pushLeftQueued: delivered.notStarted,
    durationMs: Date.now() - startedAt,
  }

  if (created.notStarted > 0) {
    console.error('[cron/checkin-reminders] ran out of time before reaching every client', summary)
  } else {
    console.log('[cron/checkin-reminders]', summary)
  }
  return NextResponse.json(summary)
}
/** Allow POST for manual triggers with the same auth. */
export async function POST(request: Request) {
  return GET(request)
}
