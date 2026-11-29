/**
 * The account-setup token travels in an httpOnly cookie, not in page URLs.
 * Page URLs are sent to Meta by the pixel's PageView, so the token must never appear in one.
 */
export const CLAIM_COOKIE = 'lx_claim'

/** Setup window. Long enough to finish the form after paying, short enough to limit reuse. */
const CLAIM_COOKIE_MAX_AGE_SECONDS = 60 * 60

export function claimCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: CLAIM_COOKIE_MAX_AGE_SECONDS,
  }
}
