import type { SupabaseClient } from '@supabase/supabase-js'

/** Keep under Vercel serverless body limits (~4.5 MB) for same-origin fallback uploads. */
export const MAX_STANDARD_PHOTO_UPLOAD_BYTES = 4 * 1024 * 1024
export const MAX_STANDARD_PHOTO_UPLOAD_LABEL = '4 MB'
export const PHOTO_UPLOAD_ATTEMPTS = 3
export const PHOTO_UPLOAD_RETRY_DELAYS_MS = [0, 750, 2_000] as const

type StorageFailure = {
  name?: string
  message?: string
  status?: number
  statusCode?: string | number
}

function storageFailure(error: unknown): StorageFailure {
  return error && typeof error === 'object' ? (error as StorageFailure) : {}
}

function storageStatus(error: unknown): number | undefined {
  const failure = storageFailure(error)
  if (typeof failure.status === 'number') return failure.status
  if (typeof failure.statusCode === 'number') return failure.statusCode
  if (typeof failure.statusCode === 'string' && /^\d{3}$/.test(failure.statusCode)) {
    return Number(failure.statusCode)
  }
  return undefined
}

export function isRetryablePhotoUploadError(error: unknown): boolean {
  const status = storageStatus(error)
  if (status !== undefined) {
    return status === 408 || status === 429 || (status >= 500 && status < 600)
  }

  const failure = storageFailure(error)
  const message = failure.message ?? (error instanceof Error ? error.message : '')
  if (failure.name === 'StorageUnknownError') return true
  if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) return true
  return /failed to fetch|networkerror|network request failed|load failed|timeout|timed out/i.test(
    message
  )
}

function isDuplicateAfterRetry(error: unknown): boolean {
  const status = storageStatus(error)
  if (status !== 400 && status !== 409) return false
  const failure = storageFailure(error)
  return (
    failure.statusCode === 'Duplicate' ||
    /already exists|duplicate/i.test(failure.message ?? '')
  )
}

function uploadFailure(label: string, error: unknown): Error {
  const detail = storageFailure(error).message?.trim() || 'Unknown storage error'
  return new Error(`Photo upload failed (${label}): ${detail}`, { cause: error })
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function uploadStandardPhoto(
  supabase: SupabaseClient,
  bucket: string,
  path: string,
  file: File,
  label: string
): Promise<string> {
  if (file.size > MAX_STANDARD_PHOTO_UPLOAD_BYTES) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1)
    throw new Error(
      `Photo upload failed (${label}): the photo is ${sizeMb} MB after processing. ` +
        `Choose a smaller photo (maximum ${MAX_STANDARD_PHOTO_UPLOAD_LABEL}).`
    )
  }

  let sawTransientFailure = false
  for (let attempt = 1; attempt <= PHOTO_UPLOAD_ATTEMPTS; attempt += 1) {
    const delay = PHOTO_UPLOAD_RETRY_DELAYS_MS[attempt - 1] ?? 0
    if (delay > 0) await wait(delay)

    let error: unknown
    try {
      const result = await supabase.storage
        .from(bucket)
        .upload(path, file, { upsert: false, contentType: file.type || 'image/jpeg' })
      error = result.error
    } catch (caught) {
      error = caught
    }

    if (!error) return path
    if (sawTransientFailure && isDuplicateAfterRetry(error)) return path

    const retryable = isRetryablePhotoUploadError(error)
    if (!retryable || attempt === PHOTO_UPLOAD_ATTEMPTS) {
      throw uploadFailure(label, error)
    }
    sawTransientFailure = true
  }

  throw new Error(`Photo upload failed (${label}): upload attempts exhausted.`)
}

/** Cloud-backed gallery photos can take a while to download on first read. */
export const PHOTO_READ_TIMEOUT_MS = 45_000

export const UNREADABLE_PHOTO_MESSAGE =
  'Your phone could not open this photo. Choose it again, or use a screenshot of it.'

export class UnreadablePhotoError extends Error {
  constructor(message: string = UNREADABLE_PHOTO_MESSAGE, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'UnreadablePhotoError'
  }
}

export function isUnreadablePhotoError(error: unknown): boolean {
  return storageFailure(error).name === 'UnreadablePhotoError'
}

function readPhotoBytes(file: Blob): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(file)
  })
}

/**
 * Copy a picked photo into memory. Android Chrome can lose access to the original
 * gallery or camera file, and uploading it later fails as "Failed to fetch".
 */
export async function copyPhotoToMemory(
  file: File,
  timeoutMs: number = PHOTO_READ_TIMEOUT_MS
): Promise<File> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let bytes: ArrayBuffer
  try {
    bytes = await Promise.race([
      readPhotoBytes(file),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Photo read timed out')), timeoutMs)
      }),
    ])
  } catch (error) {
    throw new UnreadablePhotoError(UNREADABLE_PHOTO_MESSAGE, { cause: error })
  } finally {
    if (timer) clearTimeout(timer)
  }
  if (!bytes || bytes.byteLength === 0) throw new UnreadablePhotoError()
  return new File([bytes], file.name || 'photo.jpg', {
    type: file.type,
    lastModified: file.lastModified,
  })
}

/** True when the browser could not complete the storage request at all. */
export function isNetworkPhotoUploadError(error: unknown): boolean {
  const message =
    storageFailure(error).message ?? (error instanceof Error ? error.message : String(error ?? ''))
  return /failed to fetch|networkerror|network request failed|load failed|timeout|timed out/i.test(
    message
  )
}
