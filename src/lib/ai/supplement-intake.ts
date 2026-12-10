import type { OnboardingProfile } from '@/types/database'

/** True when intake says the client does not take supplements. */
export function clientTakesNoSupplements(
  profile: Pick<OnboardingProfile, 'onboarding_data'> | null | undefined
): boolean {
  const takes = profile?.onboarding_data?.supplements?.takesSupplements?.trim().toLowerCase() ?? ''
  const current = profile?.onboarding_data?.supplements?.current?.trim() ?? ''
  if (takes === 'no' || takes === 'none') return true
  if (/^none$/i.test(current) || current.toLowerCase() === 'n/a') return true
  return false
}

export const NO_SUPPLEMENTS_PLAN_TEXT =
  'None. You marked that you do not take supplements — no creatine or other stack unless you ask later.'

/** Force empty/None copy when intake says no supplements. */
export function normalizeSupplementPlanForProfile(
  text: string | null | undefined,
  profile: Pick<OnboardingProfile, 'onboarding_data'> | null | undefined
): string {
  if (clientTakesNoSupplements(profile)) return NO_SUPPLEMENTS_PLAN_TEXT
  return (text ?? '').trim()
}
