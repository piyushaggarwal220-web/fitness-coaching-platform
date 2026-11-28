import { NextRequest, NextResponse } from 'next/server'
import { requireApiUser } from '@/lib/api-auth'
import { parseCardioTier } from '@/lib/ai/cardio-tiers'
import { saveCardioTimeAnswer } from '@/lib/cardio-time-update'
import { createAdminClient } from '@/lib/supabase/admin'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Client answer to the extra-cardio time question (dashboard prompt). */
export async function POST(request: NextRequest) {
  const auth = await requireApiUser()
  if (!auth.ok) return auth.response

  const body = (await request.json().catch(() => null)) as { cardioTime?: unknown } | null
  const tier = parseCardioTier(body?.cardioTime)
  if (!tier) {
    return NextResponse.json({ ok: false, error: 'Choose one of the cardio time options.' }, { status: 400 })
  }

  const result = await saveCardioTimeAnswer(createAdminClient(), auth.user.id, tier)
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: 500 })
  }
  return NextResponse.json(result)
}
