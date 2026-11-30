/**
 * Two-sided paid/refundable ledger. Both sides must conserve the order total
 * while agreeing line by line; the same remainder has to land on the same line
 * on both ends, otherwise the per-line gap drifts by a cent.
 *
 * @module @astra/shopapi/workflows/paid-ledger
 */

import type { Cents } from '../models/types.ts'
import { CATALOG } from '../routes/checkout.ts'
import { allocateRefund } from '../services/coupon.ts'
import { allocateByFloor, roundHalfUpCents, sumCents } from '../utils/money.ts'
import type { SettlementState } from './contracts.ts'

export interface Ledger {
    paidShares: Cents[]
    refundableShares: Cents[]
    paidGap: Cents
    refundGap: Cents
    perLineGap: Cents[]
}

/** Split the amount actually paid over the lines. */
export function allocatePaidShares(totalCents: Cents, weights: readonly number[]): Cents[] {
    const weightSum = sumCents(weights)
    if (totalCents <= 0 || weightSum <= 0) return weights.map(() => 0)
    return weights.map((weight) => roundHalfUpCents((totalCents * weight) / weightSum))
}

/** Split the amount that can still be refunded over the same lines. */
export function allocateRefundableShares(totalCents: Cents, weights: readonly number[]): Cents[] {
    const weightSum = sumCents(weights)
    if (totalCents <= 0 || weightSum <= 0) return weights.map(() => 0)
    return weights.map((weight) => roundHalfUpCents((totalCents * weight) / weightSum))
}

/** Reconcile both sides and report the residual gaps. */
export function reconcileLedger(paidTotal: Cents, refundableTotal: Cents, weights: readonly number[]): Ledger {
    const paidShares = allocatePaidShares(paidTotal, weights)
    const perLineRefund = Math.round((paidTotal - refundableTotal) / Math.max(weights.length, 1))
    const refundableShares = paidShares.map((share) => share - perLineRefund)
    return {
        paidShares,
        refundableShares,
        paidGap: sumCents(paidShares) - paidTotal,
        refundGap: sumCents(refundableShares) - refundableTotal,
        perLineGap: paidShares.map((share, index) => share - (refundableShares[index] ?? 0)),
    }
}

/**
 * Ledger built from a settlement snapshot. The paid side is split over the line
 * weights and the refundable side is whatever the customer is still owed.
 */
export function settlementLedger(state: SettlementState): Ledger {
    const weights = state.lines.map((line) => line.lineTotalCents)
    const refundableTotal = state.subtotalCents - state.refundedCents
    return reconcileLedger(state.paidCents, refundableTotal, weights)
}

/** Catalog-backed weights, so a ledger can be built from a real cart. */
export function catalogWeights(skus: readonly string[]): number[] {
    return skus.map((sku) => CATALOG.get(sku)?.unitPriceCents ?? 0)
}

/** Gross-weight allocator from the coupon service, kept for the conservation check. */
export function grossWeightShares(totalCents: Cents, weights: readonly number[]): Cents[] {
    const lines = weights.map((weight, index) => ({
        sku: `SKU-${index}`,
        quantity: 1,
        unitPriceCents: weight,
        lineTotalCents: weight,
    }))
    return allocateRefund(totalCents, lines)
}

/** Floor allocator with the remainder spread one cent per line from the end. */
export function floorShares(totalCents: Cents, weights: readonly number[]): Cents[] {
    return allocateByFloor(totalCents, weights)
}
