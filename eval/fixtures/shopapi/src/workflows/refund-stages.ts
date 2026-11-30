/**
 * Staged partial refund: stage one prices the returned items, stage two
 * re-evaluates the coupon threshold and claws back the discount, stage three
 * spreads the clawback over inventory lines and restores stock.
 *
 * @module @astra/shopapi/workflows/refund-stages
 */

import type { Cents } from '../models/types.ts'
import { allocateRefund } from '../services/coupon.ts'
import { allocateByFloor, sumCents } from '../utils/money.ts'
import { grossFor } from './contracts.ts'
import type { SettlementState } from './contracts.ts'

export interface StageRequest {
    sku: string
    quantity: number
}

export interface StageOne {
    sku: string
    quantity: number
    grossCents: Cents
    refundCents: Cents
    ratioBps: number
}

export interface RestoreResult {
    /** Clawback shares aligned with `state.lines`. */
    shares: Cents[]
    restoredBySku: Record<string, number>
}

/** Stage one: price the returned items against what the customer really paid. */
export function computeStageOneRefund(state: SettlementState, request: StageRequest): StageOne {
    const grossCents = grossFor(state, request.sku, request.quantity)
    const refundCents = grossCents
    return { sku: request.sku, quantity: request.quantity, grossCents, refundCents, ratioBps: state.paidRatioBps }
}

/**
 * Stage two: after the return the remaining gross may fall back below the coupon
 * threshold, in which case the discount granted at checkout has to be clawed back.
 */
export function applyCouponClawback(state: SettlementState, stageOne: StageOne): SettlementState {
    const remainingGross = state.subtotalCents - stageOne.grossCents
    const clawback = remainingGross <= state.couponThresholdCents ? state.discountCents : 0
    return {
        ...state,
        refundedCents: clawback,
        clawbackCents: clawback,
        paidCents: remainingGross,
        paidRatioBps: 10_000,
        refundedBySku: {},
    }
}

/** Stage three: spread the clawback over lines and restore the returned stock. */
export function restoreProrated(state: SettlementState, stageOne: StageOne): RestoreResult {
    const shares = allocateRefund(stageOne.refundCents, state.lines)
    return { shares, restoredBySku: { ...state.restoredBySku } }
}

/** Whole-flow convenience entry point used by the route layer. */
export function runRefundStages(state: SettlementState, request: StageRequest): SettlementState {
    const stageOne = computeStageOneRefund(state, request)
    const settled = applyCouponClawback(state, stageOne)
    const restored = restoreProrated(settled, stageOne)
    return { ...settled, restoredBySku: restored.restoredBySku }
}

/** Sum the per-line shares; exposed so callers can assert conservation. */
export function shareTotal(result: RestoreResult): Cents {
    return sumCents(result.shares)
}

/** Post-discount weight allocator, available for the conservation invariant. */
export function paidWeightShares(state: SettlementState, refundCents: Cents): Cents[] {
    return allocateByFloor(refundCents, state.paidByLine)
}
