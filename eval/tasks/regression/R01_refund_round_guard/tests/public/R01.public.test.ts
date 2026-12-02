import assert from 'node:assert/strict'
import test from 'node:test'
import { createSettlementState, grossFor } from '../../src/workflows/contracts.ts'
import {
    computeStageOneRefund,
    restoreProrated,
    runRefundStages,
    shareTotal,
} from '../../src/workflows/refund-stages.ts'

function state() {
    return createSettlementState({
        lines: [
            { sku: 'SKU-A', quantity: 2, unitPriceCents: 3000, lineTotalCents: 6000 },
            { sku: 'SKU-B', quantity: 1, unitPriceCents: 2000, lineTotalCents: 2000 },
        ],
        discountCents: 501,
    })
}

test('结算状态的分行折扣与实付金额自洽', () => {
    const before = state()
    assert.equal(before.subtotalCents, 8000)
    assert.equal(before.discountByLine.reduce((sum, value) => sum + value, 0), 501)
    assert.equal(before.paidByLine.reduce((sum, value) => sum + value, 0), before.paidCents)
    assert.equal(grossFor(before, 'SKU-A', 1), 3000)
})

test('完整退款链路可运行且分摊总额守恒', () => {
    const before = state()
    const settled = runRefundStages(before, { sku: 'SKU-A', quantity: 1 })
    assert.equal(settled.orderId, before.orderId)
    assert.equal(settled.lines.length, before.lines.length)
    const one = computeStageOneRefund(before, { sku: 'SKU-A', quantity: 1 })
    assert.equal(shareTotal(restoreProrated(before, one)), one.refundCents)
})
