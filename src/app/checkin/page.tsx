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
import {
  INITIAL_WEEKLY_FORM,
  CHECKIN_SPLIT_PREFERENCE_OPTIONS,
  WORKOUT_INTENSITY_OPTIONS,
  WORKOUT_VOLUME_OPTIONS,
  areProgressPhotosOptional,
  uploadCheckinPhoto,
  validateWeeklyCheckinForm,
  validateWeeklyCheckinSection,
} from '@/lib/checkin';
import { CARDIO_TIME_OPTIONS } from '@/lib/onboarding';
import { getCheckinUnavailableReason, isCheckinAvailableToday } from '@/lib/checkin-schedule';
import { offersSundayPlanChoice } from '@/lib/plan-update-cadence';
import { brandTitle } from '@/lib/brand';
import { shouldBypassCheckinScheduleClient } from '@/lib/config';
import { DevelopmentModeBadge } from '@/components/dev/DevelopmentModeBadge';
import { readApiJson } from '@/lib/api-response';
import { authenticateClient } from '@/lib/onboarding';
import { PUBLIC_DEMO_READ_ONLY_MESSAGE, isPublicDemoEmail } from '@/lib/public-demo';
import { requestComplexityRecalculation } from '@/lib/complexity/client';
import { SlideTransition, SuccessState } from '@/components/motion'
import { mobileStyles } from '@/lib/mobile-styles';
import { clientColors as colors, spacing } from '@/lib/design-tokens';
import { validatePhotoFiles } from '@/lib/photo';
import type { Checkin, OnboardingProfile, Plan, WeeklyCheckinFormData } from '@/types/database';

const supabase = createClient();

type PhotoKey = 'front' | 'side' | 'back';
const SECTIONS = ['measurements', 'scores', 'progress', 'photos'] as const;
type Section = typeof SECTIONS[number];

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
  const [currentSection, setCurrentSection] = useState<Section>('measurements');
  const [slideDirection, setSlideDirection] = useState<'forward' | 'back'>('forward');
  const [planSlug, setPlanSlug] = useState<string | null>(null);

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
      const isAvailable = isCheckinAvailableToday(scheduleStartedAt, 'weekly', rows, new Date(), { bypassSchedule });
      setAvailable(isAvailable);
      if (!isAvailable) {
        const reason = getCheckinUnavailableReason(scheduleStartedAt, 'weekly', rows, new Date());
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

  const handleChange = (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setForm({ ...form, [e.target.name]: e.target.value });
    setError('');
  };

  const handlePhoto = (key: PhotoKey) => (files: File[]) => {
    const file = files[0] ?? null;
    const validationError = file ? validatePhotoFiles([file]) : null;
    if (validationError) {
      setError(validationError);
      return;
    }
    setPhotos((prev) => ({ ...prev, [key]: file }));
    setError('');
  };

  const handleExtraPhotos = (files: File[]) => {
    const validationError = validatePhotoFiles(files);
    if (validationError) {
      setError(validationError);
      return;
    }
    setExtraPhotos(files);
    setError('');
  };

  const sectionIndex = SECTIONS.indexOf(currentSection);
  const progress = ((sectionIndex + 1) / SECTIONS.length) * 100;

  const planChoiceRequired = offersSundayPlanChoice(planSlug);
  const photosOptional = areProgressPhotosOptional(profile?.gender);

  const goNext = () => {
    const sectionError = validateWeeklyCheckinSection(currentSection, form, photos, {
      gender: profile?.gender,
      requirePlanChoice: planChoiceRequired,
    });
    if (sectionError) {
      setError(sectionError);
      return;
    }
    const idx = SECTIONS.indexOf(currentSection);
    if (idx < SECTIONS.length - 1) {
      setSlideDirection('forward');
      setCurrentSection(SECTIONS[idx + 1]);
    }
  };

  const goPrev = () => {
    const idx = SECTIONS.indexOf(currentSection);
    if (idx > 0) {
      setSlideDirection('back');
      setCurrentSection(SECTIONS[idx - 1]);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const validationError = validateWeeklyCheckinForm(form, photos, {
      gender: profile?.gender,
      requirePlanChoice: planChoiceRequired,
    });
    if (validationError) {
      setError(validationError);
      // The form is long and the banner sits near the top. Bring it into view so the
      // client sees why submit did nothing.
      requestAnimationFrame(() => errorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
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

      // Sequential uploads are far more reliable on mobile than Promise.all of 3–6 large POSTs.
      const frontUrl = photos.front
        ? await uploadCheckinPhoto(supabase, user.id, photos.front, 'front')
        : null
      const sideUrl = photos.side
        ? await uploadCheckinPhoto(supabase, user.id, photos.side, 'side')
        : null
      const backUrl = photos.back
        ? await uploadCheckinPhoto(supabase, user.id, photos.back, 'back')
        : null
      const extraUrls: string[] = []
      for (let i = 0; i < extraPhotos.length; i += 1) {
        extraUrls.push(await uploadCheckinPhoto(supabase, user.id, extraPhotos[i]!, `extra_${i}`))
      }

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
        additional_notes: form.additional_notes.trim(),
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
      setError(
        /failed to fetch|networkerror|load failed|network request failed/i.test(raw)
          ? 'Connection dropped while saving your check-in. Check your signal and tap Submit again.'
          : raw
      );
    } finally {
      setSubmitting(false);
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
            Step {sectionIndex + 1} of {SECTIONS.length}
          </span>
          <span style={{ fontSize: 13, color: colors.accent, fontWeight: 600, textTransform: 'capitalize' }}>
            {currentSection}
          </span>
        </div>
        <div style={{ height: 4, backgroundColor: colors.bgElevated, borderRadius: 999, overflow: 'hidden' }}>
          <div className="motion-progress-fill" style={{ height: '100%', width: `${progress}%`, backgroundColor: colors.accent, borderRadius: 999 }} />
        </div>
      </div>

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
        <SlideTransition sectionKey={currentSection} direction={slideDirection}>
        {currentSection === 'measurements' && (
          <Card variant="elevated">
            <h2 style={sectionTitle}>Measurements</h2>
            {planChoiceRequired && (
              <div style={{ marginBottom: spacing[4] }}>
                <p style={{ margin: '0 0 6px', fontSize: 14, fontWeight: 700, color: colors.textPrimary }}>
                  Do you want a new plan this week? *
                </p>
                <p style={{ margin: '0 0 10px', fontSize: 13, color: colors.textMuted }}>
                  Your 84-day plan can change every Sunday. Choose a new diet and workout, or keep the plan you have.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {(
                    [
                      { value: 'yes' as const, label: 'Yes, send me a new plan' },
                      { value: 'no' as const, label: 'No, keep this plan' },
                    ]
                  ).map((option) => {
                    const selected = form.wants_plan_update === option.value
                    return (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() => {
                          setForm((prev) => ({ ...prev, wants_plan_update: option.value }))
                          setError('')
                        }}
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
            )}
            <NumberScroller
              label="Weight"
              preset="weight"
              value={form.weight}
              onChange={(weight) => setForm((prev) => ({ ...prev, weight }))}
              required
            />
            <div style={{ display: 'grid', gap: 16, marginTop: 8 }}>
              <MeasurementScroller
                label="Chest"
                kind="chest"
                value={form.chest}
                onChange={(chest) => setForm((prev) => ({ ...prev, chest }))}
                required
              />
              <MeasurementScroller
                label="Thigh"
                kind="thigh"
                value={form.thigh}
                onChange={(thigh) => setForm((prev) => ({ ...prev, thigh }))}
                required
              />
              <MeasurementScroller
                label="Belly at navel"
                kind="navel"
                value={form.navel}
                onChange={(navel) => setForm((prev) => ({ ...prev, navel }))}
                required
              />
            </div>
            <p style={{ margin: '8px 0 0', fontSize: 13, color: colors.textMuted }}>
              Scroll each wheel to your soft-tape reading — belly is the circumference at navel height.
            </p>
          </Card>
        )}

        {currentSection === 'scores' && (
          <Card variant="elevated">
            <h2 style={sectionTitle}>How did this week go?</h2>
            <Slider label="Diet adherence" name="diet_adherence" value={form.diet_adherence || '5'} onChange={handleChange} />
            <Slider label="Workout adherence" name="workout_adherence" value={form.workout_adherence || '5'} onChange={handleChange} />
            <h3 style={{ margin: '8px 0 4px', fontSize: 15, fontWeight: 700 }}>Days you stuck to the plan (out of 7)</h3>
            <p style={{ margin: '0 0 8px', fontSize: 13, color: colors.textMuted }}>
              Count full days you followed each habit this week. Your next plan tips are based on this.
            </p>
            <Slider label="Diet days followed" name="days_followed_diet" value={form.days_followed_diet || '4'} onChange={handleChange} min={0} max={7} />
            <Slider label="Training days completed" name="days_followed_workout" value={form.days_followed_workout || '4'} onChange={handleChange} min={0} max={7} />
            <Slider label="Sleep days on target" name="days_followed_sleep" value={form.days_followed_sleep || '4'} onChange={handleChange} min={0} max={7} />
            <Slider label="Water days on target" name="days_followed_water" value={form.days_followed_water || '4'} onChange={handleChange} min={0} max={7} />
            <Slider label="Steps days on target" name="days_followed_steps" value={form.days_followed_steps || '4'} onChange={handleChange} min={0} max={7} />
            <Slider label="Energy" name="energy_level" value={form.energy_level || '5'} onChange={handleChange} />
            <Slider label="Sleep" name="sleep_quality" value={form.sleep_quality || '5'} onChange={handleChange} />
            <Slider label="Stress" name="stress_level" value={form.stress_level || '5'} onChange={handleChange} />
            <Slider label="Hunger" name="hunger_level" value={form.hunger_level || '5'} onChange={handleChange} />
            <Slider label="Motivation" name="motivation_level" value={form.motivation_level || '5'} onChange={handleChange} />
            <Input label="Digestion *" name="digestion" value={form.digestion} onChange={handleChange} placeholder='How has digestion been? Write "none" if it is fine.' required />
            <TextArea label="Pain / injuries *" name="pain_injuries" value={form.pain_injuries} onChange={handleChange} rows={2} placeholder='Any pain or injuries this week? Write "none" if you have none.' required />
            <Input label="Cardio completed *" name="cardio_completed" value={form.cardio_completed} onChange={handleChange} placeholder='e.g. 3 sessions, 45 min total. Write "none" if you did none.' required />
            <ChoiceGroup
              title="How much time can you give to extra cardio? *"
              hint="Extra cardio is on top of your strength training and daily steps. Your plan updates from this answer."
              options={CARDIO_TIME_OPTIONS}
              value={form.cardio_time}
              onChange={(cardio_time) =>
                setForm((prev) => ({
                  ...prev,
                  cardio_time: cardio_time as WeeklyCheckinFormData['cardio_time'],
                }))
              }
            />
            <TextArea label="Additional notes *" name="additional_notes" value={form.additional_notes} onChange={handleChange} rows={3} placeholder='Wins, struggles, questions. Write "none" if you have nothing else.' required />
            <ChoiceGroup
              title="How hard should each set feel? *"
              hint="Required. This is the weight and how close you go to your limit. Leave it for us is a valid answer."
              options={WORKOUT_INTENSITY_OPTIONS}
              value={form.workout_intensity}
              onChange={(workout_intensity) => setForm((prev) => ({ ...prev, workout_intensity }))}
            />
            <ChoiceGroup
              title="How much work do you want? *"
              hint="Required. This is the number of sets, not how heavy they feel. Leave it for us is a valid answer."
              options={WORKOUT_VOLUME_OPTIONS}
              value={form.workout_volume}
              onChange={(workout_volume) => setForm((prev) => ({ ...prev, workout_volume }))}
            />
            <div style={{ marginTop: spacing[4] }}>
              <p style={{ margin: '0 0 6px', fontSize: 14, fontWeight: 700, color: colors.textPrimary }}>
                Next week&apos;s workout split *
              </p>
              <p style={{ margin: '0 0 10px', fontSize: 13, color: colors.textMuted }}>
                Keep your current structure by default. Only change if you want a different split.
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {CHECKIN_SPLIT_PREFERENCE_OPTIONS.map((option) => {
                  const selected = form.workout_split_preference === option.value
                  return (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => setForm((prev) => ({ ...prev, workout_split_preference: option.value }))}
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
          </Card>
        )}

        {currentSection === 'progress' && (
          <Card variant="elevated">
            <h2 style={sectionTitle}>Progress vs last week</h2>
            <Slider label="Overall progress" name="progress_rating" value={form.progress_rating || '5'} onChange={handleChange} />
            <TextArea
              label="What changed since last week? *"
              name="progress_notes"
              value={form.progress_notes}
              onChange={handleChange}
              rows={4}
              placeholder="Shape, strength, clothes fit, energy, anything you notice in the mirror..."
              required
            />
            <PhotoCompareStrip
              previous={previousPhotos}
              current={{ label: 'This week', front: null, side: null, back: null }}
              currentPreviewUrls={photoPreviews}
            />
            <p style={{ margin: `${spacing[3]}px 0 0`, fontSize: 13, color: colors.textMuted }}>
              {photosOptional
                ? 'You can add photos in the next step to finish the side-by-side compare — or skip them.'
                : 'Add this week’s photos in the next step to finish the side-by-side compare.'}
            </p>
          </Card>
        )}

        {currentSection === 'photos' && (
          <Card variant="elevated">
            <h2 style={sectionTitle}>Progress Photos</h2>
            <p style={{ margin: '0 0 16px', fontSize: 14, color: colors.textMuted }}>
              {photosOptional
                ? 'Photos are optional for female clients — you can submit without them. Uploading front, side, and back still helps your coach track progress.'
                : 'Front, side, and back photos are required — compare with last week below.'}
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: spacing[3] }}>
              {(['front', 'side', 'back'] as PhotoKey[]).map((key) => (
                <PhotoSourceControl
                  key={key}
                  label={key.charAt(0).toUpperCase() + key.slice(1)}
                  required={!photosOptional}
                  onFiles={handlePhoto(key)}
                  selectedText={photos[key]?.name}
                />
              ))}
            </div>
            <div style={{ marginTop: spacing[4] }}>
              <PhotoSourceControl
                label="Optional extra photos"
                multiple
                onFiles={handleExtraPhotos}
                selectedText={extraPhotos.length > 0 ? `${extraPhotos.length} extra photo(s) selected` : undefined}
              />
            </div>
            <PhotoCompareStrip
              previous={previousPhotos}
              current={{ label: 'This week', front: null, side: null, back: null }}
              currentPreviewUrls={photoPreviews}
            />
          </Card>
        )}
        </SlideTransition>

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
          {sectionIndex > 0 && (
            <Button type="button" variant="secondary" onClick={goPrev} style={{ flex: 1 }}>Back</Button>
          )}
          {sectionIndex < SECTIONS.length - 1 ? (
            <Button type="button" onClick={goNext} style={{ flex: 2 }}>
              Continue <ChevronRight size={18} />
            </Button>
          ) : (
            <Button type="submit" loading={submitting} fullWidth style={{ flex: 2 }}>
              Submit check-in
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
  title: string
  hint: string
  options: readonly { value: string; label: string }[]
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div style={{ marginTop: spacing[4] }}>
      <p style={{ margin: '0 0 6px', fontSize: 14, fontWeight: 700, color: colors.textPrimary }}>{title}</p>
      <p style={{ margin: '0 0 10px', fontSize: 13, color: colors.textMuted }}>{hint}</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {options.map((option) => {
          const selected = value === option.value
          return (
            <button
              key={option.value}
              type="button"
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

const sectionTitle: React.CSSProperties = {
  margin: '0 0 16px',
  fontSize: 18,
  fontWeight: 700,
  color: colors.textPrimary,
};
