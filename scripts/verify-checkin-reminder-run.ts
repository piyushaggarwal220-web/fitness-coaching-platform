/**
 * The morning reminder job must reach every client. It used to be cut off after about 290 reminders.
 * Run: npx tsx scripts/verify-checkin-reminder-run.ts
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rotateDaily, runWithDeadline } from '../src/lib/run-with-deadline'

async function main() {
  const items = Array.from({ length: 1700 }, (_, i) => i)

  const seen = new Set<number>()
  let inFlight = 0
  let peak = 0
  const all = await runWithDeadline(items, { concurrency: 10, deadlineMs: Infinity }, async (item) => {
    inFlight += 1
    peak = Math.max(peak, inFlight)
    await Promise.resolve()
    seen.add(item)
    inFlight -= 1
  })
  assert.deepEqual(all, { done: 1700, failed: 0, notStarted: 0 })
  assert.equal(seen.size, 1700)
  assert.ok(peak <= 10)

  let clock = 0
  const cut = await runWithDeadline(items, { concurrency: 1, deadlineMs: 100, now: () => clock }, async () => {
    clock += 1
  })
  assert.deepEqual(cut, { done: 100, failed: 0, notStarted: 1600 })

  const originalError = console.error
  console.error = () => undefined
  const partial = await runWithDeadline([1, 2, 3], { concurrency: 2, deadlineMs: Infinity }, async (item) => {
    if (item === 2) throw new Error('one bad client')
  })
  console.error = originalError
  assert.deepEqual(partial, { done: 2, failed: 1, notStarted: 0 })

  assert.deepEqual([...rotateDaily(items, '2026-12-27')].sort((a, b) => a - b), items)
  assert.notEqual(rotateDaily(items, '2026-12-27')[0], rotateDaily(items, '2026-12-28')[0])
  assert.deepEqual(rotateDaily([], '2026-12-27'), [])

  const route = readFileSync(new URL('../src/app/api/cron/checkin-reminders/route.ts', import.meta.url), 'utf8')
  assert.match(route, /export const maxDuration = 300/)
  assert.match(route, /fetchAllRows\(/, 'client list must be paged past 1000 rows')
  assert.doesNotMatch(route, /notifications\/dispatcher/, 'must not start one delivery task per reminder')

  console.log('verify-checkin-reminder-run: ok')
}

void main()
