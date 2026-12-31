import { ClaudeResponseError } from '@/lib/ai/anthropic'
import { applyCardioTierToText } from '@/lib/ai/cardio-tiers'
import {
    CARDIO_STEPS_ONLY_RULES,
    defaultDailyStepTarget,
    extractStepCount,
    formatStepsOnlyCardio,
    stepCountFromInstruction,
} from '@/lib/ai/cardio-steps'
import {
  applyCoachDietEditsToText,
  coachEditFollowthroughHint,
  coachFoodInclusionMissHint,
  homeWorkoutEditMissHint,
  setReductionMissHint,
  unchangedPlanRevisionHint,
} from '@/lib/ai/coach-edit-followthrough'
import { coachTrainingDayError } from '@/lib/ai/coach-training-days'
import { LIMITS, MODELS, PLAN_GENERATION_TEMPERATURE } from '@/lib/ai/config'
import { callPlanProvider, getPlanProviderMode } from '@/lib/ai/plan-provider'
import {
  CALORIE_FORMULA_PROMPT_RULES,
  DAY_HEADER_PROMPT_RULES,
  DIET_COACH_WRITING_RULES,
  DIET_LIFESTYLE_RESPECT_RULES,
  DIET_MODIFY_COACH_WRITING_RULES,
  DIET_PREFERENCE_ENFORCEMENT_RULES,
  EDIT_CALORIE_PRESERVATION_RULES,
  EDIT_EXPENDITURE_FIRST_RULES,
  EXERCISE_NAME_PROMPT_RULES,
  HIGH_FLUX_OUTPUT_PAIRING_RULES,
  HIGH_FLUX_PHILOSOPHY_RULES,
  PROTEIN_CALORIE_PROMPT_RULES,
  WORKOUT_MUST_TRAIN_RULES,
  WORKOUT_SECTION_PROMPT_RULES,
  WORKOUT_VOLUME_PROMPT_RULES,
} from '@/lib/ai/plan-quality-rules'
import {
  workoutViolatesAvailableDays,
  workoutWithholdsTraining,
} from '@/lib/ai/medical-plan-constraints'
import {
  buildDietHardConstraintsSection,
  buildWorkoutHardConstraintsSection,
} from '@/lib/ai/prompt-builder'
import {
  dietScanOptionsFromProfile,
  enforceDietPreference,
  resolveCoachEditDietSafetyContext,
} from '@/lib/ai/diet-preference-guard'
import { applyDietPlanRepair } from '@/lib/ai/diet-plan-repair'
import { normalizeAiPlanProse } from '@/lib/ai/plan-format'
import { classifyPlanText, sectionTextMismatch } from '@/lib/plan-body-kind'
import { countParsedWorkoutExercises } from '@/lib/daily-tracker/parser'
import { applyParsedSectionsToFormData } from '@/lib/plan-section-parser'
import { formatCalorieGuidanceBlock, clientRequestNeedsExpenditureFocus, requestTouchesCalories, requestTargetsMaintenance, autoDietCoachInstruction, autoDietModifyInstruction, resolveClientCalorieTargets } from '@/lib/ai/calorie-targets'
import { resolveDietFloorKcal } from '@/lib/ai/plan-quality-rules'
import { shouldApplyHighFluxRules } from '@/lib/ai/metabolic-flux'
import {
  enforceDietSafety,
  isDietOverPreferredTarget,
  parseHeaderCalories,
  syncStoredDietText,
  getAuthoritativeNutritionCalories,
} from '@/lib/ai/nutrition-macro-sync'
import { REMAKE_PLAN_PREFIX } from '@/lib/coach/remake-plan'
import { SAFE_RATE_OF_CHANGE_RULE } from '@/lib/ai/safe-change-policy'
import {
  CARDIO_MODIFY_PLAN_RULES,
  CLIENT_PLAN_EDIT_WEEK_RULES,
  COACH_INSTRUCTION_SUPREMACY_RULES,
  DIET_MODIFY_PLAN_RULES,
  FRESH_PLAN_OUTPUT_RULES,
  WORKOUT_MODIFY_PLAN_RULES,
  stripClientWeekHandoffLanguage,
  stripPlanEditMetaLanguage,
} from '@/lib/ai/plan-prose-guards'
import {
  formatStandingCoachInstructionsBlock,
  loadStandingCoachInstructions,
  type StandingCoachInstruction,
} from '@/lib/ai/standing-coach-instructions'
import { logAiGeneration } from '@/lib/ai/trace-log'
import { createAdminClient } from '@/lib/supabase/admin'
import {
  buildPausedCardio,
  buildPausedWorkout,
  formatPauseDate,
  isWorkoutPaused,
  parseCardioPause,
  parseWorkoutPause,
  readWorkoutPauseRequest,
  workoutStillPausedError,
  type WorkoutPauseRequest,
} from '@/lib/workout-pause'
import { loadTrainingBeforePause } from '@/lib/workout-pause-history'
import type { OnboardingProfile } from '@/types/database'

export type PlanSectionKind = 'nutrition' | 'workout' | 'cardio'

export type PlanEditSource = 'coach' | 'client'

export type EditPlanSectionInput = {
  section: PlanSectionKind
  currentText: string
  /** Coach-facing instruction (plan editor AI). */
  coachInstruction?: string | null
  /** Client change-request text (automated client edit flow). */
  clientRequest?: string | null
  coachNote?: string | null
  editSource?: PlanEditSource
  /** When true, ignore current text and rewrite the section from profile. */
  remakeFromScratch?: boolean
  clientName?: string | null
  clientId?: string
  /** Prior coach instructions that this edit must still honor. Loaded from logs when omitted. */
  standingPriorInstructions?: StandingCoachInstruction[] | null
  previousCalories?: number | null
  /**
   * Coach-only control over the workout pause. Omit for automated and client edits:
   * they can never start or end a pause. Pass a request when the caller already read it.
   */
  workoutPause?: { allow: true } | { request: WorkoutPauseRequest | null }
  profile?: Pick<
    OnboardingProfile,
    | 'weight'
    | 'height'
    | 'age'
    | 'gender'
    | 'activity_level'
    | 'fitness_goal'
    | 'onboarding_data'
    | 'sleep_duration'
    | 'training_experience'
    | 'injuries'
    | 'diet_preference'
    | 'medical_notes'
  > | null
}

export type EditPlanSectionResult = {
  revisedText: string
  model: string
  inputTokens: number
  outputTokens: number
  summary: string
}

function sectionLabel(section: PlanSectionKind): string {
  if (section === 'nutrition') return 'nutrition / diet plan'
  if (section === 'cardio') return 'cardio / steps plan'
  return 'workout plan'
}

function resolveEditInstruction(input: EditPlanSectionInput): {
  instruction: string
  source: PlanEditSource
} {
  const coach = input.coachInstruction?.trim()
  const client = input.clientRequest?.trim()
  const hasCurrentDiet = input.section === 'nutrition' && input.currentText.trim().length > 0
  if (coach) {
    return { instruction: coach, source: input.editSource ?? 'coach' }
  }
  if (client) {
    return { instruction: client, source: input.editSource ?? 'client' }
  }
  if (input.section === 'nutrition' && input.profile) {
    if (input.remakeFromScratch || !hasCurrentDiet) {
      return { instruction: autoDietCoachInstruction(input.profile), source: 'coach' }
    }
    return { instruction: autoDietModifyInstruction(input.profile), source: 'coach' }
  }
  if (input.remakeFromScratch) {
    return {
      instruction:
        input.section === 'workout'
          ? 'Remake the workout plan completely from the client profile. Ignore the current draft text. Full week with Day 1 (Monday) through Day 7. No edit meta.'
          : input.section === 'cardio'
            ? 'Set the cardio plan to a single daily step count only. One line like 8000 steps. No LISS, HIIT, or extra notes.'
            : 'Remake the diet plan completely from the client profile. Ignore the current draft text. Full 7-day plan with matching header and daily totals. No edit meta.',
      source: 'coach',
    }
  }
  if (input.section === 'cardio') {
    return {
      instruction: 'Write only the daily step count for this client. One line, e.g. 8000 steps.',
      source: 'coach',
    }
  }
  throw new Error('Coach instruction or client request is required.')
}

function buildMockRevision(input: EditPlanSectionInput): string {
  const { instruction } = resolveEditInstruction(input)
  if (input.section === 'cardio') {
    const fromAsk = stepCountFromInstruction([instruction, input.coachNote].filter(Boolean).join('\n'))
    const fromCurrent = extractStepCount(input.currentText)
    const habit = input.profile?.onboarding_data?.lifestyle?.dailySteps
    return formatStepsOnlyCardio(fromAsk ?? fromCurrent ?? defaultDailyStepTarget(habit))
  }
  const note = input.coachNote?.trim()
  const body = input.currentText.trim() || `(No prior ${sectionLabel(input.section)} — add structure here.)`
  if (input.section === 'nutrition') {
    const standingText = (input.standingPriorInstructions ?? []).map((item) => item.text).join('\n')
    return applyCoachDietEditsToText(body, [standingText, instruction, note ?? ''].filter(Boolean).join('\n'))
  }
  const header = [
    `Rewrote ${sectionLabel(input.section)} (mock)`,
    `Instruction: ${instruction}`,
    note ? `Note: ${note}` : null,
    '',
  ]
    .filter(Boolean)
    .join('\n')

  return `${header}\n${body}\n\n[Apply instruction as a fresh rewrite — no edit meta in client-facing text.]`
}

function extractRevisedText(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''

  const fenced = trimmed.match(/```(?:markdown|text|md)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]?.trim()) return fenced[1].trim()

  // Prefer JSON { "revisedText": "..." } if the model wraps it
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { revisedText?: unknown; revised_text?: unknown }
      const value = parsed.revisedText ?? parsed.revised_text
      if (typeof value === 'string' && value.trim()) return value.trim()
    } catch {
      /* fall through */
    }
  }

  return trimmed
}

function planTextSimilarityLocal(a: string, b: string): number {
  const tokenize = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 2)
    )
  const wa = tokenize(a)
  const wb = tokenize(b)
  if (wa.size === 0 && wb.size === 0) return 1
  if (wa.size === 0 || wb.size === 0) return 0
  let inter = 0
  for (const w of wa) if (wb.has(w)) inter += 1
  return inter / Math.max(wa.size, wb.size)
}

function pauseResult(revisedText: string, summary: string): EditPlanSectionResult {
  return { revisedText, model: 'workout-pause', inputTokens: 0, outputTokens: 0, summary }
}

/** Handle pause and resume before any model call. Returns null to run the normal edit. */
async function applyWorkoutPause(
  input: EditPlanSectionInput
): Promise<{ done: EditPlanSectionResult } | { next: EditPlanSectionInput } | null> {
  if (input.section === 'nutrition') return null
  const currentText = input.currentText.trim()
  const control = input.workoutPause
  const current =
    input.section === 'workout' ? parseWorkoutPause(currentText) : parseCardioPause(currentText)
  const request = !control
    ? null
    : 'request' in control
      ? control.request
      : input.remakeFromScratch
        ? null
        : readWorkoutPauseRequest(input.coachInstruction, { current })

  if (request?.kind === 'invalid') throw new Error(request.error)
  if (request?.kind === 'pause') {
    if (input.section === 'cardio' && !current) {
      throw new Error('Pause the workout section to stop training. Steps and cardio pause with it.')
    }
    const summary = `Workout, steps and cardio paused till ${formatPauseDate(request.until)}.`
    return {
      done: pauseResult(
        input.section === 'workout' ? buildPausedWorkout(request) : buildPausedCardio(request),
        summary
      ),
    }
  }
  if (!current) return null
  if (request?.kind !== 'resume') throw new Error(workoutStillPausedError(current))

  const previous = input.clientId
    ? await loadTrainingBeforePause(createAdminClient(), input.clientId)
    : null
  if (input.section === 'cardio') {
    if (previous?.cardio) {
      return { done: pauseResult(previous.cardio, 'Brought back the steps and cardio from before the pause.') }
    }
    return { next: { ...input, currentText: '', coachInstruction: null, workoutPause: undefined } }
  }
  if (previous && !request.followUp) {
    return { done: pauseResult(previous.workout, 'Workout resumed with the plan from before the pause.') }
  }
  if (!previous && !request.followUp) {
    throw new Error(
      'No earlier workout was found to resume. Add what you want, for example "resume workout and give a 4 day beginner plan".'
    )
  }
  return {
    next: {
      ...input,
      currentText: previous?.workout ?? '',
      coachInstruction: request.followUp,
      editSource: 'coach',
      remakeFromScratch: false,
      workoutPause: undefined,
    },
  }
}

export async function editPlanSection(original: EditPlanSectionInput): Promise<EditPlanSectionResult> {
  const paused = await applyWorkoutPause(original)
  if (paused && 'done' in paused) return paused.done
  const input = paused ? paused.next : original
  const currentText = input.currentText.trim()
  const { instruction, source } = resolveEditInstruction(input)

  let standing = input.standingPriorInstructions ?? null
  if (standing == null && input.clientId && !input.remakeFromScratch) {
    try {
      standing = await loadStandingCoachInstructions(createAdminClient(), input.clientId)
    } catch {
      standing = []
    }
  }
  const standingBlock = formatStandingCoachInstructionsBlock(standing ?? [], instruction)

  const section = sectionLabel(input.section)
  const combinedCalorieRequest = [instruction, input.coachNote, standingBlock].filter(Boolean).join('\n')
  const needsExpenditure = clientRequestNeedsExpenditureFocus(combinedCalorieRequest)
  const touchesCalories =
    input.section === 'nutrition' && requestTouchesCalories(instruction, input.coachNote) && !needsExpenditure
  const targetsMaintenance = requestTargetsMaintenance(instruction, input.coachNote)
  const isDietModify =
    input.section === 'nutrition' && !input.remakeFromScratch && currentText.length > 0
  const isWorkoutModify =
    input.section === 'workout' && !input.remakeFromScratch && currentText.length > 0
  const isCardioModify = input.section === 'cardio' && !input.remakeFromScratch
  const isModify = isDietModify || isWorkoutModify || isCardioModify
  const preserveCalories = !touchesCalories || needsExpenditure
  const mandatoryCalorieTarget =
    input.section === 'nutrition' && input.profile && (!isDietModify || touchesCalories || needsExpenditure)
      ? formatCalorieGuidanceBlock(input.profile)
      : null
  const calorieRules = needsExpenditure
    ? EDIT_EXPENDITURE_FIRST_RULES
    : touchesCalories
      ? SAFE_RATE_OF_CHANGE_RULE
      : EDIT_CALORIE_PRESERVATION_RULES
  const modifyRules = isDietModify
    ? DIET_MODIFY_PLAN_RULES
    : isWorkoutModify
      ? WORKOUT_MODIFY_PLAN_RULES
      : isCardioModify
        ? CARDIO_MODIFY_PLAN_RULES
        : FRESH_PLAN_OUTPUT_RULES
  const systemPrompt = [
    source === 'coach'
      ? 'You are an expert fitness coach rewriting a client plan section from the coach\'s direction.'
      : 'You are an expert fitness coach rewriting a client plan section based on the client\'s request.',
    source === 'coach' ? COACH_INSTRUCTION_SUPREMACY_RULES : null,
    isModify
      ? `Modify the current ${section} so the coach instruction is visible and exact. Keep everything they did not ask to change.`
      : `Produce a fresh, complete ${section} — not an in-place patch of the old text.`,
    'Rules:',
    input.remakeFromScratch ? REMAKE_PLAN_PREFIX : modifyRules,
    input.remakeFromScratch
      ? '- Discard the current draft entirely. Use client profile/context only.'
      : isModify
        ? source === 'coach'
          ? '- The CURRENT PLAN below is the base template. Change whatever the coach instruction (and standing coach requests) require — exactly. A meal or exercise the coach renamed is a change on every day. Keep everything else the same.'
          : '- The CURRENT PLAN below is the base template. Change only what the instruction, standing coach requests, or Hard Constraints require; keep everything else the same.'
        : '- Use the current plan below only as background (foods they eat, exercises they use, schedule). Rewrite the full section applying the instruction.',
    '- APPLY THE INSTRUCTION EXACTLY. If the coach names foods, exercises, days, or a step count, those must appear in the output as asked.',
    input.section === 'nutrition'
      ? '- NEVER ask clarifying questions in the diet output. Decide the concrete meal change from the instruction (hunger → planned snack or portion move; night shift → retimed meals) and write the full Day 1–7 chart.'
      : null,
    '- Honor every standing coach request below unless this new instruction explicitly overrides that point.',
    source === 'coach'
      ? '- Profile preferences and Hard Constraints are background only. On any conflict, the coach instruction wins.'
      : '- Client-told preferences the coach already applied (foods to drop, skip breakfast/lunch, vegetarian/vegan, allergies, dislikes) stay in force on later edits.',
    input.section === 'cardio' ? CARDIO_STEPS_ONLY_RULES : null,
    input.section === 'cardio'
      ? null
      : '- Preserve useful structure: day headers as Day N (Weekday) with Day 1 = Monday, meal names, exercise lines with sets x reps (plain letter x).',
    input.section === 'cardio' ? null : DAY_HEADER_PROMPT_RULES,
    input.section === 'nutrition' && source !== 'coach' ? CALORIE_FORMULA_PROMPT_RULES : null,
    input.section === 'nutrition' && source !== 'coach' ? DIET_PREFERENCE_ENFORCEMENT_RULES : null,
    input.section === 'nutrition' && source !== 'coach' ? DIET_LIFESTYLE_RESPECT_RULES : null,
    input.section === 'nutrition'
      ? isDietModify
        ? DIET_MODIFY_COACH_WRITING_RULES
        : DIET_COACH_WRITING_RULES
      : null,
    input.section === 'nutrition' && source !== 'coach' ? calorieRules : null,
    input.section === 'nutrition' && source !== 'coach' ? mandatoryCalorieTarget : null,
    targetsMaintenance && source !== 'coach'
      ? 'MAINTENANCE FOCUS: Rebuild portions to the maintenance calorie target with normal followable plates (whole/half portions only — never 2.55 roti). Enough food to train and recover, not oversized piles. Header, daily totals, and meal lines must all match.'
      : null,
    input.section === 'cardio' || source === 'coach' || !shouldApplyHighFluxRules(input.profile as OnboardingProfile | undefined)
      ? null
      : HIGH_FLUX_PHILOSOPHY_RULES,
    input.section === 'cardio' || source === 'coach' || !shouldApplyHighFluxRules(input.profile as OnboardingProfile | undefined)
      ? null
      : HIGH_FLUX_OUTPUT_PAIRING_RULES,
    '- Keep language natural, human, and coach-ready in plain text, not JSON.',
    '- Do not use Markdown, asterisks, star bullets, or hyphen bullets.',
    input.section === 'cardio'
      ? null
      : '- Use plain section titles and put list items on separate lines without symbol prefixes.',
    input.section === 'workout'
      ? '- For workout sections: one exercise per line under each day header as "Exercise: N sets x M reps" (or timed duration). The name before the colon must be a real lift or movement, not a coaching sentence or a muscle-group-only label. The daily tracker parses these lines.'
      : null,
    input.section === 'workout' ? EXERCISE_NAME_PROMPT_RULES : null,
    input.section === 'workout' ? WORKOUT_SECTION_PROMPT_RULES : null,
    input.section === 'workout' ? WORKOUT_MUST_TRAIN_RULES : null,
    input.section === 'workout' && source !== 'coach' ? WORKOUT_VOLUME_PROMPT_RULES : null,
    input.section === 'nutrition' && source !== 'coach'
      ? '- For nutrition sections: if protein is hard to hit with allowed foods, lower protein and keep calories at the Mifflin target. Never inflate protein numbers. Daily totals count only the primary meal option. Do not raise that target to a floor.'
      : null,
    input.section === 'nutrition' && source !== 'coach' ? PROTEIN_CALORIE_PROMPT_RULES : null,
    '- Do not invent unsafe extreme restrictions or medical claims.',
    input.section === 'cardio'
      ? null
      : '- Never introduce cross-day references ("same as Day 1", "repeat Day 2", "follow Day 3\'s plan", "as above"). Every day must keep its full meal or exercise list written out so the daily tracker can parse it.',
    input.section === 'workout'
      ? '- Never put the next day\'s exercises under Post-Workout / Recovery / Stretching of the previous day.'
      : null,
    input.section === 'cardio'
      ? null
      : '- If the instruction asks one day to mirror another, copy the full content under both day headers instead of pointing between days.',
    source === 'coach' ? null : `- ${CLIENT_PLAN_EDIT_WEEK_RULES}`,
  ]
    .filter((line): line is string => line != null)
    .join('\n')

  const userPrompt = [
    input.clientName ? `Client: ${input.clientName}` : null,
    `Section: ${section}`,
    source === 'coach'
      ? isModify
        ? 'Task: apply the coach instruction exactly on the current plan. Coach wording beats every other rule. Keep unmentioned parts the same.'
        : 'Task: coach-directed fresh rewrite. Coach wording beats every other rule.'
      : 'Task: client-requested rewrite that still respects standing coach requests.',
    input.remakeFromScratch ? 'Mode: REMAKE FROM SCRATCH — ignore current draft body.' : null,
    input.section === 'nutrition' && input.profile
      ? source === 'coach'
        ? buildDietHardConstraintsSection(input.profile as OnboardingProfile).replace(
            '## Diet Hard Constraints (MUST obey — never violate)',
            '## Profile diet background (yields to coach instruction on any conflict)'
          )
        : buildDietHardConstraintsSection(input.profile as OnboardingProfile)
      : null,
    input.section === 'workout' && input.profile
      ? source === 'coach'
        ? buildWorkoutHardConstraintsSection(input.profile as OnboardingProfile).replace(
            '## Workout Hard Constraints (MUST obey — never violate)',
            '## Profile workout background (yields to coach instruction on any conflict)'
          )
        : buildWorkoutHardConstraintsSection(input.profile as OnboardingProfile)
      : null,
    standingBlock || null,
    '',
    source === 'coach'
      ? '## Coach instruction (ABSOLUTE — apply exactly; overrides profile/rules above)'
      : '## Client request',
    instruction,
    input.coachNote?.trim() ? `\n## Additional context\n${input.coachNote.trim()}` : null,
    '',
    input.remakeFromScratch
      ? '## Current plan (ignore — profile-driven remake only)'
      : isModify
        ? '## Current plan (base template — change only what the instruction requires)'
        : '## Current plan (background context only — rewrite from scratch, do not patch in place)',
    currentText || '(empty — write a complete starter section that matches the instruction)',
  ]
    .filter((line) => line != null)
    .join('\n')

  const providerMode = getPlanProviderMode()
  const started = Date.now()
  const model = input.remakeFromScratch ? MODELS.GPT_TERRA : MODELS.GPT_LUNA
  const maxAttempts = providerMode === 'mock' ? 1 : 3
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let lastRaw = ''
  let dietRetryHint = ''

  try {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const retryHint =
        attempt > 0
          ? dietRetryHint
            ? `\n\n## Retry instruction\n${dietRetryHint}`
            : '\n\n## Retry instruction\nPrevious output was too similar to the background plan, contained edit meta, or truncated. Rewrite the COMPLETE section from scratch. No mention of edits/changes. No cross-day references. Start with plan content only.'
          : ''

      let response
      try {
        response = await callPlanProvider(providerMode, {
          systemPrompt,
          userPrompt: `${userPrompt}${retryHint}`,
          model,
          maxTokens: LIMITS.MAX_SECTION_EDIT_TOKENS,
          temperature: PLAN_GENERATION_TEMPERATURE,
          mockText: buildMockRevision({
            ...input,
            standingPriorInstructions: standing ?? input.standingPriorInstructions,
          }),
        })
      } catch (err) {
        if (
          err instanceof ClaudeResponseError &&
          err.retryable &&
          attempt < maxAttempts - 1
        ) {
          continue
        }
        throw err
      }

      totalInputTokens += response.inputTokens
      totalOutputTokens += response.outputTokens
      lastRaw = response.text

      if (response.stopReason === 'max_tokens') {
        if (attempt < maxAttempts - 1) continue
        throw new ClaudeResponseError(
          'AI revision was truncated (hit max output tokens). Try again or shorten coach notes.'
        )
      }

      // Coach-directed edits: show the model text as written (no preference repair,
      // calorie sync, prose normalize, or deterministic food swaps).
      let revisedText: string
      if (source === 'coach') {
        const raw = extractRevisedText(response.text).trim()
        const cleaned = stripPlanEditMetaLanguage(raw).trim() || raw
        if (!cleaned) {
          if (attempt < maxAttempts - 1) continue
          throw new ClaudeResponseError('AI returned an empty revision.')
        }
        if (input.section === 'cardio') {
          const fromAsk = stepCountFromInstruction(instruction)
          const fromModel = extractStepCount(cleaned)
          const fromCurrent = extractStepCount(currentText)
          const fromStanding = [...(standing ?? [])]
            .reverse()
            .map((item) => extractStepCount(item.text))
            .find((n) => n != null)
          const habit = input.profile?.onboarding_data?.lifestyle?.dailySteps
          revisedText = formatStepsOnlyCardio(
            fromAsk ?? fromModel ?? fromCurrent ?? fromStanding ?? defaultDailyStepTarget(habit)
          )
        } else {
          revisedText = cleaned
        }

        // Still enforce diet preference (veg/vegan bans), with coach-expanded context when
        // the instruction adds fish/eggs/chicken. Skip calorie overfeed — coach owns calories.
        if (input.section === 'nutrition' && input.profile) {
          const dietSafety = resolveCoachEditDietSafetyContext(
            input.profile,
            [standingBlock, instruction, input.coachNote ?? ''].filter(Boolean).join('\n')
          )
          const preferenceSafety = enforceDietPreference(
            { meals: [{ example: revisedText }] },
            dietSafety.preference,
            dietSafety.scan
          )
          if (!preferenceSafety.ok) {
            if (attempt < maxAttempts - 1) {
              dietRetryHint = preferenceSafety.hint
              continue
            }
            throw new ClaudeResponseError(
              `Diet revision failed preference safety: ${preferenceSafety.error}`
            )
          }
        }
      } else {
        const revisedRaw = stripPlanEditMetaLanguage(
          stripClientWeekHandoffLanguage(normalizeAiPlanProse(extractRevisedText(response.text)))
        )
        if (!revisedRaw) {
          if (attempt < maxAttempts - 1) continue
          throw new ClaudeResponseError('AI returned an empty revision.')
        }

        revisedText =
          input.section === 'nutrition'
            ? syncStoredDietText(revisedRaw, {
                previousCalories:
                  input.previousCalories ?? parseHeaderCalories(currentText),
                preserveCalories,
                explicitTargetKcal:
                  input.profile && !preserveCalories
                    ? resolveClientCalorieTargets(input.profile)?.preferred
                    : undefined,
                floorKcal: input.profile
                  ? (resolveClientCalorieTargets(input.profile)?.preferred ??
                    resolveDietFloorKcal(input.profile.weight))
                  : undefined,
              })
            : revisedRaw

        if (input.section === 'cardio') {
          const fromAsk = stepCountFromInstruction(instruction)
          const fromModel = extractStepCount(revisedRaw)
          const fromCurrent = extractStepCount(currentText)
          const fromStanding = [...(standing ?? [])]
            .reverse()
            .map((item) => extractStepCount(item.text))
            .find((n) => n != null)
          const habit = input.profile?.onboarding_data?.lifestyle?.dailySteps
          revisedText = formatStepsOnlyCardio(
            fromAsk ?? fromModel ?? fromCurrent ?? fromStanding ?? defaultDailyStepTarget(habit)
          )
        }

        if (input.section === 'nutrition' && input.profile) {
          const repaired = applyDietPlanRepair(
            {
              calories: parseHeaderCalories(revisedText) ?? 0,
              protein: 0,
              carbs: 0,
              fat: 0,
              meals: [{ example: revisedText }],
            },
            input.profile,
            { skipCalorieFill: preserveCalories }
          )
          const meal0 = repaired.plan.meals[0]
          if (typeof meal0 === 'string') {
            revisedText = meal0
          } else if (
            meal0 &&
            typeof meal0 === 'object' &&
            typeof (meal0 as { example?: unknown }).example === 'string'
          ) {
            revisedText = (meal0 as { example: string }).example
          }
          revisedText = syncStoredDietText(revisedText, {
            previousCalories: input.previousCalories ?? parseHeaderCalories(currentText),
            preserveCalories,
            explicitTargetKcal:
              !preserveCalories ? resolveClientCalorieTargets(input.profile)?.preferred : undefined,
            floorKcal:
              resolveClientCalorieTargets(input.profile)?.preferred ??
              resolveDietFloorKcal(input.profile.weight),
          })
        }

        if (input.section === 'nutrition') {
          const coachDietAsk = [
            ...(standing ?? []).map((item) => item.text),
            instruction,
            input.coachNote ?? '',
          ]
            .filter(Boolean)
            .join('\n')
          revisedText = applyCoachDietEditsToText(revisedText, coachDietAsk)
        }

        if (input.section === 'nutrition' && input.profile) {
          const preferenceSafety = enforceDietPreference(
            { meals: [{ example: revisedText }] },
            input.profile.diet_preference ?? '',
            dietScanOptionsFromProfile(input.profile)
          )
          if (!preferenceSafety.ok) {
            if (attempt < maxAttempts - 1) {
              dietRetryHint = preferenceSafety.hint
              continue
            }
            throw new ClaudeResponseError(
              `Diet revision failed preference safety: ${preferenceSafety.error}`
            )
          }
          // Client / auto diet edits: never accept a Mifflin overfeed (Sagar-class regression).
          // Always check — food-swap / preserveCalories edits can still pad calories.
          // Coach-directed free edits skip this block (source === 'coach' above).
          {
            const calorieTargets = resolveClientCalorieTargets(input.profile)
            const floorKcal =
              calorieTargets?.floorKcal ?? resolveDietFloorKcal(input.profile.weight)
            const previousCalories =
              input.previousCalories ?? parseHeaderCalories(currentText)
            const safety = enforceDietSafety(
              {
                calories: parseHeaderCalories(revisedText) ?? 0,
                protein: 0,
                carbs: 0,
                fat: 0,
                meals: [{ example: revisedText }],
              },
              {
                previousCalories,
                floorKcal,
                preferredMinKcal: calorieTargets?.preferred,
                maintenanceKcal: calorieTargets?.maintenance,
              }
            )
            if (!safety.ok) {
              const cals = getAuthoritativeNutritionCalories({
                calories: parseHeaderCalories(revisedText) ?? 0,
                protein: 0,
                carbs: 0,
                fat: 0,
                meals: [{ example: revisedText }],
              })
              const overfed = isDietOverPreferredTarget(cals, calorieTargets?.preferred)
              // Overfeed always retries / hard-fails. Other safety misses only retry when
              // this edit was meant to touch calories (avoid looping food-only swaps).
              if (overfed || !preserveCalories || requestTouchesCalories(instruction, input.coachNote)) {
                if (attempt < maxAttempts - 1) {
                  dietRetryHint = safety.hint
                  continue
                }
                if (overfed) {
                  throw new ClaudeResponseError(
                    `Diet revision overfed Mifflin target: ${safety.error}`
                  )
                }
              }
            }
          }
        }
      }

      if (input.section === 'workout' || input.section === 'nutrition') {
        const aligned = sectionTextMismatch(input.section, revisedText)
        if ('error' in aligned) {
          if (attempt < maxAttempts - 1) {
            dietRetryHint = aligned.error
            continue
          }
          throw new ClaudeResponseError(aligned.error)
        }
        revisedText = aligned.text

        if (
          input.section === 'workout' &&
          (isWorkoutPaused(revisedText) || countParsedWorkoutExercises(revisedText) === 0)
        ) {
          const emptyWorkoutErr =
            'This workout rewrite has no trackable exercises. Write each training day with Warm-up, Main Workout, and exercises formatted as "Exercise Name: N sets x M reps". Do not write a refusal or empty placeholder.'
          if (attempt < maxAttempts - 1) {
            dietRetryHint = emptyWorkoutErr
            continue
          }
          throw new ClaudeResponseError(emptyWorkoutErr)
        }
        if (input.section === 'workout' && workoutWithholdsTraining(revisedText)) {
          const withholdErr =
            'This workout cancelled training for medical reasons. Always prescribe the requested training days with breathing/joint cues and exercise swaps — never a Rest-only week, 0 sessions, or medical-clearance hold.'
          if (attempt < maxAttempts - 1) {
            dietRetryHint = withholdErr
            continue
          }
          throw new ClaudeResponseError(withholdErr)
        }
        if (input.section === 'workout' && input.profile) {
          const dayErr = workoutViolatesAvailableDays(
            revisedText,
            input.profile.onboarding_data?.training?.availableDays
          )
          // The coach's own instruction beats the days on the client's form.
          const finalDayErr =
            source === 'coach' && input.coachInstruction?.trim()
              ? coachTrainingDayError({
                  formError: dayErr,
                  instruction: input.coachInstruction,
                  currentWorkout: input.remakeFromScratch ? '' : currentText,
                  revisedWorkout: revisedText,
                  availableDays: input.profile.onboarding_data?.training?.availableDays,
                })
              : dayErr
          if (finalDayErr) {
            if (attempt < maxAttempts - 1) {
              dietRetryHint = `${finalDayErr} Rewrite the full week with Day 1 (Monday) through Day 7 (Sunday). Put Rest on every non-training weekday.`
              continue
            }
            throw new ClaudeResponseError(finalDayErr)
          }
        }
      }

      const unchanged =
        source === 'coach' && input.section !== 'cardio'
          ? unchangedPlanRevisionHint(currentText, revisedText)
          : null
      const homeMiss =
        source === 'coach' && input.section === 'workout'
          ? homeWorkoutEditMissHint(instruction, revisedText)
          : null
      const foodMiss =
        source === 'coach' && input.section === 'nutrition'
          ? coachFoodInclusionMissHint(instruction, revisedText)
          : null
      const setMiss =
        source === 'coach' && input.section === 'workout'
          ? setReductionMissHint(instruction, currentText, revisedText)
          : null
      const followthrough =
        unchanged ??
        homeMiss ??
        foodMiss ??
        setMiss ??
        coachEditFollowthroughHint(
          input.section,
          [standingBlock, instruction].filter(Boolean).join('\n'),
          revisedText
        )
      if (followthrough) {
        if (attempt < maxAttempts - 1) {
          dietRetryHint = followthrough
          continue
        }
        if (unchanged || homeMiss || foodMiss || setMiss) {
          throw new ClaudeResponseError(followthrough)
        }
      }

      // Clients who answered the cardio-time question get their elevated cardio lines
      // added after the model's steps-only output has been checked.
      if (input.section === 'cardio') {
        revisedText = applyCardioTierToText(input.profile, revisedText)
      }

      // Reject near-copies when the coach asked for a rewrite that is supposed to change the text.
      if (
        currentText &&
        attempt < maxAttempts - 1 &&
        source === 'coach' &&
        instruction.trim() &&
        !input.remakeFromScratch &&
        !isDietModify &&
        !isWorkoutModify &&
        input.section !== 'cardio'
      ) {
        const similarity = planTextSimilarityLocal(currentText, revisedText)
        if (similarity >= 0.93) {
          continue
        }
      }

      const summary =
        source === 'coach'
          ? `Rewrote ${section} from coach instruction (${revisedText.length} chars).`
          : `Rewrote ${section} from client request (${revisedText.length} chars).`

      await logAiGeneration({
        clientId: input.clientId ?? null,
        coachId: null,
        action: `edit_plan_${input.section}`,
        model: response.model,
        latencyMs: Date.now() - started,
        promptTokens: totalInputTokens,
        completionTokens: totalOutputTokens,
        retryCount: attempt,
        validationResult: 'ok',
        success: true,
        knowledgeRefs: null,
        renderedOutput: { summary, section: input.section, instruction },
      }).catch(() => undefined)

      return {
        revisedText,
        model: response.model,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        summary,
      }
    }

    throw new ClaudeResponseError(
      `AI revision failed after retry. Raw response: ${lastRaw.slice(0, 400)}`
    )
  } catch (err) {
    await logAiGeneration({
      clientId: input.clientId ?? null,
      coachId: null,
      action: `edit_plan_${input.section}`,
      model,
      latencyMs: Date.now() - started,
      promptTokens: totalInputTokens || null,
      completionTokens: totalOutputTokens || null,
      retryCount: 0,
      validationResult: 'error',
      success: false,
      knowledgeRefs: null,
      renderedOutput: {
        section: input.section,
        instruction,
        error: err instanceof Error ? err.message : 'edit failed',
      },
      rawOutput: { error: err instanceof Error ? err.message : 'edit failed' },
    }).catch(() => undefined)
    throw err
  }
}

export type EditPlanForClientChangeInput = {
  scope: 'diet' | 'workout' | 'both'
  nutritionText: string
  workoutText: string
  clientRequest: string
  coachNote?: string | null
  clientName?: string | null
  clientId?: string
  profile?: EditPlanSectionInput['profile']
}

export type EditPlanForClientChangeResult = {
  nutritionPlan: string
  workoutPlan: string
  model: string
  inputTokens: number
  outputTokens: number
  summary: string
}

function extractBothSections(raw: string): { nutritionPlan: string; workoutPlan: string } | null {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed = JSON.parse(trimmed) as {
      nutritionPlan?: unknown
      nutrition_plan?: unknown
      workoutPlan?: unknown
      workout_plan?: unknown
    }
    const nutritionPlan = parsed.nutritionPlan ?? parsed.nutrition_plan
    const workoutPlan = parsed.workoutPlan ?? parsed.workout_plan
    if (typeof nutritionPlan !== 'string' || typeof workoutPlan !== 'string') return null
    if (!nutritionPlan.trim() || !workoutPlan.trim()) return null
    return { nutritionPlan: nutritionPlan.trim(), workoutPlan: workoutPlan.trim() }
  } catch {
    return null
  }
}

/** One AI call for diet + workout client change requests (avoids duplicate section runs). */
export async function editPlanForClientChange(
  input: EditPlanForClientChangeInput
): Promise<EditPlanForClientChangeResult> {
  // While the coach has paused training, a combined request only changes the diet.
  if (input.scope === 'diet' || (input.scope === 'both' && isWorkoutPaused(input.workoutText))) {
    const diet = await editPlanSection({
      section: 'nutrition',
      currentText: input.nutritionText,
      clientRequest: input.clientRequest,
      coachNote: input.coachNote,
      editSource: 'client',
      clientName: input.clientName,
      clientId: input.clientId,
      previousCalories: parseHeaderCalories(input.nutritionText),
      profile: input.profile,
    })
    return {
      nutritionPlan: diet.revisedText,
      workoutPlan: input.workoutText,
      model: diet.model,
      inputTokens: diet.inputTokens,
      outputTokens: diet.outputTokens,
      summary: diet.summary,
    }
  }

  if (input.scope === 'workout') {
    const workout = await editPlanSection({
      section: 'workout',
      currentText: input.workoutText,
      clientRequest: input.clientRequest,
      coachNote: input.coachNote,
      editSource: 'client',
      clientName: input.clientName,
      clientId: input.clientId,
    })
    return {
      nutritionPlan: input.nutritionText,
      workoutPlan: workout.revisedText,
      model: workout.model,
      inputTokens: workout.inputTokens,
      outputTokens: workout.outputTokens,
      summary: workout.summary,
    }
  }

  const clientRequest = input.clientRequest.trim()
  if (!clientRequest) throw new Error('Client request is required.')

  const combinedCalorieRequest = [clientRequest, input.coachNote].filter(Boolean).join('\n')
  const needsExpenditure = clientRequestNeedsExpenditureFocus(combinedCalorieRequest)
  const touchesCalories = requestTouchesCalories(clientRequest, input.coachNote) && !needsExpenditure
  const targetsMaintenance = requestTargetsMaintenance(clientRequest, input.coachNote)
  const preserveCalories = !touchesCalories || needsExpenditure
  const mandatoryCalorieTarget = input.profile ? formatCalorieGuidanceBlock(input.profile) : null
  const calorieRules = needsExpenditure
    ? EDIT_EXPENDITURE_FIRST_RULES
    : touchesCalories
      ? SAFE_RATE_OF_CHANGE_RULE
      : EDIT_CALORIE_PRESERVATION_RULES
  const applyHighFlux = shouldApplyHighFluxRules(input.profile as OnboardingProfile | undefined)
  const systemPrompt = [
    'You are an expert fitness coach rewriting a client\'s diet and workout from their request.',
    'Output ONLY valid JSON with keys "nutritionPlan" and "workoutPlan" (plain text values, no markdown fences).',
    'Rules:',
    FRESH_PLAN_OUTPUT_RULES,
    '- Rewrite BOTH sections from scratch using the current plans as background only.',
    '- Preserve day headers as Day N (Weekday). Workout lines: "Exercise: N sets x M reps".',
    DAY_HEADER_PROMPT_RULES,
    EXERCISE_NAME_PROMPT_RULES,
    WORKOUT_SECTION_PROMPT_RULES,
    WORKOUT_VOLUME_PROMPT_RULES,
    PROTEIN_CALORIE_PROMPT_RULES,
    CALORIE_FORMULA_PROMPT_RULES,
    applyHighFlux ? HIGH_FLUX_PHILOSOPHY_RULES : null,
    applyHighFlux ? HIGH_FLUX_OUTPUT_PAIRING_RULES : null,
    calorieRules,
    mandatoryCalorieTarget,
    targetsMaintenance
      ? 'MAINTENANCE FOCUS: Rebuild portions to the maintenance calorie target with normal followable plates (whole/half portions only — never 2.55 roti). Enough food to train and recover, not oversized piles. Header, daily totals, and meal lines must all match.'
      : null,
    `- ${CLIENT_PLAN_EDIT_WEEK_RULES}`,
    '- No cross-day references. No weekly progression narrative.',
  ]
    .filter((line): line is string => line != null)
    .join('\n')

  const userPrompt = [
    input.clientName ? `Client: ${input.clientName}` : null,
    '## Client request',
    clientRequest,
    input.coachNote?.trim() ? `\n## Additional context\n${input.coachNote.trim()}` : null,
    '',
    '## Current nutrition plan (background only)',
    input.nutritionText.trim() || '(empty)',
    '',
    '## Current workout plan (background only)',
    input.workoutText.trim() || '(empty)',
  ]
    .filter((line) => line != null)
    .join('\n')

  const providerMode = getPlanProviderMode()
  const started = Date.now()
  const model = MODELS.GPT_LUNA
  const response = await callPlanProvider(providerMode, {
    systemPrompt,
    userPrompt,
    model,
    maxTokens: LIMITS.MAX_SECTION_EDIT_TOKENS,
    temperature: PLAN_GENERATION_TEMPERATURE,
    mockText: JSON.stringify({
      nutritionPlan: buildMockRevision({
        section: 'nutrition',
        currentText: input.nutritionText,
        clientRequest,
        coachNote: input.coachNote,
        clientName: input.clientName,
        clientId: input.clientId,
      }),
      workoutPlan: buildMockRevision({
        section: 'workout',
        currentText: input.workoutText,
        clientRequest,
        coachNote: input.coachNote,
        clientName: input.clientName,
        clientId: input.clientId,
      }),
    }),
  })

  const parsed = extractBothSections(response.text)
  if (!parsed) {
    throw new ClaudeResponseError('AI returned an invalid combined plan edit.')
  }

  let nutritionPlan = syncStoredDietText(
    stripPlanEditMetaLanguage(
      stripClientWeekHandoffLanguage(normalizeAiPlanProse(parsed.nutritionPlan))
    ),
    {
      previousCalories: parseHeaderCalories(input.nutritionText),
      preserveCalories,
      explicitTargetKcal:
        input.profile && !preserveCalories
          ? resolveClientCalorieTargets(input.profile)?.preferred
          : undefined,
      floorKcal: input.profile
        ? (resolveClientCalorieTargets(input.profile)?.preferred ??
          resolveDietFloorKcal(input.profile.weight))
        : undefined,
    }
  )
  let workoutPlan = stripPlanEditMetaLanguage(
    stripClientWeekHandoffLanguage(normalizeAiPlanProse(parsed.workoutPlan))
  )
  if (!nutritionPlan || !workoutPlan) {
    throw new ClaudeResponseError('AI returned empty section text.')
  }

  // Client-change edits sometimes paste a full NUTRITION PLAN into workout_plan.
  // Normalize section boundaries before we persist so clients never see 2 diets / 0 workouts.
  const separated = applyParsedSectionsToFormData({
    client_id: input.clientId ?? '',
    title: 'Client change edit',
    phase: 'Phase 1',
    nutrition_plan: nutritionPlan,
    workout_plan: workoutPlan,
    cardio_plan: '',
    supplement_plan: '',
    coach_notes: '',
  })
  nutritionPlan = separated.nutrition_plan.trim() || nutritionPlan
  const rawWorkoutKind = classifyPlanText(workoutPlan)
  workoutPlan =
    separated.workout_plan.trim() ||
    (rawWorkoutKind === 'diet' || rawWorkoutKind === 'mixed' ? '' : workoutPlan)
  if (!nutritionPlan || !workoutPlan) {
    throw new ClaudeResponseError('AI returned empty section text after section split.')
  }
  const alignedWorkout = sectionTextMismatch('workout', workoutPlan)
  if ('error' in alignedWorkout) {
    throw new ClaudeResponseError(alignedWorkout.error)
  }
  workoutPlan = alignedWorkout.text
  if (isWorkoutPaused(workoutPlan) || countParsedWorkoutExercises(workoutPlan) === 0) {
    throw new ClaudeResponseError(
      'Workout revision has no trackable exercises after parsing. Refusing to overwrite live workout.'
    )
  }
  if (workoutWithholdsTraining(workoutPlan)) {
    throw new ClaudeResponseError(
      'Workout revision withheld training for medical reasons. Refusing to overwrite live workout.'
    )
  }

  if (input.profile) {
    // Client-change path keeps the stored preference — only coach section edits expand diet.
    const preferenceSafety = enforceDietPreference(
      { meals: [{ example: nutritionPlan }] },
      input.profile.diet_preference,
      dietScanOptionsFromProfile(input.profile)
    )
    if (!preferenceSafety.ok) {
      throw new ClaudeResponseError(`Diet revision failed preference safety: ${preferenceSafety.error}`)
    }
  }

  const summary = `Rewrote diet and workout from client request.`

  await logAiGeneration({
    clientId: input.clientId ?? null,
    coachId: null,
    action: 'edit_plan_both',
    model: response.model,
    latencyMs: Date.now() - started,
    promptTokens: response.inputTokens,
    completionTokens: response.outputTokens,
    retryCount: 0,
    validationResult: 'ok',
    success: true,
    knowledgeRefs: null,
    renderedOutput: { summary },
  }).catch(() => undefined)

  return {
    nutritionPlan,
    workoutPlan,
    model: response.model,
    inputTokens: response.inputTokens,
    outputTokens: response.outputTokens,
    summary,
  }
}
