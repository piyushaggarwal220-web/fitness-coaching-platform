import { NextResponse } from 'next/server'
import { getPurchasablePlan } from '@/lib/payments/plans'
import { shouldBypassPayment } from '@/lib/config'
import { createRazorpayOrder, getRazorpayKeyId } from '@/lib/payments/razorpay'
import {
  createPolicyAcknowledgement,
  storeOrderPolicyAcknowledgement,
} from '@/lib/payments/policy-acknowledgement'
import { normalizeCheckoutEmail, normalizeCheckoutPhone } from '@/lib/payments/checkout-otp'
import {
  checkoutDiscountNotes,
  checkoutTotalPaise,
  resolveCheckoutPricing,
} from '@/lib/payments/checkout-discounts'
import { applyCoveredPlanUpgrade } from '@/lib/payments/plan-upgrade-lookup'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { isPublicDemoEmail } from '@/lib/public-demo'
import { publicDemoReadOnlyJson } from '@/lib/public-demo-guard'
import { previewAdLandingPath } from '@/lib/analytics/ad-landing'
import { razorpayMetaNotes } from '@/lib/analytics/meta-attribution'

type CreateOrderBody = {
  planSlug?: string
  email?: string
  name?: string
  phone?: string
  policyAgreementAccepted?: boolean
  verificationId?: string
  discountCode?: string
  meta_fbp?: string
  meta_fbc?: string
  landingPath?: string
  /** Ignored. Checkout no longer sells add-ons. */
  supplementAddon?: boolean
  /** Ignored. Checkout no longer sells add-ons. */
  addonIds?: string[]
}

export async function POST(request: Request) {
  let body: CreateOrderBody
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body', missing: ['Valid request body'] }, { status: 400 })
  }

  const plan = getPurchasablePlan(body.planSlug)
  if (!plan) {
    return NextResponse.json({ error: 'Invalid plan selected', missing: ['A valid plan'] }, { status: 400 })
  }
  if (isPublicDemoEmail(body.email)) {
    return publicDemoReadOnlyJson()
  }

  const missing: string[] = []
  if (!body.name?.trim()) missing.push('Full name')
  if (!body.email?.trim()) missing.push('Email')
  else if (!normalizeCheckoutEmail(body.email).includes('@')) missing.push('A valid email address')
  if (!body.phone?.trim()) missing.push('WhatsApp number')
  else if (!normalizeCheckoutPhone(body.phone)) missing.push('A valid WhatsApp number (e.g. +91 98765 43210)')
  // The pay step states that purchasing the plan accepts the terms. The client sends true with Pay.
  if (body.policyAgreementAccepted !== true) missing.push('Agree to Terms & Refund Policy')

  if (missing.length > 0) {
    return NextResponse.json(
      {
        error: `Before you can pay, complete: ${missing.join('; ')}`,
        missing,
      },
      { status: 400 }
    )
  }

  const acknowledgement = createPolicyAcknowledgement(request)
  const admin = createAdminClient()

  const landingPath = previewAdLandingPath(body.landingPath)
  const pricingResult = await resolveCheckoutPricing({
    admin,
    planSlug: plan.slug,
    email: body.email!,
    discountCode: body.discountCode,
    enforceEligibility: true,
    landingPath,
  })
  if (!pricingResult.ok) {
    return NextResponse.json(
      { error: pricingResult.error, missing: ['Valid referral code'] },
      { status: pricingResult.status }
    )
  }
  const { pricing } = pricingResult
  const addonIds: string[] = []
  const totalPaise = checkoutTotalPaise(pricing, [])
  const discountNotes = checkoutDiscountNotes(pricing)

  if (pricing.upgrade && totalPaise <= 0) {
    const sessionEmail = body.email!.trim().toLowerCase()
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user?.email || user.email.trim().toLowerCase() !== sessionEmail) {
      return NextResponse.json(
        {
          error: 'Nothing left to pay. Sign in with the email on your plan to switch it.',
          covered: true,
          needsSignIn: true,
        },
        { status: 401 }
      )
    }
    const switched = await applyCoveredPlanUpgrade(admin, {
      userId: user.id,
      email: sessionEmail,
      name: body.name!.trim(),
      phone: body.phone,
      planSlug: plan.slug,
      fromSlug: pricing.upgrade.fromSlug,
      anchorAt: pricing.upgrade.anchorAt,
    })
    if (!switched.ok) {
      return NextResponse.json({ error: switched.error }, { status: 500 })
    }
    return NextResponse.json({
      covered: true,
      amount: 0,
      redirectTo: '/dashboard',
      purchaseId: switched.purchaseId,
      plan: pricing.plan,
    })
  }

  if (shouldBypassPayment()) {
    const orderId = `test_order_${Date.now()}`
    try {
      await storeOrderPolicyAcknowledgement(admin, orderId, acknowledgement)
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Failed to record agreement' },
        { status: 500 }
      )
    }
    return NextResponse.json({
      testMode: true,
      orderId,
      amount: totalPaise,
      currency: 'INR',
      keyId: 'test',
      plan: pricing.plan,
      discount: pricing.discount,
      listAmountPaise: pricing.listAmountPaise,
      supplementAddon: false,
      supplementAddonPaise: 0,
      addonIds,
    })
  }

  try {
    const receipt = `plan_${plan.slug}_${Date.now()}`
    const notes: Record<string, string> = {
      plan_slug: plan.slug,
      customer_email: body.email!.trim().toLowerCase(),
      customer_name: body.name!.trim(),
      customer_phone: body.phone!.trim(),
      terms_policy_version: acknowledgement.termsVersion,
      refund_policy_version: acknowledgement.refundPolicyVersion,
      policy_acknowledged_at: acknowledgement.acknowledgedAt,
      ...discountNotes,
      ...razorpayMetaNotes(body),
    }
    // Upgrades paid by a member who is logged in to that same account are applied at once.
    // Stored in server-written order notes, so the webhook and checkout can trust it.
    if (pricing.upgrade) {
      const supabase = await createClient()
      const {
        data: { user: sessionUser },
      } = await supabase.auth.getUser()
      if (sessionUser?.id && sessionUser.email?.trim().toLowerCase() === notes.customer_email) {
        if (Object.keys(notes).length < 15) notes.buyer_user_id = sessionUser.id
      }
    }
    // Razorpay allows 15 notes. Click ids stay; the landing path is only for Meta's source URL.
    if (landingPath && Object.keys(notes).length < 15) notes.landing_path = landingPath
    const order = await createRazorpayOrder({
      amountPaise: totalPaise,
      receipt,
      notes,
    })
    await storeOrderPolicyAcknowledgement(admin, order.id, acknowledgement)

    return NextResponse.json({
      testMode: false,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: getRazorpayKeyId(),
      plan: pricing.plan,
      discount: pricing.discount,
      listAmountPaise: pricing.listAmountPaise,
      supplementAddon: false,
      supplementAddonPaise: 0,
      addonIds,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to create order'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
