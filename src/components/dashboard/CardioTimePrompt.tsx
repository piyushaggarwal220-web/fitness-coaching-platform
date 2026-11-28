'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { clientColors as colors, radius, spacing } from '@/lib/design-tokens'
import type { CardioTier } from '@/lib/ai/cardio-tiers'
import { CARDIO_TIME_OPTIONS } from '@/lib/onboarding'

type Props = {
  onAnswered: (tier: CardioTier) => void
}

/** One-time question for clients who finished onboarding before it existed. */
export function CardioTimePrompt({ onAnswered }: Props) {
  const [choice, setChoice] = useState<CardioTier | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save() {
    if (!choice || saving) return
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/cardio-time', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cardioTime: choice }),
      })
      const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
      if (!res.ok || !json?.ok) {
        setError(json?.error ?? 'Could not save your answer. Please try again.')
        return
      }
      onAnswered(choice)
    } catch {
      setError('Could not save your answer. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      style={{
        marginBottom: spacing[4],
        padding: spacing[4],
        borderRadius: radius.lg,
        border: `1px solid ${colors.borderSubtle}`,
        background: colors.bgCard,
      }}
    >
      <div style={{ fontSize: 11, color: colors.accent, fontWeight: 700, textTransform: 'uppercase' }}>
        One quick question
      </div>
      <div style={{ fontSize: 17, fontWeight: 700, marginTop: 6 }}>
        How much time can you give to extra cardio?
      </div>
      <div style={{ fontSize: 13, color: colors.textMuted, marginTop: 4 }}>
        Extra cardio is on top of your strength training and daily steps. Pick what you can keep up every week.
      </div>

      <div style={{ display: 'grid', gap: 8, marginTop: spacing[3] }}>
        {CARDIO_TIME_OPTIONS.map((option) => {
          const selected = choice === option.value
          return (
            <button
              key={option.value}
              type="button"
              onClick={() => setChoice(option.value as CardioTier)}
              aria-pressed={selected}
              style={{
                textAlign: 'left',
                padding: `${spacing[3]}px ${spacing[4]}px`,
                borderRadius: radius.md,
                border: `1px solid ${selected ? colors.accent : colors.borderSubtle}`,
                background: selected ? colors.accentMuted : colors.bgPrimary,
                color: colors.textPrimary,
                fontSize: 14,
                fontWeight: selected ? 700 : 500,
                cursor: 'pointer',
              }}
            >
              {option.label}
            </button>
          )
        })}
      </div>

      {error && (
        <div role="alert" style={{ marginTop: spacing[3], fontSize: 13, color: colors.danger }}>
          {error}
        </div>
      )}

      <div style={{ marginTop: spacing[3] }}>
        <Button fullWidth variant="primary" disabled={!choice || saving} onClick={() => void save()}>
          {saving ? 'Saving...' : 'Save my answer'}
        </Button>
      </div>
    </div>
  )
}
