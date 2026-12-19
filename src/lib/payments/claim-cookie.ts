/**
 * The account-setup token travels in an httpOnly cookie, not in page URLs.
 * Page URLs are sent to Meta by the pixel's PageView, so the token must never appear in one.
 */
import { createHmac, timingSafeEqual } from 'crypto'

export const CLAIM_COOKIE = 'lx_claim'
/** Set only after this browser just completed a verified Razorpay payment. */
export const PAY_SETUP_COOKIE = 'lx_pay_setup'

/** Setup window. Long enough to finish the form after paying, short enough to limit reuse. */
const CLAIM_COOKIE_MAX_AGE_SECONDS = 60 * 60
const PAY_SETUP_TTL_MS = 2 * 60 * 60 * 1000

export function claimCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: CLAIM_COOKIE_MAX_AGE_SECONDS,
  }
}

export function paySetupCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: Math.floor(PAY_SETUP_TTL_MS / 1000),
  }
}

function paySetupSecret(): string {
  return (
    process.env.RAZORPAY_KEY_SECRET?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    ''
  )
}

function signPaySetup(purchaseId: string, expiresAt: number): string {
  return createHmac('sha256', paySetupSecret()).update(`${purchaseId}.${expiresAt}`).digest('hex')
}

/** Signed purchase id for the browser that just paid. Does not rotate the emailed setup token. */
export function createPaySetupCookieValue(purchaseId: string, now = Date.now()): string | null {
  if (!purchaseId.trim() || !paySetupSecret()) return null
  const expiresAt = now + PAY_SETUP_TTL_MS
  return `${purchaseId}.${expiresAt}.${signPaySetup(purchaseId, expiresAt)}`
}

export function readPaySetupPurchaseId(raw: string | null | undefined, now = Date.now()): string | null {
  const value = raw?.trim() ?? ''
  const parts = value.split('.')
  if (parts.length !== 3) return null
  const [purchaseId, expiresRaw, signature] = parts
  const expiresAt = Number(expiresRaw)
  if (!purchaseId || !Number.isFinite(expiresAt) || expiresAt < now || !signature) return null
  if (!paySetupSecret()) return null
  const expected = signPaySetup(purchaseId, expiresAt)
  try {
    const left = Buffer.from(signature)
    const right = Buffer.from(expected)
    if (left.length !== right.length || !timingSafeEqual(left, right)) return null
  } catch {
    return null
  }
  return purchaseId
}
