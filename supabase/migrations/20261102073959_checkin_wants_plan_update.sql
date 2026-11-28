-- 84-day clients choose on the Sunday check-in whether this week gets a new plan.
ALTER TABLE public.checkins
  ADD COLUMN IF NOT EXISTS wants_plan_update boolean;

COMMENT ON COLUMN public.checkins.wants_plan_update IS
  'Sunday weekly check-in for the 84-day plan: true asks for a new plan, false keeps the current plan. Null on every other check-in.';
