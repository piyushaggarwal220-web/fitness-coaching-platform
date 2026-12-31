import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { coachTrainingDaysProfilePatch } from '@/lib/ai/coach-training-days'
import { isWorkoutPaused, isWorkoutPauseInstruction } from '@/lib/workout-pause'
import type { OnboardingProfile } from '@/types/database'

/**
 * Save the new training days after a coach edit adds days beyond the client's form.
 * Best effort: the plan edit already succeeded, so a failure here is logged, not thrown.
 */
export async function saveCoachTrainingDays(
  admin: SupabaseClient,
  input: { clientId: string; instruction: string; workout: string }
): Promise<void> {
  if (isWorkoutPaused(input.workout) || isWorkoutPauseInstruction(input.instruction)) return
  // Read fresh: a diet edit in the same request may have just updated onboarding_data.
  const { data, error } = await admin
    .from('profiles')
    .select('onboarding_data')
    .eq('id', input.clientId)
    .maybeSingle()
  if (error || !data) {
    console.error('[coach-training-days] profile read failed:', error?.message ?? 'not found')
    return
  }
  const onboarding = (data.onboarding_data ?? {}) as NonNullable<OnboardingProfile['onboarding_data']>
  const patch = coachTrainingDaysProfilePatch({
    instruction: input.instruction,
    workout: input.workout,
    availableDays: onboarding.training?.availableDays,
  })
  if (!patch) return

  const { error: updateError } = await admin
    .from('profiles')
    .update({
      onboarding_data: { ...onboarding, training: { ...onboarding.training, ...patch } },
      updated_at: new Date().toISOString(),
    })
    .eq('id', input.clientId)
  if (updateError) console.error('[coach-training-days] profile update failed:', updateError.message)
}
