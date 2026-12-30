'use client'

import { useRef, type CSSProperties, type ChangeEvent } from 'react'
import { Camera, Images } from 'lucide-react'
import { radius, spacing } from '@/lib/design-tokens'
import { PHOTO_INPUT_ACCEPT } from '@/lib/photo'

type PhotoSourceControlProps = {
  label: string
  /** Return a promise to keep the picked file attached until it has been read. */
  onFiles: (files: File[]) => void | Promise<void>
  multiple?: boolean
  required?: boolean
  selectedText?: string
  errorText?: string
  disabled?: boolean
  /**
   * Called before opening the native camera. Use to checkpoint wizard state —
   * mobile camera often remounts the page when returning.
   */
  onBeforeCameraOpen?: () => void | Promise<void>
}

export function PhotoSourceControl({
  label,
  onFiles,
  multiple = false,
  required = false,
  selectedText,
  errorText,
  disabled = false,
  onBeforeCameraOpen,
}: PhotoSourceControlProps) {
  const galleryInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target
    const files = Array.from(input.files ?? [])
    const reset = () => {
      input.value = ''
    }
    const pending = files.length > 0 ? onFiles(files) : undefined
    if (pending && typeof pending.then === 'function') void pending.then(reset, reset)
    else reset()
  }

  const openCamera = () => {
    void (async () => {
      try {
        await onBeforeCameraOpen?.()
      } catch {
        // Still open the camera — draft may already be in sessionStorage.
      }
      cameraInputRef.current?.click()
    })()
  }

  return (
    <fieldset style={styles.fieldset} disabled={disabled}>
      <legend style={styles.legend}>{label}{required ? ' *' : ''}</legend>
      <div style={styles.actions}>
        <button
          type="button"
          style={styles.action}
          aria-label={`${label}: choose from gallery`}
          onClick={() => galleryInputRef.current?.click()}
        >
          <Images size={18} aria-hidden="true" />
          Choose from gallery
        </button>
        <input
          ref={galleryInputRef}
          type="file"
          accept={PHOTO_INPUT_ACCEPT}
          multiple={multiple}
          tabIndex={-1}
          onChange={handleChange}
          style={styles.visuallyHidden}
        />

        <button
          type="button"
          style={styles.action}
          aria-label={`${label}: take photo now`}
          onClick={openCamera}
        >
          <Camera size={18} aria-hidden="true" />
          Take photo now
        </button>
        <input
          ref={cameraInputRef}
          type="file"
          accept={PHOTO_INPUT_ACCEPT}
          capture="environment"
          tabIndex={-1}
          onChange={handleChange}
          style={styles.visuallyHidden}
        />
      </div>
      {selectedText && <p style={styles.selected} aria-live="polite">{selectedText}</p>}
      {errorText && <p style={styles.error} role="alert">{errorText}</p>}
    </fieldset>
  )
}

const styles: Record<string, CSSProperties> = {
  fieldset: { border: 0, padding: 0, margin: 0, minWidth: 0 },
  legend: { padding: 0, marginBottom: spacing[1], fontSize: 14, fontWeight: 600, color: 'var(--text-secondary)' },
  actions: { display: 'grid', gap: 8 },
  action: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 44,
    padding: '9px 12px',
    border: '1px solid var(--border-subtle)',
    borderRadius: radius.sm,
    backgroundColor: 'var(--bg-elevated)',
    color: 'var(--text-primary)',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    textAlign: 'center',
    fontFamily: 'inherit',
  },
  selected: { margin: '8px 0 0', fontSize: 12, color: 'var(--success)', overflowWrap: 'anywhere' },
  error: { margin: '8px 0 0', fontSize: 12, lineHeight: 1.4, color: 'var(--danger, #e5484d)', overflowWrap: 'anywhere' },
  visuallyHidden: {
    position: 'absolute',
    width: 1,
    height: 1,
    padding: 0,
    margin: -1,
    overflow: 'hidden',
    clip: 'rect(0, 0, 0, 0)',
    whiteSpace: 'nowrap',
    border: 0,
  },
}
