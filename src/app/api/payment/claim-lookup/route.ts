import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { lookupClaimablePurchase } from '@/lib/payments/fulfillment'
import {
  CLAIM_COOKIE,
  PAY_SETUP_COOKIE,
  readPaySetupPurchaseId,
} from '@/lib/payments/claim-cookie'

type LookupBody = {
  token?: string
  email?: string
  paymentId?: string
}

async function lookupOrThrow(input: {
  token?: string
  email?: string
  paymentId?: string
  purchaseId?: string
}) {
  return lookupClaimablePurchase(input)
}

export async function POST(request: Request) {
  let body: LookupBody
  try {
    body = await request.json()
  } catch {
    body = {}
  }

  const cookieStore = await cookies()
  const cookieToken = cookieStore.get(CLAIM_COOKIE)?.value?.trim() ?? ''
  const payPurchaseId = readPaySetupPurchaseId(cookieStore.get(PAY_SETUP_COOKIE)?.value)
  const bodyToken = body.token?.trim() ?? ''
  const hasReceipt = Boolean(body.email?.trim() && body.paymentId?.trim())

  // Typed email + payment ID must win over a leftover setup cookie from an older checkout.
  if (hasReceipt) {
    try {
      const purchase = await lookupOrThrow({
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

  const token = bodyToken || cookieToken
  if (!token && !payPurchaseId) {
    return NextResponse.json({ success: false, code: 'no_claim', error: 'No setup link' }, { status: 404 })
  }

  try {
    let purchase
    // The browser that just paid must not be blocked by a leftover email-link cookie.
    if (payPurchaseId && !bodyToken) {
      try {
        purchase = await lookupOrThrow({ purchaseId: payPurchaseId })
      } catch (payError) {
        if (!token) throw payError
        purchase = await lookupOrThrow({ token })
      }
    } else if (token) {
      try {
        purchase = await lookupOrThrow({ token })
      } catch (tokenError) {
        if (!payPurchaseId) throw tokenError
        purchase = await lookupOrThrow({ purchaseId: payPurchaseId })
      }
    } else {
      purchase = await lookupOrThrow({ purchaseId: payPurchaseId ?? undefined })
    }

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
