'use client';

import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { createClient } from '@/lib/supabase/client';
import { checkinSplitPreferenceLabel } from '@/lib/ai/workout-split'
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { CoachShell } from '@/components/ui/CoachShell';
import { coachPageStyles } from '@/lib/coach-page-styles';
import { colors } from '@/lib/coach-theme';
import { requireCoach } from '@/lib/coach-session';
import {
  CHECKIN_PHOTO_BUCKET,
  formatCheckinDate,
  formatWaistChange,
  formatWeightChange,
  parseCoachResponse,
  parseDietPrefsFromNotes,
  serializeCoachResponse,
} from '@/lib/checkin';
import {
  getCheckinReplyTiming,
  getCoachReplyWaitMessage,
  type CheckinReplyTiming,
} from '@/lib/checkin-reply-timing';
import { getCheckinTypeLabel } from '@/lib/checkin-schedule';
import { formatFitnessGoal } from '@/lib/coach-utils';
import { shouldBypassCheckinScheduleClient } from '@/lib/config';
import { MidWeekAnalysisPanel } from '@/components/coach/ai-actions/MidWeekAnalysisPanel';
import { WeeklyCoachingPanel } from '@/components/coach/ai-actions/WeeklyCoachingPanel';
import { PhotoGalleryViewer, type GalleryPhoto } from '@/components/journey/PhotoGalleryViewer';
import { StorageImage } from '@/components/ui/StorageImage';
import type { Checkin, CheckinWithClient, CoachCheckinResponse } from '@/types/database';

const supabase = createClient();

export default function CoachCheckinDetailPage() {
  const router = useRouter();
  const params = useParams();
  const checkinId = typeof params.id === 'string' ? params.id : '';

  const [checkin, setCheckin] = useState<CheckinWithClient | null>(null);
  const [midweek, setMidweek] = useState<Checkin | null>(null);
  const [previous, setPrevious] = useState<Checkin | null>(null);
  const [clientProfile, setClientProfile] = useState<{ fitness_goal: string | null; age: string | number | null } | null>(null);
  const [response, setResponse] = useState<CoachCheckinResponse>({ feedback: '', action_items: '' });
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [gallery, setGallery] = useState<{ photos: GalleryPhoto[]; index: number } | null>(null);
  const [replyTiming, setReplyTiming] = useState<CheckinReplyTiming | null>(null);
  const bypassReplyWait = shouldBypassCheckinScheduleClient();

  useEffect(() => {
    const load = async () => {
      const coachData = await requireCoach(supabase, router);
      if (!coachData) return;

      const { data: checkinData, error: checkinError } = await supabase
        .from('checkins')
        .select('*, profiles:client_id(name, email)')
        .eq('id', checkinId)
        .eq('coach_id', coachData.id)
        .single();

      if (checkinError || !checkinData) {
        setError('Check-in not found or not assigned to you.');
        setLoading(false);
        return;
      }

      const record = checkinData as CheckinWithClient;
      setCheckin(record);
      setResponse(parseCoachResponse(record.coach_response));

      const { data: profileData } = await supabase
        .from('profiles')
        .select('fitness_goal, age')
        .eq('id', record.client_id)
        .single();

      setClientProfile(profileData);

      if (record.checkin_type === 'weekly' && record.coaching_week != null) {
        const { data: midweekRow } = await supabase
          .from('checkins')
          .select('*')
          .eq('client_id', record.client_id)
          .eq('checkin_type', 'mid_week')
          .eq('coaching_week', record.coaching_week)
          .order('submitted_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        setMidweek((midweekRow as Checkin | null) ?? null);
      } else {
        setMidweek(null);
      }

      const { data: prevData } = await supabase
        .from('checkins')
        .select('*')
        .eq('client_id', record.client_id)
        .lt('submitted_at', record.submitted_at)
        .order('submitted_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      setPrevious(prevData);
      setLoading(false);
    };

    load();
  }, [checkinId, router]);

  useEffect(() => {
    if (!checkin?.submitted_at) {
      setReplyTiming(null)
      return
    }
    setReplyTiming(getCheckinReplyTiming(checkin.submitted_at))
    if (bypassReplyWait || checkin.reviewed) return
    const id = window.setInterval(() => {
      setReplyTiming(getCheckinReplyTiming(checkin.submitted_at))
    }, 30_000)
    return () => window.clearInterval(id)
  }, [checkin?.submitted_at, checkin?.reviewed, bypassReplyWait]);

  if (!checkinId) {
    return (
      <CoachShell narrow>
        <Link href="/coach/checkins" style={styles.backLink}>← Back to check-ins</Link>
        <div style={styles.errorBox}>Invalid check-in ID.</div>
      </CoachShell>
    );
  }

  const handleSubmitReview = async (e: FormEvent) => {
    e.preventDefault();
    if (!checkin || !response.feedback.trim()) {
      setError('Feedback is required before marking as reviewed.');
      return;
    }

    const canSendNow = bypassReplyWait || replyTiming?.canSend !== false
    if (!canSendNow && replyTiming) {
      setError(getCoachReplyWaitMessage(replyTiming));
      return;
    }

    setSubmitting(true);
    setError('');
    setSuccess('');

    const res = await fetch('/api/coach/checkin/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        checkinId: checkin.id,
        feedback: response.feedback,
        action_items: response.action_items,
      }),
    });

    const payload = (await res.json().catch(() => null)) as {
      ok?: boolean
      error?: string
      reviewedAt?: string
    } | null;

    if (!res.ok || !payload?.ok) {
      setError(payload?.error ?? 'Failed to save review.');
      setSubmitting(false);
      return;
    }

    setSuccess('Check-in marked as reviewed. Feedback sent to client chat.');
    setCheckin({
      ...checkin,
      reviewed: true,
      reviewed_at: payload.reviewedAt ?? new Date().toISOString(),
      coach_response: serializeCoachResponse(response),
    });
    setSubmitting(false);
  };

  if (loading) {
    return <CoachShell loading narrow />;
  }

  if (error && !checkin) {
    return (
      <CoachShell narrow>
        <Link href="/coach/checkins" style={styles.backLink}>← Back to check-ins</Link>
        <div style={styles.errorBox}>{error}</div>
      </CoachShell>
    );
  }

  if (!checkin) return null;

  const isWeekly = checkin.checkin_type === 'weekly';
  const extraPhotos = Array.isArray(checkin.extra_photos) ? checkin.extra_photos : [];
  const progressGallery: GalleryPhoto[] = [
    checkin.progress_photo_front
      ? { url: checkin.progress_photo_front, label: 'Front', bucket: CHECKIN_PHOTO_BUCKET }
      : null,
    checkin.progress_photo_side
      ? { url: checkin.progress_photo_side, label: 'Side', bucket: CHECKIN_PHOTO_BUCKET }
      : null,
    checkin.progress_photo_back
      ? { url: checkin.progress_photo_back, label: 'Back', bucket: CHECKIN_PHOTO_BUCKET }
      : null,
    ...extraPhotos.map((url, i) => ({
      url,
      label: `Extra ${i + 1}`,
      bucket: CHECKIN_PHOTO_BUCKET,
    })),
  ].filter((photo): photo is NonNullable<typeof photo> => Boolean(photo))

  const openProgressPhoto = (url: string, previewUrl?: string) => {
    const index = progressGallery.findIndex((photo) => photo.url === url)
    if (index < 0) return
    const photos = progressGallery.map((photo, i) =>
      i === index && previewUrl ? { ...photo, previewUrl } : photo
    )
    setGallery({ photos, index })
  }
  return (
    <CoachShell narrow>
        <Link href="/coach/checkins" style={styles.backLink}>← Back to check-ins</Link>

        <div style={styles.header}>
          <h1 style={styles.title}>{checkin.profiles?.name || checkin.profiles?.email || 'Client check-in'}</h1>
          <p style={styles.subtitle}>
            {getCheckinTypeLabel(checkin.checkin_type)}
            {checkin.coaching_week ? ` · Week ${checkin.coaching_week}` : ''}
            {' · '}Submitted {formatCheckinDate(checkin.submitted_at)}
          </p>
          <Link href={`/coach/chat?clientId=${checkin.client_id}`} style={styles.chatLink}>
            Reply in chat →
          </Link>
          {isWeekly && midweek && (
            <div style={{ marginTop: 12, padding: 12, borderRadius: 10, background: colors.bgElevated, border: `1px solid ${colors.borderSubtle}`, color: colors.textPrimary }}>
              <p style={{ margin: 0, fontWeight: 700 }}>Mid-week check-in, same week</p>
              {[
                midweek.weight != null ? `Weight: ${midweek.weight} kg` : '',
                midweek.questions_for_coach ? `Questions: ${midweek.questions_for_coach}` : '',
                midweek.progress_notes ? `Notes: ${midweek.progress_notes}` : '',
                midweek.adherence_wins ? `Going well: ${midweek.adherence_wins}` : '',
                midweek.adherence_struggles ? `Hard parts: ${midweek.adherence_struggles}` : '',
                midweek.pain_injuries ? `Pain: ${midweek.pain_injuries}` : '',
              ].filter(Boolean).map((line) => (
                <p key={line} style={{ margin: '6px 0 0', fontSize: 14, lineHeight: 1.45, color: colors.textSecondary }}>{line}</p>
              ))}
              {!midweek.weight && !midweek.questions_for_coach && !midweek.progress_notes && !midweek.adherence_wins && !midweek.adherence_struggles && !midweek.pain_injuries && (
                <p style={{ margin: '6px 0 0', fontSize: 14, color: colors.textSecondary }}>Submitted, with no written notes.</p>
              )}
            </div>
          )}
          {isWeekly && (
            <a href={`/api/checkin/weekly-report?checkinId=${checkin.id}`} style={styles.chatLink}>
              Download week Excel →
            </a>
          )}
        </div>

        {error && <div style={styles.error}>{error}</div>}
        {success && <div style={styles.success}>{success}</div>}

        {!isWeekly && (
          <section style={styles.card}>
            <MidWeekAnalysisPanel
              checkinId={checkin.id}
              submittedAt={checkin.submitted_at}
              reviewed={checkin.reviewed}
              onReplyReady={(reply) => {
                setResponse((prev) =>
                  prev.feedback.trim() ? prev : { ...prev, feedback: reply }
                )
              }}
              onSent={({ reviewedAt, feedback }) => {
                setResponse((prev) => ({ ...prev, feedback }))
                setCheckin((prev) =>
                  prev
                    ? {
                        ...prev,
                        reviewed: true,
                        reviewed_at: reviewedAt,
                        coach_response: serializeCoachResponse({
                          feedback,
                          action_items: '',
                        }),
                      }
                    : prev
                )
                setSuccess('Reply sent to client chat.')
              }}
            />
          </section>
        )}

        <div style={styles.grid}>
          <section style={styles.card}>
            <h2 style={styles.cardTitle}>Client info</h2>
            <InfoRow label="Name" value={checkin.profiles?.name || '—'} />
            <InfoRow label="Email" value={checkin.profiles?.email || '—'} />
            <InfoRow label="Goal" value={formatFitnessGoal(clientProfile?.fitness_goal)} />
            <InfoRow label="Age" value={clientProfile?.age != null ? String(clientProfile.age) : '—'} />
          </section>

          {isWeekly && (
            <section style={styles.card}>
              <h2 style={styles.cardTitle}>Measurements</h2>
              <InfoRow label="Weight" value={formatWeightChange(checkin.weight, previous?.weight ?? null)} />
              <InfoRow label="Chest" value={formatWaistChange(checkin.chest, previous?.chest ?? null)} />
              <InfoRow label="Thigh" value={formatWaistChange(checkin.thigh, previous?.thigh ?? null)} />
              <InfoRow
                label="Belly (navel)"
                value={formatWaistChange(checkin.navel ?? checkin.waist, previous?.navel ?? previous?.waist ?? null)}
              />
              {checkin.plan_version != null && (
                <InfoRow label="Plan version" value={`v${checkin.plan_version}`} />
              )}
            </section>
          )}

          <section style={styles.card}>
            <h2 style={styles.cardTitle}>Scores (1–10)</h2>
            <InfoRow label="Diet adherence" value={String(checkin.diet_adherence ?? checkin.adherence_score ?? '—')} />
            <InfoRow label="Workout adherence" value={String(checkin.workout_adherence ?? checkin.training_performance ?? '—')} />
            <InfoRow label="Energy" value={String(checkin.energy_level ?? '—')} />
            <InfoRow label="Sleep" value={String(checkin.sleep_quality ?? '—')} />
            <InfoRow label="Stress" value={String(checkin.stress_level ?? '—')} />
            <InfoRow label="Hunger" value={String(checkin.hunger_level ?? '—')} />
            {isWeekly && <InfoRow label="Motivation" value={String(checkin.motivation_level ?? '—')} />}
            {isWeekly && <InfoRow label="Progress" value={String(checkin.progress_rating ?? '—')} />}
          </section>
        </div>

        {!isWeekly && checkin.adherence_wins && (
          <section style={styles.card}>
            <h2 style={styles.cardTitle}>Adherence wins</h2>
            <p style={styles.notes}>{checkin.adherence_wins}</p>
          </section>
        )}

        {!isWeekly && checkin.adherence_struggles && (
          <section style={styles.card}>
            <h2 style={styles.cardTitle}>Adherence slips</h2>
            <p style={styles.notes}>{checkin.adherence_struggles}</p>
          </section>
        )}

        {isWeekly && checkin.progress_notes && (
          <section style={styles.card}>
            <h2 style={styles.cardTitle}>Progress notes</h2>
            <p style={styles.notes}>{checkin.progress_notes}</p>
          </section>
        )}

        {isWeekly && (
          <section style={styles.card}>
            <h2 style={styles.cardTitle}>Workout split preference</h2>
            <p style={styles.notes}>{checkinSplitPreferenceLabel(checkin.workout_split_preference)}</p>
          </section>
        )}

        {isWeekly && typeof checkin.wants_plan_update === 'boolean' && (
          <section style={styles.card}>
            <h2 style={styles.cardTitle}>New plan this week</h2>
            <p style={styles.notes}>
              {checkin.wants_plan_update
                ? 'Asked for a new plan on the Sunday check-in.'
                : 'Chose to keep the current plan.'}
            </p>
          </section>
        )}

        {isWeekly && (() => {
          const prefs = parseDietPrefsFromNotes(checkin.notes)
          if (!prefs.diet_plan_preference && !prefs.diet_day_pattern) return null
          return (
            <section style={styles.card}>
              <h2 style={styles.cardTitle}>Diet preference this week</h2>
              {prefs.diet_plan_preference ? (
                <InfoRow
                  label="Keep or change"
                  value={
                    prefs.diet_plan_preference === 'keep'
                      ? 'Keep this diet'
                      : prefs.diet_plan_preference === 'change'
                        ? 'Change the diet / plan'
                        : prefs.diet_plan_preference
                  }
                />
              ) : null}
              {prefs.diet_day_pattern ? (
                <InfoRow label="Day pattern" value={prefs.diet_day_pattern} />
              ) : null}
              {prefs.diet_same_days.length > 0 ? (
                <InfoRow label="Same meal days" value={prefs.diet_same_days.join(', ')} />
              ) : null}
              {prefs.diet_different_days.length > 0 ? (
                <InfoRow label="Different meal days" value={prefs.diet_different_days.join(', ')} />
              ) : null}
            </section>
          )
        })()}

        {checkin.pain_injuries && (
          <section style={styles.card}>
            <h2 style={styles.cardTitle}>Pain / injuries</h2>
            <p style={styles.notes}>{checkin.pain_injuries}</p>
          </section>
        )}

        {checkin.questions_for_coach && (
          <section style={styles.card}>
            <h2 style={styles.cardTitle}>Questions for coach</h2>
            <p style={styles.notes}>{checkin.questions_for_coach}</p>
          </section>
        )}

        {isWeekly && checkin.digestion && (
          <section style={styles.card}>
            <h2 style={styles.cardTitle}>Digestion</h2>
            <p style={styles.notes}>{checkin.digestion}</p>
          </section>
        )}

        {isWeekly && checkin.cardio_completed && (
          <section style={styles.card}>
            <h2 style={styles.cardTitle}>Cardio completed</h2>
            <p style={styles.notes}>{checkin.cardio_completed}</p>
          </section>
        )}

        {checkin.notes && (
          <section style={styles.card}>
            <h2 style={styles.cardTitle}>{isWeekly ? 'Additional notes' : 'Additional comments'}</h2>
            <p style={styles.notes}>{checkin.notes}</p>
          </section>
        )}

        {isWeekly && (
          <section style={styles.card}>
            <h2 style={styles.cardTitle}>Progress photos</h2>
            <div style={styles.photoGrid}>
              <Photo
                label="Front"
                url={checkin.progress_photo_front}
                onOpen={openProgressPhoto}
              />
              <Photo
                label="Side"
                url={checkin.progress_photo_side}
                onOpen={openProgressPhoto}
              />
              <Photo
                label="Back"
                url={checkin.progress_photo_back}
                onOpen={openProgressPhoto}
              />
            </div>
            {extraPhotos.length > 0 && (
              <div style={{ marginTop: 16 }}>
                <h3 style={{ fontSize: 14, marginBottom: 8 }}>Extra photos</h3>
                <div style={styles.photoGrid}>
                  {extraPhotos.map((url, i) => (
                    <Photo
                      key={i}
                      label={`Extra ${i + 1}`}
                      url={url}
                      onOpen={openProgressPhoto}
                    />
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {isWeekly && (
          <section style={styles.card}>
            <WeeklyCoachingPanel
              clientId={checkin.client_id}
              checkinId={checkin.id}
              coachId={checkin.coach_id}
              coachingWeek={checkin.coaching_week}
              checkinSubmittedAt={checkin.submitted_at}
            />
          </section>
        )}

        {/* Mid-week: only MidWeekAnalysisPanel sends (avoids duplicate Mark as reviewed). */}
        {isWeekly && (
          <section style={styles.card}>
            <h2 style={styles.cardTitle}>Coach review</h2>
            {checkin.reviewed && (
              <p style={styles.reviewedBadge}>Reviewed {formatCheckinDate(checkin.reviewed_at)}</p>
            )}
            {!checkin.reviewed && replyTiming && (
              <p
                style={{
                  margin: '0 0 12px',
                  fontSize: 13,
                  color:
                    bypassReplyWait || replyTiming.canSend ? colors.success : colors.warning,
                  lineHeight: 1.4,
                }}
              >
                {getCoachReplyWaitMessage(replyTiming)}
              </p>
            )}
            <form onSubmit={handleSubmitReview}>
              <div style={styles.field}>
                <label style={styles.label}>Feedback *</label>
                <textarea
                  value={response.feedback}
                  onChange={(e) => setResponse({ ...response, feedback: e.target.value })}
                  rows={4}
                  style={styles.textarea}
                  placeholder="Overall feedback for the client..."
                  required
                />
              </div>
              <div style={styles.field}>
                <label style={styles.label}>Action items</label>
                <textarea
                  value={response.action_items}
                  onChange={(e) => setResponse({ ...response, action_items: e.target.value })}
                  rows={3}
                  style={styles.textarea}
                  placeholder="Specific changes for next week..."
                />
              </div>
              {!checkin.reviewed && (
                <button
                  type="submit"
                  disabled={
                    submitting ||
                    (!bypassReplyWait && replyTiming !== null && !replyTiming.canSend)
                  }
                  style={{
                    ...styles.submitBtn,
                    opacity:
                      submitting ||
                      (!bypassReplyWait && replyTiming !== null && !replyTiming.canSend)
                        ? 0.55
                        : 1,
                  }}
                >
                  {submitting
                    ? 'Saving...'
                    : !bypassReplyWait && replyTiming !== null && !replyTiming.canSend
                      ? 'Send locked until min wait'
                      : 'Mark as reviewed'}
                </button>
              )}
            </form>
          </section>
        )}
      {gallery ? (
        <PhotoGalleryViewer
          photos={gallery.photos}
          initialIndex={gallery.index}
          bucket={CHECKIN_PHOTO_BUCKET}
          meta={{
            weekNumber: checkin.coaching_week,
            date: checkin.submitted_at,
            weight: typeof checkin.weight === 'number' ? checkin.weight : checkin.weight ? Number(checkin.weight) : null,
          }}
          onClose={() => setGallery(null)}
        />
      ) : null}
    </CoachShell>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div style={styles.infoRow}>
      <span style={styles.infoLabel}>{label}</span>
      <span style={styles.infoValue}>{value}</span>
    </div>
  );
}

function Photo({
  label,
  url,
  onOpen,
}: {
  label: string
  url: string | null
  onOpen: (url: string, previewUrl?: string) => void
}) {
  return (
    <div style={styles.photoWrap}>
      <span style={styles.photoLabel}>{label}</span>
      {url ? (
        <button
          type="button"
          onClick={(e) => {
            const img = e.currentTarget.querySelector('img')
            const previewUrl = img?.currentSrc || img?.src || undefined
            onOpen(url, previewUrl)
          }}
          style={{
            display: 'block',
            width: '100%',
            padding: 0,
            border: 'none',
            background: 'none',
            cursor: 'zoom-in',
          }}
          aria-label={`Open ${label} photo`}
        >
          <StorageImage
            bucket={CHECKIN_PHOTO_BUCKET}
            src={url}
            alt={`${label} progress`}
            style={styles.photo}
          />
        </button>
      ) : (
        <div style={styles.noPhoto}>No photo</div>
      )}
    </div>
  )
}

const styles: Record<string, CSSProperties> = {
  ...coachPageStyles,
  container: coachPageStyles.containerNarrow,
  backLink: coachPageStyles.backLink,
  header: coachPageStyles.header,
  title: coachPageStyles.title,
  subtitle: coachPageStyles.subtitle,
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16, marginBottom: 16 },
  card: coachPageStyles.card,
  cardTitle: { margin: '0 0 16px 0', fontSize: 18, fontWeight: 700, color: colors.textPrimary },
  infoRow: coachPageStyles.metaItem,
  infoLabel: coachPageStyles.metaLabel,
  infoValue: { fontSize: 15, fontWeight: 500, color: colors.textPrimary },
  notes: { margin: 0, lineHeight: 1.6, color: colors.textSecondary },
  photoGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16 },
  photoWrap: { display: 'flex', flexDirection: 'column', gap: 8 },
  photoLabel: { fontSize: 13, fontWeight: 600, color: colors.textSecondary },
  photo: { width: '100%', borderRadius: 12, objectFit: 'cover', aspectRatio: '3/4', backgroundColor: colors.bgElevated },
  noPhoto: { padding: 40, textAlign: 'center', backgroundColor: colors.bgElevated, borderRadius: 12, color: colors.textMuted },
  field: { marginBottom: 16 },
  label: coachPageStyles.label,
  textarea: coachPageStyles.textarea,
  submitBtn: coachPageStyles.primaryBtn,
  reviewedBadge: { color: colors.success, backgroundColor: colors.successMuted, display: 'inline-block', padding: '6px 12px', borderRadius: 8, fontSize: 13, marginBottom: 16, fontWeight: 600 },
  error: coachPageStyles.error,
  success: coachPageStyles.success,
  errorBox: { ...coachPageStyles.card, borderColor: colors.danger },
  chatLink: {
    display: 'inline-block',
    marginTop: 12,
    fontSize: 14,
    fontWeight: 600,
    color: colors.accent,
    textDecoration: 'none',
  },
};
