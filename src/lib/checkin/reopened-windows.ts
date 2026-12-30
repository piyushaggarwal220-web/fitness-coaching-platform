/**
 * One-off extensions for a single client's closed weekly check-in.
 * Each entry expires on its own at `openUntil` and stops applying once the client submits.
 */
export type ReopenedWeeklyCheckin = {
  clientId: string
  coachingWeek: number
  openUntil: string
}

export const REOPENED_WEEKLY_CHECKINS: readonly ReopenedWeeklyCheckin[] = [
  // Photo upload failed on 30 Dec 2026. Open through Friday 1 Jan 2027 IST.
  {
    clientId: '7f256daf-d1c0-48e4-a282-555c5f91bd16',
    coachingWeek: 3,
    openUntil: '2027-01-01T18:30:00.000Z',
  },
]

export function findReopenedWeeklyCheckin(
  clientId: string | null | undefined,
  referenceDate: Date = new Date()
): ReopenedWeeklyCheckin | null {
  if (!clientId) return null
  return (
    REOPENED_WEEKLY_CHECKINS.find(
      (entry) => entry.clientId === clientId && referenceDate.getTime() < Date.parse(entry.openUntil)
    ) ?? null
  )
}
