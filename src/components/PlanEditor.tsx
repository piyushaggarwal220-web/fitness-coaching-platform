'use client';

import { useEffect, useState, type ChangeEvent, type CSSProperties } from 'react';
import {
  AiEditSectionButton,
  PlanSectionAiEditModal,
} from '@/components/coach/PlanSectionAiEditModal';
import { PlanRemakeAiModal } from '@/components/coach/PlanRemakeAiModal';
import { WorkoutPauseControls } from '@/components/coach/WorkoutPauseControls';
import { coachPageStyles as styles } from '@/lib/coach-page-styles';
import {
  buildPausedCardio,
  isCardioPaused,
  isWorkoutPaused,
  parseWorkoutPause,
  type TrainingSections,
} from '@/lib/workout-pause';
import { isResumableWorkout } from '@/lib/workout-pause-history';
import { colors } from '@/lib/coach-theme';
import type { PlanSectionKind } from '@/lib/ai/edit-plan-section';
import type { ClientProfile, PlanFormData } from '@/types/database';

type PlanEditorProps = {
  form: PlanFormData;
  onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => void;
  onFormPatch?: (patch: Partial<PlanFormData>, message?: string) => void;
  /** Training delivered before the current workout pause. */
  trainingBeforePause?: TrainingSections | null;
  clients?: Pick<ClientProfile, 'id' | 'name' | 'email'>[];
  clientLocked?: boolean;
  /** When set, shows Edit with AI on workout, nutrition, and cardio */
  enableAiEdit?: boolean;
  /** Open a section AI modal once on mount (e.g. from ?ai=1). */
  initialAiSection?: PlanSectionKind | null;
  onInitialAiSectionConsumed?: () => void;
};

export function PlanEditor({
  form,
  onChange,
  onFormPatch,
  trainingBeforePause = null,
  clients,
  clientLocked,
  enableAiEdit = false,
  initialAiSection = null,
  onInitialAiSectionConsumed,
}: PlanEditorProps) {
  const [aiSection, setAiSection] = useState<PlanSectionKind | null>(null);
  const [remakeOpen, setRemakeOpen] = useState(false);
  const clientId = form.client_id?.trim() || '';
  const canAiEdit = enableAiEdit && Boolean(clientId) && Boolean(onFormPatch);
  const [unsavedTraining, setUnsavedTraining] = useState<TrainingSections | null>(null);
  const previousTraining = unsavedTraining ?? trainingBeforePause;

  const rememberTraining = () => {
    if (!isResumableWorkout(form.workout_plan)) return;
    setUnsavedTraining({
      workout: form.workout_plan,
      cardio: isCardioPaused(form.cardio_plan) ? '' : form.cardio_plan,
    });
  };

  /** Keep steps and cardio in step with a paused or resumed workout. */
  const withCardioFor = (patch: Partial<PlanFormData>): Partial<PlanFormData> => {
    if (patch.workout_plan === undefined) return patch;
    const pause = parseWorkoutPause(patch.workout_plan);
    if (pause) {
      rememberTraining();
      return { ...patch, cardio_plan: buildPausedCardio(pause) };
    }
    if (isCardioPaused(patch.cardio_plan ?? form.cardio_plan)) {
      return { ...patch, cardio_plan: previousTraining?.cardio ?? '' };
    }
    return patch;
  };

  useEffect(() => {
    if (!canAiEdit || !initialAiSection) return;
    setAiSection(initialAiSection);
    onInitialAiSectionConsumed?.();
  }, [canAiEdit, initialAiSection, onInitialAiSectionConsumed]);

  return (
    <div style={localStyles.wrap}>
      {clients && (
        <Field label="Client" required>
          <select
            name="client_id"
            value={form.client_id}
            onChange={onChange}
            required
            disabled={clientLocked}
            style={styles.input}
          >
            <option value="">Select client</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>{c.name || c.email || c.id}</option>
            ))}
          </select>
        </Field>
      )}

      <div style={localStyles.aiBar}>
        {canAiEdit ? (
          <>
            <button
              type="button"
              onClick={() => setRemakeOpen(true)}
              style={localStyles.remakeBtn}
            >
              Remake entire plan with AI
            </button>
            <span style={localStyles.aiHint}>
              Plan not working? Remake everything from scratch, or modify one section below.
            </span>
          </>
        ) : null}
      </div>

      <div style={localStyles.row}>
        <Field label="Plan title" required>
          <input type="text" name="title" value={form.title} onChange={onChange} required style={styles.input} />
        </Field>
        <Field label="Phase">
          <input type="text" name="phase" value={form.phase} onChange={onChange} placeholder="e.g. Phase 1 — Fat Loss" style={styles.input} />
        </Field>
      </div>

      <Field
        label="Workout plan"
        action={
          canAiEdit ? (
            <AiEditSectionButton label="Regenerate with AI" onClick={() => setAiSection('workout')} />
          ) : undefined
        }
      >
        {canAiEdit && (
          <WorkoutPauseControls
            workout={form.workout_plan}
            previous={previousTraining}
            onApply={(next, message) => {
              if (isWorkoutPaused(next.workout)) rememberTraining();
              onFormPatch?.({ workout_plan: next.workout, cardio_plan: next.cardio }, message);
            }}
          />
        )}
        <textarea name="workout_plan" value={form.workout_plan} onChange={onChange} rows={8} style={styles.textarea} placeholder="Exercises, sets, reps, schedule..." />
      </Field>
      <Field
        label="Nutrition plan"
        action={
          canAiEdit ? (
            <AiEditSectionButton label="Modify with AI" onClick={() => setAiSection('nutrition')} />
          ) : undefined
        }
      >
        <textarea name="nutrition_plan" value={form.nutrition_plan} onChange={onChange} rows={8} style={styles.textarea} placeholder="Meals, macros, timing..." />
      </Field>
      <Field
        label="Step target and cardio"
        action={
          canAiEdit ? (
            <AiEditSectionButton label="Modify with AI" onClick={() => setAiSection('cardio')} />
          ) : undefined
        }
      >
        <textarea name="cardio_plan" value={form.cardio_plan} onChange={onChange} rows={5} style={styles.textarea} placeholder="Daily step target: 8000 steps&#10;Elevated cardio: 30 min, 5 days a week" />
      </Field>
      <Field label="Supplement plan">
        <textarea name="supplement_plan" value={form.supplement_plan} onChange={onChange} rows={4} style={styles.textarea} placeholder="Supplements, dosage, timing..." />
      </Field>
      <Field label="Coach notes">
        <textarea name="coach_notes" value={form.coach_notes} onChange={onChange} rows={4} style={styles.textarea} placeholder="Client-facing coaching message and priorities..." />
      </Field>

      {canAiEdit && remakeOpen && (
        <PlanRemakeAiModal
          clientId={clientId}
          open
          onClose={() => setRemakeOpen(false)}
          onApply={(patch) => {
            onFormPatch?.(
              isWorkoutPaused(form.workout_plan)
                ? { ...patch, workout_plan: form.workout_plan, cardio_plan: form.cardio_plan }
                : patch
            )
            setRemakeOpen(false)
          }}
        />
      )}

      {canAiEdit && aiSection && (
        <PlanSectionAiEditModal
          section={aiSection}
          clientId={clientId}
          currentText={
            aiSection === 'nutrition'
              ? form.nutrition_plan
              : aiSection === 'cardio'
                ? form.cardio_plan
                : form.workout_plan
          }
          open
          onClose={() => setAiSection(null)}
          onApply={(revisedText) => {
            onFormPatch?.(
              aiSection === 'nutrition'
                ? { nutrition_plan: revisedText }
                : aiSection === 'cardio'
                  ? { cardio_plan: revisedText }
                  : withCardioFor({ workout_plan: revisedText })
            );
          }}
        />
      )}
    </div>
  );
}

function Field({
  label,
  required,
  action,
  children,
}: {
  label: string;
  required?: boolean;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div style={localStyles.field}>
      <div style={localStyles.labelRow}>
        <label style={styles.label}>{label}{required ? ' *' : ''}</label>
        {action}
      </div>
      {children}
    </div>
  );
}

const localStyles: Record<string, CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', gap: 18 },
  aiBar: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    padding: '12px 14px',
    borderRadius: 10,
    border: `1px solid ${colors.accentMuted}`,
    backgroundColor: colors.accentMuted,
  },
  remakeBtn: {
    alignSelf: 'flex-start',
    border: `1px solid ${colors.accent}`,
    background: colors.bgElevated,
    color: colors.accent,
    borderRadius: 8,
    padding: '8px 14px',
    fontSize: 13,
    fontWeight: 700,
    cursor: 'pointer',
  },
  aiHint: { fontSize: 12, color: colors.textMuted, lineHeight: 1.45 },
  row: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16 },
  field: { display: 'flex', flexDirection: 'column', gap: 6 },
  labelRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
};
