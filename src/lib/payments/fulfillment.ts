import { createHash, randomBytes, timingSafeEqual } from 'crypto'
import { assignCoachToClient } from '@/lib/admin/assign-coach'
import { autoAssignCoachToClient } from '@/lib/coach-assignment'
import { applyPaidCoachRouting } from '@/lib/coach-routing-server'
import { sendNotification, NotificationTemplates } from '@/lib/notifications/service'
import { findAuthUserIdByEmail } from '@/lib/payments/auth-user'
import { logPurchaseStep } from '@/lib/payments/purchase-flow-log'
import { planIncludesTestosteroneBoost } from '@/lib/athletic-body-extras'
import { createAdminClient } from '@/lib/supabase/admin'
import { hasAccessSourceColumn } from '@/lib/db/profile-columns'
import type { CoachingPlan } from '@/lib/payments/plans'
import { loadHeldPlansForUpgrade } from '@/lib/payments/plan-upgrade-lookup'
import { quotePlanUpgrade } from '@/lib/payments/plan-upgrade-pricing'
import { getCoachingPlan, subscriptionExpiryFromPlan } from '@/lib/payments/plans'
import type { CheckoutAddonId } from '@/lib/payments/checkout-discounts'
import { checkoutAddonsPaise } from '@/lib/payments/checkout-discounts'
import { canonicalRazorpayReference } from '@/lib/payments/razorpay-reference'
import type { Purchase } from '@/types/database'

const CLAIM_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000

export type RecordCapturedPaymentInput = {
  email: string
  name: string
  phone?: string | null
  termsPolicyVersion?: string | null
  refundPolicyVersion?: string | null
  policyAcknowledgedAt?: string | null
  policyAckIpHash?: string | null
  plan: CoachingPlan
  razorpayPaymentId: string
  razorpayOrderId: string
  amountPaise: number
  /** Portion of amountPaise paid for the testo protocol add-on (0 when not purchased). */
  supplementAddonPaise?: number
  /** All paid checkout add-on ids (testo, anxiety, face). */
  checkoutAddonIds?: CheckoutAddonId[]
  /**
   * Account that was logged in when the upgrade order was created. Set only from
   * server-written Razorpay order notes. Used to apply a paid upgrade immediately.
   */
  buyerUserId?: string | null
}

export type RecordCapturedPaymentResult = {
  purchaseId: string
  claimToken: string | null
  alreadyClaimed: boolean
  customerEmail: string
  customerName: string | null
  planSlug: string
  razorpayPaymentId: string
  /** True when a paid upgrade was applied to the logged-in member's profile without a claim step. */
  autoApplied?: boolean
}

export type ClaimPurchaseResult = {
  userId: string
  purchaseId: string
  isNewUser: boolean
  email: string
  /** Existing account — password was not overwritten; user may need /login */
  needsLogin?: boolean
  /** Purchase was already linked to an account. Do not change that password. */
  alreadyClaimed?: boolean
}

export type ClaimPurchaseInput = {
  password: string
  name?: string
  token?: string
  email?: string
  paymentId?: string
  purchaseId?: string
}

/** @deprecated Prefer recordCapturedPayment + claimPurchaseWithPassword for checkout. */
export type FulfillPurchaseInput = {
  email: string
  password: string
  name: string
  plan: CoachingPlan
  razorpayPaymentId: string
  razorpayOrderId: string
  amountPaise: number
}

export type FulfillPurchaseResult = {
  userId: string
  purchaseId: string
  isNewUser: boolean
}

function hashClaimToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/** A used setup link stays recognizable so the buyer is sent to sign in. */
export function setupLinkLookupState(input: {
  claimed: boolean
  expiresAt?: string | null
  now?: number
}): 'claimable' | 'already_claimed' | 'expired' {
  if (input.claimed) return 'already_claimed'
  const now = input.now ?? Date.now()
  if (input.expiresAt && new Date(input.expiresAt).getTime() < now) return 'expired'
  return 'claimable'
}

function createClaimToken(): { raw: string; hash: string; expiresAt: string } {
  const raw = randomBytes(32).toString('hex')
  return {
    raw,
    hash: hashClaimToken(raw),
    expiresAt: new Date(Date.now() + CLAIM_TOKEN_TTL_MS).toISOString(),
  }
}

/** Rotate an unclaimed purchase's setup token. Raw tokens are returned once and never persisted. */
export async function issuePurchaseClaimToken(purchaseId: string): Promise<string> {
  const admin = createAdminClient()
  const token = createClaimToken()
  const { data, error } = await admin
    .from('purchases')
    .update({
      claim_token_hash: token.hash,
      claim_token_expires_at: token.expiresAt,
    })
    .eq('id', purchaseId)
    .eq('status', 'captured')
    .is('claimed_at', null)
    .select('id')
    .maybeSingle()

  if (error || !data) {
    throw new Error(error?.message ?? 'Purchase is not eligible for account setup')
  }
  return token.raw
}

function tokensEqual(a: string, b: string): boolean {
  try {
    const left = Buffer.from(a)
    const right = Buffer.from(b)
    if (left.length !== right.length) return false
    return timingSafeEqual(left, right)
  } catch {
    return false
  }
}

async function syncAuthCredentials(
  userId: string,
  email: string,
  password: string,
  name: string
): Promise<void> {
  const admin = createAdminClient()

  logPurchaseStep('password_sync', { userId, email })

  const { error } = await admin.auth.admin.updateUserById(userId, {
    password,
    email_confirm: true,
    user_metadata: { name },
  })

  if (error) {
    logPurchaseStep('password_sync_failed', { userId, error: error.message })
    if (/breach|pwned|leaked|compromised/i.test(error.message)) {
      throw new Error('Please choose a different password and try again.')
    }
    throw new Error(`Failed to set account credentials: ${error.message}`)
  }
}

type PurchaseRow = Purchase & {
  claim_token_hash?: string | null
  claim_token_expires_at?: string | null
  claimed_at?: string | null
}

function isClaimed(purchase: PurchaseRow): boolean {
  return Boolean(purchase.claimed_at || purchase.user_id)
}

async function recordCapturedPaymentRecord(
  input: RecordCapturedPaymentInput
): Promise<RecordCapturedPaymentResult> {
  const admin = createAdminClient()
  const email = input.email.trim().toLowerCase()
  const name = input.name.trim()
  const addonIds = input.checkoutAddonIds ?? []
  const testoPaid = addonIds.includes('testo_boost') || (input.supplementAddonPaise ?? 0) > 0
  const addonTotalPaise =
    addonIds.length > 0 ? checkoutAddonsPaise(addonIds) : (input.supplementAddonPaise ?? 0)

  logPurchaseStep('payment_record_started', {
    email,
    paymentId: input.razorpayPaymentId,
    plan: input.plan.slug,
  })

  const { data: existing, error: lookupError } = await admin
    .from('purchases')
    .select('*')
    .eq('razorpay_payment_id', input.razorpayPaymentId)
    .maybeSingle()

  if (lookupError) {
    throw new Error(`Failed to look up purchase: ${lookupError.message}`)
  }

  const existingPurchase = existing as PurchaseRow | null

  if (existingPurchase && isClaimed(existingPurchase)) {
    logPurchaseStep('payment_already_claimed', {
      purchaseId: existingPurchase.id,
      email: existingPurchase.customer_email,
    })
    return {
      purchaseId: existingPurchase.id,
      claimToken: null,
      alreadyClaimed: true,
      customerEmail: existingPurchase.customer_email,
      customerName: existingPurchase.customer_name,
      planSlug: existingPurchase.plan_slug,
      razorpayPaymentId: existingPurchase.razorpay_payment_id,
    }
  }

  const tokenStillValid =
    Boolean(existingPurchase?.claim_token_hash) &&
    Boolean(existingPurchase?.claim_token_expires_at) &&
    new Date(existingPurchase!.claim_token_expires_at!).getTime() > Date.now()

  if (existingPurchase && tokenStillValid) {
    // Do not rotate tokens or rebind email — keeps the buyer's setup link working.
    const lockedEmail = existingPurchase.customer_email.trim().toLowerCase()
    if (email && lockedEmail && email !== lockedEmail) {
      logPurchaseStep('payment_recorded', {
        purchaseId: existingPurchase.id,
        emailMismatchIgnored: true,
      })
    }

    return {
      purchaseId: existingPurchase.id,
      claimToken: null,
      alreadyClaimed: false,
      customerEmail: existingPurchase.customer_email,
      customerName: existingPurchase.customer_name || name || null,
      planSlug: existingPurchase.plan_slug,
      razorpayPaymentId: existingPurchase.razorpay_payment_id,
    }
  }

  const token = createClaimToken()

  if (existingPurchase) {
    const lockedEmail = existingPurchase.customer_email.trim().toLowerCase()
    const nextEmail = lockedEmail || email
    const { data: updated, error: updateError } = await admin
      .from('purchases')
      .update({
        razorpay_order_id: input.razorpayOrderId || existingPurchase.razorpay_order_id,
        plan_slug: input.plan.slug,
        plan_name: input.plan.name,
        amount_paise: input.amountPaise,
        supplement_addon: testoPaid,
        supplement_addon_paise: addonTotalPaise,
        checkout_addon_ids: addonIds,
        customer_email: nextEmail,
        customer_name: existingPurchase.customer_name || name || null,
        customer_phone: existingPurchase.customer_phone || input.phone || null,
        terms_policy_version: existingPurchase.terms_policy_version || input.termsPolicyVersion || null,
        refund_policy_version: existingPurchase.refund_policy_version || input.refundPolicyVersion || null,
        refund_policy_acknowledged_at:
          existingPurchase.refund_policy_acknowledged_at || input.policyAcknowledgedAt || null,
        policy_acknowledged_at:
          existingPurchase.policy_acknowledged_at || input.policyAcknowledgedAt || null,
        policy_ack_ip_hash: existingPurchase.policy_ack_ip_hash || input.policyAckIpHash || null,
        status: 'captured',
        claim_token_hash: token.hash,
        claim_token_expires_at: token.expiresAt,
        claimed_at: null,
        user_id: null,
      })
      .eq('id', existingPurchase.id)
      .select('*')
      .single()

    if (updateError || !updated) {
      throw new Error(updateError?.message ?? 'Failed to refresh purchase claim token')
    }

    logPurchaseStep('payment_recorded', {
      purchaseId: (updated as Purchase).id,
      refreshed: true,
    })

    return {
      purchaseId: (updated as Purchase).id,
      claimToken: token.raw,
      alreadyClaimed: false,
      customerEmail: (updated as Purchase).customer_email,
      customerName: (updated as Purchase).customer_name,
      planSlug: (updated as Purchase).plan_slug,
      razorpayPaymentId: (updated as Purchase).razorpay_payment_id,
    }
  }

  const { data: purchase, error: insertError } = await admin
    .from('purchases')
    .insert({
      user_id: null,
      razorpay_payment_id: input.razorpayPaymentId,
      razorpay_order_id: input.razorpayOrderId,
      plan_slug: input.plan.slug,
      plan_name: input.plan.name,
      amount_paise: input.amountPaise,
      supplement_addon: testoPaid,
      supplement_addon_paise: addonTotalPaise,
      checkout_addon_ids: addonIds,
      currency: 'INR',
      status: 'captured',
      customer_email: email,
      customer_name: name || null,
      customer_phone: input.phone || null,
      terms_policy_version: input.termsPolicyVersion || null,
      refund_policy_version: input.refundPolicyVersion || null,
      refund_policy_acknowledged_at: input.policyAcknowledgedAt || null,
      policy_acknowledged_at: input.policyAcknowledgedAt || null,
      policy_ack_ip_hash: input.policyAckIpHash || null,
      claim_token_hash: token.hash,
      claim_token_expires_at: token.expiresAt,
      claimed_at: null,
    })
    .select('*')
    .single()

  if (insertError || !purchase) {
    // Race with webhook: load existing row once and return without recursive retry storm
    const { data: raced } = await admin
      .from('purchases')
      .select('*')
      .eq('razorpay_payment_id', input.razorpayPaymentId)
      .maybeSingle()

    if (raced) {
      const racedPurchase = raced as PurchaseRow
      if (isClaimed(racedPurchase)) {
        return {
          purchaseId: racedPurchase.id,
          claimToken: null,
          alreadyClaimed: true,
          customerEmail: racedPurchase.customer_email,
          customerName: racedPurchase.customer_name,
          planSlug: racedPurchase.plan_slug,
          razorpayPaymentId: racedPurchase.razorpay_payment_id,
        }
      }

      // Keep the first writer's setup token so the emailed link still works.
      // The paying browser finishes setup with the signed lx_pay_setup cookie.
      return {
        purchaseId: racedPurchase.id,
        claimToken: null,
        alreadyClaimed: false,
        customerEmail: racedPurchase.customer_email,
        customerName: racedPurchase.customer_name,
        planSlug: racedPurchase.plan_slug,
        razorpayPaymentId: racedPurchase.razorpay_payment_id,
      }
    }

    logPurchaseStep('payment_record_failed', { email, error: insertError?.message ?? 'unknown' })
    throw new Error(insertError?.message ?? 'Failed to store purchase')
  }

  logPurchaseStep('payment_recorded', { purchaseId: (purchase as Purchase).id })

  return {
    purchaseId: (purchase as Purchase).id,
    claimToken: token.raw,
    alreadyClaimed: false,
    customerEmail: (purchase as Purchase).customer_email,
    customerName: (purchase as Purchase).customer_name,
    planSlug: (purchase as Purchase).plan_slug,
    razorpayPaymentId: (purchase as Purchase).razorpay_payment_id,
  }
}

/**
 * Record a captured payment. A paid upgrade by a member who is logged in to the same
 * account is applied straight away. Everything else keeps the claim (setup link) step.
 */
export async function recordCapturedPayment(
  input: RecordCapturedPaymentInput
): Promise<RecordCapturedPaymentResult> {
  const result = await recordCapturedPaymentRecord(input)
  if (!input.buyerUserId || result.alreadyClaimed) return result

  const applied = await applyUpgradeToLoggedInBuyer({
    purchaseId: result.purchaseId,
    buyerUserId: input.buyerUserId,
    plan: input.plan,
  })
  if (!applied) return result
  return { ...result, claimToken: null, autoApplied: true }
}

type UpgradePurchaseRow = {
  id: string
  user_id: string | null
  claimed_at: string | null
  status: string
  customer_email: string
  plan_slug: string
  amount_paise: number
  created_at: string
  supplement_addon?: boolean | null
  checkout_addon_ids?: string[] | null
}

/**
 * Apply a leftover-priced coaching upgrade to an existing, onboarded member's profile.
 * Returns false (leaving the purchase unclaimed) whenever a check does not pass, so the
 * normal claim step still runs. Never sets or changes a password.
 */
async function applyUpgradeToLoggedInBuyer(input: {
  purchaseId: string
  buyerUserId: string
  plan: CoachingPlan
}): Promise<boolean> {
  const { plan } = input
  if (plan.isDigital || plan.isTrial) return false

  const admin = createAdminClient()
  const { data: purchaseRow } = await admin
    .from('purchases')
    .select(
      'id, user_id, claimed_at, status, customer_email, plan_slug, amount_paise, created_at, supplement_addon, checkout_addon_ids'
    )
    .eq('id', input.purchaseId)
    .maybeSingle()
  const purchase = purchaseRow as UpgradePurchaseRow | null
  if (
    !purchase ||
    purchase.user_id ||
    purchase.claimed_at ||
    purchase.status !== 'captured' ||
    purchase.plan_slug !== plan.slug ||
    purchase.amount_paise >= plan.amountPaise
  ) {
    return false
  }

  const { data: profileRow } = await admin
    .from('profiles')
    .select('id, email, onboarding_complete, subscription_expires_at')
    .eq('id', input.buyerUserId)
    .maybeSingle()
  const profile = profileRow as {
    id: string
    email: string | null
    onboarding_complete: boolean | null
    subscription_expires_at: string | null
  } | null
  const email = purchase.customer_email.trim().toLowerCase()
  if (!profile || (profile.email ?? '').trim().toLowerCase() !== email || profile.onboarding_complete !== true) {
    return false
  }

  const paidAt = new Date(purchase.created_at)
  const held = await loadHeldPlansForUpgrade(admin, email, {
    now: paidAt,
    excludePurchaseId: purchase.id,
  })
  if (!held.ok) {
    logPurchaseStep('upgrade_auto_skipped', { email, purchaseId: purchase.id, error: held.error })
    return false
  }
  const quote = quotePlanUpgrade({
    held: held.plans,
    targetSlug: plan.slug,
    targetListPaise: plan.amountPaise,
    now: paidAt,
  })
  // Only apply when the charge is exactly the quoted upgrade price. Anything else goes through claim.
  if (!quote.applies || !quote.anchorAt || quote.payablePaise !== purchase.amount_paise) {
    logPurchaseStep('upgrade_auto_skipped', { email, purchaseId: purchase.id, reason: 'quote_mismatch' })
    return false
  }

  const now = new Date()
  const anchoredExpiry = subscriptionExpiryFromPlan(plan, quote.anchorAt).getTime()
  const existingExpiry = profile.subscription_expires_at
    ? new Date(profile.subscription_expires_at).getTime()
    : 0
  const nextExpiry = new Date(Math.max(anchoredExpiry, existingExpiry, now.getTime())).toISOString()

  const { data: claimedRows, error: claimError } = await admin
    .from('purchases')
    .update({ user_id: profile.id, claimed_at: now.toISOString() })
    .eq('id', purchase.id)
    .is('user_id', null)
    .is('claimed_at', null)
    .select('id')
  if (claimError || !claimedRows?.length) {
    logPurchaseStep('upgrade_auto_skipped', { email, purchaseId: purchase.id, reason: 'claim_race' })
    return false
  }

  const addons = purchase.checkout_addon_ids ?? []
  const profilePayload: Record<string, unknown> = {
    payment_confirmed: true,
    subscription_expires_at: nextExpiry,
    instant_gates_enabled: false,
    addon_tracker_entitled: true,
    addon_journey_entitled: true,
    addon_ai_chat_entitled: true,
    updated_at: now.toISOString(),
  }
  if (await hasAccessSourceColumn()) profilePayload.access_source = 'purchase'
  if (purchase.supplement_addon || addons.includes('testo_boost')) profilePayload.supplement_protocol_entitled = true
  if (addons.includes('anxiety_removal')) profilePayload.anxiety_protocol_entitled = true
  if (addons.includes('face_maxxing')) profilePayload.face_maxxing_entitled = true
  if (addons.includes('exercise_library')) profilePayload.exercise_library_entitled = true

  const { error: profileError } = await admin.from('profiles').update(profilePayload).eq('id', profile.id)
  if (profileError) {
    // Put the purchase back so the normal claim step still works.
    await admin
      .from('purchases')
      .update({ user_id: null, claimed_at: null })
      .eq('id', purchase.id)
    logPurchaseStep('upgrade_auto_skipped', { email, purchaseId: purchase.id, error: profileError.message })
    return false
  }

  logPurchaseStep('upgrade_auto_applied', { email, purchaseId: purchase.id, userId: profile.id, planSlug: plan.slug })
  return true
}

export async function lookupClaimablePurchase(input: {
  token?: string
  email?: string
  paymentId?: string
  /** Set only from the signed post-payment cookie on the paying browser. */
  purchaseId?: string
}): Promise<{
  purchaseId: string
  customerEmail: string
  customerName: string | null
  planSlug: string
  planName: string
  alreadyClaimed: boolean
  /** False when create-account should still collect a password (incomplete setup). */
  onboardingComplete: boolean
  canSetPassword: boolean
}> {
  const admin = createAdminClient()
  let purchase: PurchaseRow | null = null

  if (input.token?.trim()) {
    const hash = hashClaimToken(input.token.trim())
    const { data, error } = await admin
      .from('purchases')
      .select('*')
      .eq('claim_token_hash', hash)
      .maybeSingle()

    if (error) throw new Error(error.message)
    purchase = data as PurchaseRow | null

    if (!purchase) {
      throw new Error(
        'This setup link is invalid. If you already created your password, sign in. Otherwise use your email and Razorpay payment ID.'
      )
    }
  } else if (input.purchaseId?.trim()) {
    const { data, error } = await admin
      .from('purchases')
      .select('*')
      .eq('id', input.purchaseId.trim())
      .maybeSingle()
    if (error) throw new Error(error.message)
    purchase = data as PurchaseRow | null
    if (!purchase || purchase.status !== 'captured') {
      throw new Error('No payment found for this checkout. Use your email and Razorpay payment ID.')
    }
  } else {
    const email = input.email?.trim().toLowerCase()
    const paymentId = input.paymentId?.trim() ?? ''
    const reference = canonicalRazorpayReference(paymentId)
    if (!email || (!reference.paymentId && !reference.orderId && !paymentId)) {
      throw new Error('Email and Razorpay payment ID are required')
    }

    if (reference.paymentId) {
      const { data, error } = await admin
        .from('purchases')
        .select('*')
        .eq('razorpay_payment_id', reference.paymentId)
        .maybeSingle()
      if (error) throw new Error(error.message)
      purchase = data as PurchaseRow | null
    }

    if (!purchase && reference.orderId) {
      const { data, error } = await admin
        .from('purchases')
        .select('*')
        .eq('razorpay_order_id', reference.orderId)
        .eq('status', 'captured')
        .order('created_at', { ascending: false })
        .limit(1)
      if (error) throw new Error(error.message)
      purchase = (data?.[0] as PurchaseRow | undefined) ?? null
    }

    if (!purchase && paymentId && paymentId !== reference.paymentId && paymentId !== reference.orderId) {
      const { data, error } = await admin
        .from('purchases')
        .select('*')
        .eq('razorpay_payment_id', paymentId)
        .maybeSingle()
      if (error) throw new Error(error.message)
      purchase = data as PurchaseRow | null
    }

    if (!purchase) {
      throw new Error('No payment found for that ID. Check your Razorpay receipt and try again.')
    }

    if (purchase.customer_email.trim().toLowerCase() !== email) {
      throw new Error('Email does not match this payment. Use the email you paid with.')
    }
  }

  if (!purchase) {
    throw new Error('Purchase not found')
  }

  const viaToken = Boolean(input.token?.trim())
  const viaVerifiedPay = viaToken || Boolean(input.purchaseId?.trim())
  const linkState = setupLinkLookupState({
    claimed: isClaimed(purchase),
    expiresAt: viaToken ? purchase.claim_token_expires_at : null,
  })

  if (linkState === 'expired') {
    throw new Error(
      'This setup link has expired. Use your email and Razorpay payment ID to finish creating your account.'
    )
  }

  const alreadyClaimed = linkState === 'already_claimed'
  let onboardingComplete = false
  if (alreadyClaimed && purchase.user_id) {
    const { data: profile } = await admin
      .from('profiles')
      .select('onboarding_complete')
      .eq('id', purchase.user_id)
      .maybeSingle()
    onboardingComplete = profile?.onboarding_complete === true
  }

  // Claim token or the paying-browser cookie proves this checkout. Incomplete onboarding may use receipt too.
  const canSetPassword = !alreadyClaimed || viaVerifiedPay || !onboardingComplete

  return {
    purchaseId: purchase.id,
    customerEmail: purchase.customer_email,
    customerName: purchase.customer_name,
    planSlug: purchase.plan_slug,
    planName: purchase.plan_name,
    alreadyClaimed,
    onboardingComplete,
    canSetPassword,
  }
}

export async function claimPurchaseWithPassword(
  input: ClaimPurchaseInput
): Promise<ClaimPurchaseResult> {
  const admin = createAdminClient()
  const password = input.password

  if (password.length < 6) {
    throw new Error('Password must be at least 6 characters')
  }

  const lookup = await lookupClaimablePurchase({
    token: input.token,
    email: input.email,
    paymentId: input.paymentId,
    purchaseId: input.purchaseId,
  })

  const { data: purchaseRaw, error: purchaseError } = await admin
    .from('purchases')
    .select('*')
    .eq('id', lookup.purchaseId)
    .single()

  if (purchaseError || !purchaseRaw) {
    throw new Error(purchaseError?.message ?? 'Purchase not found')
  }

  const purchase = purchaseRaw as PurchaseRow
  const email = purchase.customer_email.trim().toLowerCase()

  if (isClaimed(purchase)) {
    if (!purchase.user_id) {
      throw new Error('This payment already has an account. Please sign in.')
    }

    // Setup email / receipt often reopen after the first claim. If they never
    // finished onboarding (or they still have a valid claim token proving email
    // ownership), let them set/update the password instead of dead-ending on
    // "already set up" with a password they do not remember.
    const claimedViaToken = Boolean(input.token?.trim() || input.purchaseId?.trim())
    const { data: claimedProfile } = await admin
      .from('profiles')
      .select('onboarding_complete, name')
      .eq('id', purchase.user_id)
      .maybeSingle()
    const isFirstTimeClientSetup = claimedProfile?.onboarding_complete !== true
    if (claimedViaToken || isFirstTimeClientSetup) {
      const name = (
        input.name?.trim() ||
        purchase.customer_name ||
        claimedProfile?.name ||
        ''
      ).trim() || 'Member'
      await syncAuthCredentials(purchase.user_id, email, password, name)
      logPurchaseStep('auth_password_synced_after_claim', {
        email,
        userId: purchase.user_id,
        claimedViaToken,
        isFirstTimeClientSetup,
      })
      return {
        userId: purchase.user_id,
        purchaseId: purchase.id,
        isNewUser: false,
        email,
        needsLogin: false,
        alreadyClaimed: true,
      }
    }

    logPurchaseStep('claim_already_complete', { email, purchaseId: purchase.id })
    return {
      userId: purchase.user_id,
      purchaseId: purchase.id,
      isNewUser: false,
      email,
      needsLogin: true,
      alreadyClaimed: true,
    }
  }

  const name = (input.name?.trim() || purchase.customer_name || '').trim()
  if (!name) {
    throw new Error('Name is required')
  }

  const plan = getCoachingPlan(purchase.plan_slug)
  if (!plan) {
    throw new Error('Purchase plan is invalid')
  }

  logPurchaseStep('claim_started', { email, purchaseId: purchase.id })

  let isNewUser = false
  let needsLogin = false
  let userId = await findAuthUserIdByEmail(admin, email)
  const claimedViaToken = Boolean(input.token?.trim() || input.purchaseId?.trim())

  const { data: existingProfile } = userId
    ? await admin
        .from('profiles')
        .select('role, onboarding_complete, subscription_expires_at, name, phone, gender')
        .eq('id', userId)
        .maybeSingle()
    : { data: null }

  if (userId) {
    // Checkout magic-link / OTP often creates an Auth user with NO password.
    // Create-account then asked for a password but we used to skip writing it
    // (needsLogin), so login failed with "Invalid login credentials".
    //
    // Safe to set password when:
    // - Claim token proves email ownership (same pattern as enrollment), OR
    // - This is first-time client setup (not yet onboarded).
    // Keep needsLogin for receipt-only claims against already-onboarded accounts
    // (anti-takeover: pay with someone else's email + your payment id).
    const isFirstTimeClientSetup = existingProfile?.onboarding_complete !== true
    if (claimedViaToken || isFirstTimeClientSetup) {
      await syncAuthCredentials(userId, email, password, name)
      needsLogin = false
      logPurchaseStep('auth_password_synced', {
        email,
        userId,
        claimedViaToken,
        isFirstTimeClientSetup,
      })
    } else {
      needsLogin = true
      logPurchaseStep('auth_user_exists_needs_login', { email, userId })
    }
  } else {
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { name },
    })

    if (createError || !created.user) {
      logPurchaseStep('auth_user_create_failed', {
        email,
        error: createError?.message ?? 'unknown',
      })
      throw new Error(createError?.message ?? 'Failed to create customer account')
    }

    userId = created.user.id
    isNewUser = true
    logPurchaseStep('auth_user_created', { email, userId })
  }

  const now = new Date().toISOString()
  const includeAccessSource = await hasAccessSourceColumn()
  let planExpiry = subscriptionExpiryFromPlan(plan)
  // Leftover upgrades extend the original start to the longer plan. A full-price
  // purchase still starts a new term from today.
  if (!plan.isDigital && !plan.isTrial && purchase.amount_paise < plan.amountPaise) {
    const held = await loadHeldPlansForUpgrade(admin, email, {
      now: new Date(purchase.created_at),
      excludePurchaseId: purchase.id,
    })
    if (held.ok) {
      const upgradeQuote = quotePlanUpgrade({
        held: held.plans,
        targetSlug: plan.slug,
        targetListPaise: plan.amountPaise,
        now: new Date(purchase.created_at),
      })
      if (upgradeQuote.applies && upgradeQuote.anchorAt) {
        planExpiry = subscriptionExpiryFromPlan(plan, upgradeQuote.anchorAt)
      }
    } else {
      logPurchaseStep('upgrade_anchor_unavailable', { email, purchaseId: purchase.id, error: held.error })
    }
  }

  const existingRole = existingProfile?.role as string | null | undefined
  const preservePrivilegedRole = existingRole === 'coach' || existingRole === 'admin'
  const existingExpiry = existingProfile?.subscription_expires_at
    ? new Date(existingProfile.subscription_expires_at).getTime()
    : 0
  // Trials + digital one-time plans start from now (don't stack on leftover access).
  // Long coaching plans still extend from max(now, existing).
  const nextExpiry =
    plan.isTrial || plan.isDigital
      ? planExpiry.toISOString()
      : new Date(Math.max(planExpiry.getTime(), existingExpiry, Date.now())).toISOString()

  const purchasePhone = (purchase.customer_phone || '').trim()
  const existingPhone = (existingProfile?.phone || '').trim()

  const profilePayload: Record<string, unknown> = {
    id: userId,
    email,
    name: existingProfile?.name || name,
    payment_confirmed: true,
    subscription_expires_at: nextExpiry,
    updated_at: now,
  }

  // Checkout collects WhatsApp on the purchase row; coaches read profiles.phone.
  // Copy it on claim when the profile does not already have a number.
  if (!existingPhone && purchasePhone) {
    profilePayload.phone = purchasePhone
  }

  if (!preservePrivilegedRole) {
    profilePayload.role = 'client'
  }

  if (isNewUser || existingProfile?.onboarding_complete == null) {
    profilePayload.onboarding_complete = false
  }

  if (includeAccessSource) {
    profilePayload.access_source = 'purchase'
  }

  // Paid add-ons: entitlement sticks to the profile so the document is owed even if they renew.
  const claimedAddonIds = Array.isArray((purchase as Purchase & { checkout_addon_ids?: string[] }).checkout_addon_ids)
    ? ((purchase as Purchase & { checkout_addon_ids?: string[] }).checkout_addon_ids as string[])
    : []
  if (
    purchase.supplement_addon ||
    claimedAddonIds.includes('testo_boost') ||
    planIncludesTestosteroneBoost(plan.slug, existingProfile?.gender)
  ) {
    profilePayload.supplement_protocol_entitled = true
  }
  if (claimedAddonIds.includes('anxiety_removal')) {
    profilePayload.anxiety_protocol_entitled = true
  }
  if (claimedAddonIds.includes('face_maxxing')) {
    profilePayload.face_maxxing_entitled = true
  }
  if (claimedAddonIds.includes('exercise_library')) {
    profilePayload.exercise_library_entitled = true
  }

  // Coach routing (Smart Coach vs Piyush) is applied after the purchase is claimed.

  // Instant feature gates: only new digital claims. Coaching purchase clears the gate.
  if (plan.isDigital) {
    profilePayload.instant_gates_enabled = true
  } else if (!plan.isTrial) {
    // Coaching membership includes tracker / journey / AI chat.
    profilePayload.instant_gates_enabled = false
    profilePayload.addon_tracker_entitled = true
    profilePayload.addon_journey_entitled = true
    profilePayload.addon_ai_chat_entitled = true
  }

  const { error: profileError } = await admin.from('profiles').upsert(profilePayload)
  if (profileError) {
    logPurchaseStep('profile_create_failed', { userId, error: profileError.message })
    throw new Error(`Failed to create profile: ${profileError.message}`)
  }

  // Keep claim_token_hash. Clearing it makes the emailed setup link look invalid
  // after the password was saved.
  const { data: claimedRows, error: claimError } = await admin
    .from('purchases')
    .update({
      user_id: userId,
      customer_name: name,
      claimed_at: now,
    })
    .eq('id', purchase.id)
    .is('claimed_at', null)
    .select('id')

  if (claimError) {
    throw new Error(claimError.message || 'Failed to claim purchase')
  }

  if (!claimedRows?.length) {
    const { data: after } = await admin
      .from('purchases')
      .select('user_id, claimed_at')
      .eq('id', purchase.id)
      .maybeSingle()

    if (!after?.claimed_at || after.user_id !== userId) {
      throw new Error('This payment was already claimed. Please sign in.')
    }
  }

  const routing = await applyPaidCoachRouting(admin, userId, [
    {
      status: 'captured',
      amount_paise: purchase.amount_paise,
      refunded_amount_paise: purchase.refunded_amount_paise ?? 0,
      subscription_status: purchase.subscription_status ?? 'active',
      plan_slug: purchase.plan_slug,
    },
  ])
  const assignResult =
    routing.mode === 'human'
      ? { coachId: routing.coachId, error: null as string | null }
      : purchase.preferred_coach_id
        ? await (async () => {
            const { error } = await assignCoachToClient(admin, userId, purchase.preferred_coach_id!)
            if (error) return { coachId: null as string | null, error }
            return { coachId: purchase.preferred_coach_id as string, error: null as string | null }
          })()
        : await autoAssignCoachToClient(userId, admin)
  if (assignResult.coachId) {
    const welcome = NotificationTemplates.welcome()
    await sendNotification({
      userId,
      ...welcome,
      ...(plan.isDigital
        ? {
            body: 'Complete your onboarding to get your customised plan by email and in the app.',
            actionUrl: '/onboarding',
          }
        : null),
    })
    if (!plan.isDigital) {
      const { data: coach } = await admin
        .from('coaches')
        .select('name')
        .eq('id', assignResult.coachId)
        .maybeSingle()
      const coachName = coach?.name?.trim()
      if (coachName) {
        const assigned = NotificationTemplates.coachAssigned(coachName.split(' ')[0] || coachName)
        await sendNotification({ userId, ...assigned })
      }
    }
  } else {
    const welcome = NotificationTemplates.welcome()
    await sendNotification({
      userId,
      ...welcome,
      ...(plan.isDigital
        ? {
            body: 'Complete your onboarding to get your customised plan by email and in the app.',
            actionUrl: '/onboarding',
          }
        : null),
    })
  }

  logPurchaseStep('claim_complete', { userId, purchaseId: purchase.id, isNewUser, needsLogin })

  return { userId, purchaseId: purchase.id, isNewUser, email, needsLogin }
}

/** Combined path for redemption codes / scripts that still provide a password up front. */
export async function fulfillPurchase(input: FulfillPurchaseInput): Promise<FulfillPurchaseResult> {
  const recorded = await recordCapturedPayment({
    email: input.email,
    name: input.name,
    plan: input.plan,
    razorpayPaymentId: input.razorpayPaymentId,
    razorpayOrderId: input.razorpayOrderId,
    amountPaise: input.amountPaise,
  })

  if (recorded.alreadyClaimed) {
    const admin = createAdminClient()
    const { data } = await admin
      .from('purchases')
      .select('user_id')
      .eq('id', recorded.purchaseId)
      .maybeSingle()

    if (!data?.user_id) {
      throw new Error('Purchase is marked claimed but has no user')
    }

    return {
      userId: data.user_id,
      purchaseId: recorded.purchaseId,
      isNewUser: false,
    }
  }

  if (!recorded.claimToken) {
    // Token already issued (webhook/verify race) — claim via email + payment id.
    const claimed = await claimPurchaseWithPassword({
      email: recorded.customerEmail,
      paymentId: recorded.razorpayPaymentId,
      password: input.password,
      name: input.name,
    })
    return {
      userId: claimed.userId,
      purchaseId: claimed.purchaseId,
      isNewUser: claimed.isNewUser,
    }
  }

  const claimed = await claimPurchaseWithPassword({
    token: recorded.claimToken,
    password: input.password,
    name: input.name,
  })

  return {
    userId: claimed.userId,
    purchaseId: claimed.purchaseId,
    isNewUser: claimed.isNewUser,
  }
}

export function verifyStoredClaimToken(rawToken: string, storedHash: string | null | undefined): boolean {
  if (!storedHash) return false
  return tokensEqual(hashClaimToken(rawToken), storedHash)
}
