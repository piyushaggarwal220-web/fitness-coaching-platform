'use client'

import { Suspense, useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { brandTitle } from '@/lib/brand'
import { createClient } from '@/lib/supabase/client'
import { clientColors as colors, spacing, radius } from '@/lib/design-tokens'
import { isLeakedPasswordAuthError } from '@/lib/auth-password-errors'
import { PasswordInput } from '@/components/ui/PasswordInput'
import { resolveMarketingBaseUrl } from '@/lib/admin/portal-urls'
import {
  clearPendingCheckout,
  clearSetupHandoff,
  readSetupHandoff,
} from '@/lib/payments/razorpay-return'

const supabase = createClient()
const marketingBaseUrl = resolveMarketingBaseUrl()

function CreateAccountForm() {
  const searchParams = useSearchParams()
  // Older emails and redirects put ?token= in the URL. It moves into a cookie, then the URL is cleaned.
  const legacyToken = searchParams.get('token')?.trim() ?? ''

  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [paymentId, setPaymentId] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [planName, setPlanName] = useState('')
  const [planSlug, setPlanSlug] = useState('')
  const [loading, setLoading] = useState(false)
  const [lookingUp, setLookingUp] = useState(true)
  const [error, setError] = useState('')
  const [accountReady, setAccountReady] = useState(false)
  // Cookie = password-only. Handoff = password-only from this checkout. Receipt = last-resort form.
  const [mode, setMode] = useState<'token' | 'handoff' | 'receipt'>('receipt')
  const signInHref = '/login?setup=1'
  const forgotHref = '/forgot-password'

  useEffect(() => {
    try {
      sessionStorage.removeItem('lurvox_checkout_success_redirect')
      clearPendingCheckout()
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    if (legacyToken) {
      window.location.replace(`/api/payment/claim-start?token=${encodeURIComponent(legacyToken)}`)
      return
    }

    let cancelled = false
    const applyLookup = (data: {
      customerEmail?: string
      customerName?: string
      planName?: string
      planSlug?: string
      alreadyClaimed?: boolean
      onboardingComplete?: boolean
      canSetPassword?: boolean
    }) => {
      setEmail(data.customerEmail ?? '')
      setName(data.customerName ?? '')
      setPlanName(data.planName ?? '')
      setPlanSlug(typeof data.planSlug === 'string' ? data.planSlug : '')
      // Only lock the form when setup is fully done. Incomplete claims still need
      // a password form (people reopen the email after forgetting the first try).
      const lockToSignIn =
        data.alreadyClaimed === true &&
        data.canSetPassword === false &&
        data.onboardingComplete === true
      if (lockToSignIn) {
        setAccountReady(true)
        clearSetupHandoff()
        return true
      }
      return false
    }

    const run = async () => {
      setError('')
      try {
        const res = await fetch('/api/payment/claim-lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        })
        const data = await res.json().catch(() => ({}))
        if (cancelled) return

        if (res.ok && data.success) {
          const lockToSignIn =
            data.alreadyClaimed === true &&
            data.canSetPassword === false &&
            data.onboardingComplete === true
          // A leftover cookie from an older purchase must not block this checkout.
          if (lockToSignIn) {
            const handoff = readSetupHandoff()
            if (!handoff) {
              applyLookup(data)
              return
            }
          } else if (applyLookup(data)) {
            return
          } else {
            setMode('token')
            clearSetupHandoff()
            return
          }
        }

        // No setup cookie, a leftover cookie from an older checkout, or a claimed
        // previous purchase: recover from the same-browser handoff, then the payment-ID form.
        const leftoverClaimed =
          res.ok &&
          data.success &&
          data.alreadyClaimed === true &&
          data.canSetPassword === false &&
          data.onboardingComplete === true
        if ((res.status === 404 && data.code === 'no_claim') || res.status === 400 || leftoverClaimed) {
          const handoff = readSetupHandoff()
          if (handoff) {
            const handoffRes = await fetch('/api/payment/claim-lookup', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ email: handoff.email, paymentId: handoff.paymentId }),
            })
            const handoffData = await handoffRes.json().catch(() => ({}))
            if (cancelled) return
            if (handoffRes.ok && handoffData.success) {
              setPaymentId(handoff.paymentId)
              if (applyLookup({
                ...handoffData,
                customerEmail: handoffData.customerEmail || handoff.email,
                customerName: handoffData.customerName || handoff.name || '',
              })) {
                return
              }
              setMode('handoff')
              return
            }
          }
          setMode('receipt')
          return
        }

        throw new Error(data.error ?? 'This setup link is invalid')
      } catch (err) {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Setup link lookup failed')
        setMode('receipt')
      } finally {
        if (!cancelled) setLookingUp(false)
      }
    }

    void run()
    return () => {
      cancelled = true
    }
  }, [legacyToken])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')

    if (password.length < 6) {
      setError('Password must be at least 6 characters')
      return
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match')
      return
    }

    setLoading(true)
    try {
      const payload =
        mode === 'token'
          ? { password, name }
          : { email, paymentId, password, name }

      const res = await fetch('/api/payment/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json()

      if (!res.ok || !data.success) {
        const raw = typeof data.error === 'string' ? data.error : 'Could not create account'
        if (isLeakedPasswordAuthError(raw)) {
          throw new Error('Please choose a different password and try again.')
        }
        throw new Error(raw)
      }

      clearSetupHandoff()

      if (data.needsLogin) {
        window.location.replace(data.redirectTo ?? '/login?linked=1')
        return
      }

      if (!data.sessionEstablished) {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: email.trim().toLowerCase(),
          password,
        })
        if (signInError) {
          throw new Error(
            'Account created but sign-in failed. Please use the login page with your new password.'
          )
        }
      }

      window.location.replace(data.redirectTo ?? '/onboarding')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create account')
      setLoading(false)
    }
  }

  return (
    <div style={styles.page}>
      <div style={styles.card}>
        <a href={marketingBaseUrl} style={styles.backLink}>
          ← Back to home
        </a>
        <h1 style={styles.title}>{brandTitle('Create your account')}</h1>
        <p style={styles.subtitle}>
          {accountReady
            ? `Your account${email ? ` for ${email}` : ''} is already set up. Sign in with the password you created.`
            : planName
              ? `Payment received for ${planName}. Create your login password to continue.`
              : 'Create your login password to unlock onboarding. If you left after paying, use your email and Razorpay payment ID.'}
          {!accountReady && email && mode !== 'receipt'
            ? ' If you already tried once, enter a new password here and continue.'
            : ''}
        </p>

        {lookingUp && <p style={styles.hint}>Payment received. Loading your setup…</p>}
        {error && <div style={styles.error}>{error}</div>}

        {!lookingUp && accountReady && (
          <div style={styles.form}>
            <p style={styles.hint}>
              This setup link was already used, so it will not ask for a new password.
            </p>
            <Link href={signInHref} style={{ ...styles.button, textAlign: 'center', textDecoration: 'none' }}>
              Sign in
            </Link>
            <Link href={forgotHref} style={{ ...styles.link, textAlign: 'center' }}>
              Forgot password
            </Link>
          </div>
        )}

        {!lookingUp && !error && !accountReady && (
          <>
            <ol style={styles.steps}>
              <li><strong>Right now.</strong> Set your password on this screen.</li>
              <li>
                <strong>Next.</strong>{' '}
                {planSlug.startsWith('digital_')
                  ? 'Answer the short questionnaire.'
                  : 'Answer a few questions and add your photos.'}
              </li>
              <li>
                <strong>Then.</strong> Your plan arrives{' '}
                within 1–2 hours.
              </li>
            </ol>
            <p style={styles.hint}>We email the same steps, so you can leave and come back.</p>
          </>
        )}

        {!lookingUp && !accountReady && (
          <form onSubmit={handleSubmit} style={styles.form}>
            {mode === 'receipt' && (
              <>
                <label style={styles.label}>Email used at checkout</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  style={styles.input}
                  autoComplete="email"
                />

                <label style={styles.label}>Razorpay payment ID</label>
                <input
                  value={paymentId}
                  onChange={(e) => setPaymentId(e.target.value)}
                  required
                  placeholder="pay_…"
                  style={styles.input}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                />
                <p style={styles.hint}>
                  Find this on your Razorpay SMS/email receipt (starts with pay_).
                </p>
              </>
            )}

            {(mode === 'token' || mode === 'handoff') && email && (
              <p style={styles.hint}>Creating account for <strong>{email}</strong></p>
            )}

            <label style={styles.label}>Full name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              style={styles.input}
              autoComplete="name"
            />

            <label style={styles.label}>Create your login password (min 6 characters)</label>
            <p style={styles.hint}>
              Important: this is a normal password you type when signing in — not a phone passkey, Face ID, or fingerprint.
            </p>
            <PasswordInput
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={6}
              inputStyle={styles.input}
              name="new_password"
              aria-label="Create login password"
              autoComplete="new-password"
            />

            <label style={styles.label}>Confirm your login password</label>
            <PasswordInput
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
              minLength={6}
              inputStyle={styles.input}
              name="confirm_password"
              aria-label="Confirm login password"
              autoComplete="new-password"
            />

            <button type="submit" disabled={loading} style={styles.button}>
              {loading ? 'Creating account…' : 'Save password & continue'}
            </button>
          </form>
        )}

        {!accountReady && (
        <p style={styles.footer}>
          {mode === 'token' || mode === 'handoff' ? (
            <>
              Lost your link?{' '}
              <button type="button" style={styles.textBtn} onClick={() => setMode('receipt')}>
                Use email + payment ID
              </button>
            </>
          ) : (
            <>
              Already set up?{' '}
              <Link href="/login" style={styles.link}>
                Sign in
              </Link>
              {' · '}
              <Link href="/forgot-password" style={styles.link}>
                Forgot password
              </Link>
            </>
          )}
        </p>
        )}
      </div>
    </div>
  )
}

export default function CreateAccountPage() {
  return (
    <Suspense fallback={<div style={styles.loading}>Loading…</div>}>
      <CreateAccountForm />
    </Suspense>
  )
}

const styles: Record<string, CSSProperties> = {
  page: {
    minHeight: '100vh',
    backgroundColor: colors.bgPrimary,
    padding: `${spacing[6]}px ${spacing[3]}px`,
  },
  card: {
    maxWidth: 520,
    margin: '0 auto',
    backgroundColor: colors.bgCard,
    borderRadius: radius.lg,
    padding: spacing[6],
    border: `1px solid ${colors.borderSubtle}`,
  },
  title: {
    margin: '12px 0 8px',
    fontSize: 28,
    color: colors.textPrimary,
    fontWeight: 800,
    letterSpacing: '-0.02em',
  },
  backLink: {
    display: 'inline-block',
    marginBottom: 4,
    color: colors.textMuted,
    textDecoration: 'none',
    fontSize: 14,
    fontWeight: 600,
  },
  subtitle: { margin: '0 0 20px', color: colors.textSecondary, lineHeight: 1.5 },
  form: { display: 'flex', flexDirection: 'column', gap: 10 },
  label: { fontWeight: 600, fontSize: 14, marginTop: 8, color: colors.textSecondary },
  input: {
    padding: '14px 16px',
    border: `1px solid ${colors.borderSubtle}`,
    borderRadius: radius.sm,
    fontSize: 16,
    backgroundColor: colors.bgElevated,
    color: colors.textPrimary,
    minHeight: 56,
  },
  button: {
    marginTop: spacing[3],
    padding: 16,
    backgroundColor: colors.accent,
    color: colors.textInverse,
    border: 'none',
    borderRadius: radius.md,
    fontSize: 17,
    fontWeight: 700,
    cursor: 'pointer',
    minHeight: 56,
  },
  error: {
    backgroundColor: colors.dangerMuted,
    color: colors.danger,
    padding: spacing[2],
    borderRadius: radius.sm,
    marginBottom: spacing[2],
  },
  hint: { margin: '0 0 8px', fontSize: 13, color: colors.textMuted, lineHeight: 1.45 },
  steps: {
    margin: '0 0 12px',
    paddingLeft: 20,
    color: colors.textSecondary,
    lineHeight: 1.5,
    display: 'grid',
    gap: 6,
  },
  footer: { marginTop: spacing[4], fontSize: 14, color: colors.textMuted, textAlign: 'center' },
  link: { color: colors.accent, fontWeight: 600, textDecoration: 'none' },
  textBtn: {
    background: 'none',
    border: 'none',
    color: colors.accent,
    fontWeight: 600,
    cursor: 'pointer',
    padding: 0,
    fontSize: 14,
  },
  loading: {
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    minHeight: '100vh',
    color: colors.textSecondary,
    backgroundColor: colors.bgPrimary,
  },
}
