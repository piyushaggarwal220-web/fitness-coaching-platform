/**
 * Find active plans that cancelled training for medical/safety over-caution.
 * Run: npx tsx --env-file=.env.local scripts/audit-medical-withhold-workouts.ts
 */
import { createAdminClient } from '../src/lib/supabase/admin'
import { workoutWithholdsTraining } from '../src/lib/ai/medical-plan-constraints'

async function main() {
  const admin = createAdminClient()
  const { data, error } = await admin
    .from('plans')
    .select('id, client_id, updated_at, workout_plan, profiles!inner(name, email)')
    .eq('active', true)
    .order('updated_at', { ascending: false })
  if (error) throw new Error(error.message)

  const bad = (data ?? []).filter((row) => workoutWithholdsTraining(row.workout_plan))
  console.log(`scanned ${data?.length ?? 0} active plans`)
  console.log(`withheld training: ${bad.length}`)
  for (const row of bad) {
    const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles
    console.log({
      planId: row.id,
      clientId: row.client_id,
      name: profile?.name,
      email: profile?.email,
      updatedAt: row.updated_at,
      head: String(row.workout_plan ?? '').slice(0, 180).replace(/\s+/g, ' '),
    })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
