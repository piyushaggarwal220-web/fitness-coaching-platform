'use client';

import { useEffect, useRef, useState, type ChangeEvent, type CSSProperties, type FormEvent } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useRouter } from 'next/navigation';
import { ClientShell } from '@/components/ui/ClientShell';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Slider, TextArea } from '@/components/ui/Input';
import { INITIAL_MID_WEEK_FORM, validateMidWeekForm } from '@/lib/checkin';
import { getCheckinUnavailableReason, isCheckinAvailableToday } from '@/lib/checkin-schedule';
import { brandTitle } from '@/lib/brand';
import { shouldBypassCheckinScheduleClient } from '@/lib/config';
import { DevelopmentModeBadge } from '@/components/dev/DevelopmentModeBadge';
import { readApiJson } from '@/lib/api-response';
import { authenticateClient } from '@/lib/onboarding';
import { PUBLIC_DEMO_READ_ONLY_MESSAGE, isPublicDemoEmail } from '@/lib/public-demo';
import { mobileStyles } from '@/lib/mobile-styles';
import { clientColors as colors, spacing } from '@/lib/design-tokens';
import { SuccessState } from '@/components/motion';
import { clientChatNavLabel } from '@/lib/coach-routing';
import { coachIdHasClientChat } from '@/lib/coach-service';
import type { Checkin, MidWeekCheckinFormData, OnboardingProfile } from '@/types/database';

const supabase = createClient();

export default function MidWeekCheckinPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<OnboardingProfile | null>(null);
  const [checkins, setCheckins] = useState<Pick<Checkin, 'checkin_type' | 'coaching_week'>[]>([]);
  const [form, setForm] = useState<MidWeekCheckinFormData>(INITIAL_MID_WEEK_FORM);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const errorRef = useRef<HTMLDivElement | null>(null);
  const [success, setSuccess] = useState('');
  const [available, setAvailable] = useState(false);
  const [unavailableReason, setUnavailableReason] = useState('');

  useEffect(() => {
    const init = async () => {
      const result = await authenticateClient(supabase, router, { requireOnboarding: true, requirePayment: true });
      if (!result) {
        setLoading(false);
        return;
      }
      setProfile(result.profile);
      if (isPublicDemoEmail(result.user.email ?? result.profile?.email)) {
        setAvailable(false);
        setUnavailableReason(PUBLIC_DEMO_READ_ONLY_MESSAGE);
        setLoading(false);
        return;
      }

      const { data } = await supabase
        .from('checkins')
        .select('checkin_type, coaching_week')
        .eq('client_id', result.user.id);

      const rows = (data ?? []) as Pick<Checkin, 'checkin_type' | 'coaching_week'>[];
      setCheckins(rows);

      const scheduleStartedAt = result.profile?.checkin_schedule_started_at;
      const bypassSchedule = shouldBypassCheckinScheduleClient();
      const isAvailable = isCheckinAvailableToday(scheduleStartedAt, 'mid_week', rows, new Date(), { bypassSchedule });
      setAvailable(isAvailable);
      if (!isAvailable) {
        const reason = getCheckinUnavailableReason(scheduleStartedAt, 'mid_week', rows, new Date());
        setUnavailableReason(
          reason === 'plan_not_delivered'
            ? 'Your check-in schedule starts when your first plan arrives.'
            : reason === 'window_closed'
              ? 'This Day 3 check-in window has closed (48 hours). Please wait for your next scheduled check-in.'
            : reason === 'already_submitted'
              ? 'You already submitted this Day 3 check-in.'
              : 'Your Day 3 check-in is not available yet. Check your dashboard for the next scheduled check-in.'
        );
      }

      setLoading(false);
    };
    init();
  }, [router]);

  const handleChange = (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setForm({ ...form, [e.target.name]: e.target.value });
    setError('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const validationError = validateMidWeekForm(form);
    if (validationError) {
      setError(validationError);
      requestAnimationFrame(() => errorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
      return;
    }

    setSubmitting(true);
    setError('');
    setSuccess('');

    try {
      const submitBody = JSON.stringify({
        checkinType: 'mid_week',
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
        adherence_wins: form.adherence_wins.trim(),
        adherence_struggles: form.adherence_struggles.trim(),
        pain_injuries: form.pain_injuries || null,
        questions_for_coach: form.questions_for_coach || null,
        additional_comments: form.additional_comments || null,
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
        await new Promise((r) => setTimeout(r, 800))
        try {
          res = await postSubmit()
        } catch (retryErr) {
          const msg = retryErr instanceof Error ? retryErr.message : String(retryErr)
          if (/failed to fetch|networkerror|load failed|network request failed/i.test(msg)) {
            throw new Error(
              'Connection dropped while saving your check-in. Check your signal and tap Submit again.'
            )
          }
          throw retryErr
        }
      }

      const parsed = await readApiJson<{ success?: boolean; error?: string }>(res)
      if (!parsed.ok) throw new Error(parsed.error)

      setSuccess(
        coachIdHasClientChat(profile?.coach_id)
          ? `Day 3 check-in submitted! ${clientChatNavLabel(profile)} replies within 30 minutes. Your plan stays the same until the next weekly update.`
          : 'Day 3 check-in submitted! You’ll get a notification within 30 minutes. Your plan stays the same until the next weekly update.'
      );
      setForm(INITIAL_MID_WEEK_FORM);
      setTimeout(() => router.push('/dashboard'), 1800);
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
        <h1 style={styles.title}>{brandTitle('Mid-Week Check-In')}</h1>
        <div style={styles.infoBox}>
          {unavailableReason || 'Your Day 3 check-in is not available.'}
        </div>
        <Button fullWidth onClick={() => router.push('/dashboard')}>Back to dashboard</Button>
      </ClientShell>
    );
  }

  return (
    <ClientShell title="Check-In" hideBottomNav>
        {devMode && <DevelopmentModeBadge />}
        <h1 style={styles.title}>{brandTitle('Mid-Week Check-In')}</h1>
        <p style={styles.subtitle}>Day 3 adherence check — how well are you sticking to the plan?</p>

        {error && <div ref={errorRef} style={styles.error}>{error}</div>}
        {success && <SuccessState message={success} />}

        <form onSubmit={handleSubmit}>
          <Card variant="elevated">
            <h2 style={styles.sectionTitle}>Adherence this week (1–10)</h2>
            <Slider label="Diet adherence" name="diet_adherence" value={form.diet_adherence || '5'} onChange={handleChange} />
            <Slider label="Workout adherence" name="workout_adherence" value={form.workout_adherence || '5'} onChange={handleChange} />
            <h3 style={{ margin: '8px 0 4px', fontSize: 15, fontWeight: 700 }}>Days you stuck to the plan (out of 3)</h3>
            <p style={{ margin: '0 0 8px', fontSize: 13, color: colors.textMuted }}>
              Count full days since your last weekly check-in. Tips on the next plan use this.
            </p>
            <Slider label="Diet days followed" name="days_followed_diet" value={form.days_followed_diet || '2'} onChange={handleChange} min={0} max={3} />
            <Slider label="Training days completed" name="days_followed_workout" value={form.days_followed_workout || '2'} onChange={handleChange} min={0} max={3} />
            <Slider label="Sleep days on target" name="days_followed_sleep" value={form.days_followed_sleep || '2'} onChange={handleChange} min={0} max={3} />
            <Slider label="Water days on target" name="days_followed_water" value={form.days_followed_water || '2'} onChange={handleChange} min={0} max={3} />
            <Slider label="Steps days on target" name="days_followed_steps" value={form.days_followed_steps || '2'} onChange={handleChange} min={0} max={3} />
            <Slider label="Energy" name="energy_level" value={form.energy_level || '5'} onChange={handleChange} />
            <Slider label="Sleep quality" name="sleep_quality" value={form.sleep_quality || '5'} onChange={handleChange} />
            <Slider label="Stress" name="stress_level" value={form.stress_level || '5'} onChange={handleChange} />
            <Slider label="Hunger" name="hunger_level" value={form.hunger_level || '5'} onChange={handleChange} />
          </Card>

          <Card variant="elevated">
            <h2 style={styles.sectionTitle}>Adherence details</h2>
            <TextArea
              label="What’s helping you stick to the plan? *"
              name="adherence_wins"
              value={form.adherence_wins}
              onChange={handleChange}
              rows={3}
              placeholder="e.g. Meal prep on Sunday, morning gym slot, coach accountability..."
              required
            />
            <TextArea
              label="Where did adherence slip? *"
              name="adherence_struggles"
              value={form.adherence_struggles}
              onChange={handleChange}
              rows={3}
              placeholder="e.g. Missed 1 workout, late-night snacking, skipped steps..."
              required
            />
            <TextArea label="Any pain or injuries?" name="pain_injuries" value={form.pain_injuries} onChange={handleChange} rows={3} placeholder="Describe any pain, soreness, or injuries..." />
            <TextArea label="Any questions for your coach?" name="questions_for_coach" value={form.questions_for_coach} onChange={handleChange} rows={3} placeholder="Questions for your coach..." />
            <TextArea label="Additional comments" name="additional_comments" value={form.additional_comments} onChange={handleChange} rows={3} placeholder="Anything else your coach should know..." />
          </Card>

          <Button type="submit" loading={submitting} fullWidth>Submit Day 3 check-in</Button>
        </form>
    </ClientShell>
  );
}

const styles: Record<string, CSSProperties> = {
  loading: mobileStyles.loading,
  container: { paddingBottom: 80 },
  title: { margin: 0, fontSize: 28, fontWeight: 800, color: colors.textPrimary, letterSpacing: '-0.02em' },
  subtitle: mobileStyles.subtitle,
  form: { marginBottom: spacing[4] },
  section: { marginBottom: spacing[4] },
  sectionTitle: { margin: '0 0 16px 0', fontSize: 18, fontWeight: 700, color: colors.textPrimary },
  field: { marginBottom: spacing[3] },
  label: { display: 'block', marginBottom: 6, fontWeight: 500, fontSize: 14, color: colors.textSecondary },
  error: mobileStyles.error,
  success: mobileStyles.success,
  infoBox: mobileStyles.info,
};
