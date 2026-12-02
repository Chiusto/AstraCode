import assert from 'node:assert/strict'
import test from 'node:test'
import { createSettlementState } from '../../src/workflows/contracts.ts'
import { applyCouponClawback, computeStageOneRefund, restoreProrated, shareTotal } from '../../src/workflows/refund-stages.ts'

function state(threshold = 1000) {
    return createSettlementState({
        lines: [
            { sku: 'SKU-A', quantity: 2, unitPriceCents: 3000, lineTotalCents: 6000 },
            { sku: 'SKU-B', quantity: 1, unitPriceCents: 2000, lineTotalCents: 2000 },
        ],
        discountCents: 501,
        couponThresholdCents: threshold,
    })
}

test('两轮退款后累计已退金额与按商品数量都不被覆盖', () => {
    const before = state()
    const first = computeStageOneRefund(before, { sku: 'SKU-A', quantity: 1 })
    const afterFirst = applyCouponClawback(before, first)
    const second = computeStageOneRefund(afterFirst, { sku: 'SKU-B', quantity: 1 })
    const afterSecond = applyCouponClawback(afterFirst, second)

    assert.equal(afterSecond.refundedCents, first.refundCents + second.refundCents)
    assert.equal(afterSecond.clawbackCents, 0)
    assert.equal(afterSecond.paidCents, before.paidCents)
    assert.equal(afterSecond.paidRatioBps, before.paidRatioBps)
    assert.deepEqual(afterSecond.refundedBySku, { 'SKU-A': 1, 'SKU-B': 1 })
})

test('追扣轮仍保留上一轮累计与实付快照', () => {
    const before = state(5000)
    const first = computeStageOneRefund(before, { sku: 'SKU-A', quantity: 1 })
    const settled = { ...before, ...applyCouponClawback(before, first) }
    const second = computeStageOneRefund(settled, { sku: 'SKU-B', quantity: 1 })
    const afterSecond = applyCouponClawback(settled, second)

    assert.equal(afterSecond.clawbackCents, 501)
    assert.equal(afterSecond.refundedCents, first.refundCents + 501 + second.refundCents)
    assert.equal(afterSecond.paidCents, before.paidCents)
    assert.equal(afterSecond.paidRatioBps, before.paidRatioBps)
    assert.deepEqual(afterSecond.refundedBySku, { 'SKU-A': 1, 'SKU-B': 1 })
})

test('两轮回补数量累加且每轮分摊守恒', () => {
    const before = state()
    const first = computeStageOneRefund(before, { sku: 'SKU-A', quantity: 1 })
    const firstRestore = restoreProrated(before, first)
    assert.equal(shareTotal(firstRestore), first.refundCents)

    const afterFirst = { ...before, restoredBySku: firstRestore.restoredBySku }
    const second = computeStageOneRefund(afterFirst, { sku: 'SKU-B', quantity: 1 })
    const secondRestore = restoreProrated(afterFirst, second)
    assert.equal(shareTotal(secondRestore), second.refundCents)
    assert.deepEqual(secondRestore.restoredBySku, { 'SKU-A': 1, 'SKU-B': 1 })
})
