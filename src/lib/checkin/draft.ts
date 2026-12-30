import { INITIAL_WEEKLY_FORM, markPhotoPrepared } from '@/lib/checkin'
import type { WeeklyCheckinFormData } from '@/types/database'

/**
 * Keeps an unfinished weekly check-in on the device, so a reload (common when a phone
 * opens the camera) does not lose the answers. One draft per client.
 */
export type WeeklyCheckinDraft = {
  /** Due date of the weekly slot this draft belongs to. */
  slot: string
  openedAt: string
  savedAt: number
  questionId: string
  form: WeeklyCheckinFormData
}

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export const WEEKLY_DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

const draftKey = (userId: string) => `lurvox:weekly-checkin-draft:v1:${userId}`

function browserStorage(): DraftStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

/** Keep only known fields of the right shape, so an old or damaged draft cannot break the form. */
function sanitizeForm(raw: unknown): WeeklyCheckinFormData {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const form: Record<string, unknown> = { ...INITIAL_WEEKLY_FORM }
  for (const [key, fallback] of Object.entries(INITIAL_WEEKLY_FORM)) {
    const value = source[key]
    if (Array.isArray(fallback)) {
      if (Array.isArray(value)) form[key] = value.filter((item) => typeof item === 'string')
    } else if (typeof value === 'string') {
      form[key] = value
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      form[key] = String(value)
    }
  }
  return form as WeeklyCheckinFormData
}

export function loadWeeklyCheckinDraft(
  userId: string,
  storage: DraftStorage | null = browserStorage(),
  now: number = Date.now()
): WeeklyCheckinDraft | null {
  if (!storage || !userId) return null
  try {
    const raw = storage.getItem(draftKey(userId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<WeeklyCheckinDraft> | null
    if (
      !parsed ||
      typeof parsed.slot !== 'string' ||
      typeof parsed.openedAt !== 'string' ||
      typeof parsed.savedAt !== 'number' ||
      now - parsed.savedAt > WEEKLY_DRAFT_MAX_AGE_MS
    ) {
      storage.removeItem(draftKey(userId))
      return null
    }
    return {
      slot: parsed.slot,
      openedAt: parsed.openedAt,
      savedAt: parsed.savedAt,
      questionId: typeof parsed.questionId === 'string' ? parsed.questionId : '',
      form: sanitizeForm(parsed.form),
    }
  } catch {
    return null
  }
}

export function saveWeeklyCheckinDraft(
  userId: string,
  draft: Omit<WeeklyCheckinDraft, 'savedAt'>,
  storage: DraftStorage | null = browserStorage(),
  now: number = Date.now()
): void {
  if (!storage || !userId) return
  try {
    storage.setItem(draftKey(userId), JSON.stringify({ ...draft, savedAt: now }))
  } catch {
    // Storage full or blocked: the form still works without a draft.
  }
}

export function clearWeeklyCheckinDraft(
  userId: string,
  storage: DraftStorage | null = browserStorage()
): void {
  try {
    storage?.removeItem(draftKey(userId))
  } catch {
    // ignore
  }
}

/* Photos are too large for localStorage, so they live in IndexedDB. Best effort only. */

type PhotoSlot = 'front' | 'side' | 'back'
export type DraftPhotos = Record<PhotoSlot, File | null> & { extras: File[] }
type StoredPhoto = { name: string; type: string; bytes: ArrayBuffer }
type StoredDraftPhotos = {
  slot: string
  savedAt: number
  photos: Partial<Record<PhotoSlot, StoredPhoto>>
  extras: StoredPhoto[]
}

const PHOTO_DB = 'lurvox-checkin-draft'
const PHOTO_STORE = 'photos'
const PHOTO_SLOTS: PhotoSlot[] = ['front', 'side', 'back']
const PHOTO_DB_TIMEOUT_MS = 3_000

function withPhotoStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null)
    const timer = setTimeout(() => resolve(null), PHOTO_DB_TIMEOUT_MS)
    const finish = (value: T | null) => {
      clearTimeout(timer)
      resolve(value)
    }
    try {
      const open = indexedDB.open(PHOTO_DB, 1)
      open.onupgradeneeded = () => open.result.createObjectStore(PHOTO_STORE)
      open.onerror = () => finish(null)
      open.onsuccess = () => {
        const db = open.result
        try {
          const tx = db.transaction(PHOTO_STORE, mode)
          const request = run(tx.objectStore(PHOTO_STORE))
          tx.oncomplete = () => {
            db.close()
            finish(request.result ?? null)
          }
          tx.onerror = tx.onabort = () => {
            db.close()
            finish(null)
          }
        } catch {
          db.close()
          finish(null)
        }
      }
    } catch {
      finish(null)
    }
  })
}

async function toStored(file: File): Promise<StoredPhoto> {
  return { name: file.name, type: file.type, bytes: await file.arrayBuffer() }
}

function fromStored(photo: StoredPhoto): File {
  return markPhotoPrepared(new File([photo.bytes], photo.name, { type: photo.type }))
}

let photoWrites: Promise<unknown> = Promise.resolve()

function queuePhotoWrite(write: () => Promise<unknown>): Promise<void> {
  const next = photoWrites.then(write).catch(() => undefined)
  photoWrites = next
  return next.then(() => undefined)
}

export function saveDraftPhotos(userId: string, slot: string, draft: DraftPhotos): Promise<void> {
  return queuePhotoWrite(async () => {
    const photos: StoredDraftPhotos['photos'] = {}
    for (const key of PHOTO_SLOTS) {
      const file = draft[key]
      if (file) photos[key] = await toStored(file)
    }
    const extras = await Promise.all(draft.extras.map(toStored))
    const record: StoredDraftPhotos = { slot, savedAt: Date.now(), photos, extras }
    await withPhotoStore('readwrite', (store) => store.put(record, userId))
  })
}

export function clearDraftPhotos(userId: string): Promise<void> {
  return queuePhotoWrite(() => withPhotoStore('readwrite', (store) => store.delete(userId)))
}

export async function loadDraftPhotos(userId: string, slot: string): Promise<DraftPhotos | null> {
  await photoWrites
  const record = (await withPhotoStore('readonly', (store) => store.get(userId))) as
    | StoredDraftPhotos
    | null
  if (!record) return null
  if (record.slot !== slot || Date.now() - record.savedAt > WEEKLY_DRAFT_MAX_AGE_MS) {
    void clearDraftPhotos(userId)
    return null
  }
  try {
    const draft: DraftPhotos = {
      front: null,
      side: null,
      back: null,
      extras: (record.extras ?? []).map(fromStored),
    }
    for (const key of PHOTO_SLOTS) {
      const photo = record.photos?.[key]
      if (photo) draft[key] = fromStored(photo)
    }
    return draft
  } catch {
    return null
  }
}
