'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Dumbbell, Flame, Pause, Play, Save, Square, Wind } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { RestTimer } from '@/components/tracker/RestTimer'
import { ExerciseFormSheet } from '@/components/tracker/ExerciseFormSheet'
import { SubstitutionField } from '@/components/tracker/SubstitutionField'
import { DurationLogFields, SetLogField } from '@/components/tracker/SetLogField'
import {
  ProgressBar,
  StatTile,
  TrackerPhaseFolder,
  trackerSurface,
  trackerSurfaceInset,
} from '@/components/tracker/TrackerPrimitives'
import { clientColors as colors, radius, spacing, layout } from '@/lib/design-tokens'
import { mobileStyles } from '@/lib/mobile-styles'
import {
  buildExercisePatch,
  formatExerciseTarget,
  formatRestClock,
  getCurrentExercise,
  getExerciseSets,
  inferTrackingMode,
  listWorkoutExercises,
  resolveRestSeconds,
} from '@/lib/daily-tracker/exercise-utils'
import {
  computeWorkoutVolume,
  estimateRemainingMinutes,
  getPhaseProgress,
  getWorkoutProgress,
} from '@/lib/daily-tracker/display'
import { resolveSuggestedDayKey } from '@/lib/daily-tracker/parser'
import { isRestWorkoutItem } from '@/lib/daily-tracker/scores'
import {
  displayedSavedDurationSeconds,
  resolveWorkoutSaveDurationSeconds,
} from '@/lib/daily-tracker/session-clock'
import { EXERCISE_FORM_VIDEOS_ENABLED } from '@/lib/exercise-form/availability'
import { shouldSkipExerciseForm } from '@/lib/exercise-form/normalize'
import { exerciseHelpText, plainWorkoutFocus } from '@/lib/exercise-form/plain-cues'
import { getCoachingDayInWeek } from '@/lib/checkin-schedule'
import { useTracker } from '@/components/tracker/context/TrackerContext'
import type { ExerciseSetLog, TrackerCompletion, TrackerExerciseItem, TrackerWorkoutItem, WorkoutExercisePhase, WorkoutPhaseBlock } from '@/lib/daily-tracker/types'

type WorkoutDayOption = { key: string; label: string }

type Props = {
  workouts: TrackerWorkoutItem[]
  workoutDays?: WorkoutDayOption[]
  completion: TrackerCompletion
  workoutScore: number
  saving: boolean
  error?: string | null
  onPatch: (patch: TrackerCompletion) => Promise<boolean>
}

function deriveWorkoutDays(
  workouts: TrackerWorkoutItem[],
  explicit?: WorkoutDayOption[]
): WorkoutDayOption[] {
  if (explicit && explicit.length > 0) return explicit
  const map = new Map<string, string>()
  for (const workout of workouts) {
    if (workout.workoutDay) {
      map.set(workout.workoutDay, workout.workoutDayLabel ?? workout.workoutDay)
    }
  }
  return Array.from(map.entries()).map(([key, label]) => ({ key, label }))
}

type RestState = {
  seconds: number
  exerciseName: string
  nextLabel: string
}

const MAX_SESSION_MS = 4 * 60 * 60 * 1000

function restoreSessionClock(session: TrackerCompletion['workoutSession']): {
  running: boolean
  startedAt: number | null
  elapsedMs: number
  paused: boolean
} {
  if (session?.status !== 'in_progress') {
    return { running: false, startedAt: null, elapsedMs: 0, paused: false }
  }
  const durationMs = Math.min(
    MAX_SESSION_MS,
    Math.max(0, (session.durationSeconds ?? 0) * 1000)
  )
  if (session.paused || !session.startedAt) {
    return { running: false, startedAt: null, elapsedMs: durationMs, paused: true }
  }
  const startedAt = Date.parse(session.startedAt)
  if (Number.isNaN(startedAt)) {
    return { running: false, startedAt: null, elapsedMs: durationMs, paused: true }
  }
  const elapsed = Math.min(MAX_SESSION_MS, Math.max(0, Date.now() - startedAt))
  return {
    running: elapsed < MAX_SESSION_MS,
    startedAt,
    elapsedMs: elapsed,
    paused: false,
  }
}

function formatDuration(totalSeconds: number) {
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`
  }
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}

function phaseChrome(phase: WorkoutExercisePhase) {
  switch (phase) {
    case 'warmup':
      return {
        title: 'Pre-Workout',
        hint: 'Easy cardio, mobility, light groove sets',
        accent: colors.textSecondary,
        icon: <Flame size={18} color={colors.textSecondary} />,
      }
    case 'mobility':
      return {
        title: 'Mobility',
        hint: 'Joints and range of motion',
        accent: colors.textSecondary,
        icon: <Wind size={18} color={colors.textSecondary} />,
      }
    case 'main':
      return {
        title: 'Main Workout',
        hint: 'Working lifts',
        accent: colors.accent,
        icon: <Dumbbell size={18} color={colors.accent} />,
      }
    case 'finisher':
      return {
        title: 'Finisher',
        hint: 'Core or last push',
        accent: colors.textSecondary,
        icon: <Dumbbell size={18} color={colors.textSecondary} />,
      }
    case 'cooldown':
      return {
        title: 'Post-Workout',
        hint: 'Stretches and cool-down',
        accent: colors.textSecondary,
        icon: <Wind size={18} color={colors.textSecondary} />,
      }
  }
}

export function WorkoutModule({
  workouts,
  workoutDays,
  completion,
  workoutScore,
  error,
  onPatch,
}: Props) {
  const { view } = useTracker()
  const days = useMemo(() => deriveWorkoutDays(workouts, workoutDays), [workouts, workoutDays])
  const multiDay = days.length > 1
  const selectedKey = completion.selectedWorkoutDay ?? null
  const selectedDay = days.find((d) => d.key === selectedKey) ?? null
  const coachingDayInWeek = view?.schedule.coachingDay
    ? getCoachingDayInWeek(view.schedule.coachingDay)
    : undefined
  const suggestion = resolveSuggestedDayKey(days, new Date(), {
    coachingDayInWeek,
  })

  const workout = useMemo(() => {
    if (workouts.length === 0) return null
    if (!multiDay) return workouts[0] ?? null
    if (!selectedKey) return null
    return workouts.find((w) => w.workoutDay === selectedKey) ?? null
  }, [workouts, multiDay, selectedKey])

  const workoutContentKey = workouts
    .map((w) => `${w.workoutDay ?? 'default'}:${listWorkoutExercises(w).map((ex) => ex.name).join(',')}`)
    .join('|')
  const coachingDayKey = view?.schedule.coachingDay ?? 0

  const [bootClock] = useState(() => restoreSessionClock(completion.workoutSession))
  const [sessionRunning, setSessionRunning] = useState(bootClock.running)
  const [sessionStartedAt, setSessionStartedAt] = useState<number | null>(bootClock.startedAt)
  const [elapsedMs, setElapsedMs] = useState(bootClock.elapsedMs)
  const [confirming, setConfirming] = useState(false)
  const userPausedRef = useRef(bootClock.paused)
  const sessionStartedAtRef = useRef(sessionStartedAt)
  const sessionRunningRef = useRef(sessionRunning)
  sessionStartedAtRef.current = sessionStartedAt
  sessionRunningRef.current = sessionRunning
  const [rest, setRest] = useState<RestState | null>(null)
  const [autoStopped, setAutoStopped] = useState(
    bootClock.elapsedMs >= MAX_SESSION_MS && completion.workoutSession?.status === 'in_progress'
  )
  const [confirmSaveOpen, setConfirmSaveOpen] = useState(false)
  const [saveMessage, setSaveMessage] = useState('')
  const [formExercise, setFormExercise] = useState<string | null>(null)
  const [openPhases, setOpenPhases] = useState<Record<string, boolean>>({})

  const workoutExercises = workout ? listWorkoutExercises(workout) : []
  const progress = getWorkoutProgress(workout, completion)
  const volume = computeWorkoutVolume(
    completion,
    workoutExercises.map((ex) => ex.id)
  )
  const remainingMin = estimateRemainingMinutes(workout, completion)
  const currentEx = workout
    ? getCurrentExercise(workoutExercises, completion.exercises)
    : null
  const currentExId = currentEx?.id ?? null

  const phaseDefaultOpen = useCallback(
    (block: WorkoutPhaseBlock) => {
      if (currentExId && block.exercises.some((ex) => ex.id === currentExId)) return true
      return block.phase === 'warmup' || block.phase === 'main'
    },
    [currentExId]
  )

  const collapsedExerciseCount = useMemo(() => {
    if (!workout) return 0
    return workout.phases.reduce((sum, block) => {
      if (block.exercises.length === 0) return sum
      const isOpen = openPhases[block.id] ?? phaseDefaultOpen(block)
      return isOpen ? sum : sum + block.exercises.length
    }, 0)
  }, [workout, openPhases, phaseDefaultOpen])

  const expandAllPhases = useCallback(() => {
    if (!workout) return
    const next: Record<string, boolean> = {}
    for (const block of workout.phases) {
      next[block.id] = true
    }
    setOpenPhases(next)
  }, [workout])

  useEffect(() => {
    if (!workout || !currentExId) return
    const currentBlock = workout.phases.find((block) =>
      block.exercises.some((ex) => ex.id === currentExId)
    )
    if (!currentBlock) return
    setOpenPhases((prev) => {
      if (prev[currentBlock.id]) return prev
      return { ...prev, [currentBlock.id]: true }
    })
  }, [workout, currentExId])
  const focusLabel = plainWorkoutFocus(workout?.focus)
  const sessionTitle = workout ? [workout.dayLabel, focusLabel].filter(Boolean).join(' · ') : ''
  const workoutSaved = completion.workoutSession?.status === 'saved'
  // Rest days have no lifts to start or save, so the sticky Start/Save bar is hidden for them.
  const restDayPicked = Boolean(workout && isRestWorkoutItem(workout))

  const persistSession = useCallback(
    (next: {
      running: boolean
      startedAt: number | null
      elapsedMs: number
      clear?: boolean
    }) => {
      if (next.clear) {
        void onPatch({ workoutSession: null })
        return
      }
      const startedAt =
        next.running && next.startedAt != null
          ? new Date(next.startedAt).toISOString()
          : undefined
      void onPatch({
        workoutSession: {
          status: 'in_progress',
          startedAt,
          durationSeconds: Math.floor(next.elapsedMs / 1000),
          paused: !next.running,
        },
      })
    },
    [onPatch]
  )

  const stopSession = useCallback(() => {
    userPausedRef.current = true
    const ms =
      sessionStartedAt != null ? Math.min(MAX_SESSION_MS, Date.now() - sessionStartedAt) : elapsedMs
    setElapsedMs(ms)
    setSessionRunning(false)
    setSessionStartedAt(null)
    persistSession({ running: false, startedAt: null, elapsedMs: ms })
  }, [elapsedMs, persistSession, sessionStartedAt])

  const startSession = useCallback(() => {
    userPausedRef.current = false
    setAutoStopped(false)
    setSaveMessage('')
    const startedAt = Date.now() - elapsedMs
    setSessionStartedAt(startedAt)
    setSessionRunning(true)
    persistSession({ running: true, startedAt, elapsedMs })
  }, [elapsedMs, persistSession])

  const resetSession = useCallback(() => {
    userPausedRef.current = false
    setSessionRunning(false)
    setSessionStartedAt(null)
    setElapsedMs(0)
    setAutoStopped(false)
    persistSession({ running: false, startedAt: null, elapsedMs: 0, clear: true })
  }, [persistSession])

  const userClearedDay = useRef(false)
  const prevCoachingDay = useRef(coachingDayKey)
  const selectWorkoutDay = useCallback(
    (key: string | null, byClient = false) => {
      userClearedDay.current = key == null
      userPausedRef.current = false
      setSessionRunning(false)
      setSessionStartedAt(null)
      setElapsedMs(0)
      setAutoStopped(false)
      setRest(null)
      setConfirmSaveOpen(false)
      setSaveMessage('')
      void onPatch({
        selectedWorkoutDay: key,
        workoutDayPickedByClient: byClient && key != null,
        workoutSession: null,
      })
    },
    [onPatch]
  )

  // Follow today's coaching day on each login. "Change day" still opens the list;
  // a manual pick sticks until the coaching day advances.
  useEffect(() => {
    userClearedDay.current = false
  }, [workoutContentKey])
  useEffect(() => {
    if (!multiDay || !suggestion || userClearedDay.current) return
    const coachingAdvanced =
      prevCoachingDay.current > 0 && prevCoachingDay.current !== coachingDayKey
    prevCoachingDay.current = coachingDayKey
    if (!selectedKey || (coachingAdvanced && selectedKey !== suggestion)) {
      selectWorkoutDay(suggestion)
    }
  }, [multiDay, selectedKey, suggestion, coachingDayKey, selectWorkoutDay])

  useEffect(() => {
    if (!sessionRunning || sessionStartedAt == null) return

    const tick = () => {
      const ms = Date.now() - sessionStartedAt
      if (ms >= MAX_SESSION_MS) {
        setElapsedMs(MAX_SESSION_MS)
        setSessionRunning(false)
        setSessionStartedAt(null)
        setAutoStopped(true)
        persistSession({
          running: false,
          startedAt: null,
          elapsedMs: MAX_SESSION_MS,
        })
        return
      }
      setElapsedMs(ms)
    }

    tick()
    const id = window.setInterval(tick, 1000)
    return () => window.clearInterval(id)
  }, [persistSession, sessionRunning, sessionStartedAt])

  // Periodically checkpoint running duration so a killed tab still restores close time.
  useEffect(() => {
    if (!sessionRunning || sessionStartedAt == null) return
    const id = window.setInterval(() => {
      const ms = Math.min(MAX_SESSION_MS, Date.now() - sessionStartedAt)
      persistSession({ running: true, startedAt: sessionStartedAt, elapsedMs: ms })
    }, 30_000)
    return () => window.clearInterval(id)
  }, [persistSession, sessionRunning, sessionStartedAt])

  // Phone sleep kills the 1s ticker. On return, catch the clock up from the real start
  // unless the client pressed Stop.
  useEffect(() => {
    const syncClock = () => {
      if (document.visibilityState === 'hidden') return
      if (userPausedRef.current) return
      const stored = completion.workoutSession
      if (stored?.status === 'saved' && !sessionRunningRef.current) return
      const storedStart =
        stored?.startedAt && !stored.paused ? Date.parse(stored.startedAt) : NaN
      const started = sessionStartedAtRef.current ?? storedStart
      if (!Number.isFinite(started)) return
      const ms = Math.min(MAX_SESSION_MS, Math.max(0, Date.now() - started))
      setSessionStartedAt(started)
      setSessionRunning(true)
      setElapsedMs(ms)
    }
    document.addEventListener('visibilitychange', syncClock)
    window.addEventListener('pageshow', syncClock)
    return () => {
      document.removeEventListener('visibilitychange', syncClock)
      window.removeEventListener('pageshow', syncClock)
    }
  }, [completion.workoutSession])

  // Checkpoint immediately when the user backgrounds the app.
  useEffect(() => {
    const checkpoint = () => {
      if (document.visibilityState !== 'hidden') return
      if (!sessionRunning || sessionStartedAt == null) return
      const ms = Math.min(MAX_SESSION_MS, Date.now() - sessionStartedAt)
      persistSession({ running: true, startedAt: sessionStartedAt, elapsedMs: ms })
    }
    document.addEventListener('visibilitychange', checkpoint)
    window.addEventListener('pagehide', checkpoint)
    return () => {
      document.removeEventListener('visibilitychange', checkpoint)
      window.removeEventListener('pagehide', checkpoint)
    }
  }, [persistSession, sessionRunning, sessionStartedAt])

  if (multiDay && !selectedKey) {
    return (
      <div>
        <div
          style={{
            padding: spacing[4],
            borderRadius: radius.lg,
            background: colors.bgGlass,
            border: `1px solid ${colors.borderSubtle}`,
            marginBottom: spacing[4],
          }}
        >
          <p
            style={{
              margin: 0,
              fontSize: 12,
              fontWeight: 700,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color: colors.accent,
            }}
          >
            Workout day
          </p>
          <h2 style={{ margin: '8px 0 0', fontSize: 22, fontWeight: 800, letterSpacing: '-0.02em' }}>
            Which day&apos;s workout are you following?
          </h2>
          <p style={{ margin: '10px 0 0', fontSize: 14, color: colors.textSecondary, lineHeight: 1.5 }}>
            Your plan has different sessions for different days. Pick today&apos;s workout and we&apos;ll
            load that session.
          </p>
        </div>

        <div style={{ display: 'grid', gap: 10 }}>
          {days.map((day) => {
            const option = workouts.find((w) => w.workoutDay === day.key)
            const isSuggested = day.key === suggestion
            const focus = plainWorkoutFocus(option?.focus)
            return (
              <button
                key={day.key}
                type="button"
                onClick={() => selectWorkoutDay(day.key, true)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '16px 18px',
                  borderRadius: radius.lg,
                  border: `1px solid ${isSuggested ? colors.accentMuted : colors.borderSubtle}`,
                  background: isSuggested ? colors.accentMuted : colors.bgGlass,
                  color: colors.textPrimary,
                  cursor: 'pointer',
                  textAlign: 'left',
                  font: 'inherit',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 16, fontWeight: 700 }}>{day.label}</div>
                  {focus && (
                    <div style={{ marginTop: 4, fontSize: 13, color: colors.textMuted }}>{focus}</div>
                  )}
                </div>
                {isSuggested && (
                  <span style={{ fontSize: 12, fontWeight: 700, color: colors.accent, flexShrink: 0 }}>
                    Today
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  if (!workout) {
    return (
      <p style={{ margin: 0, color: colors.textMuted, fontSize: 15 }}>
        No workout found for this day in your active plan.
      </p>
    )
  }

  const startRestIfNeeded = (ex: TrackerExerciseItem, setIdx: number) => {
    const restSeconds = resolveRestSeconds(ex)
    if (restSeconds <= 0) return

    const hasMoreSets = setIdx < ex.targetSets - 1
    if (hasMoreSets) {
      setRest({
        seconds: restSeconds,
        exerciseName: ex.name,
        nextLabel: `Set ${setIdx + 2}`,
      })
      return
    }

    const exIndex = workoutExercises.findIndex((item) => item.id === ex.id)
    const nextEx = workoutExercises.slice(exIndex + 1).find((item) => item.phase === ex.phase)
    if (nextEx) {
      setRest({
        seconds: Math.min(restSeconds, 90),
        exerciseName: ex.name,
        nextLabel: nextEx.name,
      })
    }
  }

  const updateSet = (exId: string, ex: TrackerExerciseItem, setIdx: number, patch: Partial<ExerciseSetLog>) => {
    const data = completion.exercises?.[exId]
    const sets = getExerciseSets(ex, data)
    const next = [...sets]
    const cleaned: Partial<ExerciseSetLog> = { ...patch }
    for (const key of ['reps', 'weight', 'rpe', 'durationSeconds', 'distanceMeters'] as const) {
      if (Object.prototype.hasOwnProperty.call(cleaned, key)) {
        const value = cleaned[key]
        if (typeof value === 'number' && !Number.isFinite(value)) {
          cleaned[key] = null
        }
      }
    }
    next[setIdx] = { ...next[setIdx], ...cleaned }
    void onPatch({ exercises: { [exId]: buildExercisePatch(ex, data, next) } })
  }

  const completeSet = (exId: string, ex: TrackerExerciseItem, setIdx: number) => {
    const data = completion.exercises?.[exId]
    const sets = getExerciseSets(ex, data)
    const next = [...sets]
    next[setIdx] = { ...next[setIdx], completed: true }
    void onPatch({ exercises: { [exId]: buildExercisePatch(ex, data, next) } })
    if (!sessionRunning && sessionStartedAt == null && elapsedMs === 0) {
      startSession()
    }
    startRestIfNeeded(ex, setIdx)
  }

  const confirmSaveWorkout = async () => {
    const now = Date.now()
    const localSeconds =
      sessionStartedAt != null
        ? Math.floor(Math.min(MAX_SESSION_MS, Math.max(0, now - sessionStartedAt)) / 1000)
        : Math.floor(elapsedMs / 1000)
    const seconds = resolveWorkoutSaveDurationSeconds({
      nowMs: now,
      localElapsedSeconds: localSeconds,
      userPaused: userPausedRef.current,
      session: {
        ...completion.workoutSession,
        startedAt:
          completion.workoutSession?.startedAt ??
          (sessionStartedAt != null ? new Date(sessionStartedAt).toISOString() : undefined),
      },
    })
    const startedAt =
      sessionStartedAt != null
        ? new Date(sessionStartedAt).toISOString()
        : completion.workoutSession?.startedAt
    setElapsedMs(seconds * 1000)
    setSessionRunning(false)
    setSessionStartedAt(null)
    setRest(null)
    setSaveMessage('')
    setConfirming(true)
    const ok = await onPatch({
      workoutSession: {
        status: 'saved',
        savedAt: new Date(now).toISOString(),
        startedAt,
        durationSeconds: seconds,
        paused: userPausedRef.current,
      },
    })
    setConfirming(false)
    if (!ok) {
      setSaveMessage('')
      return
    }
    setConfirmSaveOpen(false)
    setSaveMessage('Workout saved.')
  }

  const tickingSeconds =
    sessionRunning && sessionStartedAt != null
      ? Math.floor(
          Math.min(MAX_SESSION_MS, Math.max(elapsedMs, Date.now() - sessionStartedAt)) / 1000
        )
      : Math.floor(elapsedMs / 1000)
  const elapsedSeconds =
    workoutSaved && !sessionRunning
      ? displayedSavedDurationSeconds(completion.workoutSession, tickingSeconds)
      : tickingSeconds
  const savePreviewSeconds = resolveWorkoutSaveDurationSeconds({
    nowMs: Date.now(),
    localElapsedSeconds: tickingSeconds,
    userPaused: userPausedRef.current,
    session: {
      ...completion.workoutSession,
      startedAt:
        completion.workoutSession?.startedAt ??
        (sessionStartedAt != null ? new Date(sessionStartedAt).toISOString() : undefined),
    },
  })

  return (
    <div style={{ width: '100%', maxWidth: '100%', minWidth: 0, overflowX: 'hidden' }}>
      {error && (
        <div
          role="alert"
          style={{
            marginBottom: spacing[4],
            padding: '12px 14px',
            borderRadius: radius.md,
            background: 'rgba(239, 68, 68, 0.12)',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            color: '#fca5a5',
            fontSize: 14,
            lineHeight: 1.45,
            fontWeight: 600,
          }}
        >
          {error}
          <div style={{ marginTop: 6, fontSize: 13, fontWeight: 500, color: colors.textSecondary }}>
            Your logged sets are still here — tap Save workout again when you are back online.
          </div>
        </div>
      )}

      {multiDay && selectedDay && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            marginBottom: spacing[4],
            padding: '12px 14px',
            borderRadius: radius.md,
            ...trackerSurfaceInset,
          }}
        >
          <div>
            <div style={{ fontSize: 12, color: colors.textMuted, marginBottom: 2 }}>Following</div>
            <div style={{ fontSize: 16, fontWeight: 800 }}>
              {selectedDay.label}
              {focusLabel ? ` · ${focusLabel}` : ' workout'}
            </div>
          </div>
          <Button variant="secondary" onClick={() => selectWorkoutDay(null)}>
            Change day
          </Button>
        </div>
      )}

      {sessionTitle && (
        <div
          style={{
            padding: spacing[3],
            borderRadius: radius.md,
            background: `linear-gradient(135deg, ${colors.accentMuted}, transparent)`,
            border: `1px solid ${colors.accentMuted}`,
            marginBottom: spacing[4],
          }}
        >
          <div style={{ fontSize: 11, color: colors.accent, fontWeight: 700, textTransform: 'uppercase' }}>
            {selectedDay ? selectedDay.label : "Today's workout"}
          </div>
          <div style={{ fontSize: 22, fontWeight: 800, marginTop: 6, overflowWrap: 'anywhere', lineHeight: 1.25 }}>
            {sessionTitle}
          </div>
        </div>
      )}

      <div
        style={{
          marginBottom: spacing[4],
          padding: spacing[4],
          borderRadius: radius.lg,
          background: colors.bgGlass,
          border: `1px solid ${colors.borderSubtle}`,
        }}
      >
        <div>
          <div style={{ fontSize: 12, color: colors.textMuted, fontWeight: 700, textTransform: 'uppercase' }}>
            Session timer
          </div>
          <div
            style={{
              marginTop: 6,
              fontSize: 36,
              fontWeight: 800,
              letterSpacing: '-0.03em',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {formatDuration(
              workoutSaved && completion.workoutSession?.durationSeconds != null && elapsedMs === 0
                ? completion.workoutSession.durationSeconds
                : elapsedSeconds
            )}
          </div>
          <div style={{ marginTop: 4, fontSize: 12, color: colors.textMuted }}>
            {workoutSaved && !sessionRunning
              ? `Saved${
                  completion.workoutSession?.savedAt
                    ? ` · ${new Date(completion.workoutSession.savedAt).toLocaleTimeString()}`
                    : ''
                }`
              : autoStopped
                ? 'Auto-stopped after 4 hours'
                : sessionRunning
                  ? 'Running · auto-stops at 4 hours'
                  : 'Start when you begin your session'}
          </div>
          {saveMessage && (
            <div style={{ marginTop: 6, fontSize: 13, color: colors.success, fontWeight: 700 }}>{saveMessage}</div>
          )}
        </div>

        <button
          type="button"
          onClick={resetSession}
          disabled={elapsedMs === 0 && !sessionRunning}
          style={{
            marginTop: 10,
            width: '100%',
            height: 40,
            borderRadius: 12,
            border: `1px solid ${colors.borderSubtle}`,
            background: 'transparent',
            color: colors.textMuted,
            fontWeight: 600,
            cursor: elapsedMs === 0 && !sessionRunning ? 'default' : 'pointer',
            opacity: elapsedMs === 0 && !sessionRunning ? 0.5 : 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
          }}
        >
          <Square size={14} />
          Reset timer
        </button>
      </div>

      <div style={{ marginBottom: spacing[3] }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 14 }}>
          <span style={{ color: colors.textSecondary }}>
            {progress.completed} / {progress.total} exercises
          </span>
          <span style={{ fontWeight: 800, color: colors.accent }}>{workoutScore}%</span>
        </div>
        <ProgressBar percent={workoutScore} height={10} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8, marginBottom: spacing[4], minWidth: 0 }}>
        <StatTile label="Exercises" value={`${progress.completed}/${progress.total}`} />
        <StatTile label="Est. left" value={remainingMin > 0 ? `${remainingMin} min` : 'Done'} />
        <StatTile label="Volume" value={volume > 0 ? `${volume.toLocaleString()} kg` : '—'} />
      </div>

      {collapsedExerciseCount > 0 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            marginBottom: spacing[3],
            padding: '10px 12px',
            borderRadius: radius.md,
            background: 'rgba(249,115,22,0.1)',
            border: '1px solid rgba(249,115,22,0.22)',
          }}
        >
          <span style={{ fontSize: 13, color: colors.textSecondary, lineHeight: 1.45 }}>
            {collapsedExerciseCount} exercise{collapsedExerciseCount === 1 ? '' : 's'} in collapsed sections
          </span>
          <button
            type="button"
            onClick={expandAllPhases}
            style={{
              flexShrink: 0,
              border: 'none',
              borderRadius: radius.sm,
              background: colors.accent,
              color: colors.textInverse,
              fontSize: 12,
              fontWeight: 700,
              padding: '8px 12px',
              cursor: 'pointer',
            }}
          >
            Expand all
          </button>
        </div>
      )}

      {workout.phases.map((block) => {
        const chrome = phaseChrome(block.phase)
        const phaseProgress = getPhaseProgress(block, completion)
        return (
        <TrackerPhaseFolder
          key={block.id}
          title={chrome.title}
          hint={chrome.hint}
          subtitle={`${phaseProgress.completed}/${block.exercises.length} moves`}
          progress={phaseProgress.percent}
          accent={chrome.accent}
          icon={chrome.icon}
          open={openPhases[block.id] ?? phaseDefaultOpen(block)}
          onOpenChange={(next) => setOpenPhases((prev) => ({ ...prev, [block.id]: next }))}
        >
          {block.exercises.map((ex) => {
            const exData = completion.exercises?.[ex.id]
            const sets = getExerciseSets(ex, exData)
            const isDone = Boolean(exData?.completed)
            const isCurrent = currentEx?.id === ex.id
            const defaultWeight = ex.targetWeight?.replace(/[^\d.]/g, '')
            const restSeconds = resolveRestSeconds(ex)
            const help = exerciseHelpText(ex.name, ex.notes)
            const didInstead = exData?.notes?.trim() ?? ''

            return (
              <div
                key={ex.id}
                style={{
                  ...trackerSurface,
                  borderRadius: 14,
                  padding: spacing[3],
                  marginBottom: 12,
                  width: '100%',
                  maxWidth: '100%',
                  minWidth: 0,
                  // Done and in-progress exercises get tinted glass instead of a flat fill.
                  ...(isDone
                    ? {
                        background: colors.successMuted,
                        border: '1px solid rgba(34,197,94,0.35)',
                      }
                    : isCurrent
                      ? {
                          background: colors.accentMuted,
                          border: `1px solid ${colors.accent}`,
                        }
                      : null),
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <div
                        style={{
                          fontWeight: 800,
                          fontSize: 17,
                          color: colors.textPrimary,
                          overflowWrap: 'anywhere',
                          wordBreak: 'break-word',
                          lineHeight: 1.3,
                        }}
                      >
                        {ex.name?.trim() || 'Exercise'}
                      </div>
                      {ex.name?.trim() &&
                      block.phase !== 'cooldown' &&
                      !shouldSkipExerciseForm(ex.name) &&
                      EXERCISE_FORM_VIDEOS_ENABLED ? (
                        <button
                          type="button"
                          onClick={() => setFormExercise(ex.name.trim())}
                          style={{
                            flexShrink: 0,
                            minHeight: 36,
                            padding: '0 12px',
                            borderRadius: 999,
                            border: 'none',
                            background: colors.accent,
                            color: colors.textInverse,
                            fontWeight: 800,
                            fontSize: 13,
                            cursor: 'pointer',
                          }}
                        >
                          Watch video
                        </button>
                      ) : null}
                    </div>
                    <div style={{ fontSize: 13, color: colors.textMuted, marginTop: 4 }}>
                      {formatExerciseTarget(ex)}
                      {restSeconds > 0 ? ` · Rest ${formatRestClock(restSeconds)}` : ''}
                    </div>
                    {help ? (
                      <p
                        style={{
                          margin: '8px 0 0',
                          fontSize: 15,
                          lineHeight: 1.45,
                          color: colors.textSecondary,
                        }}
                      >
                        {help}
                      </p>
                    ) : null}
                    <SubstitutionField
                      label="Did a different exercise?"
                      placeholder="Write what you did instead. It stays on today's record."
                      value={didInstead}
                      onSave={(next) =>
                        void onPatch({
                          exercises: {
                            [ex.id]: {
                              ...buildExercisePatch(ex, exData, getExerciseSets(ex, exData)),
                              notes: next,
                            },
                          },
                        })
                      }
                    />
                  </div>
                  {isDone && <Check size={24} color={colors.success} strokeWidth={3} />}
                </div>

                {(() => {
                  const mode = inferTrackingMode(ex)
                  const doneBtn = (setCompleted: boolean, onClick: () => void) => (
                    <button
                      type="button"
                      disabled={isDone || setCompleted}
                      onClick={onClick}
                      style={{
                        height: 48,
                        padding: '0 14px',
                        borderRadius: 12,
                        border: 'none',
                        background: setCompleted ? colors.successMuted : colors.accent,
                        color: setCompleted ? colors.success : colors.textInverse,
                        fontWeight: 700,
                        fontSize: 13,
                        cursor: setCompleted ? 'default' : 'pointer',
                      }}
                    >
                      {setCompleted ? '✓' : 'Done'}
                    </button>
                  )

                  if (mode === 'checkoff') {
                    return (
                      <button
                        type="button"
                        disabled={isDone}
                        onClick={() => {
                          const next = getExerciseSets(ex, exData).map((s, i) =>
                            i === 0 ? { ...s, completed: true } : s
                          )
                          void onPatch({ exercises: { [ex.id]: buildExercisePatch(ex, exData, next) } })
                          if (!sessionRunning && sessionStartedAt == null && elapsedMs === 0) {
                            startSession()
                          }
                        }}
                        style={{
                          marginTop: 12,
                          width: '100%',
                          height: 48,
                          borderRadius: 12,
                          border: 'none',
                          background: isDone ? colors.successMuted : colors.accent,
                          color: isDone ? colors.success : colors.textInverse,
                          fontWeight: 700,
                          fontSize: 14,
                          cursor: isDone ? 'default' : 'pointer',
                        }}
                      >
                        {isDone ? '✓ Done' : 'Mark complete'}
                      </button>
                    )
                  }

                  return sets.map((set, idx) => {
                    return (
                      <div
                        key={idx}
                        style={{
                          marginTop: 12,
                          padding: 12,
                          borderRadius: 12,
                          ...trackerSurfaceInset,
                          border: `1px solid ${set.completed ? 'rgba(34,197,94,0.2)' : colors.borderSubtle}`,
                        }}
                      >
                        <div style={{ fontSize: 12, fontWeight: 700, color: colors.textMuted, marginBottom: 8 }}>
                          {ex.targetSets > 1
                            ? `Set ${idx + 1}`
                            : mode === 'timed'
                              ? 'Duration'
                              : mode === 'distance'
                                ? 'Distance'
                                : 'Set'}
                        </div>

                        {mode === 'timed' && (
                          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) auto', gap: 8, alignItems: 'end' }}>
                            <DurationLogFields
                              durationSeconds={set.durationSeconds}
                              disabled={isDone}
                              minutePlaceholder={
                                ex.targetDurationSeconds != null
                                  ? String(Math.floor(ex.targetDurationSeconds / 60) || '')
                                  : '0'
                              }
                              secondPlaceholder={
                                ex.targetDurationSeconds != null
                                  ? String(ex.targetDurationSeconds % 60 || '')
                                  : '0'
                              }
                              onCommit={(durationSeconds) =>
                                updateSet(ex.id, ex, idx, { durationSeconds })
                              }
                            />
                            {doneBtn(Boolean(set.completed), () => completeSet(ex.id, ex, idx))}
                          </div>
                        )}

                        {mode === 'distance' && (
                          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 8, alignItems: 'end' }}>
                            <div>
                              <label style={{ fontSize: 10, color: colors.textMuted }}>Meters</label>
                              <SetLogField
                                aria-label={`${ex.name} meters`}
                                placeholder={
                                  ex.targetDistanceMeters != null ? String(ex.targetDistanceMeters) : '—'
                                }
                                value={set.distanceMeters}
                                disabled={isDone}
                                inputMode="numeric"
                                onCommit={(distanceMeters) => updateSet(ex.id, ex, idx, { distanceMeters })}
                              />
                            </div>
                            {doneBtn(Boolean(set.completed), () => completeSet(ex.id, ex, idx))}
                          </div>
                        )}

                        {mode === 'reps_only' && (
                          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 8, alignItems: 'end' }}>
                            <div>
                              <label style={{ fontSize: 10, color: colors.textMuted }}>Reps</label>
                              <SetLogField
                                aria-label={`${ex.name} reps`}
                                placeholder={ex.targetReps.replace(/[^\d-].*$/, '') || ex.targetReps}
                                value={set.reps}
                                disabled={isDone}
                                inputMode="numeric"
                                onCommit={(reps) => updateSet(ex.id, ex, idx, { reps })}
                              />
                            </div>
                            {doneBtn(Boolean(set.completed), () => completeSet(ex.id, ex, idx))}
                          </div>
                        )}

                        {mode === 'strength' && (
                          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) auto', gap: 8, alignItems: 'end' }}>
                            <div>
                              <label style={{ fontSize: 10, color: colors.textMuted }}>Weight (kg)</label>
                              <SetLogField
                                aria-label={`${ex.name} weight`}
                                placeholder={defaultWeight || 'kg'}
                                value={set.weight}
                                disabled={isDone}
                                inputMode="decimal"
                                onCommit={(weight) => updateSet(ex.id, ex, idx, { weight })}
                              />
                            </div>
                            <div>
                              <label style={{ fontSize: 10, color: colors.textMuted }}>Reps</label>
                              <SetLogField
                                aria-label={`${ex.name} reps`}
                                placeholder={ex.targetReps.replace(/[^\d-].*$/, '') || ex.targetReps}
                                value={set.reps}
                                disabled={isDone}
                                inputMode="numeric"
                                onCommit={(reps) => updateSet(ex.id, ex, idx, { reps })}
                              />
                            </div>
                            {doneBtn(Boolean(set.completed), () => completeSet(ex.id, ex, idx))}
                          </div>
                        )}
                      </div>
                    )
                  })
                })()}
              </div>
            )
          })}
        </TrackerPhaseFolder>
        )
      })}

      {rest && (
        <RestTimer
          seconds={rest.seconds}
          exerciseName={rest.exerciseName}
          nextLabel={rest.nextLabel}
          onDismiss={() => setRest(null)}
          bottomOffset={76}
        />
      )}

      {/* Keeps last exercises clear of the sticky save bar + bottom nav */}
      <div aria-hidden style={{ height: rest ? 220 : 88 }} />

      {!restDayPicked && (
      <div
        className="client-chrome"
        style={{
          ...mobileStyles.stickyBottom,
          display: 'flex',
          gap: 8,
          zIndex: 95,
        }}
      >
        <button
          type="button"
          onClick={() => (sessionRunning ? stopSession() : startSession())}
          style={{
            flex: '0 0 auto',
            minWidth: 108,
            height: 52,
            borderRadius: 14,
            border: 'none',
            background: sessionRunning ? colors.bgElevated : colors.accent,
            color: sessionRunning ? colors.textPrimary : colors.textInverse,
            fontWeight: 800,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
          }}
        >
          {sessionRunning ? <Pause size={18} /> : <Play size={18} />}
          {sessionRunning ? 'Stop' : elapsedMs > 0 ? 'Resume' : 'Start'}
        </button>
        <button
          type="button"
          onClick={() => setConfirmSaveOpen(true)}
          disabled={confirming}
          style={{
            flex: 1,
            minWidth: 0,
            height: 52,
            borderRadius: 14,
            border: 'none',
            background: colors.accent,
            color: colors.textInverse,
            fontWeight: 800,
            cursor: confirming ? 'wait' : 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            boxShadow: '0 8px 24px rgba(249,115,22,0.28)',
          }}
        >
          <Save size={18} />
          {confirming ? 'Saving…' : workoutSaved ? 'Save again' : 'Save workout'}
        </button>
      </div>
      )}

      {confirmSaveOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="save-workout-title"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 120,
            background: 'rgba(0,0,0,0.55)',
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'center',
            padding: spacing[4],
            paddingBottom: `calc(${layout.bottomNavHeight}px + env(safe-area-inset-bottom, 0px) + ${spacing[4]}px)`,
          }}
          onClick={() => setConfirmSaveOpen(false)}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 420,
              borderRadius: radius.lg,
              background: colors.bgPrimary,
              border: `1px solid ${colors.borderSubtle}`,
              padding: spacing[5],
              boxShadow: '0 20px 60px rgba(0,0,0,0.45)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="save-workout-title" style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>
              Save today&apos;s workout?
            </h2>
            <p style={{ margin: '10px 0 0', fontSize: 14, color: colors.textSecondary, lineHeight: 1.5 }}>
              This will save your logged sets, warm-up progress, and session time (
              {formatDuration(savePreviewSeconds)}). You can keep editing after saving.
            </p>
            <p style={{ margin: '12px 0 0', fontSize: 14, color: colors.textMuted }}>
              {progress.completed}/{progress.total} exercises complete
              {volume > 0 ? ` · ${volume.toLocaleString()} kg volume` : ''}
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: spacing[4] }}>
              <button
                type="button"
                onClick={() => setConfirmSaveOpen(false)}
                disabled={confirming}
                style={{
                  height: 48,
                  borderRadius: 12,
                  border: `1px solid ${colors.borderSubtle}`,
                  background: colors.bgElevated,
                  color: colors.textPrimary,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void confirmSaveWorkout()}
                disabled={confirming}
                style={{
                  height: 48,
                  borderRadius: 12,
                  border: 'none',
                  background: colors.accent,
                  color: colors.textInverse,
                  fontWeight: 800,
                  cursor: confirming ? 'wait' : 'pointer',
                }}
              >
                {confirming ? 'Saving…' : 'Confirm save'}
              </button>
            </div>
          </div>
        </div>
      )}
      {formExercise ? (
        <ExerciseFormSheet exerciseName={formExercise} onClose={() => setFormExercise(null)} />
      ) : null}
    </div>
  )
}
