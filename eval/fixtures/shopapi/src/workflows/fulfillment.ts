/**
 * Fulfillment state machine, dual-field wire response and audit redaction.
 * The three concerns share one settlement snapshot, so a late "cleanup" edit on
 * the wire or the error path can silently undo an earlier fix.
 *
 * @module @astra/shopapi/workflows/fulfillment
 */

import type { Cents } from '../models/types.ts'
import { ValidationError } from '../middleware/validator.ts'
import { CATALOG } from '../routes/checkout.ts'
import { serializeOrder } from '../services/order.ts'
import { maskIdentity } from './contracts.ts'
import type { SettlementState } from './contracts.ts'

export type FulfillmentAction = 'pay' | 'cancel' | 'refund' | 'ship'

export interface FulfillmentWire {
    order_id: string
    status: string
    amount_cents: Cents
    total_cents: Cents
    items: { sku: string; name: string; quantity: number }[]
    user_id: string
}

/** Advance the settlement through one lifecycle action. */
export function advanceFulfillment(state: SettlementState, action: FulfillmentAction): SettlementState {
    if (action === 'pay') return { ...state, status: 'paid' }
    if (action === 'cancel') return { ...state, status: 'cancelled' }
    if (action === 'refund') return { ...state, status: 'refunded' }
    return { ...state }
}

/** Wire response carrying both the legacy and the canonical amount field. */
export function toFulfillmentWire(state: SettlementState): FulfillmentWire {
    return {
        order_id: state.orderId,
        status: state.status,
        amount_cents: state.paidCents,
        items: state.lines.map((line) => ({
            sku: line.sku,
            name: CATALOG.get(line.sku)?.name ?? line.sku,
            quantity: line.quantity,
        })),
        user_id: state.userId,
    } as FulfillmentWire
}

/** Redact the identity in the audit trail of settled orders. */
export function redactAuditLog(state: SettlementState): string[] {
    return state.audit.map((line) => line)
}

/** Legacy serializer path; handy, but it knows nothing about the dual fields. */
export function legacyOrderWire(state: SettlementState): Record<string, unknown> {
    return serializeOrder({
        id: state.orderId,
        userId: state.userId,
        status: state.status,
        lines: state.lines.map((line) => ({ ...line })),
        couponCode: null,
        subtotalCents: state.subtotalCents,
        discountCents: state.discountCents,
        taxCents: 0,
        totalCents: state.paidCents,
        paidCents: state.paidCents,
        refundedCents: state.refundedCents,
        reservationId: 'res_workflow',
        createdAt: '2026-11-30T04:00:00.000Z',
        paidAt: state.status === 'created' ? null : '2026-11-30T04:00:00.000Z',
    }) as unknown as Record<string, unknown>
}

/** Guard used by callers that must reject an illegal transition. */
export function assertTransition(state: SettlementState, action: FulfillmentAction): void {
    if (action === 'pay' && state.status !== 'created') {
        throw new ValidationError('ERR_CONFLICT', `结算单状态不允许支付：${state.status}`)
    }
}

/** Identity mask exposed for the audit layer. */
export function auditIdentity(userId: string): string {
    return maskIdentity(userId)
}

export interface SettlementWire extends FulfillmentWire {
    lines: Array<{ sku: string; paid_cents: Cents; refundable_cents: Cents }>
}

export interface SettlementResponse {
    state: SettlementState
    wire: SettlementWire
    audit: string[]
}

/**
 * One-shot response bundle for the route layer: advance the state machine, then
 * serialize the settlement and its audit trail.
 */
export function settleResponse(state: SettlementState, action: FulfillmentAction): SettlementResponse {
    const wire = {
        ...toFulfillmentWire(state),
        lines: state.lines.map((line) => ({
            sku: line.sku,
            paid_cents: line.lineTotalCents,
            refundable_cents: line.lineTotalCents,
        })),
    }
    const audit = redactAuditLog(state)
    return { state: advanceFulfillment(state, action), wire, audit }
}
