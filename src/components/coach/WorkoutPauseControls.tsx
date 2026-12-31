'use client'

import { useState, type CSSProperties } from 'react'
import { coachPageStyles as styles } from '@/lib/coach-page-styles'
import { colors } from '@/lib/coach-theme'
import {
  addPauseDays,
  buildPausedCardio,
  buildPausedWorkout,
  formatPauseDate,
  hasWorkoutPauseEnded,
  MAX_WORKOUT_PAUSE_DAYS,
  parseWorkoutPause,
  todayInIndia,
  workoutPauseDateError,
  type TrainingSections,
} from '@/lib/workout-pause'

const PRESETS = [
  { label: '1 week', days: 7 },
  { label: '2 weeks', days: 14 },
  { label: '1 month', days: 30 },
]

type Props = {
  workout: string
  /** Training to bring back on resume. */
  previous: TrainingSections | null
  onApply: (next: TrainingSections, message: string) => void
}

export function WorkoutPauseControls({ workout, previous, onApply }: Props) {
  const pause = parseWorkoutPause(workout)
  const [open, setOpen] = useState(false)
  const [until, setUntil] = useState('')
  const [error, setError] = useState('')
  const today = todayInIndia()

  const start = () => {
    setUntil(pause && pause.until >= today ? pause.until : addPauseDays(today, 14))
    setError('')
    setOpen(true)
  }

  const apply = () => {
    const problem = workoutPauseDateError(until)
    if (problem) {
      setError(problem)
      return
    }
    onApply(
      { workout: buildPausedWorkout({ until }), cardio: buildPausedCardio({ until }) },
      `Workout paused till ${formatPauseDate(until)} in the editor. Save or deliver to apply it.`
    )
    setOpen(false)
  }

  const resume = () => {
    if (!previous) {
      setError('No earlier workout was found. Type a workout below, or use Regenerate with AI and write "resume workout and give a 4 day plan".')
      return
    }
    setError('')
    setOpen(false)
    onApply(previous, 'The earlier workout is back in the editor. Save or deliver to resume it for the client.')
  }

  return (
    <div style={local.box}>
      {pause ? (
        <p style={local.status}>
          {hasWorkoutPauseEnded(pause)
            ? `Workout pause ended on ${formatPauseDate(pause.until)}. Training stays off until you resume it.`
            : `Workout, steps and cardio are paused till ${formatPauseDate(pause.until)}. Training stays off until you resume it.`}
        </p>
      ) : null}

      {!open ? (
        <div style={local.row}>
          {pause ? (
            <button type="button" style={local.btn} onClick={resume}>Resume workout</button>
          ) : null}
          <button type="button" style={local.btn} onClick={start}>
            {pause ? 'Change end date' : 'Pause workout'}
          </button>
          {!pause ? <span style={local.hint}>For an injury or bed rest. The diet keeps running.</span> : null}
        </div>
      ) : (
        <>
          <div style={local.row}>
            {PRESETS.map((preset) => (
              <button
                key={preset.days}
                type="button"
                style={local.btn}
                onClick={() => {
                  setUntil(addPauseDays(today, preset.days))
                  setError('')
                }}
              >
                {preset.label}
              </button>
            ))}
            <label style={local.label}>
              Pause till
              <input
                type="date"
                value={until}
                min={today}
                max={addPauseDays(today, MAX_WORKOUT_PAUSE_DAYS)}
                onChange={(e) => {
                  setUntil(e.target.value)
                  setError('')
                }}
                style={{ ...styles.input, width: 'auto' }}
              />
            </label>
          </div>
          <p style={local.hint}>
            This stops workouts, steps and cardio. Weekly updates keep the pause, and training comes back only when you resume it.
          </p>
          <div style={local.row}>
            <button type="button" style={local.btn} onClick={apply}>Apply pause</button>
            <button type="button" style={local.btn} onClick={() => { setOpen(false); setError('') }}>Cancel</button>
          </div>
        </>
      )}
      {error ? <p role="alert" style={local.error}>{error}</p> : null}
    </div>
  )
}

const local: Record<string, CSSProperties> = {
  box: { display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 4 },
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  status: { margin: 0, fontSize: 13, fontWeight: 600, color: colors.textPrimary, lineHeight: 1.45 },
  hint: { margin: 0, fontSize: 12, color: colors.textMuted, lineHeight: 1.45 },
  label: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: colors.textPrimary },
  error: { margin: 0, fontSize: 13, color: colors.danger },
  btn: {
    border: `1px solid ${colors.accentMuted}`,
    background: colors.accentMuted,
    color: colors.accent,
    borderRadius: 8,
    padding: '6px 12px',
    fontSize: 13,
    fontWeight: 700,
    cursor: 'pointer',
  },
}
