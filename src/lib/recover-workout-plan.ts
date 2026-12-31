import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { countParsedWorkoutExercises } from '@/lib/daily-tracker/parser'
import {
  isPlaceholderWorkoutPlan,
  isUsableWorkoutPlan,
  workoutRevisionRejectReason,
} from '@/lib/plan-body-kind'
import { isWorkoutPaused } from '@/lib/workout-pause'

function canCarryWorkout(text: string | null | undefined): boolean {
  if (isPlaceholderWorkoutPlan(text)) return true
  return isUsableWorkoutPlan(text) && countParsedWorkoutExercises(text ?? '') > 0
}

/** Keep a real training week. If the current text is meal notes or a rest-only shell, restore the last usable week. */
export async function recoverWorkoutPlanFromHistory(
  admin: SupabaseClient,
  clientId: string,
  current: string | null | undefined
): Promise<string> {
  const value = current?.trim() ?? ''
  if (isWorkoutPaused(value) || canCarryWorkout(value)) return value

  const { data: history } = await admin
    .from('plans')
    .select('workout_plan, version')
    .eq('client_id', clientId)
    .order('version', { ascending: false })
    .limit(20)

  const recovered = (history ?? []).find(
    (row) => typeof row.workout_plan === 'string' && canCarryWorkout(row.workout_plan) && !isPlaceholderWorkoutPlan(row.workout_plan)
  )
  return recovered?.workout_plan?.trim() || value
}

export function liveWorkoutRejectReason(text: string | null | undefined): string | null {
  if (isPlaceholderWorkoutPlan(text) || isWorkoutPaused(text)) return null
  const bad = workoutRevisionRejectReason(text)
  if (bad) return bad
  if (countParsedWorkoutExercises(text ?? '') === 0) {
    return 'This workout has no training sessions. Restore a real training week before saving.'
  }
  return null
}
