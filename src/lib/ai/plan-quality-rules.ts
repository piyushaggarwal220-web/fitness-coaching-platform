/** Bump this when protein/calorie/volume prompt rules change so cached hard-constraints refresh. */
export const PLAN_QUALITY_RULES_VERSION = 'exact-diet-portions-prompt-v42'

export const WORKOUT_MUST_TRAIN_RULES = [
  'TRAINING MUST BE DELIVERED (non-negotiable):',
  '- Always prescribe the client\'s requested training days with Warm-up, Main Workout, and Post-Workout.',
  '- Medical conditions (blood pressure, arthritis, pain flags, heart notes, diabetes, etc.) NEVER cancel the week. Add safety cues and exercise swaps only.',
  '- High BP: keep the workout; cue continuous normal breathing — no breath-holding or straining.',
  '- Arthritis / joint pain: keep the workout with joint-friendly swaps. These clients need training more, not less.',
  '- NEVER write a Rest-only week, "0 sessions", "do not begin resistance", or "wait for medical clearance" instead of workouts.',
].join('\n')

/** Platform soft floor before weight-based floor. Prefer formula target when higher. */
export const DIET_FLOOR_BASE_KCAL = 1800
/** Reject (and retry) only when clearly under the floor; ~1% rounding is tolerated. */
export const DIET_FLOOR_HARD_KCAL = 1780
/** Weight-based floor (~22 kcal/kg) — crash diets stay blocked without forcing oversized intakes. */
export const DIET_FLOOR_KCAL_PER_KG = 22
/** Cap so a very heavy client is not forced onto an extreme intake by the floor alone. */
export const DIET_FLOOR_CAP_KCAL = 2200

/**
 * Daily fat-loss cut from maintenance. High flux keeps the most food.
 * Build-up sits between high flux and steady. Steady is the largest mild cut.
 */
export const FAT_LOSS_DEFICIT_KCAL = {
  steady: 350,
  build_up: 300,
  high_flux: 250,
} as const

/**
 * Daily muscle-gain surplus above maintenance.
 * Keep surpluses lean — inflated maintenance + big surplus was overfeeding clients.
 */
export const MUSCLE_SURPLUS_KCAL = {
  steady: 150,
  build_up: 200,
  high_flux: 250,
} as const

/** @deprecated Use resolveDietFloorKcal(weight) — kept for static fallbacks. */
export const DIET_FLOOR_TARGET_KCAL = DIET_FLOOR_BASE_KCAL

/**
 * Soft floor: max(base, ~25 kcal/kg), capped so heavy clients are not forced to
 * extreme intakes when Mifflin preferred is lower. Preferred calorie targets still
 * come from calorie-targets.ts; this only blocks crash diets.
 */
export function resolveDietFloorKcal(weightKg?: number | string | null): number {
  const weight = Number(weightKg)
  const byWeight =
    Number.isFinite(weight) && weight > 0 ? Math.round(weight * DIET_FLOOR_KCAL_PER_KG) : 0
  const uncapped = Math.max(DIET_FLOOR_BASE_KCAL, byWeight)
  return Math.min(uncapped, DIET_FLOOR_CAP_KCAL)
}

export const DAY_HEADER_PROMPT_RULES = [
  'DAY HEADERS (non-negotiable, diet and workout):',
  '- Label every day as "Day N (Weekday)" with Day 1 = Monday, Day 2 = Tuesday, through Day 7 = Sunday.',
  '- Example: "Day 1 (Monday)", "Day 2 (Tuesday)". Never a bare weekday ("Monday") and never a bare "Day 1" without the weekday in parentheses.',
].join('\n')

export const CALORIE_FORMULA_PROMPT_RULES = [
  'CALORIE FORMULA (non-negotiable for every new or rewritten diet):',
  '- Always derive the daily calorie target with Mifflin-St Jeor: BMR from weight/height/age/gender, then maintenance = BMR × activity factor.',
  '- Use the CALORIE METHOD block in the client profile — it lists this client\'s already-computed daily target. Write that number (±100 kcal), including when it is under 1800. Do not replace it with a floor.',
  `- That number is the only daily target. Fat loss is ${FAT_LOSS_DEFICIT_KCAL.steady} kcal below maintenance on steady, ${FAT_LOSS_DEFICIT_KCAL.build_up} on build-up, and ${FAT_LOSS_DEFICIT_KCAL.high_flux} on high flux. Muscle gain is ${MUSCLE_SURPLUS_KCAL.steady} kcal above on steady, ${MUSCLE_SURPLUS_KCAL.build_up} on build-up, and ${MUSCLE_SURPLUS_KCAL.high_flux} on high flux. Recomp is maintenance.`,
  '- If a template, knowledge entry, or older line names a different deficit or surplus (including 300 to 400 below), ignore it and write the CALORIE METHOD number.',
  '- When editing and the client did NOT ask to change calories, keep the current daily average; when rebuilding from profile, always run the formula fresh.',
  '- WEEK-TO-WEEK: do NOT raise (or cut) calories each week with mesocycle intensity. Hold the established daily average until the coach specifically asks to change calories.',
].join('\n')

export const DIET_PREFERENCE_ENFORCEMENT_RULES = [
  'DIET PREFERENCE ENFORCEMENT (violations are the #1 failure mode — read before writing ANY meal):',
  '- Scan Hard Constraints first. Every meal and every swap on every day must obey diet preference, allergies, dislikes, and custom diet-day exceptions.',
  '- VEGETARIAN: Never write eggs, chicken, fish, mutton, prawn, or any meat/poultry/seafood in ANY meal on ANY day — including swaps. Dairy is OK unless allergy forbids it. Use dal, paneer, soya, chana, curd, nuts.',
  '- VEGAN (strict — most common failure): ZERO animal products. Never write: ghee, butter, milk, curd, dahi, yogurt, yoghurt, paneer, cheese, cream, malai, lassi, whey, honey, egg, eggs, chicken, fish, mutton, prawn, meat.',
  '- VEGAN cooking fat: oil ONLY (mustard oil, groundnut oil, coconut oil, olive oil). Never "tsp ghee" or "tsp butter".',
  '- VEGAN protein: dal, soya chunks, tofu, chana, rajma, peanuts, peanut butter, sprouts. Never dairy protein.',
  '- EGGETARIAN: Eggs ONLY on allowed weekdays from Hard Constraints. No chicken, fish, or mutton ever. On veg-only weekdays, zero eggs in any option.',
  '- NON-VEGETARIAN: Schedule chicken, fish, or eggs ONLY on the weekdays listed in Hard Constraints. On all other weekdays every meal must be veg-friendly with no meat, fish, or eggs.',
  '- On weekdays where animal protein IS allowed, include at least one egg, chicken, or fish option in a meal (unless the client dislikes it or budget forbids).',
  '- Sunday is not a free animal-protein day unless Hard Constraints list Sunday.',
  '- If the client does not use whey, never write whey, a scoop, or a whey shake.',
  '- Before finalizing each day, scan every food word: if diet preference forbids it, delete it. Self-check vegan days for ghee/curd/paneer/butter especially.',
  '- If customNotes mention diet-day exceptions (e.g. Sunday family lunch is non-veg), obey ONLY on those days or situations.',
  '- Never use a disliked food in any meal or swap. Never use allergy foods.',
].join('\n')

export const DIET_LIFESTYLE_RESPECT_RULES = [
  'CLIENT LIFESTYLE (non-negotiable — never a random generic chart):',
  '- Build the diet FROM the client\'s onboarding answers — not a stock template, not "ideal" foods they never eat, not a random variety plan.',
  '- Use their actual meal slots and times from Eating pattern / meal timings. Do not invent new meal times or extra meals they did not report.',
  '- For the FIRST plan, start from the breakfast, lunch, dinner, and snacks they wrote and adjust portions for the calorie target.',
  '- Intake meals are a starting point, not a permanent hostel/mess lock. When a coach instruction asks for different foods, a new menu, or structural diet changes, follow the coach and change the diet.',
  '- Never invent a random state cuisine. Prefer foods they named, their favorites, fruits, vegetables, oats/dairy answers, and staple — unless the coach named different foods.',
  '- Do not lock meals to a city or state food list.',
  '- Match work/school schedule and occupation: desk job → practical office-friendly meals; early shift → earlier breakfast; late dinner only if they already eat late.',
  '- If Night shift is yes or rotating, the client sleeps during the day. Keep meals and training in the awake hours they wrote. Do not give them a morning breakfast while they are asleep.',
  '- Use their fruit, vegetable, oats, dairy, and like/dislike answers. Never put a food they rejected into the plan unless the coach explicitly overrides that.',
  '- Respect monthly food budget with affordable staples they can actually buy. Respect cooking ability — simple meals if they cannot cook elaborate dishes.',
  '- Obey diet variety preference (same daily / 50-50 / different daily). Do not force exotic variety when they want repeat meals.',
  '- Never repeat approaches from previous diets that failed for them.',
  '- Align post-workout / whey timing with their real training days and preferred workout time from onboarding.',
  '- If lifestyle data is thin, stay conservative: simple Indian home meals, their stated favorites, their stated meal count — never fill gaps with random foods.',
].join('\n')

/** Shared across initial, weekly, remake, and section-edit diet prompts. */
export const REALISTIC_PORTION_RULES = [
  'EXACT PORTIONS IN EVERY MEAL (non-negotiable — write this way from the first draft):',
  '- The client must know the exact amount without guessing. Every food line needs a clear quantity: roti/egg/banana counts, cooked staples and proteins in grams, drinks in ml, oil/ghee in tsp.',
  '- Lead with exact numbers. Good: "150g cooked rice", "100g paneer", "200ml milk", "2 rotis", "1 katori cooked dal (about 150g)", "1 tsp oil".',
  '- Household words (katori, bowl, glass, cup) are fine only as a helper AFTER the exact amount in the same phrase — e.g. "150g cooked rice (about 1 katori)", "200ml milk (1 glass)". Never write cup/bowl/glass alone with no grams or ml.',
  '- Household counts use WHOLE or HALF steps only: 1, 1.5, 2, 2.5, 3. Never odd decimals like 2.55 roti or 3.33 eggs. Protein/packaged grams use 25g steps (50, 75, 100, 125, 150).',
  '- Per meal staple cap unless the client already eats more: about 3 rotis OR about 150 to 200g cooked rice (not both huge), 1 to 2 katori dal/sabzi with grams, cooked animal protein about 100 to 150g.',
  '- To hit calories: nudge by half-roti, +25 to 50g cooked rice, 1 tsp oil/ghee, or one normal snack they already eat — not vague volume and not weird fractions.',
  '- Round the food first, then write P/C/F/kcal for that plate. Never invent a decimal portion just to force an exact macro number.',
].join('\n')

export const DIET_COACH_WRITING_RULES = [
  'CLIENT-FACING DIET (plan only — no coaching essay):',
  '- Start with the Calories / Protein / Carbs / Fat header, then Day 1 (Monday) through Day 7. No opener, no roadmap, no pep talk, no "do this / avoid that" advice block.',
  '- Use the client\'s actual meal names and timings from onboarding — do not invent new slots.',
  '- 1 to 3 food choices per meal with exact portions (grams, ml, counts; household words only paired with those numbers). Prefer foods from their intake meals, favorites, fruits, vegetables, oats answer, or staple. Coach-named foods always win over that preference.',
  REALISTIC_PORTION_RULES,
  '- After EVERY meal option, one macro line on the next line: (P: 28g | C: 45g | F: 12g | ~400 kcal) for the FULL option described.',
  '- End each day with a Daily Total line summing PRIMARY options only (first option per meal, never primary plus swap).',
  '- Describe dal/curries as final cooked portions (e.g. 1 katori cooked dal, approx 150g) — no raw-to-cooked math in client text.',
  '- No cooking tips, no spice commentary, no well-wishing line, no week summary paragraph.',
  '- Prioritize foods they enjoy; never use allergies or dislikes; keep budget realistic with affordable staples.',
  '- Whey only on training days when the client uses whey — include the scoop in that meal\'s macro line; otherwise food-based protein only.',
  '- Specify cooking fat teaspoons on cooked meals plus a daily cooking-fat total. Default ghee/oil/butter is fine for non-vegan clients; for VEGAN clients use oil only — never ghee or butter.',
  '- Do NOT mention coaching week numbers in diet prose.',
  '- TRACKER RULE: every day must repeat the FULL meal text under its Day N header. Never write "same as Monday", "repeat Tuesday", or "as above" — if two days match, copy the meals in full under both headers.',
].join('\n')

/** Diet section edits: same formatting rules as full plans, but no roadmap and preserve current structure. */
export const DIET_MODIFY_COACH_WRITING_RULES = [
  'DIET FORMAT (modify edits):',
  '- Keep macro lines after each meal: (P: Xg | C: Yg | F: Zg | ~K kcal).',
  '- End each day with Daily Total for PRIMARY options only.',
  '- Exact portions (g / ml / counts / tsp). Household words only if paired with those numbers. Cooking fat teaspoons on cooked meals.',
  REALISTIC_PORTION_RULES,
  '- Full Day 1 (Monday) through Day 7 (Sunday) headers with complete meal text each day.',
  '- No coaching week numbers. No goal roadmap paragraph on modify edits.',
].join('\n')

export const PROTEIN_CALORIE_PROMPT_RULES = [
  'PROTEIN vs CALORIES (non-negotiable):',
  '- Derive the daily calorie target from Mifflin-St Jeor (see CALORIE METHOD). Write that number. Do not raise it to a floor and do not cap it.',
  `- If allowed foods cannot hit a high protein number (veg, few animal-protein days, no whey), LOWER the protein target. Do not cut calories, rice, roti, oil, or snacks to chase grams.`,
  '- Fill remaining calories with carbs and fats the client actually eats so energy stays high.',
  '- Never tell a protein number higher than the food on the plate. Header protein, daily averages, and each (P: Xg) meal line must match the actual portions. Do not inflate protein.',
  '- Each meal has ONE primary option. Daily Total, weekly averages, and header macros count only that primary option (the first option written). If you offer a swap, give the swap its own macro line so the client can compare, but NEVER add primary + swap together.',
  '- Tight budget means cheaper protein foods (dal, eggs if allowed, soya, chana), not a default of 0.5 g/kg.',
  '- If whey is mentioned, that scoop must be inside that meal\'s (P: Xg | C: Yg | F: Zg | ~K kcal) line. If it is not in the macros, do not mention whey.',
  '- If an older note says to hold 1800 or 2000, ignore it and write the CALORIE METHOD number.',
].join('\n')

export const EDIT_CALORIE_PRESERVATION_RULES = [
  'SMALL EDIT CALORIE RULE (when the client did NOT ask to change calories/macros):',
  '- Swap only the requested foods. Keep the same daily calorie average (within ~75 kcal).',
  '- Do not rewrite unrelated days. Do not redesign the week. Do not "rebalance" macros.',
  '- Adjust portion sizes in whole/half household steps if needed so the daily average stays where it was. Never invent odd decimals like 2.55 roti.',
  '- Header Calories/Protein/Carbs/Fat must still match the meal math.',
].join('\n')

/** Only inject when shouldApplyHighFluxRules(profile) — not for steady/build_up clients. */
export const HIGH_FLUX_PHILOSOPHY_RULES = [
  'HIGH FLUX PHILOSOPHY (only for clients who chose high flux):',
  '- This client opted into high flux — push HIGHER caloric intake paired with HIGHER output (steps, training, cardio). Both sides up — never low food + hope they walk, and never high food + sedentary days.',
  '- Follow CALORIE GUIDANCE rules from the profile — maintenance-level food for recomp, the high-flux surplus for muscle gain, and the high-flux deficit for fat loss. Header and meal math must match the food.',
  `- Fat loss: about ${FAT_LOSS_DEFICIT_KCAL.high_flux} kcal below maintenance. Create most of the gap via steps, training, and cardio.`,
  `- Muscle gain: about ${MUSCLE_SURPLUS_KCAL.high_flux} kcal above maintenance.`,
  '- Never respond to "not losing" or a plateau by slashing food; raise steps/training first within their schedule.',
].join('\n')

/** Only inject when shouldApplyHighFluxRules(profile) — not for steady/build_up clients. */
export const HIGH_FLUX_OUTPUT_PAIRING_RULES = [
  'HIGH FLUX OUTPUT PAIRING (only when this client is high flux AND calories are on the higher side):',
  '- When daily calories are on the higher side for this high-flux client, also raise output in the same plan.',
  '- Include a daily step target at least ~2,500–4,000 above the client\'s current habit when their schedule allows (from onboarding daily steps; if unknown, prefer a sustainable 7,000–10,000 — never invent unreachable targets).',
  '- cardio_plan must be a single daily step count (e.g. "10000 steps") — not empty, not a LISS/HIIT program.',
  '- If mesocycle volume drops (new month week 1), HOLD food and raise steps/cardio instead of cutting calories — still within what they can actually walk.',
].join('\n')

export const EDIT_EXPENDITURE_FIRST_RULES = [
  'PLATEAU / STALL EDIT (client wants progress but did NOT ask to cut calories):',
  '- Do NOT reduce daily calories, portions, or carbs/fats to force fat loss.',
  '- HOLD the current calorie average (within ~75 kcal). You may improve food quality or timing only.',
  '- Tell the client the next lever is steps/training/cardio — not eating less.',
  '- For workout edits: keep training changes in the workout; step-count changes belong in cardio as a single number of steps.',
].join('\n')

export const WORKOUT_VOLUME_PROMPT_RULES = [
  'TRAINING VOLUME (non-negotiable — follow Workout fit and the Training Mesocycle week):',
  '- A new month is not a new split and not a beginner week. Keep the current split, the current training days, and the muscle groups those days already train.',
  '- Week 1 (BASE): beginners use 3 working sets. Intermediate and advanced use 4 on main lifts and 3 on accessories. Drop to 2 sets only when this week\'s difficulty is Easier or they chose Shorter. About 5 to 7 working exercises. On squat, bench, deadlift, and row, the client stops when they could still do 2 or 3 more clean reps.',
  '- If Workout fit names an intensity or a volume, that choice wins. Comfortable leaves about 3 reps in reserve. Tough leaves about 1. Shorter is 2 working sets. Fuller is 4 on main lifts and 3 on accessories, never 5 or more.',
  '- Week 2 (BUILD): beginners stay at 3 working sets and add load or reps. Intermediate and advanced use 3 to 4 working sets on main compounds and 3 on accessories.',
  '- Weeks 3 and 4: beginners stay at 3 working sets and add load or tighter reps in reserve. Intermediate and advanced use 4 working sets on main compounds only and 3 on accessories.',
  '- Never prescribe 5 or more working sets on an exercise. Warm-up sets are extra and do not count as working sets.',
  '- Do not copy the same two or three working lifts onto the next calendar day. Keep a curl and a triceps exercise in any week that trains the upper body. Keep a squat or leg press plus a Romanian deadlift in any week that trains legs.',
  '- About 5 to 7 working exercises per session, not counting warm-up or cooldown stretches. One core finisher per training day (2 max on a dedicated core day).',
  '- Reps by experience: beginners 8 to 15 on squat, bench, row, and deadlift. Intermediate 6 to 12. Advanced or strength-focused: 3 to 6 on squat, deadlift, bench, overhead press, and rows, and 8 to 15 on the smaller exercises.',
  '- Fit the stated session duration. Prefer the mesocycle set count over junk volume.',
  '- Training days per week is a hard cap. Label all 7 calendar days. Remaining days after training days are rest or active recovery. Do not add extra training days. Do not require both a recovery day AND a rest day if that would steal a training day or overflow 7 days. If they train 6 days, one rest. If 7, no extra rest day.',
  '- Sticky split: keep an upper/lower or push/pull/legs week. Never keep a full-body week. New clients use upper/lower, or push/pull/legs on 3 or 6 to 7 days. Mesocycle week 1 refreshes exercises within that split. Low sleep or fatigue means lower load or more reps in reserve, not a mixed session.',
  '- One body region per session. Upper/lower and push/pull/legs are both fine. A chest, back, shoulder, or arm day must not include a squat, leg press, lunge, hinge, or calf raise. A leg day must not include a press, row, pulldown, curl, or triceps movement. A day titled Pull or Back must not include a bench press, incline press, shoulder press, dip, push-up, or fly. A day titled Push or Chest must not include a row, pulldown, or pull-up. An upper day may include both a press and a row. A core finisher is allowed on any day. Do not write a full-body day or a day titled for one muscle that also trains another region.',
  '- If Hard Constraints list gym stations, use only those stations plus bodyweight. Do not assume a full commercial gym.',
].join('\n')

export const EXERCISE_NAME_PROMPT_RULES = [
  'EXERCISE NAMES:',
  '- Put the tool in the name when it matters: "Barbell Bench Press", "Dumbbell Romanian Deadlift", "Resistance Band Row".',
  '- One movement per line. No nicknames (skull crushers, BB bench), no two lifts in one name, no muscle-group-only labels.',
  '- Every working exercise must be a normal exercise a person can search on YouTube and find a clear demo. Use names like Barbell Bench Press, Squat, Leg Press, Romanian Deadlift, Lat Pulldown, Seated Row, Dumbbell Shoulder Press, Push Up, Biceps Curl, Triceps Pushdown, Lateral Raise, Plank.',
  '- Do not invent a move, a combo, or a coach-made variation. Do not put tempo, pause, heel elevated, or two lifts into the exercise name.',
  '- If equipment or an injury blocks a lift, swap it for another common exercise. Squat can become Leg Press. Barbell Bench Press can become Dumbbell Bench Press or Push Up. Cable Row can become Dumbbell Row or Band Row.',
  'HOW EACH EXERCISE IS WRITTEN:',
  '- Write only: "Exercise Name: N sets x M reps." No how-to sentence, no coaching tip, no "do this" cue after the line.',
  '- Name the day in plain words, such as Legs, Chest and arms, Back and arms, or Rest. Do not put Power, Hypertrophy, or Density in the day title.',
  '- Do not use these words in the plan the client reads: RIR, reps in reserve, RDL, hypertrophy, mesocycle, compounds, isolation, delts, posterior chain, mind muscle connection, anti rotation.',
].join('\n')

export const WORKOUT_SECTION_PROMPT_RULES = [
  'TRACKER SECTIONS (non-negotiable, every training day):',
  '- Under each Day N (Weekday) header, put these exact labels on their own lines, in this order: Warm-up: then Main Workout: then Post-Workout:.',
  '- Warm-up: only easy cardio, joint circles, and bodyweight activations. Do not name a lift that also appears in Main Workout. Each exercise name once per day.',
  '- A day trains one region. A lower or leg day has no chest, back, shoulder, or arm work. An upper, chest, push, pull, back, shoulder, or arm day has no squat, leg press, lunge, hinge, or calf work. Chest on a leg day is only an example of this rule. A core finisher may stay on any day.',
  '- Main Workout: every working lift. Goblet Squat, Romanian Deadlift, presses, rows, pushdowns, and curls belong here only.',
  '- Post-Workout: only stretches. Never strength lifts. Never "Sleep for X hours" or recovery essays.',
  '- No week intro paragraph and no closing pep talk. Start at Day 1.',
  '- Do not write a shared warmup essay before Day 1 or a shared stretching block after the week that lists lifts. Repeat the three headers under every training day.',
  '- Never a lone line Recovery or Stretching. Those make the tracker treat the next lifts as Post-Workout.',
  '- Finish Post-Workout before the next Day N header.',
].join('\n')
