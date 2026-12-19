import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import {
  CLAIM_COOKIE,
  PAY_SETUP_COOKIE,
  readPaySetupPurchaseId,
} from '@/lib/payments/claim-cookie'
import { claimPurchaseWithPassword } from '@/lib/payments/fulfillment'
import { consumeCheckoutIntakeBasicsForUser } from '@/lib/payments/checkout-intake-basics'
import { logPurchaseStep } from '@/lib/payments/purchase-flow-log'
import { establishPurchaseSession } from '@/lib/payments/purchase-session'
import { scheduleOpportunisticNotificationDrain } from '@/lib/notifications/drain'

type ClaimBody = {
  token?: string
  email?: string
  paymentId?: string
  password?: string
  name?: string
}

export async function POST(request: Request) {
  let body: ClaimBody
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 })
  }

  const password = body.password ?? ''
  if (password.length < 6) {
    return NextResponse.json(
      { success: false, error: 'Password must be at least 6 characters' },
      { status: 400 }
    )
  }

  const cookieStore = await cookies()
  const hasReceipt = Boolean(body.email?.trim() && body.paymentId?.trim())
  const payPurchaseId = readPaySetupPurchaseId(cookieStore.get(PAY_SETUP_COOKIE)?.value)
  // Receipt fields win over a leftover cookie. Paying-browser cookie covers the webhook race.
  const token = hasReceipt
    ? ''
    : body.token?.trim() || cookieStore.get(CLAIM_COOKIE)?.value?.trim() || ''
  const hasToken = Boolean(token)
  if (!hasToken && !hasReceipt && !payPurchaseId) {
    return NextResponse.json(
      {
        success: false,
        error: 'Provide your setup link token, or your email plus Razorpay payment ID',
      },
      { status: 400 }
    )
  }

  try {
    let result
    try {
      // Receipt wins. The paying-browser cookie wins over a leftover email-link cookie.
      if (hasReceipt) {
        result = await claimPurchaseWithPassword({
          email: body.email,
          paymentId: body.paymentId,
          password,
          name: body.name,
        })
      } else if (payPurchaseId && !body.token?.trim()) {
        result = await claimPurchaseWithPassword({
          purchaseId: payPurchaseId,
          password,
          name: body.name,
        })
      } else {
        result = await claimPurchaseWithPassword({
          token: token || undefined,
          password,
          name: body.name,
        })
      }
    } catch (firstError) {
      if (hasReceipt || !payPurchaseId || !hasToken) throw firstError
      result = await claimPurchaseWithPassword({
        purchaseId: payPurchaseId,
        password,
        name: body.name,
      })
    }
    // The setup token is single-use. Clear it once the claim succeeds.
    if (hasToken) cookieStore.delete(CLAIM_COOKIE)
    cookieStore.delete(PAY_SETUP_COOKIE)

    if (result.alreadyClaimed) {
      const session = await establishPurchaseSession(result.email, password)
      // Password may have just been synced for incomplete setup / claim-token reopen.
      if (session.ok) {
        return NextResponse.json({
          success: true,
          alreadyClaimed: true,
          userId: result.userId,
          purchaseId: result.purchaseId,
          isNewUser: false,
          sessionEstablished: true,
          redirectTo: '/onboarding',
        })
      }
      if (!result.needsLogin) {
        return NextResponse.json(
          {
            success: false,
            error:
              'Password saved, but automatic sign-in failed. Please use the login page with your new password.',
            redirectTo: '/login',
          },
          { status: 500 }
        )
      }
      // The login URL carries no email: pages reach Meta through the pixel.
      const loginParams = new URLSearchParams({ setup: '1' })
      return NextResponse.json({
        success: true,
        alreadyClaimed: true,
        needsLogin: true,
        sessionEstablished: false,
        userId: result.userId,
        purchaseId: result.purchaseId,
        isNewUser: false,
        redirectTo: `/login?${loginParams.toString()}`,
        message: 'Your account is already set up. Sign in with the password you created.',
      })
    }

    let intakeBasicsMerged: boolean | null = null
    let intakeBasicsMergeError: string | undefined
    try {
      const basics = await consumeCheckoutIntakeBasicsForUser({
        email: result.email,
        userId: result.userId,
      })
      intakeBasicsMerged = Boolean(basics)
      if (basics) {
        logPurchaseStep('checkout_intake_basics_merged', {
          email: result.email,
          userId: result.userId,
          basicsId: basics.id,
        })
      } else {
        logPurchaseStep('checkout_intake_basics_none', {
          email: result.email,
          userId: result.userId,
        })
      }
    } catch (basicsError) {
      // Claim must still succeed (money already captured), but do not hide the miss.
      intakeBasicsMerged = false
      intakeBasicsMergeError =
        basicsError instanceof Error ? basicsError.message : 'unknown'
      logPurchaseStep('checkout_intake_basics_merge_failed', {
        email: result.email,
        userId: result.userId,
        error: intakeBasicsMergeError,
      })
    }

    scheduleOpportunisticNotificationDrain()

    const intakeMeta = {
      intakeBasicsMerged,
      ...(intakeBasicsMergeError ? { intakeBasicsMergeError } : {}),
    }

    if (result.needsLogin) {
      return NextResponse.json({
        success: true,
        userId: result.userId,
        purchaseId: result.purchaseId,
        isNewUser: false,
        sessionEstablished: false,
        needsLogin: true,
        ...intakeMeta,
        redirectTo: '/login?linked=1',
        message:
          'Payment linked to your existing account. Sign in with your current password, or use Forgot password if it never worked.',
      })
    }

    const session = await establishPurchaseSession(result.email, password)
    if (!session.ok) {
      logPurchaseStep('fulfillment_failed', {
        step: 'automatic_sign_in',
        email: result.email,
        userId: result.userId,
        error: session.error,
      })
      return NextResponse.json(
        {
          success: false,
          error:
            'Your account was created but we could not sign you in automatically. Please use the login page.',
          redirectTo: '/login',
          ...intakeMeta,
        },
        { status: 500 }
      )
    }

    return NextResponse.json({
      success: true,
      userId: result.userId,
      purchaseId: result.purchaseId,
      isNewUser: result.isNewUser,
      sessionEstablished: true,
      ...intakeMeta,
      redirectTo: '/onboarding',
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to create account'
    logPurchaseStep('claim_failed', { error: message })
    return NextResponse.json({ success: false, error: message }, { status: 400 })
  }
}
