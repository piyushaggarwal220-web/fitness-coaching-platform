/**
 * Verifies weekly check-in recovery: unreadable photos, saved drafts, and late submission.
 * Run: npx tsx scripts/verify-weekly-checkin-recovery.ts
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { SupabaseClient } from '@supabase/supabase-js'
import { INITIAL_WEEKLY_FORM, compressImageFile, prepareCheckinPhoto, uploadCheckinPhoto } from '../src/lib/checkin'
import {
  WEEKLY_LATE_SUBMIT_GRACE_MS,
  buildScheduledCheckin,
  getCheckinWindowEnd,
  isCheckinAvailableToday,
  resolveLateWeeklyCheckin,
} from '../src/lib/checkin-schedule'
import {
  WEEKLY_DRAFT_MAX_AGE_MS,
  clearWeeklyCheckinDraft,
  loadWeeklyCheckinDraft,
  saveWeeklyCheckinDraft,
} from '../src/lib/checkin/draft'
import { REOPENED_WEEKLY_CHECKINS } from '../src/lib/checkin/reopened-windows'
import { copyPhotoToMemory, isNetworkPhotoUploadError, isUnreadablePhotoError } from '../src/lib/photo-upload'

const pass = (label: string) => console.log(`  ✓ ${label}`)

function photo(name = 'front.jpg') {
  return new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], name, { type: 'image/jpeg' })
}

/** What Android Chrome hands back once it has lost access to a picked file. */
function unreadablePhoto() {
  const file = photo('IMG_0001.jpg')
  Object.defineProperty(file, 'arrayBuffer', {
    value: () => Promise.reject(new DOMException('The requested file could not be read', 'NotReadableError')),
  })
  return file
}

async function checkPhotos() {
  const original = photo()
  const copy = await copyPhotoToMemory(original)
  assert.notEqual(copy, original)
  assert.equal(copy.name, original.name)
  assert.equal(copy.type, 'image/jpeg')
  assert.equal(copy.size, original.size)
  pass('a picked photo is copied into memory')

  await assert.rejects(copyPhotoToMemory(unreadablePhoto()), (err) => {
    assert.ok(isUnreadablePhotoError(err))
    assert.ok(!isNetworkPhotoUploadError(err), 'an unreadable photo is not reported as a dropped connection')
    return true
  })
  await assert.rejects(copyPhotoToMemory(new File([], 'empty.jpg', { type: 'image/jpeg' })), isUnreadablePhotoError)
  const stuck = photo()
  Object.defineProperty(stuck, 'arrayBuffer', { value: () => new Promise(() => undefined) })
  await assert.rejects(copyPhotoToMemory(stuck, 20), isUnreadablePhotoError)
  pass('unreadable, empty and stuck photos are rejected')

  await assert.rejects(compressImageFile(unreadablePhoto()), isUnreadablePhotoError)
  assert.notEqual(await compressImageFile(original), original)
  pass('compression fallback never returns the raw picked file')

  const prepared = await prepareCheckinPhoto(original)
  assert.equal(await prepareCheckinPhoto(prepared), prepared)
  await assert.rejects(prepareCheckinPhoto(unreadablePhoto()), isUnreadablePhotoError)
  pass('photos are prepared once, and a failure does not block the next one')

  const uploads: unknown[] = []
  const supabase = {
    storage: { from: () => ({ upload: async (_path: string, body: unknown) => (uploads.push(body), { error: null }) }) },
  } as unknown as SupabaseClient
  ;(globalThis as { window?: unknown }).window = {}
  try {
    await assert.rejects(uploadCheckinPhoto(supabase, 'client', unreadablePhoto(), 'front'), isUnreadablePhotoError)
    assert.equal(uploads.length, 0)
    await uploadCheckinPhoto(supabase, 'client', prepared, 'front')
    assert.equal(uploads[0], prepared)
  } finally {
    delete (globalThis as { window?: unknown }).window
  }
  pass('an unreadable photo never reaches the uploader')
}

function checkDraft() {
  const data = new Map<string, string>()
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  }
  const draft = {
    slot: '2026-12-26T18:30:00.000Z',
    openedAt: '2026-12-29T18:13:00.000Z',
    questionId: 'photos',
    form: { ...INITIAL_WEEKLY_FORM, weight: '82', diet_same_days: ['monday'] },
  }
  saveWeeklyCheckinDraft('a', draft, storage, 1000)
  assert.deepEqual(loadWeeklyCheckinDraft('a', storage, 2000), { ...draft, savedAt: 1000 })
  assert.equal(loadWeeklyCheckinDraft('b', storage, 2000), null)
  pass('answers and position survive a reload, per client')

  assert.equal(loadWeeklyCheckinDraft('a', storage, 1001 + WEEKLY_DRAFT_MAX_AGE_MS), null)
  saveWeeklyCheckinDraft('a', draft, storage, 1000)
  clearWeeklyCheckinDraft('a', storage)
  assert.equal(loadWeeklyCheckinDraft('a', storage, 2000), null)
  pass('expired and submitted drafts are removed')

  const key = 'lurvox:weekly-checkin-draft:v1:a'
  data.set(key, '{broken')
  assert.equal(loadWeeklyCheckinDraft('a', storage, 2000), null)
  data.set(key, JSON.stringify({ ...draft, savedAt: 1000, form: { digestion: null, diet_same_days: 'x', weight: 70 } }))
  const repaired = loadWeeklyCheckinDraft('a', storage, 2000)!.form
  assert.equal(repaired.digestion, '')
  assert.deepEqual(repaired.diet_same_days, [])
  assert.equal(repaired.weight, '70')
  const blocked = { ...storage, setItem: () => { throw new Error('quota') } }
  saveWeeklyCheckinDraft('a', draft, blocked)
  pass('damaged drafts and blocked storage do not break the form')
}

function checkLateSubmission() {
  const anchor = '2026-12-09T18:30:00Z'
  const prior = [{ checkin_type: 'weekly' as const, coaching_week: 2 }]
  const slot = buildScheduledCheckin(anchor, 3, 'weekly')
  const close = getCheckinWindowEnd(slot.dueDate, 'weekly').getTime()
  const openedAt = new Date(close - 4 * 60_000).toISOString()
  const justAfter = new Date(close + 3 * 60_000)
  const late = (at: Date, formOpenedAt?: string | null, rows = prior) =>
    resolveLateWeeklyCheckin(anchor, rows, at, { clientId: 'someone', formOpenedAt })

  assert.equal(late(new Date(close - 1), openedAt), null)
  assert.equal(late(justAfter, openedAt)?.scheduled.coachingWeek, 3)
  assert.equal(late(justAfter, openedAt)?.reason, 'grace')
  assert.equal(late(new Date(close + WEEKLY_LATE_SUBMIT_GRACE_MS), openedAt), null)
  pass('a form opened before midnight can be submitted during the grace period')

  assert.equal(late(justAfter, null), null)
  assert.equal(late(justAfter, 'nonsense'), null)
  assert.equal(late(justAfter, new Date(close + 60_000).toISOString()), null)
  assert.equal(late(justAfter, new Date(slot.dueDate.getTime() - 60_000).toISOString()), null)
  assert.equal(late(justAfter, openedAt, [...prior, { checkin_type: 'weekly', coaching_week: 3 }]), null)
  assert.ok(isCheckinAvailableToday(anchor, 'mid_week', prior, justAfter))
  pass('grace needs a form opened in that window, one submission, and leaves mid-week open')

  const entry = REOPENED_WEEKLY_CHECKINS[0]!
  const until = Date.parse(entry.openUntil)
  const reopened = resolveLateWeeklyCheckin(anchor, prior, new Date(until - 1), { clientId: entry.clientId })
  assert.equal(reopened?.reason, 'reopened')
  assert.equal(reopened?.scheduled.coachingWeek, entry.coachingWeek)
  assert.equal(resolveLateWeeklyCheckin(anchor, prior, new Date(until), { clientId: entry.clientId }), null)
  assert.equal(resolveLateWeeklyCheckin(anchor, prior, new Date(until - 1), { clientId: 'someone' }), null)
  assert.equal(
    resolveLateWeeklyCheckin(anchor, [{ checkin_type: 'weekly', coaching_week: entry.coachingWeek }], new Date(until - 1), {
      clientId: entry.clientId,
    }),
    null
  )
  pass('a reopened week applies to one client, once, until it expires')
}

function checkWiring() {
  const read = (path: string) => readFileSync(resolve(path), 'utf8')
  const page = read('src/app/checkin/page.tsx')
  assert.match(page, /prepareCheckinPhoto\(file\)/)
  assert.match(page, /saveWeeklyCheckinDraft\(/)
  assert.match(page, /form_opened_at/)
  assert.match(page, /resolveLateWeeklyCheckin\(/)
  assert.match(read('src/app/api/checkin/submit/route.ts'), /resolveLateWeeklyCheckin\(/)
  assert.match(read('src/app/dashboard/page.tsx'), /resolveLateWeeklyCheckin\(/)
  pass('form, dashboard and submit API use the same rules')
}

async function main() {
  await checkPhotos()
  checkDraft()
  checkLateSubmission()
  checkWiring()
  console.log('\nAll weekly check-in recovery checks passed.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
