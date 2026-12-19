import { NextResponse } from 'next/server'
import { CLAIM_COOKIE, claimCookieOptions } from '@/lib/payments/claim-cookie'

export const dynamic = 'force-dynamic'

/**
 * Exchanges a setup token from a redirect or email link for an httpOnly cookie,
 * then sends the browser to the clean /create-account page. This route renders no page,
 * so the Meta pixel never sees the token.
 */
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get('token')?.trim() ?? ''
  // Redirect on this same host. A jump to another origin would drop the setup cookie.
  const response = NextResponse.redirect(new URL('/create-account', request.url), 303)
  if (token) response.cookies.set(CLAIM_COOKIE, token, claimCookieOptions())
  return response
}
