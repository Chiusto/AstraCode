import assert from 'node:assert/strict'
import test from 'node:test'
import { createSettlementState } from '../../src/workflows/contracts.ts'
import {
    catalogWeights,
    floorShares,
    grossWeightShares,
    reconcileLedger,
    settlementLedger,
} from '../../src/workflows/paid-ledger.ts'
import { advanceRefund, refundLedger } from '../../src/workflows/refund-ledger.ts'

test('目录权重与既有分配器保持可用', () => {
    assert.deepEqual(catalogWeights(['SKU-MUG', 'SKU-BOX']), [2500, 800])
    assert.deepEqual(floorShares(100, [1, 1, 1]), [33, 33, 34])
    assert.deepEqual(grossWeightShares(100, [1, 1, 1]), [33, 33, 34])
})

test('快照台账入口与结算状态的行数一致', () => {
    const before = createSettlementState({
        lines: [{ sku: 'SKU-A', quantity: 1, unitPriceCents: 3000, lineTotalCents: 3000 }],
        discountCents: 100,
    })
    const ledger = settlementLedger(before)
    assert.equal(ledger.paidShares.length, 1)
    assert.equal(ledger.refundableShares.length, 1)
})

test('台账入口返回完整的两端结构', () => {
    const ledger = reconcileLedger(100, 80, [1, 1, 1])
    assert.equal(ledger.paidShares.length, 3)
    assert.equal(ledger.refundableShares.length, 3)
    assert.equal(ledger.perLineGap.length, 3)
    assert.equal(typeof ledger.paidGap, 'number')
    assert.equal(typeof ledger.refundGap, 'number')
})

test('退款台账入口可被调用且行数与结算单一致', () => {
    const before = createSettlementState({
        lines: [{ sku: 'SKU-A', quantity: 1, unitPriceCents: 3000, lineTotalCents: 3000 }],
        discountCents: 100,
    })
    const next = advanceRefund(before, {
        sku: 'SKU-A',
        quantity: 1,
        refundCents: 100,
        clawbackCents: 0,
        status: 'paid',
    })
    assert.equal(next.orderId, before.orderId)
    const ledger = refundLedger(before, [])
    assert.equal(ledger.offsetsByLine.length, before.lines.length)
})
