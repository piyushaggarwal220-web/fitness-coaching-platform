import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { lookupClaimablePurchase } from '@/lib/payments/fulfillment'
import { CLAIM_COOKIE } from '@/lib/payments/claim-cookie'

type LookupBody = {
  token?: string
  email?: string
  paymentId?: string
}

export async function POST(request: Request) {
  let body: LookupBody
  try {
    body = await request.json()
  } catch {
    body = {}
  }

  const cookieToken = (await cookies()).get(CLAIM_COOKIE)?.value?.trim() ?? ''
  const token = body.token?.trim() || cookieToken
  const hasReceipt = Boolean(body.email?.trim() && body.paymentId?.trim())
  // No setup cookie and no receipt: the page falls back to the receipt form without showing an error.
  if (!token && !hasReceipt) {
    return NextResponse.json({ success: false, code: 'no_claim', error: 'No setup link' }, { status: 404 })
  }

  try {
    const purchase = await lookupClaimablePurchase({
      token: token || undefined,
      email: body.email,
      paymentId: body.paymentId,
    })

    return NextResponse.json({
      success: true,
      alreadyClaimed: purchase.alreadyClaimed,
      onboardingComplete: purchase.onboardingComplete,
      canSetPassword: purchase.canSetPassword,
      customerEmail: purchase.customerEmail,
      customerName: purchase.customerName,
      planSlug: purchase.planSlug,
      planName: purchase.planName,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Lookup failed'
    return NextResponse.json({ success: false, error: message }, { status: 400 })
  }
}
