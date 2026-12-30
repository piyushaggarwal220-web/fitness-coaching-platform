import {
  extractStepCount,
  formatStepsOnlyCardio,
  isStepsOnlyCardioPlan,
} from '@/lib/ai/cardio-steps'

type Section = 'nutrition' | 'workout' | 'cardio'

const FOOD_ALIASES: Record<string, string[]> = {
  chicken: ['chicken'],
  egg: ['egg', 'omelette', 'omelet'],
  paneer: ['paneer'],
  soy: ['soy', 'soya', 'tofu', 'tempeh'],
  soya: ['soy', 'soya', 'tofu', 'tempeh'],
  tofu: ['tofu', 'tempeh', 'soya', 'soy'],
  tempeh: ['tempeh', 'tofu'],
  mushroom: ['mushroom'],
  olive: ['olive'],
  whey: ['whey'],
  onion: ['onion'],
  garlic: ['garlic'],
  potato: ['potato', 'aloo'],
  aloo: ['potato', 'aloo'],
  carrot: ['carrot'],
  beetroot: ['beetroot', 'beet'],
}

const STOP = new Set([
  'the',
  'all',
  'any',
  'and',
  'from',
  'please',
  'this',
  'week',
  'client',
  'asked',
  'told',
  'want',
  'wants',
  'dont',
  'does',
  'not',
  'use',
  'for',
  'dal',
  'chana',
  'instead',
  'everywhere',
  'request',
  'keep',
])

const SWAP: Record<string, string> = {
  chicken: 'dal',
  egg: 'poha',
  omelette: 'poha',
  omelet: 'poha',
  paneer: 'dal',
  soy: 'dal',
  soya: 'dal',
  tofu: 'chana',
  tempeh: 'chana',
  mushroom: 'cabbage',
  olive: 'cucumber',
  whey: 'dal',
  onion: 'cabbage',
  garlic: 'ginger',
  potato: 'lauki',
  aloo: 'lauki',
  carrot: 'beans',
  beetroot: 'beans',
  beet: 'beans',
}

function weekdaySlices(text: string): Map<string, string> {
  const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
  const lower = text.toLowerCase()
  const hits: { day: string; index: number }[] = []
  for (const day of days) {
    const idx = lower.search(new RegExp(`\\b${day}\\b`))
    if (idx >= 0) hits.push({ day, index: idx })
  }
  hits.sort((a, b) => a.index - b.index)
  const map = new Map<string, string>()
  for (let i = 0; i < hits.length; i++) {
    const start = hits[i]!.index
    const end = i + 1 < hits.length ? hits[i + 1]!.index : text.length
    map.set(hits[i]!.day, text.slice(start, end))
  }
  return map
}

function expandFood(word: string): string[] {
  const key = word.toLowerCase().replace(/s$/, '')
  return FOOD_ALIASES[key] ?? FOOD_ALIASES[word.toLowerCase()] ?? [key]
}

function collectFoodsFromChunk(chunk: string, into: string[]): void {
  const cleaned = chunk.toLowerCase().replace(/\s+(and|&|or)\s+/g, ' ')
  for (const part of cleaned.split(/[\s,/]+/)) {
    const word = part.trim()
    if (word.length < 3 || STOP.has(word)) continue
    into.push(...expandFood(word))
  }
}

export function dietRemovalTargets(instruction: string): string[] {
  const found: string[] = []
  const reTight =
    /(?:remove|no more|without|drop|cut out|eliminate|please no|don't want|do not want|doesn't want|does not want|can't do|cannot have|allergic to|asked to (?:drop|remove)|told (?:you|me|the coach) to (?:drop|remove)|avoid|\bno)\s+([a-z][a-z\s,]{1,60}?)(?=\s+(?:from|on|in|for|this|everywhere|swap|use|tue|thu|monday|tuesday|wednesday|thursday|friday|saturday|sunday|diet|workout)|[.]|$)/gi
  let match: RegExpExecArray | null
  while ((match = reTight.exec(instruction)) !== null) {
    collectFoodsFromChunk(match[1]!, found)
  }
  if (/jain|\bno onion\b|\bno garlic\b|root vegetables?|\bno root\b/i.test(instruction)) {
    found.push('onion', 'garlic', 'potato', 'aloo', 'carrot', 'beetroot')
  }
  return [...new Set(found)]
}

export function mentionedWeekdays(instruction: string): string[] {
  const days = new Set<string>()
  const aliases: Record<string, string> = {
    mon: 'monday',
    tue: 'tuesday',
    tues: 'tuesday',
    wed: 'wednesday',
    thu: 'thursday',
    thur: 'thursday',
    thurs: 'thursday',
    fri: 'friday',
    sat: 'saturday',
    sun: 'sunday',
  }
  const re = new RegExp(
    `\\b(${[...Object.keys(aliases), 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].join('|')})\\b`,
    'gi'
  )
  let match: RegExpExecArray | null
  while ((match = re.exec(instruction)) !== null) {
    const key = match[1]!.toLowerCase()
    days.add(aliases[key] ?? key)
  }
  return [...days]
}

function countWord(haystack: string, word: string): number {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`\\b${escaped}s?\\b`, 'gi')
  return haystack.match(re)?.length ?? 0
}

export function foodsPresentInDiet(
  diet: string,
  foods: string[],
  weekdays?: string[]
): string[] {
  const slices = weekdaySlices(diet)
  const bodies =
    weekdays && weekdays.length > 0
      ? weekdays.map((d) => slices.get(d) ?? '').filter(Boolean)
      : [diet]
  const scan = bodies.join('\n')
  const hits: string[] = []
  for (const food of foods) {
    for (const alias of expandFood(food)) {
      if (countWord(scan, alias) > 0) hits.push(alias)
    }
  }
  return [...new Set(hits)]
}

export function instructionSkipsBreakfast(instruction: string): boolean {
  return /skip breakfast|no breakfast|does not eat breakfast|first meal is lunch|no calories before|16\s*:\s*8/i.test(
    instruction
  )
}

export function instructionSkipsLunch(instruction: string): boolean {
  return /skip lunch|no lunch|sleeps through lunch|do not add lunch/i.test(instruction)
}

function breakfastStillServed(diet: string): boolean {
  const lines = diet.split('\n')
  return lines.some((line) => {
    if (!/breakfast/i.test(line)) return false
    return !/skip|fast|none|n\/a|no breakfast/i.test(line)
  })
}

function lunchStillServed(diet: string): boolean {
  const lines = diet.split('\n')
  return lines.some((line) => {
    if (!/\blunch\b/i.test(line)) return false
    return !/skip|sleep|none|n\/a|no lunch/i.test(line)
  })
}

function replaceFoodsInText(text: string, foods: string[]): string {
  let out = text
  for (const food of foods) {
    const swap = SWAP[food] ?? 'dal'
    const escaped = food.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp(`\\b${escaped}s?\\b`, 'gi'), swap)
  }
  return out
}

function rewriteSkippedMeal(text: string, meal: 'breakfast' | 'lunch', label: string): string {
  const re = new RegExp(`^([^\\n]*${meal}[^\\n]*)$`, 'gim')
  return text.replace(re, `${meal[0]!.toUpperCase()}${meal.slice(1)}: ${label}`)
}

/** Deterministic mock/helper: apply standing + current diet instructions onto plan text. */
export function applyCoachDietEditsToText(current: string, instruction: string): string {
  let out = current.trim()
  if (!out) return out
  const foods = dietRemovalTargets(instruction)
  const weekdays = mentionedWeekdays(instruction)
  if (foods.length > 0) {
    if (weekdays.length === 0) {
      out = replaceFoodsInText(out, foods)
    } else {
      const slices = weekdaySlices(out)
      for (const day of weekdays) {
        const body = slices.get(day)
        if (!body) continue
        out = out.replace(body, replaceFoodsInText(body, foods))
      }
    }
  }
  if (instructionSkipsBreakfast(instruction)) {
    out = rewriteSkippedMeal(out, 'breakfast', 'skipped (fasting window)')
  }
  if (instructionSkipsLunch(instruction)) {
    out = rewriteSkippedMeal(out, 'lunch', 'skipped (sleep / shift)')
  }
  return out
}

function compactPlanText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

const INCLUSION_FOODS: { label: string; mention: RegExp; plan: RegExp }[] = [
  { label: 'curd', mention: /\b(curd|dahi)\b/i, plan: /\b(curd|dahi)\b/i },
  { label: 'egg whites', mention: /\begg whites?\b/i, plan: /\begg whites?\b/i },
  { label: 'poha', mention: /\bpoha\b/i, plan: /\bpoha\b/i },
  { label: 'upma', mention: /\bupma\b/i, plan: /\bupma\b/i },
  { label: 'jowar bhakri', mention: /\b(jowar|jwar|bhakri|bhakari|bakri)\b/i, plan: /\b(jowar|jwar|bhakri|bhakari|bakri)\b/i },
  { label: 'roti', mention: /\b(rotis?|chapatis?|chapattis?)\b/i, plan: /\b(rotis?|chapatis?|chapattis?)\b/i },
  { label: 'cucumber', mention: /\bcucumbers?\b/i, plan: /\bcucumbers?\b/i },
  { label: 'banana', mention: /\bbananas?\b/i, plan: /\bbananas?\b/i },
  { label: 'dry fruits', mention: /\bdry fruits?\b/i, plan: /\bdry fruits?\b/i },
  { label: 'sabzi', mention: /\b(sabzi|sabji|subzi|subji)\b/i, plan: /\b(sabzi|sabji|subzi|subji)\b/i },
]

const NEGATION = String.raw`(?:(?:do|does|did|should|must|will|would|can|could|is|are|was)\s*(?:not|n't)|cannot|can't|cant|dont|doesnt|didnt|shouldnt|mustnt|wont|never)`
const SERVE_VERBS = String.raw`(?:like|likes|prefer|prefers|want|wants|wish|enjoy|eat|eats|have|has|consume|tolerate|digest|stand|include|add|use|give|serve|offer|keep|put|provide|suggest|prescribe|need|require|contain|feature|repeat|be given|be served|do|handle|fancy|care\s+for)`
const REMOVE_VERBS = String.raw`(?:remov(?:e|es|ed|ing|al)|drop(?:s|ped|ping)?|cut(?:ting)?\s+out|eliminat(?:e|es|ed|ing|ion)|avoid(?:s|ed|ing|ance)?|exclud(?:e|es|ed|ing)|exclusion|omit(?:s|ted|ting)?|delet(?:e|es|ed|ing)|skip(?:s|ped|ping)?|ditch(?:es|ed|ing)?|scrap(?:ped|ping)?|ban(?:ned|ning)?|tak(?:e|ing)\s+out|get(?:ting)?\s+rid\s+of|stop(?:s|ped|ping)?(?:\s+(?:giving|serving|including|using|eating|having))?|quit(?:ting)?|stay\s+away\s+from|steer\s+clear\s+of)`
const SWAP_VERBS = String.raw`(?:replac(?:e|es|ed|ing)|swap(?:s|ped|ping)?(?:\s+out)?|exchang(?:e|es|ed|ing)|substitut(?:e|es|ed|ing))`
const DISLIKE = String.raw`(?:dislik(?:e|es|ed|ing)|hat(?:e|es|ed|ing)|allergic\s+to|allergy\s+to|intolerant\s+(?:to|of)|intolerance\s+(?:to|of)|not\s+(?:a\s+)?(?:(?:big|huge|great)\s+)?fan\s+of|(?:sick|tired|bored)\s+of)`

/** Where a list of removed foods ends and a request to serve something begins. */
const SERVE_START = String.raw`(?:add(?:ing)?|includ(?:e|ing)|us(?:e|ing)|keep(?:ing)?|retain(?:ing)?|maintain(?:ing)?|preserv(?:e|ing)|giv(?:e|ing)|offer(?:ing)?|provid(?:e|ing)|serv(?:e|ing)|introduc(?:e|ing)|put(?:ting)?|suggest(?:ing)?|ensur(?:e|ing)|leav(?:e|ing)|allow(?:ing)?|prefer(?:ably)?|stick(?:ing)?\s+(?:to|with)|go(?:ing)?\s+with|opt(?:ing)?\s+for|focus(?:ing)?\s+on|increas(?:e|ing)|rotat(?:e|ing)|continu(?:e|ing)|eats?|can|could|may|but|then|while|whilst|however|whereas|so\s+that|(?:and|,)\s*(?:have|eat|make|set|try|only))`
const SCOPE_END = new RegExp(String.raw`(?:\b|(?=,))${SERVE_START}\b|[,:]\s*(?:and\s+)?(?:only\s+)?\d`, 'i')
const SWAP_LINK = /\b(?:with|for|by|to|into|using)\b/i

const MARKER = new RegExp(
  [
    String.raw`(?<protect>\b${NEGATION}\s+(?:${REMOVE_VERBS}|${SWAP_VERBS}|cut|change)\b|\bwithout\s+(?:removing|dropping|replacing|changing|cutting|reducing|increasing|exceeding|altering|affecting|compromising|touching|losing|raising|lowering|modifying|adjusting)\b|\b(?:swap|substitut)(?:s|ped|ping|e|es|ed|ing)?\s+in\b)`,
    String.raw`(?<remove>\b${NEGATION}\s+(?:really\s+|usually\s+|even\s+)?${SERVE_VERBS}\b|\b${REMOVE_VERBS}\b|\b${DISLIKE}\b|\bwithout\b|\bfree\s+(?:of|from)\b|\bno\b(?![-\s]*(?:cook|prep|more\s+than|longer|matter|one\b|less|fewer|later|earlier|changes?|other|need|issues?|problems?|restrictions?|time\b|of\b|\d))(?:\s+more)?\b)`,
    String.raw`(?<instead>\b(?:instead\s+of|rather\s+than|in\s+place\s+of|in\s+lieu\s+of|except(?:\s+for)?|alternatives?\s+(?:to|for)|substitutes?\s+for|replacements?\s+for|swaps?\s+for)\b|(?<=[a-z,]\s)(?<!\b(?:do|does|did|should|must|will|would|can|could|may|might|is|are|was|were|has|have|had|if|or|why)\s)\bnot\s+(?!(?:only|just|too|more|less|be|to|exceed\w*|chang\w*|touch\w*|alter\w*|affect\w*|reduc\w*|increas\w*)\b))`,
    String.raw`(?<swap>\b${SWAP_VERBS}\b)`,
    String.raw`(?<change>\b(?:chang(?:e|es|ed|ing)|switch(?:es|ed|ing)?|mov(?:e|ing)\s+away\s+from)\b)`,
  ].join('|'),
  'gi'
)

/** "Upma should be removed", "curd is not preferred", "upma hata do". */
const POSTFIX_REMOVAL = new RegExp(
  String.raw`((?:[a-z'-]+\s+){1,5}?)(?:(?:should|must|can|needs?|has|have|is|are|was|were)\s+(?:also\s+)?(?:to\s+)?(?:be\s+|been\s+|get\s+)?(?:completely\s+|fully\s+)?(?:removed|replaced|swapped|dropped|avoided|excluded|eliminated|omitted|skipped|taken\s+out|cut\s+out)|(?:is|are)\s+(?:not\s+(?:preferred|liked|allowed|wanted|needed|tolerated|an\s+option)|disliked|off\s+the\s+table)|hata\w*|nikal\w*|mat\s+(?:do|dena|rakh\w*)|nahi\s+(?:kha\w*|chahiye|pasand)|pasand\s+nahi\w*)\b`,
  'gi'
)

function scopeLength(text: string): number {
  // "remove: upma" keeps going; "no eggs: paneer and dal" ends at the colon.
  const body = text.replace(/^\s*(?:of\s*)?:/, (m) => ' '.repeat(m.length))
  const ends = [body.search(SCOPE_END), body.indexOf(':')].filter((i) => i >= 0)
  return ends.length ? Math.min(...ends) : body.length
}

/** Split an instruction into the part asking for foods and the part asking to drop them. */
function splitRemovals(instruction: string): { kept: string; removed: string } {
  const kept: string[] = []
  const removed: string[] = []
  const text = instruction
    .replace(/[’‘]/g, "'")
    .replace(/\b([a-z]+)[- ]free\b/gi, (_m, food: string) => {
      removed.push(food)
      return ' '
    })
    // "take upma and dal out of her diet"
    .replace(/\b(?:take|taking|cut|cutting|leave|leaving)\s+((?:[a-z'-]+\s+){1,4}?)out\b/gi, 'remove $1')
    .replace(POSTFIX_REMOVAL, (whole: string, food: string) => {
      if (/\b(?:it|they|this|that|these|those|which)\s*$/i.test(food)) return whole
      // "keep curd and upma should be removed" — only the words after "and" are dropped.
      const lead = food.match(/^.*\b(?:and|but|so|while)\s+/i)?.[0] ?? ''
      const before = SCOPE_END.test(lead) ? lead : ''
      removed.push(food.slice(before.length))
      return `${before} replace it `
    })

  for (const sentence of text.split(/(?<!\d)\.|\.(?!\d)|[!?;\n]+/)) {
    let rest = sentence
    for (;;) {
      MARKER.lastIndex = 0
      const match = MARKER.exec(rest)
      if (!match?.groups) {
        kept.push(rest)
        break
      }
      kept.push(rest.slice(0, match.index))
      const after = rest.slice(match.index + match[0].length)
      const groups = match.groups

      if (groups.protect) {
        rest = after
        continue
      }

      let length = scopeLength(after)
      if (groups.swap) {
        const link = SWAP_LINK.exec(after)
        if (link && link.index <= length) {
          // "substitute curd for paneer" asks for curd.
          if (/^substitut/i.test(groups.swap) && /^for$/i.test(link[0])) {
            const tail = after.slice(link.index + link[0].length)
            const tailLength = scopeLength(tail)
            kept.push(after.slice(0, link.index))
            removed.push(tail.slice(0, tailLength))
            rest = tail.slice(tailLength)
            continue
          }
          removed.push(after.slice(0, link.index))
          rest = ` use ${after.slice(link.index + link[0].length)}`
          continue
        }
        if (/^substitut/i.test(groups.swap)) {
          rest = after
          continue
        }
      } else if (groups.change) {
        const link = /^([^,]{1,60}?)\s+(?:to|into)\b/i.exec(after)
        if (!link || /\b(?:so|and\s+(?:add|keep|use))\b/i.test(link[1]!)) {
          kept.push(match[0])
          rest = after
          continue
        }
        removed.push(link[1]!)
        rest = ` use ${after.slice(link[0].length)}`
        continue
      } else if (groups.instead) {
        const comma = after.indexOf(',')
        if (comma >= 0 && comma < length && !/^\s*$/.test(after.slice(0, comma))) {
          // "instead of upma, give poha" ends at the comma; "instead of upma, poha and idli" does not.
          const next = after.slice(comma + 1)
          if (!/^\s*(?:[a-z]+\s+){0,2}[a-z]+\s*(?:,|and\b|or\b)/i.test(next) || /^\s*(?:the|he|she|they|client)\b/i.test(next)) {
            length = comma
          }
        }
      } else if (groups.remove) {
        // "remove curd with paneer on the side" — keep the older reading that "with" starts a new item.
        const withAt = after.search(/\bwith\b/i)
        if (withAt >= 0 && withAt < length) length = withAt
      }
      removed.push(after.slice(0, length))
      rest = after.slice(length)
    }
  }
  return { kept: kept.join('. '), removed: removed.join('. ') }
}

const EXPLICIT_ASK =
  /\b(?:add(?:ing)?|includ(?:e|ing)|keep(?:ing)?|retain(?:ing)?|us(?:e|ing)|giv(?:e|ing)|serv(?:e|ing)|offer(?:ing)?|provid(?:e|ing)|introduc(?:e|ing))\s+([^.]{0,60})/gi

function explicitlyAsked(kept: string, mention: RegExp): boolean {
  for (const match of kept.matchAll(EXPLICIT_ASK)) {
    // "give something similar to upma" does not ask for upma.
    const asked = match[1]!.split(/\b(?:similar|equivalent|comparable|same\s+(?:calorie|macro|protein|carb|nutrition)\w*|match\w*|than|replac\w*|substitut\w*|alternativ\w*|swaps?)\b/i)[0]!
    if (mention.test(asked)) return true
  }
  return false
}

/** True when the coach asked for labeled Option 1/2/A plates — not colloquial "different options". */
export function instructionRequiresNamedOptions(instruction: string): boolean {
  return (
    /\b(?:\d+\s+options?|keep\s+\d+\s+options?|with\s+\d+\s+options?)\b/i.test(instruction) ||
    /\boption\s*[1-9a-c]\b/i.test(instruction) ||
    /\bnamed options?\b/i.test(instruction)
  )
}

function planHasNamedOptions(revised: string): boolean {
  return /\boptions?\b/i.test(revised) || /\boption\s*[1-9a-c]\b/i.test(revised)
}

/** Foods the coach told the editor to use, which the rewrite left out. */
export function coachFoodInclusionMissHint(instruction: string, revised: string): string | null {
  const { kept: ask, removed } = splitRemovals(instruction)
  const missing = INCLUSION_FOODS.filter((food) => {
    if (!food.mention.test(ask) || food.plan.test(revised)) return false
    // A food the coach asked to drop is often named again ("Upma upsets her stomach").
    return !food.mention.test(removed) || explicitlyAsked(ask, food.mention)
  }).map((food) => food.label)
  // "different options every day" means meal variety — do not demand the literal word "option"
  // (Rehan Hangal: breakfast variety list failed every rewrite that already had poha/paratha/etc.).
  if (instructionRequiresNamedOptions(ask) && !planHasNamedOptions(revised)) {
    missing.push('named options')
  }
  if (missing.length === 0) return null
  return `The instruction named ${missing.join(', ')}. Put each of those into the meals. Do not keep the old plate.`
}

function totalSetCount(text: string): number {
  let total = 0
  for (const match of text.matchAll(/\b(\d+)\s*sets?\b/gi)) total += Number(match[1])
  return total
}

/** "Reduce the sets" came back with the same or higher set count. */
export function setReductionMissHint(instruction: string, current: string, revised: string): string | null {
  if (!/\b(reduce|fewer|lower|decrease|cut)\b/i.test(instruction) || !/\bsets?\b/i.test(instruction)) return null
  if (!current.trim() || !revised.trim()) return null
  if (totalSetCount(revised) < totalSetCount(current)) return null
  return 'The instruction said to reduce sets. Lower the set count on the main exercises. Do not return the same set numbers.'
}

/** The model handed back the plan it was given. */
export function unchangedPlanRevisionHint(current: string, revised: string): string | null {
  if (!current.trim() || !revised.trim()) return null
  if (compactPlanText(current) !== compactPlanText(revised)) return null
  return 'The rewrite matches the current plan. Apply the instruction in the meals or exercises. Do not return the old plan.'
}

const GYM_MACHINE = /\b(barbell|smith|leg press|lat pulldown|cable)\b/i

/** A home request that came back as a gym plan. */
export function homeWorkoutEditMissHint(instruction: string, revised: string): string | null {
  if (!/\bhome\b/i.test(instruction)) return null
  const gymMachine = GYM_MACHINE.test(revised)
  if (!gymMachine) return null
  const homeOnly = /\bhome only\b|only home|home workouts? only/i.test(instruction)
  if (homeOnly || !/\bhome\b/i.test(revised)) {
    return 'The instruction asked for home training. Label the home days with the word Home and remove gym machines that are not in the home equipment.'
  }
  return null
}

/** Retry hint when the model ignored a concrete coach instruction. */
export function coachEditFollowthroughHint(
  section: Section,
  instruction: string,
  revised: string
): string | null {
  const ask = instruction.trim()
  if (!ask) return null

  if (section === 'cardio') {
    const wanted = extractStepCount(ask)
    if (wanted != null && extractStepCount(revised) !== wanted) {
      return `Write only "${formatStepsOnlyCardio(wanted)}". No other text.`
    }
    if (!isStepsOnlyCardioPlan(revised)) {
      return 'Write only the daily step count on one line, e.g. "8000 steps". No LISS, HIIT, or extra notes.'
    }
    return null
  }

  if (section !== 'nutrition') return null

  if (instructionSkipsBreakfast(ask) && breakfastStillServed(revised)) {
    return 'The client skips breakfast. Do not write a breakfast meal. Keep lunch as the first meal.'
  }
  if (instructionSkipsLunch(ask) && lunchStillServed(revised)) {
    return 'The client skips lunch. Do not write a lunch meal on those days.'
  }

  const targets = dietRemovalTargets(ask)
  const weekdays = mentionedWeekdays(ask)
  if (targets.length === 0) return null

  const leftovers = foodsPresentInDiet(revised, targets, weekdays.length ? weekdays : undefined)
  if (leftovers.length === 0) return null
  const where = weekdays.length ? ` on ${weekdays.join(' and ')}` : ''
  return `The instruction required removing ${leftovers.join(', ')}${where}. Those items are still in the plan. Remove them and keep every other day the same. Honor standing coach requests and the client's diet preference, allergies, and dislikes.`
}

export function namedWeekdaysInInstruction(instruction: string): string[] {
  return mentionedWeekdays(instruction)
}
