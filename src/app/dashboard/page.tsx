'use client';

import { useEffect, useState } from 'react';
import { type User } from '@supabase/supabase-js';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  ChevronDown,
  ClipboardList,
  Dumbbell,
} from 'lucide-react';
import { ClientShell } from '@/components/ui/ClientShell';
import { Card } from '@/components/ui/Card';
import { formatCheckinDate } from '@/lib/checkin';
import {
  formatCoachingDateTime,
  getClientCheckinSchedule,
  getCheckinTypeDisplayName,
  hasCoachingDayStarted,
  resolveLateWeeklyCheckin,
} from '@/lib/checkin-schedule';
import { loadWeeklyCheckinDraft } from '@/lib/checkin/draft';
import { clientFacingPlanTitle } from '@/lib/plan-metadata';
import {
  isBiweeklyPlanUpdate,
  nextAutoPlanUpdateWeek,
  offersSundayPlanChoice,
  shouldGenerateChosenWeeklyPlan,
} from '@/lib/plan-update-cadence';
import { getHomePlanCardCopy, UPDATED_PLAN_READY_WITHIN_MS, getHomePlanPhase } from '@/lib/checkin-reply-timing';
import { absentPlanCopy, clientSafePlanError, livePlanSectionDetail } from '@/lib/client-plan-presence';
import { shouldBypassCheckinScheduleClient } from '@/lib/config';
import { DevelopmentModeBadge } from '@/components/dev/DevelopmentModeBadge';
import { planGoalName } from '@/lib/payments/plan-pages';
import { isAutoDeliveryCoach } from '@/lib/coach-delivery-policy';
import { clientChatNavLabel } from '@/lib/coach-routing';
import { clientHasCoachChat } from '@/lib/coach-service';
import { INSTANT_PLAN_WINDOW_LABEL } from '@/lib/plan-delivery-window';
import { isDigitalPlanSlug } from '@/lib/payments/plans';
import { authenticateClient, getOnboardingLabel } from '@/lib/onboarding';
import { useInstantLockState } from '@/hooks/useInstantLockState';
import { SESSION_RESTORE_MESSAGE } from '@/lib/session-restore';
import { PlanCountdownCard } from '@/components/dashboard/PlanCountdown';
import { NewClientStatus } from '@/components/dashboard/NewClientStatus';
import { getNewClientStatus } from '@/lib/new-client-status';
import { PlanUpdateHome } from '@/components/dashboard/PlanUpdateHome';
import { ActiveSubscriptionCard } from '@/components/dashboard/ActiveSubscriptionCard';
import { CheckinDueBanner } from '@/components/dashboard/CheckinDueBanner';
import { MembershipRenewalBanner } from '@/components/dashboard/MembershipRenewalBanner';
import { GoalUpgradeCard } from '@/components/dashboard/GoalUpgradeCard';
import { WeeklyCallHomeCard } from '@/components/dashboard/WeeklyCallHomeCard';
import { TodayFocus } from '@/components/dashboard/TodayFocus';
import { NotificationActivationGate } from '@/components/notifications/PushNotificationActivation';
import { isPublicDemoEmail, PUBLIC_DEMO_CLIENT_NAME } from '@/lib/public-demo';
import { CHAT_AFTER_ENROLLMENT_MESSAGE } from '@/lib/chat-availability';
import { PwaInstallPrompt } from '@/components/pwa/PwaInstallPrompt';
import { getClientDashboardStatus } from '@/lib/purchase-dashboard';
import { getActiveSubscription, getMembershipRenewalPrompt } from '@/lib/subscription';
import { loadTodayTrackerView } from '@/lib/daily-tracker';
import { trackerDayCountsAsWorkout } from '@/lib/daily-tracker/week-workouts';
import { buildModuleSummaries, type TrackerModuleSummary } from '@/lib/daily-tracker/module-summaries';
import { coachingDateKeyDaysAgo } from '@/lib/checkin-schedule';
import { countVisibleClientChatUnread, SMART_COACH_READ_EVENT } from '@/lib/smart-coach-unread';
import type { TrackerCompletion } from '@/lib/daily-tracker/types';
import { createClient } from '@/lib/supabase/client';
import { clientColors as colors, spacing, typography } from '@/lib/design-tokens';
import { mobileStyles } from '@/lib/mobile-styles';
import type { Checkin, Coach, OnboardingProfile, Plan, Purchase, Workout } from '@/types/database';
import type { InitialPlanGenerationJob } from '@/lib/initial-plan-generation';

const supabase = createClient();

const DASHBOARD_PLAN_COLUMNS =
  'id, client_id, coach_id, title, phase, version, active, delivered_at, updated_at, created_at, diet_opened_at, workout_opened_at';

type ActivityItem = {
  id: string;
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  href: string;
};

type DashboardCheckin = Pick<
  Checkin,
  | 'id'
  | 'client_id'
  | 'checkin_type'
  | 'submitted_at'
  | 'coaching_week'
  | 'coaching_day'
  | 'reviewed'
  | 'wants_plan_update'
>;

export default function Dashboard() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<OnboardingProfile | null>(null);
  const [allCheckins, setAllCheckins] = useState<DashboardCheckin[]>([]);
  const [activePlan, setActivePlan] = useState<Plan | null>(null);
  const [purchase, setPurchase] = useState<Purchase | null>(null);
  const [coach, setCoach] = useState<Coach | null>(null);
  const [weekWorkouts, setWeekWorkouts] = useState(0);
  const [trackerStreak, setTrackerStreak] = useState(0);
  const [todayTrackerPercent, setTodayTrackerPercent] = useState<number | null>(null);
  const [todayModules, setTodayModules] = useState<TrackerModuleSummary[] | null>(null);
  const [trackerSubtitle, setTrackerSubtitle] = useState('Meals, workout, water & more');
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [recentActivity, setRecentActivity] = useState<ActivityItem[]>([]);
  const [profileOpen, setProfileOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [restoringSession, setRestoringSession] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [scheduleNow, setScheduleNow] = useState(() => new Date());
  const [generationJob, setGenerationJob] = useState<InitialPlanGenerationJob | null>(null);
  const { locked: instantLocked } = useInstantLockState();

  useEffect(() => {
    document.documentElement.classList.add('client-dashboard')
    return () => document.documentElement.classList.remove('client-dashboard')
  }, [])

  useEffect(() => {
    if (!user || isPublicDemoEmail(user.email) || !clientHasCoachChat(profile)) return;
    const refreshUnread = () => {
      void countVisibleClientChatUnread(supabase, user.id, profile).then(setUnreadMessages);
    };
    refreshUnread();
    const timer = window.setInterval(refreshUnread, 20_000);
    window.addEventListener(SMART_COACH_READ_EVENT, refreshUnread);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(SMART_COACH_READ_EVENT, refreshUnread);
    };
  }, [user, profile]);

  useEffect(() => {
    if (!profile?.checkin_schedule_started_at) return;
    const timer = window.setInterval(() => setScheduleNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, [profile?.checkin_schedule_started_at]);

  useEffect(() => {
    const checkUser = async () => {
      try {
        const result = await authenticateClient(supabase, router, {
          requireOnboarding: true,
          requirePayment: true,
        });
        setRestoringSession(false);
        if (!result) {
          setLoading(false);
          return;
        }

        const profileData = result.profile;

        if (result.profileError && !profileData) {
          setLoadError('Could not load your profile. Please refresh the page.');
          setLoading(false);
          return;
        }

        if (!profileData) {
          setLoadError('Your profile could not be loaded. Please refresh or log in again.');
          setLoading(false);
          return;
        }

        setUser(result.user as User);
        setProfile(profileData);

        const userId = result.user.id;
        const activity: ActivityItem[] = [];
        const coachId = profileData.coach_id;

        const [
          checkinResult,
          planResult,
          purchaseResult,
          workoutsResult,
          weekWorkoutsResult,
          coachResult,
          convResult,
          generationResult,
        ] = await Promise.all([
          supabase
            .from('checkins')
            .select('id, client_id, checkin_type, submitted_at, coaching_week, coaching_day, reviewed, wants_plan_update')
            .eq('client_id', userId)
            .order('submitted_at', { ascending: false })
            .limit(24),
          supabase
            .from('plans')
            .select(DASHBOARD_PLAN_COLUMNS)
            .eq('client_id', userId)
            .eq('active', true)
            .order('updated_at', { ascending: false })
            .limit(1)
            .maybeSingle(),
          supabase
            .from('purchases')
            .select('id, user_id, status, amount_paise, currency, created_at, plan_name, plan_slug')
            .eq('user_id', userId)
            .not('plan_slug', 'in', '(exercise_library,exercise_videos_monthly)')
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle(),
          supabase
            .from('workouts')
            .select('id, user_id, name, date, created_at, duration, calories')
            .eq('user_id', userId)
            .order('created_at', { ascending: false })
            .limit(5),
          supabase
            .from('daily_tracker_days')
            .select('log_date, completion')
            .eq('client_id', userId)
            .gte('log_date', coachingDateKeyDaysAgo(6)),
          coachId
            ? supabase.from('coaches').select('id, name, user_id, hard_cap, bio, display_photo_path').eq('id', coachId).maybeSingle()
            : Promise.resolve({ data: null, error: null }),
          isPublicDemoEmail(result.user.email) && coachId
            ? supabase.from('coach_conversations').select('unread_by_client').eq('client_id', userId).maybeSingle()
            : Promise.resolve({ data: null, error: null }),
          supabase
            .from('initial_plan_generation_jobs')
            .select('id, client_id, status, error_message, updated_at')
            .eq('client_id', userId)
            .maybeSingle(),
        ]);

        if (checkinResult.error) throw new Error(checkinResult.error.message);
        if (planResult.error) throw new Error(planResult.error.message);
        if (purchaseResult.error) throw new Error(purchaseResult.error.message);
        if (workoutsResult.error) throw new Error(workoutsResult.error.message);
        if (weekWorkoutsResult.error) throw new Error(weekWorkoutsResult.error.message);
        if (coachResult.error) throw new Error(coachResult.error.message);
        if (convResult.error) throw new Error(convResult.error.message);
        if (generationResult.error) throw new Error(generationResult.error.message);

        const checkinList = (checkinResult.data ?? []) as DashboardCheckin[];
        setAllCheckins(checkinList);
        const latestCheckin = checkinList[0] ?? null;

        if (latestCheckin) {
          activity.push({
            id: `checkin-${latestCheckin.id}`,
            icon: <ClipboardList size={18} color={colors.accent} />,
            title: `${latestCheckin.checkin_type === 'mid_week' ? 'Day 3' : 'Weekly'} check-in submitted`,
            subtitle: formatCheckinDate(latestCheckin.submitted_at),
            href: '/journey',
          });
        }

        const planData = planResult.data as Plan | null;
        setActivePlan(planData);
        setPurchase(purchaseResult.data as Purchase | null);
        const trackerWeek = (weekWorkoutsResult.data ?? []) as Array<{ completion?: TrackerCompletion | null }>;
        setWeekWorkouts(trackerWeek.filter((row) => trackerDayCountsAsWorkout(row.completion)).length);

        const workouts = (workoutsResult.data ?? []) as Workout[];
        for (const w of workouts.slice(0, 3)) {
          activity.push({
            id: `workout-${w.id}`,
            icon: <Dumbbell size={18} color={colors.accent} />,
            title: `Completed workout — ${w.name}`,
            subtitle: new Date(w.date ?? w.created_at).toLocaleString(),
            href: '/workouts',
          });
        }
        setRecentActivity(activity.slice(0, 5));

        if (coachResult.data) setCoach(coachResult.data as Coach);
        if (isPublicDemoEmail(result.user.email)) {
          setUnreadMessages((convResult.data?.unread_by_client as number) ?? 0);
        } else {
          setUnreadMessages(await countVisibleClientChatUnread(supabase, userId, profileData));
        }
        setGenerationJob(generationResult.data as InitialPlanGenerationJob | null);

        // Paint the dashboard first; tracker summary can fill in afterwards.
        setLoading(false);

        // If intake finished but gen never started / stuck / ready-but-undelivered, kick again.
        const job = generationResult.data as InitialPlanGenerationJob | null
        const needsEnsure =
          profileData.onboarding_complete &&
          !profileData.plan_delivered &&
          !planData &&
          (!job ||
            job.status === 'queued' ||
            job.status === 'failed' ||
            job.status === 'ready')
        if (needsEnsure) {
          void fetch('/api/onboarding/ensure-generation', {
            method: 'POST',
            credentials: 'include',
          })
            .then(async (res) => {
              if (!res.ok) return
              const body = (await res.json().catch(() => null)) as
                | { status?: string }
                | null
              if (!body?.status) return
              const { data: refreshed } = await supabase
                .from('initial_plan_generation_jobs')
                .select('id, client_id, status, error_message, updated_at')
                .eq('client_id', userId)
                .maybeSingle()
              if (refreshed) setGenerationJob(refreshed as InitialPlanGenerationJob)
              // Delivery may land right after ensure — refresh plan if it appeared.
              if (body.status === 'generating' || body.status === 'ready') {
                const { data: deliveredPlan } = await supabase
                  .from('plans')
                  .select(DASHBOARD_PLAN_COLUMNS)
                  .eq('client_id', userId)
                  .eq('active', true)
                  .order('updated_at', { ascending: false })
                  .limit(1)
                  .maybeSingle()
                if (deliveredPlan) {
                  setActivePlan(deliveredPlan as Plan)
                  setGenerationJob(null)
                }
              }
            })
            .catch(() => {})
        }

        if (planData) {
          void loadTodayTrackerView(supabase, userId, profileData).then(({ view }) => {
            if (!view) {
              setTodayModules([]);
              return;
            }
            setTrackerStreak(view.streak);
            setTodayTrackerPercent(view.day.overall_percent ?? 0);
            setTodayModules(buildModuleSummaries(view.day));
          });
        } else {
          setTodayModules([]);
        }
      } catch (err) {
        setLoadError(
          clientSafePlanError(err instanceof Error ? err.message : '', 'Failed to load dashboard')
        );
        setLoading(false);
      }
    };
    checkUser();
  }, [router]);

  const status = profile
    ? getClientDashboardStatus({ profile, purchase, coach, activePlan })
    : null;

  const subscription = getActiveSubscription(
    purchase,
    profile?.subscription_expires_at ?? null
  );
  const renewalPrompt = getMembershipRenewalPrompt(profile, purchase);

  const checkinScheduleBypass = shouldBypassCheckinScheduleClient();
  const coachingDayStarted = profile?.checkin_schedule_started_at
    ? hasCoachingDayStarted(profile.checkin_schedule_started_at, scheduleNow)
    : false;
  const checkinSchedule = profile?.checkin_schedule_started_at && coachingDayStarted
    ? getClientCheckinSchedule(profile.checkin_schedule_started_at, allCheckins, scheduleNow, {
        bypassSchedule: checkinScheduleBypass,
      })
    : null;
  /** Prefer schedule "next" when open; fall back to any available slot this week (e.g. weekly after mid-week missed). */
  const lateWeeklyCheckin =
    checkinSchedule && profile?.id
      ? resolveLateWeeklyCheckin(profile.checkin_schedule_started_at, allCheckins, scheduleNow, {
          clientId: profile.id,
          formOpenedAt: loadWeeklyCheckinDraft(profile.id)?.openedAt,
        })
      : null;
  const dueCheckin =
    lateWeeklyCheckin?.scheduled ??
    (checkinSchedule?.nextCheckinStatus === 'available' && checkinSchedule.nextCheckin
      ? checkinSchedule.nextCheckin
      : checkinSchedule?.weekCheckins.find((task) => task.status === 'available') ?? null);
  /**
   * The sticky banner is always shown once the schedule is anchored: the open window when a
   * check-in is due, otherwise a countdown to the next Wednesday / Sunday slot. Late-week
   * starters skip their first slots, so this is how they learn when they are actually up.
   */
  const stickyCheckin = dueCheckin ?? checkinSchedule?.nextCheckin ?? null;
  const stickyCheckinMode = dueCheckin ? 'due' : 'countdown';
  const chatReady =
    clientHasCoachChat(profile) &&
    !isPublicDemoEmail(user?.email) &&
    (Boolean(coach) || !instantLocked.ai_chat);

  const rawName = (profile?.name || user?.email?.split('@')[0] || 'there').trim()
  // Public demo is "Demo Client" — keep the full label (do not split to "Demo").
  const firstName = isPublicDemoEmail(user?.email)
    ? PUBLIC_DEMO_CLIENT_NAME
    : rawName.split(/\s+/)[0]

  const selectedGoals = profile?.onboarding_data?.goals?.selectedGoals
  const goalLabel = selectedGoals && selectedGoals.length > 0
    ? selectedGoals.map((goal) => getOnboardingLabel('fitness_goal', goal)).join(', ')
    : profile
      ? getOnboardingLabel('fitness_goal', profile.fitness_goal)
      : ''
  const contextLine = [
    goalLabel && goalLabel !== '—' ? goalLabel : null,
    activePlan
      ? clientFacingPlanTitle(activePlan.title)
      : purchase?.plan_slug
        ? planGoalName(purchase.plan_slug)
        : null,
    checkinSchedule ? `Week ${checkinSchedule.activeCoachingWeek}` : null,
  ].filter(Boolean).join(' · ')

  const latestWeekly = allCheckins.find((row) => row.checkin_type === 'weekly') ?? null
  const weeklyWeek = latestWeekly?.coaching_week
  const expectsPlanUpdate =
    typeof weeklyWeek === 'number' &&
    shouldGenerateChosenWeeklyPlan({
      planSlug: purchase?.plan_slug,
      coachingWeek: weeklyWeek,
      wantsPlanUpdate: latestWeekly?.wants_plan_update,
    })
  const weeklySubmittedMs = latestWeekly ? Date.parse(latestWeekly.submitted_at) : Number.NaN
  const planDeliveredMs = activePlan?.delivered_at ? Date.parse(activePlan.delivered_at) : Number.NaN
  const planPhase = getHomePlanPhase({
    hasActivePlan: Boolean(activePlan),
    expectsUpdate: expectsPlanUpdate,
    submittedAtMs: Number.isFinite(weeklySubmittedMs) ? weeklySubmittedMs : null,
    deliveredAtMs: Number.isFinite(planDeliveredMs) ? planDeliveredMs : null,
  })
  const coachingWeek =
    checkinSchedule?.activeCoachingWeek ??
    (typeof weeklyWeek === 'number' ? weeklyWeek : null)
  const weekForNextPlan =
    planPhase === 'delivered_for_checkin' && coachingWeek != null ? coachingWeek + 1 : coachingWeek
  const nextUpdateWeek =
    weekForNextPlan != null ? nextAutoPlanUpdateWeek(purchase?.plan_slug, weekForNextPlan) : null
  const weeklyDueNow = dueCheckin?.type === 'weekly'
  const planCard = getHomePlanCardCopy({
    phase: planPhase,
    planTitle: activePlan ? clientFacingPlanTitle(activePlan.title) : null,
    deliveredAtLabel: activePlan?.delivered_at ? formatCoachingDateTime(activePlan.delivered_at) : null,
    biweekly: isBiweeklyPlanUpdate(purchase?.plan_slug),
    sundayChoice: offersSundayPlanChoice(purchase?.plan_slug),
    nextUpdateWeek,
    weeklyDueNow,
    checkedInAt:
      latestWeekly && Number.isFinite(weeklySubmittedMs)
        ? formatCoachingDateTime(latestWeekly.submitted_at)
        : null,
    readyBy:
      Number.isFinite(weeklySubmittedMs)
        ? formatCoachingDateTime(new Date(weeklySubmittedMs + UPDATED_PLAN_READY_WITHIN_MS))
        : null,
    overdue: Number.isFinite(weeklySubmittedMs) && scheduleNow.getTime() >= weeklySubmittedMs + UPDATED_PLAN_READY_WITHIN_MS,
  })

  const upcomingCheckin = dueCheckin ?? checkinSchedule?.nextCheckin ?? null
  const nextCheckinFocus = upcomingCheckin
    ? {
        label: `${getCheckinTypeDisplayName(upcomingCheckin.type)} · Week ${upcomingCheckin.coachingWeek}`,
        detail: lateWeeklyCheckin
          ? `Still open until ${formatCoachingDateTime(lateWeeklyCheckin.closesAt)}. Submit your photos and answers.`
          : dueCheckin
          ? offersSundayPlanChoice(purchase?.plan_slug) && dueCheckin.type === 'weekly'
            ? 'Due now. On this Sunday check-in, choose a new plan or keep the one you have.'
            : dueCheckin.type === 'weekly'
              ? 'Due now. Submit photos and answers. Your updated plan is ready within 30 minutes.'
              : 'Due now. Submit your answers. A short reply follows within 30 minutes.'
          : checkinSchedule?.countdownDetailed
            ? `Opens in ${checkinSchedule.countdownDetailed}`
            : checkinSchedule?.countdownLabel
              ? `Opens in ${checkinSchedule.countdownLabel}`
              : 'Not open yet',
        href: dueCheckin ? dueCheckin.href : '/checkin',
        due: Boolean(dueCheckin),
      }
    : null

  return (
    <ClientShell
      loading={loading}
      loadingMessage={restoringSession ? SESSION_RESTORE_MESSAGE : undefined}
    >
      {loadError && (
        <div style={{ ...mobileStyles.error, marginBottom: spacing[4] }}>
          <p style={{ margin: '0 0 12px' }}>{loadError}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              minHeight: 44,
              padding: '0 16px',
              borderRadius: 12,
              border: 'none',
              background: colors.accent,
              color: colors.textInverse,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Try again
          </button>
        </div>
      )}

      {(() => {
        if (!profile) return null
        const firstWeekly = allCheckins.find((row) => row.checkin_type === 'weekly') ?? null
        const firstWeeklyMs = firstWeekly ? Date.parse(firstWeekly.submitted_at) : Number.NaN
        const deliveredMs = activePlan?.delivered_at ? Date.parse(activePlan.delivered_at) : Number.NaN
        const newClientStatus = getNewClientStatus({
          onboardingComplete: profile.onboarding_complete === true,
          planDelivered: profile.plan_delivered === true,
          hasActivePlan: Boolean(activePlan),
          dietOpened: Boolean(activePlan?.diet_opened_at),
          workoutOpened: Boolean(activePlan?.workout_opened_at),
          generationStatus: generationJob?.status ?? null,
          instantDelivery: isDigitalPlanSlug(purchase?.plan_slug) || isAutoDeliveryCoach(profile.coach_id),
          weeklyCheckinSubmitted: Boolean(firstWeekly),
          weeklyPlanDeliveredAfterCheckin:
            Number.isFinite(firstWeeklyMs) && Number.isFinite(deliveredMs) && deliveredMs >= firstWeeklyMs,
          dueCheckinType: dueCheckin?.type === 'weekly' || dueCheckin?.type === 'mid_week' ? dueCheckin.type : null,
          nextCheckinLabel: checkinSchedule?.nextCheckin
            ? `${getCheckinTypeDisplayName(checkinSchedule.nextCheckin.type)} · Week ${checkinSchedule.nextCheckin.coachingWeek}`
            : null,
          planTitle: activePlan ? clientFacingPlanTitle(activePlan.title) : null,
          coachingWeek: checkinSchedule?.activeCoachingWeek ?? null,
          todaySummary:
            todayTrackerPercent != null
              ? `${todayTrackerPercent}% of today’s tracker is done.`
              : null,
        })
        return <NewClientStatus status={newClientStatus} />
      })()}

      {stickyCheckin && !isPublicDemoEmail(user?.email) && !instantLocked.tracker && (
        <CheckinDueBanner
          checkin={stickyCheckin}
          mode={stickyCheckinMode}
          dueLabel={lateWeeklyCheckin ? 'Extended' : null}
          countdownLabel={
            checkinSchedule?.countdownDetailed ?? checkinSchedule?.countdownLabel
          }
        />
      )}
      {renewalPrompt && !isPublicDemoEmail(user?.email) && (
        <MembershipRenewalBanner prompt={renewalPrompt} />
      )}

      {generationJob &&
        !activePlan &&
        profile?.plan_delivered !== true &&
        profile?.onboarding_complete && (
        <div style={{
          marginBottom: spacing[4],
          padding: spacing[3],
          borderRadius: 14,
          backgroundColor: generationJob?.status === 'failed' ? colors.dangerMuted : colors.accentMuted,
          color: generationJob?.status === 'failed' ? colors.danger : colors.textPrimary,
          fontSize: 14,
          lineHeight: 1.5,
        }}>
          <strong>{absentPlanCopy({
            jobStatus: generationJob.status,
            instant: isDigitalPlanSlug(purchase?.plan_slug) || isAutoDeliveryCoach(profile?.coach_id),
            windowLabel: INSTANT_PLAN_WINDOW_LABEL,
          }).headline}</strong>
          <div>
            {absentPlanCopy({
              jobStatus: generationJob.status,
              instant: isDigitalPlanSlug(purchase?.plan_slug) || isAutoDeliveryCoach(profile?.coach_id),
              windowLabel: INSTANT_PLAN_WINDOW_LABEL,
            }).detail}
          </div>
        </div>
      )}

      <TodayFocus
        firstName={firstName}
        contextLine={contextLine}
        preparingTitle={
          activePlan
            ? undefined
            : absentPlanCopy({
                jobStatus: generationJob?.status,
                planDelivered: profile?.plan_delivered === true,
                instant: isDigitalPlanSlug(purchase?.plan_slug) || isAutoDeliveryCoach(profile?.coach_id),
                windowLabel: INSTANT_PLAN_WINDOW_LABEL,
              }).headline
        }
        preparingDetail={
          activePlan
            ? undefined
            : absentPlanCopy({
                jobStatus: generationJob?.status,
                planDelivered: profile?.plan_delivered === true,
                instant: isDigitalPlanSlug(purchase?.plan_slug) || isAutoDeliveryCoach(profile?.coach_id),
                windowLabel: INSTANT_PLAN_WINDOW_LABEL,
              }).detail
        }
        readyDetail={livePlanSectionDetail({
          hasDiet: Boolean(activePlan),
          hasWorkout: Boolean(activePlan),
          planDelivered: profile?.plan_delivered === true,
        })}
        hasPlan={Boolean(activePlan) || profile?.plan_delivered === true}
        modules={activePlan && !instantLocked.tracker ? todayModules : []}
        unreadMessages={unreadMessages}
        showChat={chatReady}
        chatLabel={profile ? clientChatNavLabel(profile) : 'Smart Coach'}
        weekWorkouts={weekWorkouts}
        streak={trackerStreak}
        todayPercent={todayTrackerPercent}
        nextCheckin={nextCheckinFocus}
        missedCount={checkinSchedule?.missedCheckins.length ?? 0}
      />

      {!isPublicDemoEmail(user?.email) && <WeeklyCallHomeCard />}

      {profile && (
        <PlanUpdateHome
          currentLine={planCard.currentLine}
          nextLine={planCard.nextLine}
          showChat={chatReady}
          chatLabel={clientChatNavLabel(profile)}
        />
      )}

      {checkinScheduleBypass && (
        <DevelopmentModeBadge style={{ marginBottom: spacing[4] }} />
      )}

      <GoalUpgradeCard
        planSlug={purchase?.plan_slug}
        accessSource={profile?.access_source}
        gender={profile?.gender}
        bodyType={profile?.onboarding_data?.goals?.startingBodyType}
      />

      <section style={{ marginBottom: spacing[7] }}>
        <SectionHeader title="Status" subtitle="Membership, delivery, and device setup" />
        {subscription && <ActiveSubscriptionCard subscription={subscription} />}
        {profile && status?.paymentConfirmed && (
          <PlanCountdownCard
            profile={profile}
            activePlan={activePlan}
            coachName={status.coachName ?? coach?.name}
            coachBio={coach?.bio}
            coachPhotoPath={coach?.display_photo_path}
            planSlug={purchase?.plan_slug}
            generationStatus={generationJob?.status ?? null}
          />
        )}
        {!isPublicDemoEmail(user?.email) && <NotificationActivationGate />}
        <PwaInstallPrompt />
      </section>

      {/* Recent activity */}
      <section style={{ marginBottom: spacing[7] }}>
        <SectionHeader title="Recent activity" subtitle="Latest check-ins and workouts" />
        <Card variant="elevated" padding={0} style={{ overflow: 'hidden' }}>
          {recentActivity.length === 0 ? (
            <p style={{ margin: 0, padding: spacing[4], color: colors.textMuted, fontSize: 15 }}>
              Your coaching activity will appear here after your first workout or check-in.
            </p>
          ) : (
            recentActivity.map((item, i) => (
              <button
                key={item.id}
                type="button"
                onClick={() => router.push(item.href)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: spacing[3],
                  width: '100%',
                  padding: `${spacing[3]}px ${spacing[4]}px`,
                  border: 'none',
                  borderBottom: i < recentActivity.length - 1 ? `1px solid ${colors.divider}` : 'none',
                  background: 'transparent',
                  cursor: 'pointer',
                  textAlign: 'left',
                  color: 'inherit',
                }}
              >
                {item.icon}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ margin: 0, fontSize: 15, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.title}</p>
                  <p style={{ margin: '2px 0 0', fontSize: 12, color: colors.textMuted }}>{item.subtitle}</p>
                </div>
                <ArrowRight size={16} color={colors.textMuted} />
              </button>
            ))
          )}
        </Card>
      </section>

      {/* Onboarding summary — collapsed by default */}
      {profile && (
        <section>
          <button
            type="button"
            onClick={() => setProfileOpen((open) => !open)}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
              marginBottom: profileOpen ? spacing[3] : 0,
              padding: 0,
              border: 'none',
              background: 'transparent',
              cursor: 'pointer',
              textAlign: 'left',
            }}
            aria-expanded={profileOpen}
          >
            <div>
              <h2
                style={{
                  margin: 0,
                  fontSize: 'clamp(1.25rem, 4.5vw, 1.5rem)',
                  fontWeight: 800,
                  color: colors.textPrimary,
                  letterSpacing: '-0.03em',
                  lineHeight: 1.2,
                }}
              >
                Your profile
              </h2>
              <p style={{ margin: '6px 0 0', fontSize: 14, color: colors.textMuted, lineHeight: 1.4 }}>
                Key details from onboarding
              </p>
            </div>
            <ChevronDown
              size={22}
              color={colors.textMuted}
              style={{
                transform: profileOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                transition: 'transform 150ms ease',
                flexShrink: 0,
              }}
            />
          </button>
          {profileOpen && (
            <Card variant="elevated">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: spacing[3] }}>
                <GlanceItem
                  label="Goal"
                  value={
                    profile.onboarding_data?.goals?.selectedGoals &&
                    profile.onboarding_data.goals.selectedGoals.length > 0
                      ? profile.onboarding_data.goals.selectedGoals
                          .map((goal) => getOnboardingLabel('fitness_goal', goal))
                          .join(', ')
                      : getOnboardingLabel('fitness_goal', profile.fitness_goal)
                  }
                />
                <GlanceItem label="Training" value={getOnboardingLabel('training_experience', profile.training_experience)} />
                <GlanceItem label="Weight" value={profile.weight ? `${profile.weight} kg` : '—'} />
                <GlanceItem label="Age" value={profile.age ? `${profile.age} yrs` : '—'} />
              </div>
            </Card>
          )}
        </section>
      )}
    </ClientShell>
  );
}

function SectionHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div style={{ marginBottom: spacing[3] }}>
      <h2
        style={{
          margin: 0,
          fontSize: 'clamp(1.25rem, 4.5vw, 1.5rem)',
          fontWeight: 800,
          color: colors.textPrimary,
          letterSpacing: '-0.03em',
          lineHeight: 1.2,
        }}
      >
        {title}
      </h2>
      {subtitle && (
        <p style={{ margin: '6px 0 0', fontSize: 14, color: colors.textMuted, lineHeight: 1.4 }}>
          {subtitle}
        </p>
      )}
    </div>
  );
}

function GlanceItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p style={{ margin: 0, fontSize: 11, color: colors.textMuted, textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>{label}</p>
      <p style={{ margin: '4px 0 0', fontSize: 15, fontWeight: 700 }}>{value}</p>
    </div>
  );
}
