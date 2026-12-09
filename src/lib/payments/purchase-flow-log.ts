/** Diagnostic logging for checkout → account → sign-in. Enable in prod with PURCHASE_FLOW_DEBUG=1 */
export function logPurchaseStep(
  step:
    | 'payment_verified'
    | 'payment_record_started'
    | 'payment_recorded'
    | 'payment_record_failed'
    | 'payment_already_claimed'
    | 'claim_started'
    | 'claim_complete'
    | 'claim_already_complete'
    | 'claim_failed'
    | 'fulfillment_started'
    | 'auth_user_created'
    | 'auth_user_exists'
    | 'auth_user_exists_needs_login'
    | 'auth_password_synced'
    | 'auth_password_synced_after_claim'
    | 'auth_user_create_failed'
    | 'password_sync'
    | 'password_sync_failed'
    | 'profile_created'
    | 'profile_create_failed'
    | 'entitlement_granted'
    | 'purchase_recorded'
    | 'fulfillment_complete'
    | 'fulfillment_failed'
    | 'automatic_sign_in_started'
    | 'automatic_sign_in_succeeded'
    | 'automatic_sign_in_failed'
    | 'webhook_missing_plan'
    | 'webhook_amount_mismatch'
    | 'webhook_missing_email'
    | 'webhook_missing_policy_agreement'
    | 'webhook_recorded'
    | 'webhook_failed'
    | 'checkout_intake_basics_merged'
    | 'checkout_intake_basics_none'
    | 'checkout_intake_basics_merge_failed'
    | 'upgrade_anchor_unavailable'
    | 'upgrade_auto_applied'
    | 'upgrade_auto_skipped',
  details?: Record<string, unknown>
): void {
  const enabled =
    process.env.NODE_ENV !== 'production' || process.env.PURCHASE_FLOW_DEBUG === '1'

  if (!enabled) return

  const payload = details ? ` ${JSON.stringify(details)}` : ''
  console.log(`[purchase-flow] ${step}${payload}`)
}
