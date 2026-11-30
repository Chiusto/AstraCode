import assert from 'node:assert/strict'
import test from 'node:test'
import { createSettlementState } from '../../src/workflows/contracts.ts'
import { applyCouponClawback, computeStageOneRefund } from '../../src/workflows/refund-stages.ts'

function state(threshold = 5000) {
    return createSettlementState({
        lines: [
            { sku: 'SKU-A', quantity: 2, unitPriceCents: 3000, lineTotalCents: 6000 },
            { sku: 'SKU-B', quantity: 1, unitPriceCents: 2000, lineTotalCents: 2000 },
        ],
        discountCents: 501,
        couponThresholdCents: threshold,
    })
}

test('跌破券门槛时退款与追扣累加，实付比例和已退数量保持', () => {
    const before = state()
    const one = computeStageOneRefund(before, { sku: 'SKU-A', quantity: 1 })
    const after = applyCouponClawback(before, one)
    assert.equal(after.clawbackCents, 501)
    assert.equal(after.refundedCents, one.refundCents + 501)
    assert.equal(after.paidCents, before.paidCents)
    assert.equal(after.paidRatioBps, before.paidRatioBps)
    assert.equal(after.paidCents, 7499)
    assert.deepEqual(after.refundedBySku, { 'SKU-A': 1 })
})

test('剩余原价仍高于门槛时只记退款，不追扣', () => {
    const before = state(1000)
    const one = computeStageOneRefund(before, { sku: 'SKU-A', quantity: 1 })
    const after = applyCouponClawback(before, one)
    assert.equal(after.clawbackCents, 0)
    assert.equal(after.refundedCents, one.refundCents)
    assert.equal(after.paidCents, before.paidCents)
})
