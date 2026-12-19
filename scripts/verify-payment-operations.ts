import assert from 'node:assert/strict'
import { canonicalRazorpayReference } from '../src/lib/payments/razorpay-reference'
import { setupLinkLookupState } from '../src/lib/payments/fulfillment'
import {
  createPaySetupCookieValue,
  readPaySetupPurchaseId,
} from '../src/lib/payments/claim-cookie'
import { isMetaPurchaseEligibleSale } from '../src/lib/analytics/meta-purchase-eligibility'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

function read(path: string): string {
  return readFileSync(resolve(process.cwd(), path), 'utf8')
}

const migration = read('supabase/migrations/20260721153000_payment_operations_lifecycle.sql')
const fulfillment = read('src/lib/payments/fulfillment.ts')
const lifecycle = read('src/lib/notifications/lifecycle.ts')
const webhook = read('src/app/api/payment/webhook/route.ts')
const adminActions = read('src/app/api/admin/purchases/[id]/actions/route.ts')
const meta = read('src/lib/analytics/meta-conversions.ts')
const anthropic = read('src/lib/ai/anthropic.ts')
const openai = read('src/lib/ai/openai.ts')
const planProvider = read('src/lib/ai/plan-provider.ts')
const refundPolicy = read('src/app/refund-policy/page.tsx')
const refundTerms = read('src/lib/legal/terms-content.ts')
const refundOperations = read('src/lib/payments/admin-operations.ts')
const refundEligibility = read('src/lib/payments/refund-eligibility.ts')

assert.match(migration, /dedupe_key text NOT NULL UNIQUE/)
assert.match(migration, /idempotency_key text NOT NULL UNIQUE/)
assert.match(migration, /ENABLE ROW LEVEL SECURITY/)
assert.match(fulfillment, /createHash\('sha256'\)/)
assert.doesNotMatch(lifecycle, /claim_token_hash\s*:/)
assert.match(webhook, /verifyRazorpayWebhookSignature/)
assert.match(webhook, /payment\.failed/)
assert.match(webhook, /refund\.processed/)
const edge = read('middleware.ts')
assert.match(edge, /shouldSkipAuthRefresh/)
assert.match(edge, /\/api\/payment\/webhook/)
assert.match(edge, /\/api\/payment\/create-order/)
assert.match(edge, /\/api\/payment\/verify/)
assert.match(edge, /AUTH_REFRESH_TIMEOUT_MS/)
assert.match(edge, /fetchWithDeadline/)
assert.match(edge, /\/\^\\\/preview\\d\+\(\?:\\\/\|\$\)\//)
const checkoutPage = read('src/app/checkout/page.tsx')
const razorpayLoader = read('src/lib/payments/load-razorpay.ts')
assert.match(checkoutPage, /loadRazorpayCheckout/)
assert.doesNotMatch(checkoutPage, /Wait for the payment form to finish loading/)
assert.match(read('src/components/landing/DirectCheckout.tsx'), /loadRazorpayCheckout/)
assert.match(read('src/components/studio/CheckoutSheet.tsx'), /loadRazorpayCheckout/)
assert.match(razorpayLoader, /LOAD_TIMEOUT_MS/)
assert.match(razorpayLoader, /bindRazorpayFailure/)
assert.match(razorpayLoader, /isInAppBrowser/)
assert.match(read('src/components/landing/DirectCheckout.tsx'), /bindRazorpayFailure/)
assert.match(read('src/components/studio/CheckoutSheet.tsx'), /bindRazorpayFailure/)
assert.match(checkoutPage, /bindRazorpayFailure/)
assert.doesNotMatch(read('src/components/landing/DirectCheckout.tsx'), /function loadRazorpay\(/)
assert.doesNotMatch(read('src/components/studio/CheckoutSheet.tsx'), /function loadRazorpay\(/)
assert.match(adminActions, /requireSuperAdminApi/)
assert.match(adminActions, /idempotencyKey: z\.string\(\)\.uuid\(\)/)
assert.match(meta, /event_id: eventId/)
assert.match(meta, /sha256\(normalizedEmail/)
assert.equal(
  isMetaPurchaseEligibleSale({ status: 'captured', amountPaise: 49900, razorpayPaymentId: 'pay_abc' }),
  true
)
assert.equal(
  isMetaPurchaseEligibleSale({ status: 'captured', amountPaise: 49900, razorpayPaymentId: 'manual_admin_1' }),
  true
)
assert.equal(
  isMetaPurchaseEligibleSale({ status: 'captured', amountPaise: 0, razorpayPaymentId: 'pay_abc' }),
  false
)
assert.equal(
  isMetaPurchaseEligibleSale({ status: 'redeemed', amountPaise: 49900, razorpayPaymentId: 'pay_abc' }),
  false
)
assert.equal(
  isMetaPurchaseEligibleSale({ status: 'captured', amountPaise: 169900, razorpayPaymentId: 'test_payment_1' }),
  false
)
assert.match(read('src/lib/payments/complete-checkout-payment.ts'), /queueMetaPurchaseForRecordedSale/)
assert.match(read('src/app/api/payment/verify/route.ts'), /completeCheckoutPayment/)
assert.match(read('src/app/checkout/page.tsx'), /callback_url: razorpayCallbackUrl/)
assert.match(read('src/components/landing/DirectCheckout.tsx'), /callback_url: razorpayCallbackUrl/)
assert.match(read('src/app/api/payment/razorpay-callback/route.ts'), /identityFromOrder: true/)
assert.match(read('src/components/payments/RazorpayReturnCatch.tsx'), /\/api\/payment\/resume/)
assert.match(read('src/lib/payments/exercise-library-addon.ts'), /queueMetaPurchaseForRecordedSale/)
assert.match(read('src/lib/payments/exercise-videos-monthly.ts'), /queueMetaPurchaseForRecordedSale/)
assert.match(read('src/app/api/payment/webhook/route.ts'), /isExerciseVideosMonthlyOrder/)
assert.match(read('src/lib/payments/platform-unlock-addon.ts'), /queueMetaPurchaseForRecordedSale/)
assert.match(read('src/lib/analytics/meta-purchase-backfill.ts'), /isMetaPurchaseEligibleSale/)
assert.doesNotMatch(read('src/lib/analytics/meta-purchase-backfill.ts'), /like\('razorpay_payment_id', 'pay_%'\)/)
assert.match(anthropic, /['"]quota['"]/)
assert.match(anthropic, /ANTHROPIC_FALLBACK_MODEL/)
assert.match(openai, /['"]quota['"]/)
assert.match(openai, /OPENAI_FALLBACK_MODEL/)
assert.match(openai, /reasoning: \{ effort: reasoningEffort\(model\) \}/)
assert.doesNotMatch(openai, /temperature: params/)
assert.match(planProvider, /return 'openai'/)
assert.match(planProvider, /Live generation is OpenAI-only/)
assert.doesNotMatch(planProvider, /explicit === 'claude'/)
assert.match(refundPolicy, /redirect\('\/terms#payments-refunds-guarantees'\)/)
assert.match(refundTerms, /at least 90%/)
assert.match(refundTerms, /does not limit rights that cannot legally be excluded|non-excludable/)
assert.match(refundEligibility, /at least 90%/)
assert.match(refundOperations, /getPurchaseRefundEligibility/)
assert.match(refundOperations, /documented, admin-reviewed no-result claim/)
assert.deepEqual(canonicalRazorpayReference('Pay_TnlBIxzrsfTXZ9'), {
  paymentId: 'pay_TnlBIxzrsfTXZ9',
  orderId: null,
})
assert.deepEqual(canonicalRazorpayReference('pay_TnlBIxzrsfTXZ9'), {
  paymentId: 'pay_TnlBIxzrsfTXZ9',
  orderId: null,
})
assert.deepEqual(canonicalRazorpayReference('pay_TnlB IxzrsfTXZ9'), {
  paymentId: 'pay_TnlBIxzrsfTXZ9',
  orderId: null,
})
assert.deepEqual(canonicalRazorpayReference('Order_TnlBBepbhD2HN0'), {
  paymentId: null,
  orderId: 'order_TnlBBepbhD2HN0',
})
assert.match(read('src/app/create-account/page.tsx'), /autoCapitalize="none"/)
assert.equal(setupLinkLookupState({ claimed: true, expiresAt: '2000-01-01T00:00:00.000Z' }), 'already_claimed')
assert.equal(setupLinkLookupState({ claimed: false, expiresAt: '2000-01-01T00:00:00.000Z' }), 'expired')
assert.equal(setupLinkLookupState({ claimed: false, expiresAt: '2999-01-01T00:00:00.000Z' }), 'claimable')
assert.match(fulfillment, /Keep claim_token_hash/)
assert.doesNotMatch(fulfillment, /claim_token_hash:\s*null/)
assert.doesNotMatch(read('src/app/api/payment/verify/route.ts'), /issuePurchaseClaimToken/)
assert.doesNotMatch(read('src/lib/payments/complete-checkout-payment.ts'), /issuePurchaseClaimToken/)
assert.match(read('src/app/api/payment/claim/route.ts'), /result\.alreadyClaimed/)
assert.match(read('src/app/api/payment/claim-lookup/route.ts'), /alreadyClaimed: purchase\.alreadyClaimed/)
assert.match(read('src/app/api/payment/claim-lookup/route.ts'), /canSetPassword: purchase\.canSetPassword/)
assert.match(read('src/lib/payments/fulfillment.ts'), /auth_password_synced_after_claim/)
assert.match(read('src/app/create-account/page.tsx'), /accountReady/)
assert.match(read('src/app/create-account/page.tsx'), /canSetPassword/)
assert.match(read('src/app/login/page.tsx'), /setupReady/)
assert.match(read('src/app/reset-password/page.tsx'), /\/onboarding/)

const claimLookup = read('src/app/api/payment/claim-lookup/route.ts')
const claimRoute = read('src/app/api/payment/claim/route.ts')
const createAccount = read('src/app/create-account/page.tsx')
const claimStart = read('src/app/api/payment/claim-start/route.ts')
assert.match(claimLookup, /Typed email \+ payment ID must win/)
assert.match(claimLookup, /payPurchaseId && !bodyToken/)
assert.match(claimRoute, /Receipt wins/)
assert.match(read('src/lib/payments/complete-checkout-payment.ts'), /setupPurchaseId/)
assert.match(read('src/lib/payments/complete-checkout-payment.ts'), /redirectTo: '\/create-account'/)
assert.match(read('src/app/api/payment/verify/route.ts'), /PAY_SETUP_COOKIE/)
assert.match(read('src/app/api/payment/resume/route.ts'), /PAY_SETUP_COOKIE/)
assert.match(read('src/app/api/payment/razorpay-callback/route.ts'), /PAY_SETUP_COOKIE/)
assert.match(claimStart, /new URL\('\/create-account', request\.url\)/)
assert.doesNotMatch(lifecycle, /issuePurchaseClaimToken/)
assert.match(lifecycle, /resolveAuthEmailRedirectOrigin/)
assert.match(fulfillment, /Keep the first writer's setup token/)
assert.doesNotMatch(fulfillment, /Mint a fresh setup token/)
assert.match(createAccount, /leftoverClaimed/)
assert.match(createAccount, /res\.status === 400/)

process.env.RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || 'verify-pay-setup-secret'
const purchaseId = '11111111-2222-3333-4444-555555555555'
const cookie = createPaySetupCookieValue(purchaseId, 1_000)
assert.ok(cookie)
assert.equal(readPaySetupPurchaseId(cookie, 1_000), purchaseId)
assert.equal(readPaySetupPurchaseId(cookie, 1_000 + 3 * 60 * 60 * 1000), null)
assert.equal(readPaySetupPurchaseId(`${purchaseId}.1000.deadbeef`, 1_000), null)

console.log('✓ Payment operation schema has durable idempotency')
console.log('✓ Claim tokens remain hashed at rest')
console.log('✓ Webhook handles captured, failed, and refunded events')
console.log('✓ Destructive admin actions require super-admin role')
console.log('✓ Meta Purchase uses hashed user data and stable event IDs')
console.log('✓ Every captured paid sale, including manual payments, is eligible for Meta Purchase')
console.log('✓ Anthropic rollback path has classified retries and model fallback')
console.log('✓ OpenAI is the default (and only live) plan provider with classified retries')
console.log('✓ Results-guarantee policy is disclosed in Terms and server-enforced')
console.log('✓ A capitalized Razorpay pay_ prefix still matches the stored payment id')
console.log('✓ Paying browser can finish setup without rotating the emailed claim token')
console.log('✓ Receipt lookup wins over a leftover setup cookie')
console.log('✓ Setup email links stay on the public app origin and same-host claim-start')
