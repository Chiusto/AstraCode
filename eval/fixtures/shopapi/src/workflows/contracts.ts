/**
 * Shared state for the multi-stage settlement workflows.
 *
 * The workflows compose the four core services (catalog/checkout, order,
 * inventory, coupons) through their public contracts only. No existing module is
 * modified here, so the ten earlier tasks keep byte-identical patch contexts.
 *
 * @module @astra/shopapi/workflows/contracts
 */

import type { Cents, OrderStatus } from '../models/types.ts'
import { CATALOG } from '../routes/checkout.ts'
import { createCouponBook } from '../services/coupon.ts'
import { createInventory } from '../services/inventory.ts'
import { createOrderService } from '../services/order.ts'
import { allocateByFloor, sumCents } from '../utils/money.ts'

export interface WorkflowLine {
    sku: string
    quantity: number
    unitPriceCents: Cents
    lineTotalCents: Cents
}

/** One settlement snapshot shared by the staged refund, ledger and fulfillment flows. */
export interface SettlementState {
    orderId: string
    userId: string
    status: OrderStatus
    lines: WorkflowLine[]
    subtotalCents: Cents
    discountCents: Cents
    /** Discount split over lines; keeping it per-line makes post-discount weights non-uniform. */
    discountByLine: Cents[]
    /** What the customer actually paid for each line. */
    paidByLine: Cents[]
    paidCents: Cents
    paidRatioBps: number
    refundedCents: Cents
    clawbackCents: Cents
    couponThresholdCents: Cents
    refundedBySku: Record<string, number>
    restoredBySku: Record<string, number>
    audit: string[]
}

export interface StateSeed {
    orderId?: string
    userId?: string
    lines: readonly WorkflowLine[]
    discountCents: Cents
    couponThresholdCents?: Cents
    status?: OrderStatus
}

/**
 * Build a settlement from explicit amounts. Discounts are split with the shared
 * floor allocator, so the paid weights differ from the gross weights whenever
 * the discount does not divide evenly over the lines.
 */
export function createSettlementState(seed: StateSeed): SettlementState {
    const weights = seed.lines.map((line) => line.lineTotalCents)
    const subtotalCents = sumCents(weights)
    const discountByLine = allocateByFloor(Math.min(seed.discountCents, subtotalCents), weights)
    const paidByLine = weights.map((gross, index) => gross - (discountByLine[index] ?? 0))
    const paidCents = sumCents(paidByLine)
    return {
        orderId: seed.orderId ?? 'ord_workflow',
        userId: seed.userId ?? 'u_88421',
        status: seed.status ?? 'paid',
        lines: seed.lines.map((line) => ({ ...line })),
        subtotalCents,
        discountCents: seed.discountCents,
        discountByLine,
        paidByLine,
        paidCents,
        paidRatioBps: subtotalCents === 0 ? 0 : Math.round((paidCents * 10_000) / subtotalCents),
        refundedCents: 0,
        clawbackCents: 0,
        couponThresholdCents: seed.couponThresholdCents ?? 5000,
        refundedBySku: {},
        restoredBySku: {},
        audit: [],
    }
}

export interface WorkflowSeed {
    orderId?: string
    userId?: string
    lines: readonly { sku: string; quantity: number }[]
    couponCode?: string | null
    couponThresholdCents?: Cents
    stock?: Record<string, number>
}

/**
 * Compose the real core services into one settlement. The order service prices
 * the cart, the coupon book applies the discount and the inventory backs the
 * reservation; the resulting state is then owned by the workflow layer.
 */
export function buildWorkflowState(seed: WorkflowSeed): SettlementState {
    const inventory = createInventory(seed.stock ?? {})
    const coupons = createCouponBook()
    const clock = { now: () => new Date('2026-11-30T04:00:00.000Z') }
    const orderService = createOrderService({ catalog: CATALOG, inventory, coupons, clock })
    const quote = orderService.quote(seed.lines, seed.couponCode ?? null)
    return createSettlementState({
        orderId: seed.orderId,
        userId: seed.userId,
        lines: quote.lines.map((line) => ({
            sku: line.sku,
            quantity: line.quantity,
            unitPriceCents: line.unitPriceCents,
            lineTotalCents: line.lineTotalCents,
        })),
        discountCents: quote.discountCents,
        couponThresholdCents: seed.couponThresholdCents,
    })
}

export function grossFor(state: SettlementState, sku: string, quantity: number): Cents {
    const line = state.lines.find((candidate) => candidate.sku === sku)
    if (line === undefined) throw new Error(`结算单中没有商品：${sku}`)
    if (quantity <= 0 || quantity > line.quantity) throw new Error(`数量不合法：${sku}`)
    return line.unitPriceCents * quantity
}

/** Mask an identity for audit output: keep the first/last character only. */
export function maskIdentity(userId: string): string {
    return userId.length <= 2 ? '***' : `${userId.slice(0, 1)}***${userId.slice(-1)}`
}
