'use client'

import { useState } from 'react'
import { SetLogField } from '@/components/tracker/SetLogField'
import { WearableConnect } from '@/components/tracker/WearableConnect'
import { Button } from '@/components/ui/Button'
import { ProgressBar } from '@/components/tracker/TrackerPrimitives'
import { clientColors as colors, spacing } from '@/lib/design-tokens'
import { getStepsScore } from '@/lib/daily-tracker/display'
import type { TrackerCardioItem, TrackerCompletion } from '@/lib/daily-tracker/types'

type Props = {
  steps: TrackerCardioItem
  completion: TrackerCompletion
  saving: boolean
  onPatch: (patch: TrackerCompletion) => Promise<boolean>
}

export function StepsModule({ steps, completion, saving, onPatch }: Props) {
  const [editing, setEditing] = useState(false)
  const actual = completion.cardio?.[steps.id]?.actual ?? 0
  const target = Number(steps.target) || 10000
  const percent = getStepsScore(steps, completion)

  const add = (n: number) =>
    void onPatch({
      cardio: { [steps.id]: { actual: actual + n, completed: actual + n >= target } },
    })

  return (
    <div>
      <div style={{ textAlign: 'center', marginBottom: spacing[4] }}>
        <div style={{ fontSize: 'clamp(2.5rem, 10vw, 3.5rem)', fontWeight: 800, letterSpacing: '-0.03em' }}>
          {actual.toLocaleString()}
        </div>
        <div style={{ fontSize: 15, color: colors.textMuted, marginTop: 6 }}>
          of {target.toLocaleString()} steps
        </div>
        <div style={{ fontSize: 13, color: colors.textMuted, marginTop: 8, lineHeight: 1.45 }}>
          This is your walking target. Cardio is a separate session.
        </div>
      </div>

      <ProgressBar percent={percent} height={14} />

      <div style={{ display: 'flex', gap: 10, marginTop: spacing[5] }}>
        {[500, 1000].map((n) => (
          <Button key={n} variant="secondary" fullWidth onClick={() => add(n)}>
            +{n.toLocaleString()}
          </Button>
        ))}
      </div>

      <Button variant="ghost" fullWidth onClick={() => setEditing((v) => !v)} style={{ marginTop: 10 }}>
        {editing ? 'Done' : 'Custom'}
      </Button>

      {editing && (
        <div style={{ marginTop: spacing[3] }}>
          <SetLogField
            aria-label="Custom step count"
            value={actual || null}
            inputMode="numeric"
            onCommit={(val) => {
              const next = val ?? 0
              void onPatch({ cardio: { [steps.id]: { actual: next, completed: next >= target } } })
            }}
          />
        </div>
      )}

      <WearableConnect
        variant="steps"
        completion={completion}
        saving={saving}
        onPatch={onPatch}
        stepsId={steps.id}
        stepsTarget={target}
      />
    </div>
  )
}
