import { parseCardioPause } from '@/lib/workout-pause'

/** Split a stored cardio plan into a step target and a separate cardio target. */
export function splitStepsAndCardioPlan(text: string | null | undefined): {
  steps: string
  cardio: string
} {
  if (parseCardioPause(text)) return { steps: (text ?? '').trim(), cardio: '' }

  const lines = (text ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  const stepLines: string[] = []
  const cardioLines: string[] = []

  for (const line of lines) {
    const stepMatch = line.match(/(\d[\d,]*)\s*steps\b/i)
    const isStepLine =
      Boolean(stepMatch) &&
      !/elevated cardio/i.test(line) &&
      (/^\s*(?:daily step target:\s*)?\d/i.test(line) || /^daily step target:/i.test(line))
    if (isStepLine && stepMatch) {
      stepLines.push(`${stepMatch[1]} steps a day.`)
      continue
    }
    if (/^this walking target is separate from cardio\.?$/i.test(line)) continue
    cardioLines.push(line)
  }

  const steps =
    stepLines.length > 0
      ? cardioLines.length > 0
        ? `${stepLines.join('\n')}\nWalking steps are a separate target. Hitting your steps does not complete cardio.`
        : stepLines.join('\n')
      : ''

  const cardio =
    cardioLines.length > 0
      ? `Cardio is separate from your step target. Do this even on days you already hit your steps.\n${cardioLines.join('\n')}`
      : ''

  return { steps, cardio }
}
