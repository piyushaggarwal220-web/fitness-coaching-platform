/**
 * Run a job over many items with a fixed number in flight, and stop starting new ones at a deadline.
 * One failed item never stops the rest. Returns how many were never started, so callers can report it.
 */
export async function runWithDeadline<T>(
  items: readonly T[],
  options: { concurrency: number; deadlineMs: number; now?: () => number },
  run: (item: T) => Promise<void>
): Promise<{ done: number; failed: number; notStarted: number }> {
  const now = options.now ?? Date.now
  let next = 0
  let done = 0
  let failed = 0

  const worker = async () => {
    while (next < items.length && now() < options.deadlineMs) {
      const item = items[next]
      next += 1
      try {
        await run(item)
        done += 1
      } catch (error) {
        failed += 1
        console.error('[run-with-deadline] item failed:', error instanceof Error ? error.message : error)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(options.concurrency, items.length) }, worker))
  return { done, failed, notStarted: items.length - next }
}

/** Start the list at a different place each day, so a cut-off run does not skip the same people daily. */
export function rotateDaily<T>(items: readonly T[], dateKey: string): T[] {
  if (items.length === 0) return []
  const dayNumber = Math.floor(Date.parse(`${dateKey}T00:00:00Z`) / 86_400_000)
  const start = (dayNumber * 211) % items.length
  return [...items.slice(start), ...items.slice(0, start)]
}
