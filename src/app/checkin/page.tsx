'use client';

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useRouter } from 'next/navigation';
import { ChevronRight } from 'lucide-react';
import { ClientShell } from '@/components/ui/ClientShell';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input, Slider, TextArea } from '@/components/ui/Input';
import { PhotoSourceControl } from '@/components/ui/PhotoSourceControl';
import { MeasurementScroller, NumberScroller } from '@/components/ui/MeasurementScroller';
import { PhotoCompareStrip } from '@/components/journey/PhotoCompareStrip';
import { OneQuestionShell } from '@/components/onboarding/OneQuestionShell';
import {
  INITIAL_WEEKLY_FORM,
  CHECKIN_SPLIT_PREFERENCE_OPTIONS,
  DIET_DAY_PATTERN_OPTIONS,
  DIET_PLAN_PREFERENCE_OPTIONS,
  WORKOUT_INTENSITY_OPTIONS,
  WORKOUT_VOLUME_OPTIONS,
  areProgressPhotosOptional,
  mergeWeeklyCheckinNotes,
  prepareCheckinPhoto,
  uploadCheckinPhoto,
  validateWeeklyCheckinForm,
} from '@/lib/checkin';
import {
  activeCheckinQuestions,
  questionById,
  questionIndexForId,
  validateCheckinQuestion,
} from '@/lib/checkin/question-flow';
import { WEEKDAY_OPTIONS } from '@/lib/onboarding';
import {
  formatCoachingDateTime,
  getCheckinUnavailableReason,
  isCheckinAvailableToday,
  resolveCheckinSubmissionSlot,
  resolveLateWeeklyCheckin,
} from '@/lib/checkin-schedule';
import {
  clearDraftPhotos,
  clearWeeklyCheckinDraft,
  loadDraftPhotos,
  loadWeeklyCheckinDraft,
  saveDraftPhotos,
  saveWeeklyCheckinDraft,
} from '@/lib/checkin/draft';
import { isUnreadablePhotoError } from '@/lib/photo-upload';
import { offersSundayPlanChoice } from '@/lib/plan-update-cadence';
import { brandTitle } from '@/lib/brand';
import { shouldBypassCheckinScheduleClient } from '@/lib/config';
import { DevelopmentModeBadge } from '@/components/dev/DevelopmentModeBadge';
import { readApiJson } from '@/lib/api-response';
import { authenticateClient } from '@/lib/onboarding';
import { PUBLIC_DEMO_READ_ONLY_MESSAGE, isPublicDemoEmail } from '@/lib/public-demo';
import { requestComplexityRecalculation } from '@/lib/complexity/client';
import { SuccessState } from '@/components/motion'
import { mobileStyles } from '@/lib/mobile-styles';
import { clientColors as colors, spacing } from '@/lib/design-tokens';
import { validatePhotoFiles } from '@/lib/photo';
import type { Checkin, OnboardingProfile, Plan, WeeklyCheckinFormData } from '@/types/database';

const supabase = createClient();

type PhotoKey = 'front' | 'side' | 'back';
type PhotoField = PhotoKey | 'extras';
type DraftSession = { userId: string; slot: string; openedAt: string };

function photoErrorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'This photo could not be opened. Choose it again.';
}
type DietDayField = 'diet_same_days' | 'diet_different_days';

const WEEKDAY_ORDER: string[] = WEEKDAY_OPTIONS.map((option) => option.value);

type PreviousPhotos = {
  front: string | null
  side: string | null
  back: string | null
  label: string
}

export default function CheckinPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<OnboardingProfile | null>(null);
  const [activePlan, setActivePlan] = useState<Plan | null>(null);
  const [checkins, setCheckins] = useState<Pick<Checkin, 'checkin_type' | 'coaching_week'>[]>([]);
  const [form, setForm] = useState<WeeklyCheckinFormData>(INITIAL_WEEKLY_FORM);
  const [photos, setPhotos] = useState<Record<PhotoKey, File | null>>({ front: null, side: null, back: null });
  const [photoPreviews, setPhotoPreviews] = useState<Partial<Record<PhotoKey, string>>>({});
  const [extraPhotos, setExtraPhotos] = useState<File[]>([]);
  const [previousPhotos, setPreviousPhotos] = useState<PreviousPhotos | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const errorRef = useRef<HTMLDivElement | null>(null);
  const [success, setSuccess] = useState('');
  const [reportCheckinId, setReportCheckinId] = useState<string | null>(null);
  const [available, setAvailable] = useState(false);
  const [unavailableReason, setUnavailableReason] = useState<string>('');
  const [questionId, setQuestionId] = useState<string>('');
  const [planSlug, setPlanSlug] = useState<string | null>(null);
  const [draftSession, setDraftSession] = useState<DraftSession | null>(null);
  const [draftRestored, setDraftRestored] = useState(false);
  const [lateNotice, setLateNotice] = useState('');
  const [preparing, setPreparing] = useState<Partial<Record<PhotoField, boolean>>>({});
  const [photoErrors, setPhotoErrors] = useState<Partial<Record<PhotoField, string>>>({});
  /** Photos already stored, so a retry after a failed submit does not upload them again. */
  const uploadedPhotos = useRef(new Map<File, string>());

  useEffect(() => {
    const init = async () => {
      const result = await authenticateClient(supabase, router, { requireOnboarding: true, requirePayment: true });
      if (!result) { setLoading(false); return; }
      setProfile(result.profile);
      if (isPublicDemoEmail(result.user.email ?? result.profile?.email)) {
        setAvailable(false);
        setUnavailableReason(PUBLIC_DEMO_READ_ONLY_MESSAGE);
        setLoading(false);
        return;
      }

      const userId = result.user.id;
      const [{ data: checkinRows }, { data: planData }, { data: lastWeekly }, { data: purchase }] = await Promise.all([
        supabase.from('checkins').select('checkin_type, coaching_week').eq('client_id', userId),
        supabase.from('plans').select('*').eq('client_id', userId).eq('active', true).order('updated_at', { ascending: false }).limit(1).maybeSingle(),
        supabase
          .from('checkins')
          .select('id, progress_photo_front, progress_photo_side, progress_photo_back, coaching_week, submitted_at')
          .eq('client_id', userId)
          .eq('checkin_type', 'weekly')
          .order('submitted_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
        supabase
          .from('purchases')
          .select('plan_slug')
          .eq('user_id', userId)
          .in('status', ['captured', 'redeemed'])
          .not('plan_slug', 'in', '(exercise_library,exercise_videos_monthly)')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);

      const rows = (checkinRows ?? []) as Pick<Checkin, 'checkin_type' | 'coaching_week'>[];
      setCheckins(rows);
      setActivePlan(planData);
      setPlanSlug(purchase?.plan_slug ?? null);

      if (lastWeekly?.progress_photo_front || lastWeekly?.progress_photo_side || lastWeekly?.progress_photo_back) {
        setPreviousPhotos({
          front: lastWeekly.progress_photo_front,
          side: lastWeekly.progress_photo_side,
          back: lastWeekly.progress_photo_back,
          label: lastWeekly.coaching_week != null ? `Week ${lastWeekly.coaching_week}` : 'Last week',
        })
      }

      // Prefill girths from onboarding baseline when available
      const m = result.profile?.onboarding_data?.measurements
      if (m) {
        setForm((prev) => ({
          ...prev,
          chest: prev.chest || m.chest || '',
          thigh: prev.thigh || m.thigh || '',
          navel: prev.navel || m.navel || '',
        }))
      }

      const scheduleStartedAt = result.profile?.checkin_schedule_started_at;
      const bypassSchedule = shouldBypassCheckinScheduleClient();
      const now = new Date();
      const draft = loadWeeklyCheckinDraft(userId);
      const late = resolveLateWeeklyCheckin(scheduleStartedAt, rows, now, {
        clientId: userId,
        formOpenedAt: draft?.openedAt,
      });
      const isAvailable =
        Boolean(late) || isCheckinAvailableToday(scheduleStartedAt, 'weekly', rows, now, { bypassSchedule });
      setAvailable(isAvailable);
      if (late) {
        setLateNotice(
          late.reason === 'reopened'
            ? `Your Week ${late.scheduled.coachingWeek} check-in is open again until ${formatCoachingDateTime(late.closesAt)}.`
            : `You started before the deadline, so you can still submit until ${formatCoachingDateTime(late.closesAt)}.`
        );
      }

      const slot = isAvailable
        ? late?.scheduled ?? resolveCheckinSubmissionSlot(scheduleStartedAt, 'weekly', rows, now)
        : null;
      if (slot) {
        const slotKey = slot.dueDate.toISOString();
        const saved = draft?.slot === slotKey ? draft : null;
        if (saved) {
          setForm(saved.form);
          setQuestionId(saved.questionId);
          setDraftRestored(Boolean(saved.questionId));
          const savedPhotos = await loadDraftPhotos(userId, slotKey);
          if (savedPhotos) {
            const { extras, ...angles } = savedPhotos;
            setPhotos(angles);
            setExtraPhotos(extras);
          }
        } else {
          void clearDraftPhotos(userId);
        }
        setDraftSession({ userId, slot: slotKey, openedAt: saved?.openedAt ?? now.toISOString() });
      } else if (draft && checkinRows) {
        clearWeeklyCheckinDraft(userId);
        void clearDraftPhotos(userId);
      }

      if (!isAvailable) {
        const reason = getCheckinUnavailableReason(scheduleStartedAt, 'weekly', rows, now);
        setUnavailableReason(
          reason === 'plan_not_delivered'
            ? 'Your check-in schedule starts when your first plan arrives.'
            : reason === 'window_closed'
              ? 'This weekly check-in window has closed. You can submit Sunday through Tuesday. Please wait for next week.'
            : reason === 'waiting_mid_week'
              ? 'Complete your Day 3 mid-week check-in first (or wait if that window closed).'
              : reason === 'already_submitted'
                ? 'You already submitted this weekly check-in.'
                : 'Your weekly check-in is not available yet. Check your dashboard for the next scheduled check-in.'
        );
        if (reason === 'already_submitted' && lastWeekly?.id) {
          setReportCheckinId(lastWeekly.id)
        }
      }
      setLoading(false);
    };
    init();
  }, [router]);

  useEffect(() => {
    const urls: Partial<Record<PhotoKey, string>> = {}
    for (const key of ['front', 'side', 'back'] as PhotoKey[]) {
      const file = photos[key]
      if (file) urls[key] = URL.createObjectURL(file)
    }
    setPhotoPreviews(urls)
    return () => {
      Object.values(urls).forEach((url) => URL.revokeObjectURL(url))
    }
  }, [photos]);

  useEffect(() => {
    if (!draftSession) return;
    const { userId, slot, openedAt } = draftSession;
    saveWeeklyCheckinDraft(userId, { slot, openedAt, questionId, form });
  }, [draftSession, questionId, form]);

  useEffect(() => {
    if (!draftSession) return;
    void saveDraftPhotos(draftSession.userId, draftSession.slot, { ...photos, extras: extraPhotos });
  }, [draftSession, photos, extraPhotos]);

  const handleChange = (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setForm({ ...form, [e.target.name]: e.target.value });
    setError('');
  };

  const updateForm = (patch: Partial<WeeklyCheckinFormData>) => {
    setForm((prev) => ({ ...prev, ...patch }));
    setError('');
  };

  const setPhotoField = (field: PhotoField, busy: boolean, message = '') => {
    setPreparing((prev) => ({ ...prev, [field]: busy }));
    setPhotoErrors((prev) => ({ ...prev, [field]: message }));
  };

  const handlePhoto = (key: PhotoKey) => async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    const validationError = validatePhotoFiles([file]);
    if (validationError) {
      setPhotoField(key, false, validationError);
      return;
    }
    setError('');
    setPhotoField(key, true);
    try {
      const prepared = await prepareCheckinPhoto(file);
      setPhotos((prev) => ({ ...prev, [key]: prepared }));
      setPhotoField(key, false);
    } catch (err) {
      setPhotos((prev) => ({ ...prev, [key]: null }));
      setPhotoField(key, false, photoErrorMessage(err));
    }
  };

  const handleExtraPhotos = async (files: File[]) => {
    const validationError = validatePhotoFiles(files);
    if (validationError) {
      setPhotoField('extras', false, validationError);
      return;
    }
    setError('');
    setPhotoField('extras', true);
    const results = await Promise.allSettled(files.map((file) => prepareCheckinPhoto(file)));
    const prepared = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    setExtraPhotos(prepared);
    setPhotoField('extras', false, failure ? photoErrorMessage(failure.reason) : '');
  };

  const preparingPhotos = Object.values(preparing).some(Boolean);

  // A day can be "same" or "different", never both.
  const toggleDietDay = (field: DietDayField, day: string) => {
    setForm((prev) => {
      const other: DietDayField = field === 'diet_same_days' ? 'diet_different_days' : 'diet_same_days';
      const current = prev[field] ?? [];
      if (current.includes(day)) {
        return { ...prev, [field]: current.filter((d) => d !== day) };
      }
      const next = [...current, day];
      return {
        ...prev,
        [field]: WEEKDAY_ORDER.filter((d) => next.includes(d)),
        [other]: (prev[other] ?? []).filter((d) => d !== day),
      };
    });
    setError('');
  };

  const planChoiceRequired = offersSundayPlanChoice(planSlug);
  const photosOptional = areProgressPhotosOptional(profile?.gender);
  const questionOptions = { requirePlanChoice: planChoiceRequired, gender: profile?.gender };

  const questions = activeCheckinQuestions(form, questionOptions);
  const currentQuestion = questionById(questions, questionId) ?? questions[0];
  const currentId = currentQuestion?.id ?? '';
  const questionIndex = questionIndexForId(questions, currentId);
  const isLastQuestion = questionIndex >= questions.length - 1;
  const progress = questions.length > 0 ? ((questionIndex + 1) / questions.length) * 100 : 0;

  const questionError = (id: string) =>
    validateCheckinQuestion(id, form, photos, { ...questionOptions, photosOptional });

  const showError = (message: string) => {
    setError(message);
    requestAnimationFrame(() => errorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  };

  const moveTo = (id: string) => {
    setQuestionId(id);
    setDraftRestored(false);
    setError('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const goNext = () => {
    if (!currentQuestion) return;
    const currentError = questionError(currentId);
    if (currentError) {
      showError(currentError);
      return;
    }
    const next = questions[questionIndex + 1];
    if (next) moveTo(next.id);
  };

  const goPrev = () => {
    const prev = questions[questionIndex - 1];
    if (questionIndex > 0 && prev) moveTo(prev.id);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isLastQuestion) {
      goNext();
      return;
    }

    if (submitting || preparingPhotos) return;

    const firstInvalid = questions.find((question) => questionError(question.id));
    if (firstInvalid) {
      const message = questionError(firstInvalid.id) ?? '';
      if (firstInvalid.id !== currentId) setQuestionId(firstInvalid.id);
      showError(message);
      return;
    }

    const validationError = validateWeeklyCheckinForm(form, photos, questionOptions);
    if (validationError) {
      showError(validationError);
      return;
    }

    setSubmitting(true);
    setError('');
    setSuccess('');

    try {
      // Refresh auth before storage uploads — stale tokens often surface as "Failed to fetch".
      await supabase.auth.refreshSession().catch(() => undefined)
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.push('/login'); return; }

      const uploadOnce = async (file: File, label: string, field: PhotoField) => {
        const stored = uploadedPhotos.current.get(file)
        if (stored) return stored
        try {
          const path = await uploadCheckinPhoto(supabase, user.id, file, label)
          uploadedPhotos.current.set(file, path)
          return path
        } catch (err) {
          if (isUnreadablePhotoError(err)) {
            if (field === 'extras') setExtraPhotos((prev) => prev.filter((item) => item !== file))
            else setPhotos((prev) => ({ ...prev, [field]: null }))
            setPhotoField(field, false, photoErrorMessage(err))
          }
          throw err
        }
      }

      // Sequential uploads are far more reliable on mobile than Promise.all of 3–6 large POSTs.
      const frontUrl = photos.front ? await uploadOnce(photos.front, 'front', 'front') : null
      const sideUrl = photos.side ? await uploadOnce(photos.side, 'side', 'side') : null
      const backUrl = photos.back ? await uploadOnce(photos.back, 'back', 'back') : null
      const extraUrls: string[] = []
      for (let i = 0; i < extraPhotos.length; i += 1) {
        extraUrls.push(await uploadOnce(extraPhotos[i]!, `extra_${i}`, 'extras'))
      }

      const mixedDays = form.diet_day_pattern === 'mixed'
      const submitBody = JSON.stringify({
        checkinType: 'weekly',
        weight: Number(form.weight),
        chest: Number(form.chest),
        thigh: Number(form.thigh),
        navel: Number(form.navel),
        diet_adherence: Number(form.diet_adherence),
        workout_adherence: Number(form.workout_adherence),
        days_followed_diet: Number(form.days_followed_diet),
        days_followed_workout: Number(form.days_followed_workout),
        days_followed_sleep: Number(form.days_followed_sleep),
        days_followed_water: Number(form.days_followed_water),
        days_followed_steps: Number(form.days_followed_steps),
        energy_level: Number(form.energy_level),
        sleep_quality: Number(form.sleep_quality),
        stress_level: Number(form.stress_level),
        hunger_level: Number(form.hunger_level),
        motivation_level: Number(form.motivation_level),
        progress_rating: Number(form.progress_rating),
        progress_notes: form.progress_notes.trim(),
        digestion: form.digestion.trim(),
        pain_injuries: form.pain_injuries.trim(),
        cardio_completed: form.cardio_completed.trim(),
        cardio_time: form.cardio_time,
        additional_notes: mergeWeeklyCheckinNotes(form),
        diet_plan_preference: form.diet_plan_preference,
        diet_day_pattern: form.diet_day_pattern,
        diet_same_days: mixedDays ? form.diet_same_days : [],
        diet_different_days: mixedDays ? form.diet_different_days : [],
        workout_split_preference: form.workout_split_preference || 'keep',
        workout_difficulty: form.workout_difficulty || 'keep',
        workout_intensity: form.workout_intensity || 'decide',
        workout_volume: form.workout_volume || 'decide',
        ...(planChoiceRequired ? { wants_plan_update: form.wants_plan_update === 'yes' } : {}),
        progress_photo_front: frontUrl,
        progress_photo_side: sideUrl,
        progress_photo_back: backUrl,
        extra_photos: extraUrls,
        plan_version: activePlan?.version ?? null,
        form_opened_at: draftSession?.openedAt ?? null,
      })

      const postSubmit = () =>
        fetch('/api/checkin/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: submitBody,
        })

      let res: Response
      try {
        res = await postSubmit()
      } catch {
        // One retry for transient mobile/network drops (shows as "Failed to fetch").
        await new Promise((r) => setTimeout(r, 800))
        await supabase.auth.refreshSession().catch(() => undefined)
        try {
          res = await postSubmit()
        } catch (retryErr) {
          const msg = retryErr instanceof Error ? retryErr.message : String(retryErr)
          if (/failed to fetch|networkerror|load failed|network request failed/i.test(msg)) {
            throw new Error(
              'Connection dropped while saving your check-in. Check your signal and tap Submit again — photos already uploaded will be reused.'
            )
          }
          throw retryErr
        }
      }

      const parsed = await readApiJson<{
        success?: boolean
        error?: string
        checkinId?: string
        planUpdateScheduled?: boolean
      }>(res)
      if (!parsed.ok) throw new Error(parsed.error)

      const data = parsed.data
      if (!data.checkinId) throw new Error('Check-in saved but no ID returned.')

      setDraftSession(null)
      setDraftRestored(false)
      setLateNotice('')
      clearWeeklyCheckinDraft(user.id)
      void clearDraftPhotos(user.id)

      await requestComplexityRecalculation({ trigger: 'weekly_checkin', checkinId: data.checkinId })

      setReportCheckinId(data.checkinId)
      setSuccess(
        data.planUpdateScheduled
          ? 'Weekly check-in submitted! We emailed your week report as an Excel file. Your updated plan will be ready in 30 minutes. Check My Plan by then.'
          : 'Weekly check-in submitted! We emailed your week report as an Excel file. This week keeps your current plan.'
      );
      setForm(INITIAL_WEEKLY_FORM);
      setPhotos({ front: null, side: null, back: null });
      setExtraPhotos([]);
      setTimeout(() => router.push('/dashboard'), 2000);
    } catch (err) {
      const raw = err instanceof Error ? err.message : 'Failed to submit check-in.'
      showError(
        /failed to fetch|networkerror|load failed|network request failed/i.test(raw)
          ? 'Connection dropped while saving your check-in. Check your signal and tap Submit again.'
          : raw
      );
    } finally {
      setSubmitting(false);
    }
  };

  const renderSlider = (
    label: string,
    name: keyof WeeklyCheckinFormData,
    fallback: string,
    range?: { min: number; max: number }
  ) => (
    <Slider
      label={label}
      name={name}
      value={(form[name] as string) || fallback}
      onChange={handleChange}
      {...(range ?? {})}
    />
  );

  const renderDietDays = (field: DietDayField) => {
    const otherField: DietDayField = field === 'diet_same_days' ? 'diet_different_days' : 'diet_same_days';
    const otherLabel = field === 'diet_same_days' ? 'different' : 'same';
    const selectedDays = form[field] ?? [];
    const otherDays = form[otherField] ?? [];
    return (
      <div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {WEEKDAY_OPTIONS.map((option) => {
            const selected = selectedDays.includes(option.value);
            const takenByOther = otherDays.includes(option.value);
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={selected}
                onClick={() => toggleDietDay(field, option.value)}
                style={{
                  minWidth: 64,
                  padding: '10px 14px',
                  borderRadius: 999,
                  border: selected ? `2px solid ${colors.accent}` : `1px solid ${colors.borderSubtle}`,
                  background: selected ? colors.accentMuted : colors.bgElevated,
                  color: takenByOther && !selected ? colors.textMuted : colors.textPrimary,
                  fontSize: 14,
                  fontWeight: selected ? 700 : 500,
                  cursor: 'pointer',
                }}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        <p style={{ margin: `${spacing[3]}px 0 0`, fontSize: 13, color: colors.textMuted }}>
          {otherDays.length > 0
            ? `Days already marked ${otherLabel} are greyed out. Picking one here moves it.`
            : 'Tap a day to select it, tap again to clear it.'}
        </p>
      </div>
    );
  };

  const renderQuestionFields = (id: string) => {
    switch (id) {
      case 'wants_plan_update':
        return (
          <ChoiceGroup
            hint="Choose a new diet and workout, or keep the plan you have."
            options={[
              { value: 'yes', label: 'Yes, send me a new plan' },
              { value: 'no', label: 'No, keep this plan' },
            ]}
            value={form.wants_plan_update}
            onChange={(value) =>
              updateForm({ wants_plan_update: value as WeeklyCheckinFormData['wants_plan_update'] })
            }
          />
        );
      case 'weight':
        return (
          <NumberScroller
            label="Weight"
            preset="weight"
            value={form.weight}
            onChange={(weight) => updateForm({ weight })}
            required
          />
        );
      case 'chest':
        return (
          <MeasurementScroller
            label="Chest"
            kind="chest"
            value={form.chest}
            onChange={(chest) => updateForm({ chest })}
            hint="Scroll the wheel to your soft-tape reading."
            required
          />
        );
      case 'thigh':
        return (
          <MeasurementScroller
            label="Thigh"
            kind="thigh"
            value={form.thigh}
            onChange={(thigh) => updateForm({ thigh })}
            hint="Scroll the wheel to your soft-tape reading."
            required
          />
        );
      case 'navel':
        return (
          <MeasurementScroller
            label="Belly at navel"
            kind="navel"
            value={form.navel}
            onChange={(navel) => updateForm({ navel })}
            hint="Circumference at navel height."
            required
          />
        );
      case 'diet_adherence':
        return renderSlider('Diet adherence', 'diet_adherence', '5');
      case 'workout_adherence':
        return renderSlider('Workout adherence', 'workout_adherence', '5');
      case 'days_followed_diet':
        return renderSlider('Diet days followed', 'days_followed_diet', '4', { min: 0, max: 7 });
      case 'days_followed_workout':
        return renderSlider('Training days completed', 'days_followed_workout', '4', { min: 0, max: 7 });
      case 'days_followed_sleep':
        return renderSlider('Sleep days on target', 'days_followed_sleep', '4', { min: 0, max: 7 });
      case 'days_followed_water':
        return renderSlider('Water days on target', 'days_followed_water', '4', { min: 0, max: 7 });
      case 'days_followed_steps':
        return renderSlider('Steps days on target', 'days_followed_steps', '4', { min: 0, max: 7 });
      case 'energy_level':
        return renderSlider('Energy', 'energy_level', '5');
      case 'sleep_quality':
        return renderSlider('Sleep', 'sleep_quality', '5');
      case 'stress_level':
        return renderSlider('Stress', 'stress_level', '5');
      case 'hunger_level':
        return renderSlider('Hunger', 'hunger_level', '5');
      case 'motivation_level':
        return renderSlider('Motivation', 'motivation_level', '5');
      case 'digestion':
        return (
          <Input
            name="digestion"
            aria-label="Digestion"
            value={form.digestion}
            onChange={handleChange}
            placeholder='How has digestion been? Write "none" if it is fine.'
            required
          />
        );
      case 'pain_injuries':
        return (
          <TextArea
            name="pain_injuries"
            aria-label="Pain or injuries"
            value={form.pain_injuries}
            onChange={handleChange}
            rows={2}
            placeholder='Any pain or injuries this week? Write "none" if you have none.'
            required
          />
        );
      case 'cardio_completed':
        return (
          <Input
            name="cardio_completed"
            aria-label="Cardio completed"
            value={form.cardio_completed}
            onChange={handleChange}
            placeholder='e.g. 3 sessions, 45 min total. Write "none" if you did none.'
            required
          />
        );
      case 'diet_plan_preference':
        return (
          <ChoiceGroup
            options={DIET_PLAN_PREFERENCE_OPTIONS}
            value={form.diet_plan_preference}
            onChange={(value) =>
              updateForm({ diet_plan_preference: value as WeeklyCheckinFormData['diet_plan_preference'] })
            }
          />
        );
      case 'diet_day_pattern':
        return (
          <ChoiceGroup
            options={DIET_DAY_PATTERN_OPTIONS}
            value={form.diet_day_pattern}
            onChange={(value) =>
              updateForm({ diet_day_pattern: value as WeeklyCheckinFormData['diet_day_pattern'] })
            }
          />
        );
      case 'diet_same_days':
        return renderDietDays('diet_same_days');
      case 'diet_different_days':
        return renderDietDays('diet_different_days');
      case 'additional_notes':
        return (
          <TextArea
            name="additional_notes"
            aria-label="Additional notes"
            value={form.additional_notes}
            onChange={handleChange}
            rows={3}
            placeholder='Wins, struggles, questions. Write "none" if you have nothing else.'
            required
          />
        );
      case 'workout_intensity':
        return (
          <ChoiceGroup
            hint="This is the weight and how close you go to your limit. Leave it for us is a valid answer."
            options={WORKOUT_INTENSITY_OPTIONS}
            value={form.workout_intensity}
            onChange={(workout_intensity) => updateForm({ workout_intensity })}
          />
        );
      case 'workout_volume':
        return (
          <ChoiceGroup
            hint="This is the number of sets, not how heavy they feel. Leave it for us is a valid answer."
            options={WORKOUT_VOLUME_OPTIONS}
            value={form.workout_volume}
            onChange={(workout_volume) => updateForm({ workout_volume })}
          />
        );
      case 'workout_split_preference':
        return (
          <ChoiceGroup
            hint="Keep your current structure by default. Only change if you want a different split."
            options={CHECKIN_SPLIT_PREFERENCE_OPTIONS}
            value={form.workout_split_preference}
            onChange={(workout_split_preference) => updateForm({ workout_split_preference })}
          />
        );
      case 'progress_rating':
        return renderSlider('Overall progress', 'progress_rating', '5');
      case 'progress_notes':
        return (
          <>
            <TextArea
              name="progress_notes"
              aria-label="What changed since last week"
              value={form.progress_notes}
              onChange={handleChange}
              rows={4}
              placeholder="Shape, strength, clothes fit, energy, anything you notice in the mirror..."
              required
            />
            {previousPhotos && (
              <PhotoCompareStrip
                previous={previousPhotos}
                current={{ label: 'This week', front: null, side: null, back: null }}
                currentPreviewUrls={photoPreviews}
              />
            )}
          </>
        );
      case 'photos':
        return (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: spacing[3] }}>
              {(['front', 'side', 'back'] as PhotoKey[]).map((key) => (
                <PhotoSourceControl
                  key={key}
                  label={key.charAt(0).toUpperCase() + key.slice(1)}
                  required={!photosOptional}
                  onFiles={handlePhoto(key)}
                  disabled={preparing[key] || submitting}
                  selectedText={preparing[key] ? 'Preparing photo…' : photos[key]?.name}
                  errorText={photoErrors[key]}
                />
              ))}
            </div>
            <div style={{ marginTop: spacing[4] }}>
              <PhotoSourceControl
                label="Optional extra photos"
                multiple
                onFiles={handleExtraPhotos}
                disabled={preparing.extras || submitting}
                selectedText={
                  preparing.extras
                    ? 'Preparing photos…'
                    : extraPhotos.length > 0 ? `${extraPhotos.length} extra photo(s) selected` : undefined
                }
                errorText={photoErrors.extras}
              />
            </div>
            <PhotoCompareStrip
              previous={previousPhotos}
              current={{ label: 'This week', front: null, side: null, back: null }}
              currentPreviewUrls={photoPreviews}
            />
          </>
        );
      default:
        return null;
    }
  };

  const devMode = shouldBypassCheckinScheduleClient();

  if (loading) return <ClientShell title="Check-In" loading hideBottomNav />;

  if (!available) {
    return (
      <ClientShell title="Check-In" hideBottomNav>
        <h1 style={{ margin: '0 0 8px', fontSize: 28, fontWeight: 800 }}>{brandTitle('Weekly Check-In')}</h1>
        <div style={mobileStyles.info}>
          {unavailableReason ||
            'Your weekly check-in is not available. Check your dashboard for the next scheduled check-in.'}
        </div>
        {reportCheckinId && (
          <a
            href={`/api/checkin/weekly-report?checkinId=${reportCheckinId}`}
            style={{ display: 'block', marginBottom: 16, color: colors.accent, fontWeight: 700 }}
          >
            Download this week’s Excel report
          </a>
        )}
        <Button fullWidth onClick={() => router.push('/dashboard')}>Back to dashboard</Button>
      </ClientShell>
    );
  }

  const shellHint =
    currentId === 'photos'
      ? photosOptional
        ? 'Photos are optional for female clients — you can submit without them. Uploading front, side, and back still helps your coach track progress.'
        : 'Front, side, and back photos are required — compare with last week below.'
      : currentQuestion?.hint;

  return (
    <ClientShell title="Check-In" hideBottomNav>
      {devMode && <DevelopmentModeBadge />}
      <div style={{ marginBottom: spacing[4] }}>
        <h1 style={{ margin: 0, fontSize: 28, fontWeight: 800, letterSpacing: '-0.02em' }}>{brandTitle('Weekly Check-In')}</h1>
        <p style={{ margin: '8px 0 0', color: colors.textSecondary, fontSize: 15 }}>
          {photosOptional
            ? 'Day 7 progress update — open Sunday through Tuesday. Photos optional'
            : 'Day 7 progress update — open Sunday through Tuesday. Photos required'}
        </p>
      </div>

      {/* Progress bar */}
      <div style={{ marginBottom: spacing[5] }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
          <span style={{ fontSize: 13, color: colors.textMuted, fontWeight: 500 }}>
            Question {questionIndex + 1} of {questions.length}
            {currentQuestion ? ` · ${currentQuestion.section}` : ''}
          </span>
        </div>
        <div style={{ height: 4, backgroundColor: colors.bgElevated, borderRadius: 999, overflow: 'hidden' }}>
          <div className="motion-progress-fill" style={{ height: '100%', width: `${progress}%`, backgroundColor: colors.accent, borderRadius: 999 }} />
        </div>
      </div>

      {lateNotice && <div style={mobileStyles.info}>{lateNotice}</div>}
      {draftRestored && (
        <p style={{ margin: `0 0 ${spacing[3]}px`, fontSize: 13, color: colors.textSecondary }}>
          Your saved answers are back. Carry on where you left off.
        </p>
      )}
      {error && <div ref={errorRef} className="motion-shake" style={mobileStyles.error}>{error}</div>}
      {success && <SuccessState message={success} />}
      {reportCheckinId && (
        <a
          href={`/api/checkin/weekly-report?checkinId=${reportCheckinId}`}
          style={{
            display: 'block',
            marginBottom: spacing[4],
            color: colors.accent,
            fontWeight: 700,
            fontSize: 15,
          }}
        >
          Download this week’s Excel report
        </a>
      )}

      <form onSubmit={handleSubmit}>
        {currentQuestion && (
          <Card variant="elevated">
            <OneQuestionShell
              questionKey={currentQuestion.id}
              title={currentQuestion.title}
              hint={shellHint}
            >
              {renderQuestionFields(currentQuestion.id)}
            </OneQuestionShell>
          </Card>
        )}

        {/* Sticky action bar */}
        <div style={{
          position: 'fixed',
          bottom: 0,
          left: 0,
          right: 0,
          padding: spacing[3],
          paddingBottom: `max(${spacing[3]}px, env(safe-area-inset-bottom))`,
          backgroundColor: colors.bgGlass,
          backdropFilter: 'blur(20px)',
          borderTop: `1px solid ${colors.divider}`,
          zIndex: 90,
          display: 'flex',
          gap: spacing[2],
        }}>
          {questionIndex > 0 && (
            <Button type="button" variant="secondary" onClick={goPrev} style={{ flex: 1 }}>Back</Button>
          )}
          {!isLastQuestion ? (
            <Button type="button" onClick={goNext} style={{ flex: 2 }}>
              Continue <ChevronRight size={18} />
            </Button>
          ) : (
            <Button type="submit" loading={submitting} disabled={preparingPhotos} fullWidth style={{ flex: 2 }}>
              {preparingPhotos ? 'Preparing photo…' : 'Submit check-in'}
            </Button>
          )}
        </div>
        <div style={{ height: 80 }} />
      </form>
    </ClientShell>
  );
}

function ChoiceGroup({
  title,
  hint,
  options,
  value,
  onChange,
}: {
  title?: string
  hint?: string
  options: readonly { value: string; label: string }[]
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div>
      {title && <p style={{ margin: '0 0 6px', fontSize: 14, fontWeight: 700, color: colors.textPrimary }}>{title}</p>}
      {hint && <p style={{ margin: '0 0 10px', fontSize: 13, color: colors.textMuted }}>{hint}</p>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {options.map((option) => {
          const selected = value === option.value
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={selected}
              onClick={() => onChange(option.value)}
              style={{
                textAlign: 'left',
                padding: '12px 14px',
                borderRadius: 12,
                border: selected ? `2px solid ${colors.accent}` : `1px solid ${colors.borderSubtle}`,
                background: selected ? colors.accentMuted : colors.bgElevated,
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
    </div>
  )
}
