import assert from 'node:assert/strict'
import test from 'node:test'
import { createSettlementState } from '../../src/workflows/contracts.ts'
import { reconcileLedger, settlementLedger } from '../../src/workflows/paid-ledger.ts'

function sum(values: readonly number[]): number {
    return values.reduce((total, value) => total + value, 0)
}

function state() {
    return createSettlementState({
        lines: [
            { sku: 'SKU-A', quantity: 2, unitPriceCents: 3000, lineTotalCents: 6000 },
            { sku: 'SKU-B', quantity: 1, unitPriceCents: 2000, lineTotalCents: 2000 },
        ],
        discountCents: 501,
    })
}

test('快照台账按折后权重分摊实付端', () => {
    const before = state()
    assert.deepEqual(before.paidByLine, [5625, 1874])
    const ledger = settlementLedger(before)
    assert.deepEqual(ledger.paidShares, [5625, 1874])
    assert.equal(ledger.paidGap, 0)
})

test('可退端扣除累计退款与追扣后仍守恒', () => {
    const before = { ...state(), refundedCents: 1000, clawbackCents: 300 }
    const ledger = settlementLedger(before)
    assert.deepEqual(ledger.refundableShares, [4650, 1549])
    assert.equal(ledger.refundGap, 0)
    assert.equal(sum(ledger.perLineGap), 1300)
})

test('快照台账与手工口径完全一致', () => {
    const before = { ...state(), refundedCents: 1000, clawbackCents: 300 }
    const ledger = settlementLedger(before)
    const manual = reconcileLedger(before.paidCents, before.paidCents - 1300, before.paidByLine)
    assert.deepEqual(ledger, manual)
})
