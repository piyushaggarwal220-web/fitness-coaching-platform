import { after, NextResponse } from 'next/server'
import { recordCapturedPayment } from '@/lib/payments/fulfillment'
import { logPurchaseStep } from '@/lib/payments/purchase-flow-log'
import { getCoachingPlan } from '@/lib/payments/plans'
import {
  expectedAmountPaiseFromOrderNotes,
  normalizeDiscountCode,
  checkoutAddonsFromNotes,
  EXERCISE_LIBRARY_ADDON_LABEL,
  EXERCISE_LIBRARY_ADDON_PAISE,
  EXERCISE_VIDEOS_MONTHLY_LABEL,
  EXERCISE_VIDEOS_MONTHLY_PAISE,
} from '@/lib/payments/checkout-discounts'
import { isAffiliateDiscountCode } from '@/lib/payments/affiliate-codes'
import { notifyAffiliateCodeUsage } from '@/lib/payments/affiliate-notify'
import { recordPromoCodeUsage } from '@/lib/payments/promo-codes'
import {
  fetchRazorpayOrder,
  fetchRazorpayPayment,
  verifyRazorpayWebhookSignature,
} from '@/lib/payments/razorpay'
import { sendAccountSetupRecovery } from '@/lib/notifications/lifecycle'
import { sendMetaPurchase } from '@/lib/analytics/meta-conversions'
import { queueMetaPurchaseForRecordedSale } from '@/lib/analytics/meta-purchase-dispatch'
import { previewAdLandingPath } from '@/lib/analytics/ad-landing'
import { metaIdsFromOrderNotes } from '@/lib/analytics/meta-attribution'
import { createAdminClient } from '@/lib/supabase/admin'
import {
  fulfillExerciseLibraryAddon,
  isExerciseLibraryAddonOrder,
} from '@/lib/payments/exercise-library-addon'
import {
  fulfillExerciseVideosMonthly,
  isExerciseVideosMonthlyOrder,
} from '@/lib/payments/exercise-videos-monthly'
import {
  fulfillPlatformUnlockAddon,
  isPlatformUnlockOrder,
} from '@/lib/payments/platform-unlock-addon'
import {
  parsePlatformUnlockSku,
  PLATFORM_UNLOCK_META,
} from '@/lib/payments/platform-unlock-catalog'
import { resolveWebhookNotes } from '@/lib/payments/webhook-notes'
import { getOrderPolicyAcknowledgement } from '@/lib/payments/policy-acknowledgement'
import { isCurrentPolicyAcknowledgement } from '@/lib/policies'

function scheduleMetaPurchaseBackup(input: Parameters<typeof sendMetaPurchase>[0]) {
  after(async () => {
    await new Promise((resolve) => setTimeout(resolve, 8000))
    await sendMetaPurchase(input).catch(() => undefined)
  })
}

/**
 * Razorpay webhook — records captured payments when the browser never reaches /verify.
 *
 * Dashboard setup:
 * 1. Razorpay → Settings → Webhooks
 * 2. URL: https://app.lurvox.in/api/payment/webhook
 * 3. Event: payment.captured
 * 4. Copy signing secret into env RAZORPAY_WEBHOOK_SECRET
 */
export async function POST(request: Request) {
  const rawBody = await request.text()
  const signature = request.headers.get('x-razorpay-signature') ?? ''

  if (!verifyRazorpayWebhookSignature(rawBody, signature)) {
    return NextResponse.json({ success: false, error: 'Invalid webhook signature' }, { status: 400 })
  }

  let payload: {
    event?: string
    payload?: {
      payment?: {
        entity?: {
          id?: string
          status?: string
          amount?: number
          order_id?: string
          email?: string
          contact?: string
          error_code?: string
          error_description?: string
          notes?: Record<string, string>
        }
      }
      refund?: {
        entity?: {
          id?: string
          payment_id?: string
          amount?: number
          status?: string
        }
      }
    }
  }

  try {
    payload = JSON.parse(rawBody) as typeof payload
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON' }, { status: 400 })
  }

  const event = payload.event ?? ''
  if (
    event !== 'payment.captured' &&
    event !== 'order.paid' &&
    event !== 'payment.failed' &&
    event !== 'refund.processed' &&
    event !== 'payment.refunded'
  ) {
    return NextResponse.json({ success: true, ignored: true, event })
  }

  if (event === 'refund.processed' || event === 'payment.refunded') {
    const refund = payload.payload?.refund?.entity
    const refundedPaymentId = refund?.payment_id ?? payload.payload?.payment?.entity?.id
    if (!refundedPaymentId) {
      return NextResponse.json({ success: false, error: 'Missing refunded payment id' }, { status: 400 })
    }
    const admin = createAdminClient()
    const { data: purchase } = await admin
      .from('purchases')
      .select('id, user_id, amount_paise, refunded_amount_paise')
      .eq('razorpay_payment_id', refundedPaymentId)
      .maybeSingle()
    if (!purchase) return NextResponse.json({ success: true, ignored: true, reason: 'purchase_not_found' })

    const refundedAmount = Math.min(
      purchase.amount_paise,
      Math.max(purchase.refunded_amount_paise ?? 0, refund?.amount ?? purchase.amount_paise)
    )
    await admin
      .from('purchases')
      .update({
        status: refundedAmount >= purchase.amount_paise ? 'refunded' : 'captured',
        refunded_amount_paise: refundedAmount,
        razorpay_refund_id: refund?.id ?? null,
        refunded_at: new Date().toISOString(),
        subscription_status: refundedAmount >= purchase.amount_paise ? 'refunded' : 'active',
        subscription_cancelled_at:
          refundedAmount >= purchase.amount_paise ? new Date().toISOString() : null,
      })
      .eq('id', purchase.id)
    if (refundedAmount >= purchase.amount_paise && purchase.user_id) {
      const { count } = await admin
        .from('purchases')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', purchase.user_id)
        .eq('status', 'captured')
        .eq('subscription_status', 'active')
        .neq('id', purchase.id)
      if ((count ?? 0) === 0) {
        await admin
          .from('profiles')
          .update({
            payment_confirmed: false,
            subscription_expires_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', purchase.user_id)
      }
    }
    await admin.from('admin_audit_logs').insert({
      action: 'razorpay_refund_webhook',
      target_user_id: purchase.user_id,
      target_role: purchase.user_id ? 'client' : null,
      performed_by: null,
      reason: 'Verified Razorpay refund webhook',
      metadata: {
        purchaseId: purchase.id,
        refundId: refund?.id ?? null,
        refundedAmountPaise: refundedAmount,
      },
    })
    return NextResponse.json({ success: true, purchaseId: purchase.id })
  }

  const entity = payload.payload?.payment?.entity
  const paymentId = entity?.id
  if (!paymentId) {
    return NextResponse.json({ success: false, error: 'Missing payment id' }, { status: 400 })
  }

  try {
    const payment = await fetchRazorpayPayment(paymentId)
    if (event === 'payment.failed') {
      if (payment.status === 'captured' || payment.status === 'authorized') {
        return NextResponse.json({ success: true, ignored: true, reason: 'stale_failed_event' })
      }
      let failedNotes: Record<string, string> = {
        ...(payment.notes ?? {}),
        ...(entity?.notes ?? {}),
      }
      if (payment.order_id) {
        try {
          const order = await fetchRazorpayOrder(payment.order_id)
          failedNotes = { ...(order.notes ?? {}), ...failedNotes }
        } catch {
          // Payment notes remain authoritative when order lookup is unavailable.
        }
      }
      const failedPlan = getCoachingPlan(failedNotes.plan_slug)
      const failedEmail = (failedNotes.customer_email || payment.email || '').trim().toLowerCase()
      if (!failedPlan || !failedEmail) {
        return NextResponse.json({ success: true, ignored: true, reason: 'incomplete_failed_payment' })
      }
      const admin = createAdminClient()
      const { error } = await admin.from('purchases').upsert(
        {
          razorpay_payment_id: payment.id,
          razorpay_order_id: payment.order_id,
          plan_slug: failedPlan.slug,
          plan_name: failedPlan.name,
          amount_paise: payment.amount,
          currency: payment.currency || 'INR',
          status: 'failed',
          customer_email: failedEmail,
          customer_name: failedNotes.customer_name || null,
          customer_phone: failedNotes.customer_phone || payment.contact || null,
          terms_policy_version: failedNotes.terms_policy_version || null,
          refund_policy_version: failedNotes.refund_policy_version || null,
          refund_policy_acknowledged_at: failedNotes.policy_acknowledged_at || null,
          policy_acknowledged_at: failedNotes.policy_acknowledged_at || null,
          failure_code: entity?.error_code || null,
          failure_description: entity?.error_description?.slice(0, 500) || null,
        },
        { onConflict: 'razorpay_payment_id' }
      )
      if (error) throw new Error(error.message)
      return NextResponse.json({ success: true, status: 'failed' })
    }

    if (payment.status !== 'captured' && payment.status !== 'authorized') {
      return NextResponse.json({ success: true, ignored: true, status: payment.status })
    }

    // Order notes are written by our server. Payment/entity notes come from the customer's
    // browser and must never override or add to them when an order exists.
    let orderNotes: Record<string, string> | null = null
    if (payment.order_id) {
      try {
        const order = await fetchRazorpayOrder(payment.order_id)
        orderNotes = order.notes ?? {}
      } catch (err) {
        // Fail closed so Razorpay retries, rather than trusting customer-set payment notes.
        logPurchaseStep('webhook_failed', {
          reason: 'order_fetch_failed',
          paymentId,
          orderId: payment.order_id,
          error: err instanceof Error ? err.message : String(err),
        })
        return NextResponse.json({ success: false, error: 'Order lookup failed' }, { status: 503 })
      }
    }
    const notes = resolveWebhookNotes({
      hasOrder: Boolean(payment.order_id),
      orderNotes,
      paymentNotes: payment.notes,
      entityNotes: entity?.notes,
    })

    const planSlug = notes.plan_slug
    if (isPlatformUnlockOrder(notes)) {
      const sku = parsePlatformUnlockSku(notes.unlock_sku)
      const userId = notes.user_id?.trim()
      const email = (notes.customer_email || payment.email || '').trim().toLowerCase()
      const name = (notes.customer_name || '').trim() || 'Member'
      if (!sku || !userId || !email) {
        return NextResponse.json({ success: false, error: 'Missing platform unlock buyer' }, { status: 422 })
      }
      const unlockMeta = PLATFORM_UNLOCK_META[sku]
      if (payment.amount !== unlockMeta.amountPaise) {
        return NextResponse.json({ success: false, error: 'Amount mismatch' }, { status: 422 })
      }
      const result = await fulfillPlatformUnlockAddon({
        userId,
        email,
        name,
        phone: notes.customer_phone || payment.contact || null,
        razorpayPaymentId: payment.id,
        razorpayOrderId: payment.order_id,
        amountPaise: payment.amount,
        sku,
      })
      scheduleMetaPurchaseBackup({
        purchaseId: result.purchaseId,
        paymentId: payment.id,
        email,
        phone: notes.customer_phone || payment.contact || null,
        amountPaise: payment.amount,
        currency: payment.currency || 'INR',
        planSlug: sku,
        contentName: unlockMeta.label,
        eventSourcePath: '/unlock',
        ...metaIdsFromOrderNotes(notes),
      })
      return NextResponse.json({ success: true, purchaseId: result.purchaseId, addon: sku })
    }

    if (isExerciseLibraryAddonOrder(notes)) {
      const userId = notes.user_id?.trim()
      const email = (notes.customer_email || payment.email || '').trim().toLowerCase()
      const name = (notes.customer_name || '').trim() || 'Member'
      if (!userId || !email) {
        return NextResponse.json({ success: false, error: 'Missing exercise library buyer' }, { status: 422 })
      }
      if (payment.amount !== EXERCISE_LIBRARY_ADDON_PAISE) {
        return NextResponse.json({ success: false, error: 'Amount mismatch' }, { status: 422 })
      }
      const result = await fulfillExerciseLibraryAddon({
        userId,
        email,
        name,
        phone: notes.customer_phone || payment.contact || null,
        razorpayPaymentId: payment.id,
        razorpayOrderId: payment.order_id,
        amountPaise: payment.amount,
      })
      scheduleMetaPurchaseBackup({
        purchaseId: result.purchaseId,
        paymentId: payment.id,
        email,
        phone: notes.customer_phone || payment.contact || null,
        amountPaise: payment.amount,
        currency: payment.currency || 'INR',
        planSlug: 'exercise_library',
        contentName: EXERCISE_LIBRARY_ADDON_LABEL,
        eventSourcePath: '/library/unlock',
        ...metaIdsFromOrderNotes(notes),
      })
      return NextResponse.json({ success: true, purchaseId: result.purchaseId, addon: 'exercise_library' })
    }

    if (isExerciseVideosMonthlyOrder(notes)) {
      const userId = notes.user_id?.trim()
      const email = (notes.customer_email || payment.email || '').trim().toLowerCase()
      const name = (notes.customer_name || '').trim() || 'Member'
      if (!userId || !email) {
        return NextResponse.json({ success: false, error: 'Missing exercise videos buyer' }, { status: 422 })
      }
      if (payment.amount !== EXERCISE_VIDEOS_MONTHLY_PAISE) {
        return NextResponse.json({ success: false, error: 'Amount mismatch' }, { status: 422 })
      }
      const result = await fulfillExerciseVideosMonthly({
        userId,
        email,
        name,
        phone: notes.customer_phone || payment.contact || null,
        razorpayPaymentId: payment.id,
        razorpayOrderId: payment.order_id,
        amountPaise: payment.amount,
      })
      scheduleMetaPurchaseBackup({
        purchaseId: result.purchaseId,
        paymentId: payment.id,
        email,
        phone: notes.customer_phone || payment.contact || null,
        amountPaise: payment.amount,
        currency: payment.currency || 'INR',
        planSlug: 'exercise_videos_monthly',
        contentName: EXERCISE_VIDEOS_MONTHLY_LABEL,
        eventSourcePath: '/library/unlock',
        ...metaIdsFromOrderNotes(notes),
      })
      return NextResponse.json({ success: true, purchaseId: result.purchaseId, addon: 'exercise_videos_monthly' })
    }

    // Resolve active + legacy plans so in-flight retired purchases can still fulfill.
    const plan = planSlug ? getCoachingPlan(planSlug) : null
    if (!planSlug || !plan) {
      logPurchaseStep('webhook_missing_plan', { paymentId, notes })
      return NextResponse.json({ success: false, error: 'Missing plan on payment notes' }, { status: 422 })
    }

    const expectedAmount = expectedAmountPaiseFromOrderNotes(plan, notes)
    if (payment.amount !== expectedAmount) {
      logPurchaseStep('webhook_amount_mismatch', {
        paymentId,
        expected: expectedAmount,
        actual: payment.amount,
        discountCode: notes.discount_code ?? null,
      })
      return NextResponse.json({ success: false, error: 'Amount mismatch' }, { status: 422 })
    }

    const email = (notes.customer_email || payment.email || '').trim().toLowerCase()
    const name = (notes.customer_name || '').trim() || 'Customer'
    const phone = (notes.customer_phone || payment.contact || '').trim() || null

    if (!email) {
      logPurchaseStep('webhook_missing_email', { paymentId })
      return NextResponse.json({ success: false, error: 'Missing customer email' }, { status: 422 })
    }

    const policyAcknowledgement = await getOrderPolicyAcknowledgement(
      createAdminClient(),
      payment.order_id
    )
    if (!isCurrentPolicyAcknowledgement(policyAcknowledgement)) {
      logPurchaseStep('webhook_missing_policy_agreement', { paymentId, orderId: payment.order_id })
      return NextResponse.json(
        { success: false, error: 'Current Terms and Refund Policy agreement is required' },
        { status: 422 }
      )
    }

    const result = await recordCapturedPayment({
      email,
      name,
      phone,
      termsPolicyVersion: policyAcknowledgement.termsVersion,
      refundPolicyVersion: policyAcknowledgement.refundPolicyVersion,
      policyAcknowledgedAt: policyAcknowledgement.acknowledgedAt,
      policyAckIpHash: policyAcknowledgement.ipHash,
      plan,
      razorpayPaymentId: payment.id,
      razorpayOrderId: payment.order_id,
      amountPaise: payment.amount,
      supplementAddonPaise: checkoutAddonsFromNotes(notes).ids.includes('testo_boost') ? 39900 : 0,
      checkoutAddonIds: checkoutAddonsFromNotes(notes).ids,
      buyerUserId: notes.buyer_user_id || null,
    })
    queueMetaPurchaseForRecordedSale(result.purchaseId)

    const discountCode = normalizeDiscountCode(notes.discount_code)
    const discountPaise = Number(notes.discount_paise ?? 0) || 0
    if (discountCode && discountPaise > 0) {
      const usage = await recordPromoCodeUsage(createAdminClient(), {
        code: discountCode,
        purchaseId: result.purchaseId,
        customerEmail: result.customerEmail,
        planSlug: plan.slug,
        discountPaise,
      }).catch(() => null)

      if (usage?.recorded && isAffiliateDiscountCode(discountCode)) {
        await notifyAffiliateCodeUsage({
          code: discountCode,
          referrerLabel: usage.referrerLabel,
          customerEmail: result.customerEmail,
          planSlug: plan.slug,
          discountPaise,
          amountPaise: payment.amount,
          purchaseId: result.purchaseId,
        }).catch(() => undefined)
      }
    }

    scheduleMetaPurchaseBackup({
      purchaseId: result.purchaseId,
      paymentId: result.razorpayPaymentId,
      email: result.customerEmail,
      phone,
      amountPaise: payment.amount,
      currency: payment.currency || 'INR',
      planSlug: plan.slug,
      eventSourcePath: previewAdLandingPath(notes.landing_path) ?? undefined,
      ...metaIdsFromOrderNotes(notes),
    })

    // An upgrade already applied to the logged-in account needs no setup email.
    if (!result.autoApplied) {
      await Promise.allSettled([
        sendAccountSetupRecovery({
          purchaseId: result.purchaseId,
          token: result.claimToken,
          paymentId: result.razorpayPaymentId,
          email: result.customerEmail,
          phone,
          name: result.customerName,
          stage: 'confirmed',
          planSlug: plan.slug,
          planName: plan.name,
        }),
      ])
    }

    logPurchaseStep('webhook_recorded', {
      paymentId,
      purchaseId: result.purchaseId,
      alreadyClaimed: result.alreadyClaimed,
      autoApplied: result.autoApplied ?? false,
    })

    return NextResponse.json({
      success: true,
      purchaseId: result.purchaseId,
      alreadyClaimed: result.alreadyClaimed,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Webhook processing failed'
    logPurchaseStep('webhook_failed', { paymentId, error: message })
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}
