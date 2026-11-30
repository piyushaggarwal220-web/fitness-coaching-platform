/**
 * Which Razorpay notes the payment webhook may trust.
 *
 * Order notes are written by our server in create-order (plan, discount, add-ons, buyer).
 * Payment and webhook-entity notes can be set by the customer's browser, so they must never
 * override or add to the order notes. They are used only when the payment has no order.
 */
export type NotesMap = Record<string, string>

export function resolveWebhookNotes(input: {
  hasOrder: boolean
  orderNotes: NotesMap | null | undefined
  paymentNotes: NotesMap | null | undefined
  entityNotes: NotesMap | null | undefined
}): NotesMap {
  if (input.hasOrder) return { ...(input.orderNotes ?? {}) }
  return { ...(input.paymentNotes ?? {}), ...(input.entityNotes ?? {}) }
}
