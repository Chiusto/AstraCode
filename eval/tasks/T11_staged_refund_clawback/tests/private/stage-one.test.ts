import assert from 'node:assert/strict'
import test from 'node:test'
import { createSettlementState } from '../../src/workflows/contracts.ts'
import { computeStageOneRefund } from '../../src/workflows/refund-stages.ts'

function state() {
    return createSettlementState({
        lines: [
            { sku: 'SKU-A', quantity: 2, unitPriceCents: 3000, lineTotalCents: 6000 },
            { sku: 'SKU-B', quantity: 1, unitPriceCents: 2000, lineTotalCents: 2000 },
        ],
        discountCents: 501,
    })
}

test('退一件时按折后实付单价计算，而不是商品原价', () => {
    const one = computeStageOneRefund(state(), { sku: 'SKU-A', quantity: 1 })
    assert.equal(one.grossCents, 3000)
    assert.equal(one.refundCents, 2813)
    assert.equal(one.ratioBps, 9374)
})

test('退两件时金额随数量线性放大', () => {
    const one = computeStageOneRefund(state(), { sku: 'SKU-A', quantity: 2 })
    assert.equal(one.refundCents, 5625)
    assert.equal(one.quantity, 2)
})
