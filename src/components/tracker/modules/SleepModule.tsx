'use client'

import { SetLogField, TrackerTextField } from '@/components/tracker/SetLogField'
import { WearableConnect } from '@/components/tracker/WearableConnect'
import {
  ChipSelector,
  ProgressBar,
  trackerInputStyle,
  trackerSurfaceInset,
} from '@/components/tracker/TrackerPrimitives'
import { clientColors as colors, spacing } from '@/lib/design-tokens'
import { qualityLabelToScore } from '@/lib/daily-tracker/display'
import {
  clockInputValue,
  sleepHoursFromBedAndWake,
  withDerivedSleepHours,
} from '@/lib/daily-tracker/sleep-duration'
import type {
  SleepQualityLabel,
  TrackerCompletion,
  TrackerSleepItem,
  WakeFeeling,
} from '@/lib/daily-tracker/types'

const QUALITY: { value: SleepQualityLabel; label: string }[] = [
  { value: 'excellent', label: 'Excellent' },
  { value: 'good', label: 'Good' },
  { value: 'average', label: 'Average' },
  { value: 'poor', label: 'Poor' },
]

const WAKE: { value: WakeFeeling; label: string }[] = [
  { value: 'fresh', label: 'Fresh' },
  { value: 'okay', label: 'Okay' },
  { value: 'tired', label: 'Tired' },
]

type Props = {
  sleep: TrackerSleepItem
  completion: TrackerCompletion
  sleepScore: number
  saving: boolean
  onPatch: (patch: TrackerCompletion) => Promise<boolean>
}

export function SleepModule({ sleep, completion, sleepScore, saving, onPatch }: Props) {
  const data = withDerivedSleepHours(completion.sleep) ?? {}
  const goal = sleep.targetHours ?? 8
  const percent = sleepScore

  const patch = (next: Partial<typeof data>) => {
    const merged = { ...data, ...next }
    const timesChanged = next.bedtime !== undefined || next.wakeTime !== undefined
    const derived = timesChanged
      ? sleepHoursFromBedAndWake(merged.bedtime, merged.wakeTime)
      : merged.hours == null
        ? sleepHoursFromBedAndWake(merged.bedtime, merged.wakeTime)
        : null
    void onPatch({
      sleep: derived != null ? { ...next, hours: derived } : next,
    })
  }

  const commitTime = (field: 'bedtime' | 'wakeTime', raw: string) => {
    patch({ [field]: raw.trim() })
  }

  return (
    <div>
      <div style={{ marginBottom: spacing[4] }}>
        <ProgressBar percent={percent} height={10} />
        <div style={{ textAlign: 'right', fontSize: 13, color: colors.accent, fontWeight: 700, marginTop: 6 }}>
          {percent}%
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: spacing[4] }}>
        <div style={{ ...trackerSurfaceInset, padding: spacing[3], borderRadius: 14 }}>
          <div style={{ fontSize: 11, color: colors.textMuted, textTransform: 'uppercase' }}>Sleep Goal</div>
          <div style={{ fontSize: 28, fontWeight: 800, marginTop: 8 }}>{goal}h</div>
        </div>
        <div style={{ ...trackerSurfaceInset, padding: spacing[3], borderRadius: 14 }}>
          <div style={{ fontSize: 11, color: colors.textMuted, textTransform: 'uppercase' }}>Actual Sleep</div>
          <div style={{ marginTop: 8 }}>
            <SetLogField
              aria-label="Actual sleep hours"
              placeholder="Hours"
              value={data.hours}
              inputMode="decimal"
              onCommit={(hours) => void onPatch({ sleep: { hours } })}
            />
          </div>
        </div>
      </div>

      <p style={{ fontSize: 12, color: colors.textMuted, lineHeight: 1.45, marginBottom: spacing[3] }}>
        Night shift is fine. Log the sleep you just finished. You can type 11:45pm, 11:45 PM,
        03 48 am, or 23:45. If you leave out AM or PM, 11:00 to 7:00 is counted as a night sleep.
        For day sleep, add AM or PM, like 8:00 AM to 4:00 PM.
      </p>

      <label style={{ display: 'block', marginBottom: spacing[3] }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: colors.textSecondary }}>Bed Time</span>
        <div style={{ marginTop: 8 }}>
          <TrackerTextField
            aria-label="Bed time"
            placeholder={sleep.targetBedtime ?? '10:30 PM'}
            value={data.bedtime ?? ''}
            onCommit={(bedtime) => commitTime('bedtime', bedtime)}
          />
          <input
            type="time"
            aria-label="Bed time picker"
            value={clockInputValue(data.bedtime, data.wakeTime, 'bed')}
            onChange={(e) => commitTime('bedtime', e.target.value)}
            style={{ ...trackerInputStyle, marginTop: 8 }}
          />
        </div>
      </label>

      <label style={{ display: 'block', marginBottom: spacing[4] }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: colors.textSecondary }}>Wake Time</span>
        <div style={{ marginTop: 8 }}>
          <TrackerTextField
            aria-label="Wake time"
            placeholder="7:00 AM"
            value={data.wakeTime ?? ''}
            onCommit={(wakeTime) => commitTime('wakeTime', wakeTime)}
          />
          <input
            type="time"
            aria-label="Wake time picker"
            value={clockInputValue(data.wakeTime, data.bedtime, 'wake')}
            onChange={(e) => commitTime('wakeTime', e.target.value)}
            style={{ ...trackerInputStyle, marginTop: 8 }}
          />
        </div>
      </label>

      <div style={{ marginBottom: spacing[4] }}>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10, color: colors.textSecondary }}>Sleep Quality</div>
        <ChipSelector
          options={QUALITY}
          value={data.qualityLabel}
          onChange={(v) => patch({ qualityLabel: v, quality: qualityLabelToScore(v) })}
        />
      </div>

      <div style={{ marginBottom: spacing[4] }}>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10, color: colors.textSecondary }}>Energy (1–10)</div>
        <input
          type="range"
          min={1}
          max={10}
          value={data.energy ?? 5}
          onChange={(e) => patch({ energy: Number(e.target.value) })}
          style={{ width: '100%', accentColor: colors.accent }}
        />
        <div style={{ textAlign: 'center', fontSize: 22, fontWeight: 800, color: colors.accent, marginTop: 8 }}>
          {data.energy ?? 5}
        </div>
      </div>

      <div style={{ marginBottom: spacing[4] }}>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10, color: colors.textSecondary }}>Wake-up feeling</div>
        <ChipSelector options={WAKE} value={data.wakeFeeling} onChange={(v) => patch({ wakeFeeling: v })} />
      </div>

      <WearableConnect
        variant="sleep"
        completion={completion}
        saving={saving}
        onPatch={onPatch}
      />
    </div>
  )
}
