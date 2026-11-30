import assert from 'node:assert/strict'
import test from 'node:test'
import { createSettlementState } from '../../src/workflows/contracts.ts'
import { computeStageOneRefund, restoreProrated, shareTotal } from '../../src/workflows/refund-stages.ts'

function state() {
    return createSettlementState({
        lines: [
            { sku: 'SKU-A', quantity: 2, unitPriceCents: 3000, lineTotalCents: 6000 },
            { sku: 'SKU-B', quantity: 1, unitPriceCents: 2000, lineTotalCents: 2000 },
        ],
        discountCents: 501,
    })
}

test('追扣分摊按折后实付权重且总额守恒', () => {
    const before = state()
    const one = computeStageOneRefund(before, { sku: 'SKU-A', quantity: 1 })
    const restored = restoreProrated(before, one)
    assert.deepEqual(restored.shares, [2110, 703])
    assert.equal(shareTotal(restored), one.refundCents)
})

test('库存回补数量与退货数量一致', () => {
    const before = state()
    const one = computeStageOneRefund(before, { sku: 'SKU-A', quantity: 1 })
    const restored = restoreProrated(before, one)
    assert.deepEqual(restored.restoredBySku, { 'SKU-A': 1 })
})
