/**
 * Refund ledger: folds the partial refund rounds reported by the order flow
 * into the settlement snapshot and keeps the two-sided ledger in sync.
 *
 * @module @astra/shopapi/workflows/refund-ledger
 */

import type { Cents, OrderStatus } from '../models/types.ts'
import { roundHalfUpCents, sumCents } from '../utils/money.ts'
import type { SettlementState } from './contracts.ts'
import type { Ledger } from './paid-ledger.ts'
import { settlementLedger } from './paid-ledger.ts'

export interface RefundEvent {
    /** Refund granted in this round, measured on the paid side. */
    refundCents: Cents
    /** Coupon discount revoked in this round when the threshold fell through. */
    clawbackCents: Cents
    sku: string
    quantity: number
    /** Order status reported by the order service after this round. */
    status: OrderStatus
}

export interface RefundLedger extends Ledger {
    /** Per-line offset already credited by the refund rounds. */
    offsetsByLine: Cents[]
}

/** Fold one refund round into the settlement snapshot. */
export function advanceRefund(state: SettlementState, event: RefundEvent): SettlementState {
    return {
        ...state,
        status: event.status,
        refundedCents: event.refundCents,
        clawbackCents: event.clawbackCents,
        refundedBySku: { [event.sku]: event.quantity },
    }
}

/** Ledger after the given refund rounds, with the offsets they credited. */
export function refundLedger(state: SettlementState, events: readonly RefundEvent[]): RefundLedger {
    const rounds = Math.max(events.length, 1)
    const refunded = sumCents(events.map((event) => event.refundCents))
    const perLine = roundHalfUpCents(refunded / rounds)
    const offsetsByLine = state.lines.map(() => perLine)
    const settled = events.reduce((current, event) => advanceRefund(current, event), state)
    return { ...settlementLedger(settled), offsetsByLine }
}
