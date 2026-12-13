'use client'

import { useRouter } from 'next/navigation'
import { Card } from '@/components/ui/Card'
import { clientColors as colors, spacing } from '@/lib/design-tokens'
import type { NewClientStatus as NewClientStatusModel } from '@/lib/new-client-status'

export function NewClientStatus({ status }: { status: NewClientStatusModel }) {
  const router = useRouter()

  return (
    <section style={{ marginBottom: spacing[4] }} aria-label="What is happening now">
      <Card variant="elevated">
        <p
          style={{
            margin: 0,
            fontSize: 12,
            fontWeight: 700,
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
            color: colors.textMuted,
          }}
        >
          What is happening now
        </p>
        <p style={{ margin: '6px 0 0', fontSize: 17, fontWeight: 800, color: colors.textPrimary, lineHeight: 1.35 }}>
          {status.happeningNow}
        </p>
        <p style={{ margin: '8px 0 0', fontSize: 14, color: colors.textSecondary, lineHeight: 1.45 }}>
          {status.nextAction}
        </p>
        {status.summary.length > 0 ? (
          <ul style={{ margin: '10px 0 0', padding: 0, listStyle: 'none', display: 'grid', gap: 4 }}>
            {status.summary.map((line) => (
              <li key={line} style={{ fontSize: 13, color: colors.textSecondary, lineHeight: 1.4 }}>
                {line}
              </li>
            ))}
          </ul>
        ) : null}
        {status.actionLabel && status.actionHref ? (
          <button
            type="button"
            onClick={() => router.push(status.actionHref!)}
            style={{
              marginTop: 12,
              minHeight: 40,
              padding: '6px 14px',
              borderRadius: 999,
              border: 'none',
              background: colors.accent,
              color: colors.textInverse,
              fontSize: 14,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {status.actionLabel}
          </button>
        ) : null}
        {status.showChecklist && status.steps.length > 0 ? (
          <ol style={{ margin: '14px 0 0', padding: 0, listStyle: 'none', display: 'grid', gap: 6 }}>
            {status.steps.map((step, index) => (
              <li
                key={step.id}
                style={{
                  display: 'flex',
                  gap: 10,
                  alignItems: 'flex-start',
                  color: step.state === 'upcoming' ? colors.textMuted : colors.textPrimary,
                  fontSize: 13,
                  lineHeight: 1.35,
                }}
              >
                <span
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 999,
                    flexShrink: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 11,
                    fontWeight: 800,
                    background: step.state === 'current' ? colors.accent : colors.bgSecondary,
                    color: step.state === 'current' ? colors.textInverse : colors.textSecondary,
                  }}
                >
                  {step.state === 'done' ? '✓' : index + 1}
                </span>
                <span style={{ fontWeight: step.state === 'current' ? 700 : 500 }}>{step.label}</span>
              </li>
            ))}
          </ol>
        ) : null}
      </Card>
    </section>
  )
}
