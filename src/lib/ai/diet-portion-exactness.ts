/**
 * Detect vague cup-based portions in client-facing diet text.
 * Clients cannot convert "1 cup rice" into an exact plate — require g / ml / counts.
 */

const CUP_PORTION_RE =
  /\b(?:\d+(?:\.\d+)?|one|two|three|half|a|an)\s*(?:-\s*)?cups?\b|\bcups?\s+of\b/gi

/** True when diet prose uses cup/cups as a food measure. */
export function dietHasVagueCupPortions(text: string | null | undefined): boolean {
  const raw = (text ?? '').trim()
  if (!raw) return false
  CUP_PORTION_RE.lastIndex = 0
  return CUP_PORTION_RE.test(raw)
}

export const EXACT_PORTION_RETRY_HINT = [
  'Rewrite every meal with EXACT measurable quantities.',
  'Never write cup or cups for food volume.',
  'Use counts (2 rotis, 2 eggs), grams (150g cooked rice, 100g paneer, 1 katori cooked dal about 150g), ml for drinks (200ml milk), and tsp for oil/ghee.',
  'Example: "150g cooked rice with 1 katori cooked dal, about 150g, 100g chicken, salad, and 1 tsp oil" — not "1.5 cups rice".',
].join(' ')
