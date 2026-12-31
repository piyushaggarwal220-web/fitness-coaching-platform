import type { SupabaseClient } from '@supabase/supabase-js'
import { isUsableWorkoutPlan } from '@/lib/plan-body-kind'
import {
  isCardioPaused,
  isWorkoutPaused,
  parseWorkoutPause,
  resolveTrainingForPublish,
  type TrainingSections,
} from '@/lib/workout-pause'

type HistoryRow = {
  id: string
  workout_plan: string | null
  cardio_plan: string | null
  delivered_at: string | null
}

/** A real training week that can come back after a pause. */
export function isResumableWorkout(text: string | null | undefined): boolean {
  return !isWorkoutPaused(text) && isUsableWorkoutPlan(text)
}

export function pickTrainingBeforePause(
  rows: Array<{ workout_plan: string | null; cardio_plan: string | null }>
): TrainingSections | null {
  const row = rows.find((r) => isResumableWorkout(r.workout_plan))
  if (!row) return null
  const cardio = rows.find((r) => r.cardio_plan?.trim() && !isCardioPaused(r.cardio_plan))
  const own = row.cardio_plan?.trim() && !isCardioPaused(row.cardio_plan) ? row.cardio_plan : cardio?.cardio_plan
  return { workout: row.workout_plan!.trim(), cardio: own?.trim() ?? '' }
}

async function deliveredHistory(supabase: SupabaseClient, clientId: string): Promise<HistoryRow[]> {
  const { data, error } = await supabase
    .from('plans')
    .select('id, workout_plan, cardio_plan, delivered_at')
    .eq('client_id', clientId)
    .not('delivered_at', 'is', null)
    .order('delivered_at', { ascending: false })
    .limit(40)
  if (error) throw new Error(error.message)
  return (data ?? []) as HistoryRow[]
}

/** The last training the client had before their workout was paused. */
export async function loadTrainingBeforePause(
  supabase: SupabaseClient,
  clientId: string
): Promise<TrainingSections | null> {
  return pickTrainingBeforePause(await deliveredHistory(supabase, clientId))
}

/** Workout and cardio a plan may go live with, given the pause on the live plan. */
export async function trainingForPublish(
  supabase: SupabaseClient,
  input: {
    clientId: string
    planId: string
    next: TrainingSections
    live: TrainingSections | null
    resume?: boolean
    /** The coach asked for this pause just now. */
    newPause?: boolean
  }
): Promise<TrainingSections> {
  const livePause = parseWorkoutPause(input.live?.workout)
  const nextPause = parseWorkoutPause(input.next.workout)
  if (nextPause && input.newPause) return resolveTrainingForPublish(input)
  const needsHistory =
    (livePause && input.resume) ||
    (!livePause && (nextPause || isCardioPaused(input.next.cardio)))
  if (!needsHistory) return resolveTrainingForPublish(input)

  const history = (await deliveredHistory(supabase, input.clientId)).filter((r) => r.id !== input.planId)
  // A draft copied during a pause that has since ended must not pause the client again.
  const staleNextPause =
    nextPause != null &&
    !livePause &&
    history.length > 0 &&
    !isWorkoutPaused(history[0]!.workout_plan) &&
    history.some((r) => parseWorkoutPause(r.workout_plan)?.until === nextPause.until)

  return resolveTrainingForPublish({
    ...input,
    staleNextPause,
    previous: pickTrainingBeforePause(history),
  })
}
