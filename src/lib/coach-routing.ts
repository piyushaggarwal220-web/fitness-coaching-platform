import { memberFacingCoachFirstName } from '@/lib/coach-delivery-policy'
import {
  clientHasDualChat,
  resolveCoachService,
  usesHumanCoach,
  type CoachServiceProfile,
} from '@/lib/coach-service'

/**
 * Legacy ₹500 split. Kept only for the one-off backfill script. New purchases always get
 * human coach chat (see purchasesQualifyForPiyushHumanCoach).
 */
export const SMART_COACH_MAX_PAISE = 50_000

export type PaidCoachPurchase = {
  status?: string | null
  amount_paise?: number | null
  refunded_amount_paise?: number | null
  subscription_status?: string | null
  plan_slug?: string | null
}

export function isCoachRoutingAddonSlug(slug: string | null | undefined): boolean {
  if (!slug) return false
  return slug === 'exercise_library' || slug === 'exercise_videos_monthly' || slug.startsWith('unlock_')
}

/** Cash still kept on a captured purchase. Redeemed codes and add-ons are 0. */
export function capturedNetPaidPaise(row: PaidCoachPurchase): number {
  if ((row.status || '').toLowerCase() !== 'captured') return 0
  if ((row.subscription_status || '').toLowerCase() === 'refunded') return 0
  if (isCoachRoutingAddonSlug(row.plan_slug)) return 0
  const amount = Number(row.amount_paise) || 0
  const refunded = Number(row.refunded_amount_paise) || 0
  return Math.max(0, amount - refunded)
}

export function maxCapturedPaidPaise(rows: PaidCoachPurchase[]): number {
  return rows.reduce((max, row) => Math.max(max, capturedNetPaidPaise(row)), 0)
}

export function paidAmountQualifiesForPiyushHumanCoach(paise: number): boolean {
  return paise > SMART_COACH_MAX_PAISE
}

/**
 * Every coaching purchase gets human coach chat (Piyush). LURVOX only sells human chat now,
 * so the old ₹500 Smart Coach split no longer applies to new buyers.
 * Add-ons and fully refunded purchases do not count.
 */
export function purchasesQualifyForPiyushHumanCoach(rows: PaidCoachPurchase[]): boolean {
  return rows.some((row) => {
    const status = (row.status || '').toLowerCase()
    if (status !== 'captured' && status !== 'redeemed') return false
    if ((row.subscription_status || '').toLowerCase() === 'refunded') return false
    if (isCoachRoutingAddonSlug(row.plan_slug)) return false
    return true
  })
}

export function clientChatNavLabel(profile: CoachServiceProfile | null | undefined): string {
  if (clientHasDualChat(profile)) return 'Chat'
  if (!usesHumanCoach(profile)) return 'Smart Coach'
  const name = memberFacingCoachFirstName(profile?.coach_id, profile?.coach_service)
  return name === 'your coach' ? 'Coach' : name
}

export function clientChatPageTitle(profile: CoachServiceProfile | null | undefined): string {
  if (clientHasDualChat(profile)) return 'Chat'
  return resolveCoachService(profile) === 'human' ? clientChatNavLabel(profile) : 'Smart Coach'
}
