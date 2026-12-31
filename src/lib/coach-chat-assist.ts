import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { MODELS } from '@/lib/ai/config'
import { buildCoachEditDietProfilePatch } from '@/lib/ai/diet-preference-guard'
import { editPlanSection } from '@/lib/ai/edit-plan-section'
import { generateOpenAIResponse } from '@/lib/ai/openai'
import { saveCoachTrainingDays } from '@/lib/ai/save-coach-training-days'
import {
  chatPauseAlsoEditsDiet,
  chatWorkoutPauseRequest,
  editedSectionMismatch,
  sectionsToEdit,
} from '@/lib/coach-chat-plan-sections'
import { recoverWorkoutPlanFromHistory } from '@/lib/recover-workout-plan'
import { activatePlan, getNextPlanVersion } from '@/lib/plans'
import {
  formatPauseDate,
  parseWorkoutPause,
  WORKOUT_RESUME_COACH_NOTE,
  workoutPauseCoachNote,
  workoutPauseMessageRule,
  workoutStillPausedError,
} from '@/lib/workout-pause'
import type { OnboardingProfile, Plan } from '@/types/database'

type AssistDecision = {
  updatePlan: boolean
  /** Which plan sections the request is about. Untouched sections are copied, never rewritten. */
  touchesNutrition: boolean | null
  touchesWorkout: boolean | null
  instruction: string
  coachNote: string
  summary: string
  /** How long to stop all training, or '' when training continues. */
  workoutPause: string
}

function clip(value: string | null | undefined, max: number): string {
  const text = value?.replace(/\s+/g, ' ').trim() ?? ''
  if (!text) return ''
  return text.length <= max ? text : `${text.slice(0, max).trimEnd()}…`
}

async function loadChatContext(
  admin: SupabaseClient,
  clientId: string,
  conversationId: string,
  messageIds?: string[],
  options?: { includeCheckins?: boolean }
) {
  const includeCheckins = options?.includeCheckins !== false
  const messageQuery = admin
    .from('conversation_messages')
    .select('id, sender_type, content, created_at')
    .eq('conversation_id', conversationId)
  // null = recent chat overview. [] = intentionally no messages. ids = only those rows.
  const messagesPromise =
    messageIds == null
      ? messageQuery.order('created_at', { ascending: false }).limit(40)
      : messageIds.length === 0
        ? Promise.resolve({ data: [] as Array<{
            id: string
            sender_type: string
            content: string | null
            created_at: string
          }>, error: null })
        : messageQuery.in('id', messageIds)

  const checkinsPromise = includeCheckins
    ? admin
        .from('checkins')
        .select(
          'checkin_type, coaching_week, submitted_at, weight, questions_for_coach, progress_notes, adherence_wins, adherence_struggles, pain_injuries'
        )
        .eq('client_id', clientId)
        .order('submitted_at', { ascending: false })
        .limit(4)
    : Promise.resolve({ data: [] as Array<Record<string, unknown>>, error: null })

  const [{ data: messages, error: messageError }, { data: checkins }, { data: plan }, { data: profile }] =
    await Promise.all([
      messagesPromise,
      checkinsPromise,
      admin
        .from('plans')
        .select('*')
        .eq('client_id', clientId)
        .eq('active', true)
        .maybeSingle(),
      admin.from('profiles').select('*').eq('id', clientId).maybeSingle(),
    ])

  if (messageError) throw new Error(`Could not read the selected messages: ${messageError.message}`)
  if (messageIds && messageIds.length > 0 && (messages ?? []).length === 0) {
    throw new Error('Those messages are not in this chat.')
  }
  if (messageIds && messageIds.length > 0 && (messages ?? []).length < messageIds.length) {
    throw new Error('Some selected messages are not in this chat.')
  }

  const transcript = [...(messages ?? [])]
    .sort((a, b) => new Date(a.created_at as string).getTime() - new Date(b.created_at as string).getTime())
    .map((row) => {
      const who = row.sender_type === 'client' ? 'Client' : row.sender_type === 'coach' ? 'Coach' : 'Note'
      return `${who}: ${clip(row.content as string | null, 700) || '(attachment)'}`
    })
    .join('\n')

  const checkinText = ((checkins ?? []) as Array<Record<string, unknown>>)
    .map((row) => {
      const kind = row.checkin_type === 'mid_week' ? 'Mid-week' : 'Weekly'
      return [
        `${kind} week ${row.coaching_week ?? '?'}:`,
        row.weight ? `weight ${row.weight}` : '',
        clip(row.questions_for_coach as string | null, 400),
        clip(row.progress_notes as string | null, 400),
        clip(row.adherence_wins as string | null, 300),
        clip(row.adherence_struggles as string | null, 300),
        clip(row.pain_injuries as string | null, 300),
      ]
        .filter(Boolean)
        .join(' ')
    })
    .join('\n')

  return {
    transcript,
    checkinText,
    plan: (plan as Plan | null) ?? null,
    profile: (profile as OnboardingProfile | null) ?? null,
  }
}

export async function summarizeCoachChat(
  admin: SupabaseClient,
  input: { clientId: string; conversationId: string }
): Promise<string> {
  const context = await loadChatContext(admin, input.clientId, input.conversationId)
  const generated = await generateOpenAIResponse({
    systemPrompt: [
      'You write a private note for the coach. The client never sees it.',
      'Summarize what this client has said in coach chat and in the latest check-ins.',
      'Include requests to change diet, training, running, or schedule.',
      'Plain sentences. Do not address the client. Do not call yourself an AI.',
    ].join(' '),
    userPrompt: `Chat:\n${context.transcript || '(no messages yet)'}\n\nCheck-ins:\n${context.checkinText || '(none)'}`,
    model: MODELS.GPT_LUNA,
    maxTokens: 500,
    temperature: 0.3,
  })
  const summary = generated.text.trim()
  if (!summary) throw new Error('Summary came back empty.')
  return summary
}

function planTextForCoachQuestion(plan: Plan): string {
  return [
    plan.title ? `Title: ${plan.title}` : '',
    plan.phase ? `Phase: ${plan.phase}` : '',
    plan.coach_notes?.trim() ? `Coach notes on the plan:\n${clip(plan.coach_notes, 1200)}` : '',
    plan.nutrition_plan?.trim() ? `Diet:\n${clip(plan.nutrition_plan, 8000)}` : '',
    plan.workout_plan?.trim() ? `Workout:\n${clip(plan.workout_plan, 8000)}` : '',
    plan.cardio_plan?.trim() ? `Cardio:\n${clip(plan.cardio_plan, 2000)}` : '',
    plan.supplement_plan?.trim() ? `Supplements:\n${clip(plan.supplement_plan, 1500)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

export async function answerCoachPlanQuestion(
  admin: SupabaseClient,
  input: {
    clientId: string
    conversationId: string
    coachId: string
    question: string
    messageIds?: string[]
  }
): Promise<{ answer: string }> {
  const question = input.question.trim()
  if (!question) throw new Error('Write a question about the plan.')
  if (question.length > 1500) throw new Error('That question is too long.')

  const selectedOnly = (input.messageIds?.length ?? 0) > 0
  const context = await loadChatContext(
    admin,
    input.clientId,
    input.conversationId,
    input.messageIds ?? [],
    { includeCheckins: false }
  )
  if (!context.profile) throw new Error('Client profile was not found.')
  if (context.profile.coach_id !== input.coachId) throw new Error('This client is not assigned to you.')
  if (!context.plan?.nutrition_plan?.trim() && !context.plan?.workout_plan?.trim()) {
    throw new Error('This client has no active plan to ask about.')
  }

  const planBody = planTextForCoachQuestion(context.plan)
  const generated = await generateOpenAIResponse({
    systemPrompt: [
      'You help the human coach answer the client about the live plan that was delivered.',
      'Your reply is private for the coach. The client never sees it unless the coach copies it.',
      selectedOnly
        ? 'Use only the selected chat messages below as chat context. Ignore any other chat history.'
        : 'No chat messages were selected. Answer from the live plan and the coach question only.',
      'If the plan does not say, say that clearly. Do not invent meals, exercises, sets, or calories.',
      'Write in plain sentences the coach can send or adapt to the client.',
      'Do not change the plan. Do not call yourself an AI, Smart Coach, or bot.',
      'Keep the answer under 180 words unless the coach asked for detail.',
    ].join(' '),
    userPrompt: [
      `Client name: ${context.profile.name || 'Client'}`,
      `Coach question:\n${question}`,
      selectedOnly
        ? `Selected chat messages only:\n${context.transcript}`
        : 'Selected chat messages: (none)',
      `Live plan delivered to the client:\n${planBody || '(empty)'}`,
    ].join('\n\n'),
    model: MODELS.GPT_LUNA,
    maxTokens: 900,
    temperature: 0.2,
  })
  const answer = generated.text.trim()
  if (!answer) throw new Error('No answer came back.')
  return { answer }
}

class TruncatedPlanDecisionError extends Error {
  constructor() {
    super('The plan decision was cut off before it finished.')
    this.name = 'TruncatedPlanDecisionError'
  }
}

function parseDecision(raw: string): AssistDecision {
  const trimmed = raw.trim()
  const jsonText = trimmed.startsWith('{') ? trimmed : trimmed.match(/\{[\s\S]*\}/)?.[0]
  if (!jsonText) throw new Error('Could not read the plan decision.')
  let parsed: Partial<AssistDecision>
  try {
    parsed = JSON.parse(jsonText) as Partial<AssistDecision>
  } catch (error) {
    const detail = error instanceof SyntaxError ? error.message : ''
    if (/unterminated string|unexpected end of json/i.test(detail)) {
      throw new TruncatedPlanDecisionError()
    }
    throw new Error('Could not read the plan decision.')
  }
  return {
    updatePlan: parsed.updatePlan === true,
    touchesNutrition: typeof parsed.touchesNutrition === 'boolean' ? parsed.touchesNutrition : null,
    touchesWorkout: typeof parsed.touchesWorkout === 'boolean' ? parsed.touchesWorkout : null,
    instruction: typeof parsed.instruction === 'string' ? parsed.instruction.trim() : '',
    coachNote: typeof parsed.coachNote === 'string' ? parsed.coachNote.trim() : '',
    summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
    workoutPause: typeof parsed.workoutPause === 'string' ? parsed.workoutPause.trim() : '',
  }
}

export async function publishPlanFromCoachChat(
  admin: SupabaseClient,
  input: {
    clientId: string
    conversationId: string
    coachId: string
    messageIds: string[]
    coachComment: string
  }
): Promise<{ updated: boolean; planId: string | null; summary: string }> {
  const coachComment = input.coachComment.trim()
  // Plan edits from the chat picker must not pull in the rest of the thread or check-ins.
  const context = await loadChatContext(admin, input.clientId, input.conversationId, input.messageIds, {
    includeCheckins: false,
  })
  if (!context.profile) throw new Error('Client profile was not found.')
  if (context.profile.coach_id !== input.coachId) throw new Error('This client is not assigned to you.')
  if (!context.plan?.nutrition_plan?.trim() && !context.plan?.workout_plan?.trim()) {
    throw new Error('This client has no active plan to update.')
  }

  const hasSelectedMessages = input.messageIds.length > 0
  const currentPause = parseWorkoutPause(context.plan.workout_plan)
  const decisionPrompt = {
    systemPrompt: [
      'Return JSON only, with keys updatePlan, instruction, coachNote, summary, touchesNutrition, touchesWorkout, workoutPause.',
      'workoutPause is a string for how long ALL training should stop, such as "1 month", "10 days" or "till 20 Jan". Set it only when the coach asks to pause or stop the whole workout, or when selected messages say a doctor advised bed rest or complete rest from exercise for a stated time. Then also set updatePlan and touchesWorkout true. Otherwise set workoutPause to "". Ordinary pain, soreness, travel, or a request for lighter or home workouts is not a pause.',
      currentPause
        ? `${workoutPauseMessageRule(currentPause)} Set touchesWorkout false unless the request is about changing, extending or ending that pause.`
        : '',
      'Keep every value on one line. Do not put raw line breaks inside strings.',
      'summary is a private note for the coach, at most 60 words.',
      hasSelectedMessages
        ? 'The selected messages below are the only chat reference. Do not invent or reuse requests from other chats or check-ins.'
        : 'No chat messages were selected. Follow the coach comments only.',
      'Do not use weekly or mid-week check-in text. That is out of scope for this edit.',
      'The coach comments are instructions from the coach. Follow them.',
      'updatePlan is true when a selected message or a coach comment asks to change diet, training, running, steps, or schedule.',
      'touchesNutrition is true only when the change is about meals, food, calories, or macros. touchesWorkout is true only when the change is about exercises, sets, reps, training days, or workout structure. Set each to false when the change is not about it.',
      'instruction tells an editor exactly what to change and what to leave alone, at most 120 words. Include the coach comments.',
      'When selected messages report a problem (hunger, night shift timing, missing foods), instruction must state a concrete plan fix to apply now. Never tell the editor to ask the client a clarifying question.',
      'coachNote is 2 to 4 sentences the client will read, written as their coach. It may briefly explain the fix. It must not be only a question, and it must not replace the diet chart.',
      'Never say AI, Smart Coach, bot, or draft.',
    ].join(' '),
    userPrompt: `Selected messages:\n${context.transcript || '(none selected)'}\n\nCoach comments:\n${coachComment || '(none)'}`,
    model: MODELS.GPT_LUNA,
    temperature: 0.2,
  }
  // 700 output tokens is shared with reasoning and cuts this JSON mid-string
  // (the coach then sees "Unterminated string in JSON").
  let generated = await generateOpenAIResponse({ ...decisionPrompt, maxTokens: 4000 })
  let decision: AssistDecision
  try {
    decision = parseDecision(generated.text)
  } catch (error) {
    if (!(error instanceof TruncatedPlanDecisionError) && generated.stopReason !== 'max_tokens') {
      throw error
    }
    generated = await generateOpenAIResponse({ ...decisionPrompt, maxTokens: 8000 })
    decision = parseDecision(generated.text)
  }
  let summary = decision.summary || 'No summary was returned.'
  const instruction = [decision.instruction, coachComment ? `Coach comment: ${coachComment}` : '']
    .filter(Boolean)
    .join(' ')
  const pauseRequest = chatWorkoutPauseRequest({
    coachComment,
    instruction: decision.instruction,
    modelPause: decision.workoutPause,
    current: currentPause,
  })
  if (pauseRequest?.kind === 'invalid') throw new Error(pauseRequest.error)
  if (!pauseRequest && ((!decision.updatePlan && !coachComment) || !instruction)) {
    return { updated: false, planId: null, summary }
  }

  const active = context.plan
  // Only rewrite the sections the request is about. A diet change must never rewrite the workout.
  let { nutrition: touchesNutrition, workout: touchesWorkout } = sectionsToEdit(decision, instruction)
  if (pauseRequest) {
    touchesWorkout = true
    touchesNutrition = chatPauseAlsoEditsDiet(decision.touchesNutrition, instruction)
    summary =
      pauseRequest.kind === 'pause'
        ? `Paused the workout, steps and cardio till ${formatPauseDate(pauseRequest.until)}. ${touchesNutrition ? 'The diet was updated too.' : 'The diet is unchanged.'} Write "resume workout" here to bring training back.`
        : `Resumed the workout, steps and cardio.${touchesNutrition ? ' The diet was updated too.' : ''}`
  } else if (currentPause && touchesWorkout) {
    if (!touchesNutrition) throw new Error(workoutStillPausedError(currentPause))
    touchesWorkout = false
    summary = `${summary} The workout is still paused till ${formatPauseDate(currentPause.until)}. Write "resume workout" to bring it back.`
  }
  if (!touchesNutrition && !touchesWorkout) {
    return { updated: false, planId: null, summary }
  }
  const shared = {
    coachInstruction: instruction,
    editSource: 'coach' as const,
    remakeFromScratch: false,
    clientId: context.profile.id,
    clientName: context.profile.name,
    profile: context.profile,
  }
  const nutrition = touchesNutrition
    ? await editPlanSection({ section: 'nutrition', currentText: active.nutrition_plan ?? '', ...shared })
    : null
  const workout = touchesWorkout
    ? await editPlanSection({
        section: 'workout',
        currentText: active.workout_plan ?? '',
        ...shared,
        workoutPause: { request: pauseRequest },
      })
    : null
  const nutritionText = nutrition?.revisedText ?? active.nutrition_plan ?? ''
  let workoutText = workout?.revisedText ?? active.workout_plan ?? ''
  // A diet-only publish must not copy a broken workout (meal notes / chat text) forward.
  workoutText = await recoverWorkoutPlanFromHistory(admin, input.clientId, workoutText)

  // Refuse to publish a plan whose sections hold the wrong kind of text.
  const mismatch = editedSectionMismatch({
    nutritionText,
    workoutText,
    editedNutrition: Boolean(nutrition),
    editedWorkout: Boolean(workout),
  })
  if (mismatch) throw new Error(mismatch)

  // Coach said she can eat X — keep preference safety and the next prompt in sync.
  if (touchesNutrition) {
    const dietPatch = buildCoachEditDietProfilePatch(context.profile, instruction)
    if (dietPatch) {
      const { error: profileError } = await admin
        .from('profiles')
        .update({
          diet_preference: dietPatch.diet_preference,
          onboarding_data: dietPatch.onboarding_data,
          updated_at: new Date().toISOString(),
        })
        .eq('id', input.clientId)
      if (profileError) {
        console.error('[coach-chat-assist] diet preference expand failed:', profileError.message)
      }
    }
  }

  const now = new Date().toISOString()
  const version = await getNextPlanVersion(admin, input.clientId)
  const pauseNote =
    pauseRequest?.kind === 'pause'
      ? workoutPauseCoachNote(pauseRequest)
      : pauseRequest?.kind === 'resume'
        ? WORKOUT_RESUME_COACH_NOTE
        : ''
  const coachNote = pauseNote
    ? [pauseNote, touchesNutrition ? decision.coachNote : ''].filter(Boolean).join('\n\n')
    : decision.coachNote || 'Your plan is updated from what you sent in chat.'
  const { data: created, error: insertError } = await admin
    .from('plans')
    .insert({
      client_id: input.clientId,
      coach_id: input.coachId,
      title: 'Updated Plan',
      phase: active.phase,
      workout_plan: workoutText,
      nutrition_plan: nutritionText,
      cardio_plan: active.cardio_plan,
      supplement_plan: active.supplement_plan,
      coach_notes: coachNote,
      version,
      active: false,
      delivered_at: null,
      updated_at: now,
    })
    .select('id')
    .single()

  if (insertError || !created) throw new Error(insertError?.message ?? 'The updated plan could not be saved.')

  const published = await activatePlan(
    admin,
    {
      id: created.id as string,
      client_id: input.clientId,
      coach_id: input.coachId,
    },
    {
      resumeWorkout: pauseRequest?.kind === 'resume',
      newWorkoutPause: pauseRequest?.kind === 'pause',
    }
  )
  if (published.error) {
    await admin.from('plans').delete().eq('id', created.id)
    throw new Error(published.error)
  }

  if (workout) {
    await saveCoachTrainingDays(admin, { clientId: input.clientId, instruction, workout: workoutText })
  }

  return { updated: true, planId: created.id as string, summary }
}
