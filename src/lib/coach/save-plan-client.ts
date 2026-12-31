export async function saveLivePlanViaApi(input: {
  clientId: string
  planId: string
  title: string
  phase: string | null
  workout_plan: string | null
  nutrition_plan: string | null
  cardio_plan: string | null
  supplement_plan: string | null
  coach_notes: string | null
}): Promise<{ ok: true; planId: string; cardioPlan: string } | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/coach/plan/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
    const data = (await res.json().catch(() => null)) as {
      success?: boolean
      error?: string
      planId?: string
      cardio_plan?: string | null
    } | null
    if (!res.ok || !data?.success) {
      return { ok: false, error: data?.error ?? 'Failed to save the live plan.' }
    }
    return {
      ok: true,
      planId: data.planId ?? input.planId,
      cardioPlan: data.cardio_plan !== undefined ? data.cardio_plan ?? '' : input.cardio_plan ?? '',
    }
  } catch {
    return { ok: false, error: 'Network error while saving. Please try again.' }
  }
}
