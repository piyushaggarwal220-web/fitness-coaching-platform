import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { resolveWebhookNotes } from '@/lib/payments/webhook-notes'

describe('webhook notes trust', () => {
  const orderNotes = { plan_slug: 'cheap_plan', customer_email: 'buyer@example.com' }

  it('uses only order notes when the payment has an order', () => {
    const notes = resolveWebhookNotes({
      hasOrder: true,
      orderNotes,
      paymentNotes: { plan_slug: 'expensive_plan', discount_code: 'ANY', discount_paise: '500000', amount_paise: '100' },
      entityNotes: { buyer_user_id: 'someone-else' },
    })
    assert.deepEqual(notes, orderNotes)
  })

  it('does not let payment notes add discount or buyer fields the order does not have', () => {
    const notes = resolveWebhookNotes({
      hasOrder: true,
      orderNotes,
      paymentNotes: { discount_code: 'ANY', discount_paise: '1', buyer_user_id: 'x' },
      entityNotes: null,
    })
    assert.equal(notes.discount_code, undefined)
    assert.equal(notes.discount_paise, undefined)
    assert.equal(notes.buyer_user_id, undefined)
  })

  it('falls back to payment and entity notes only when there is no order', () => {
    const notes = resolveWebhookNotes({
      hasOrder: false,
      orderNotes: null,
      paymentNotes: { plan_slug: 'a' },
      entityNotes: { customer_email: 'e@example.com' },
    })
    assert.deepEqual(notes, { plan_slug: 'a', customer_email: 'e@example.com' })
  })

  it('returns an empty map when an order exists but has no notes', () => {
    const notes = resolveWebhookNotes({
      hasOrder: true,
      orderNotes: undefined,
      paymentNotes: { plan_slug: 'expensive_plan' },
      entityNotes: null,
    })
    assert.deepEqual(notes, {})
  })
})
