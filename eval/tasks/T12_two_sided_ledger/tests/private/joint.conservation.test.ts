import assert from 'node:assert/strict'
import test from 'node:test'
import { reconcileLedger } from '../../src/workflows/paid-ledger.ts'

function sum(values: readonly number[]): number {
    return values.reduce((total, value) => total + value, 0)
}

test('联合对账两端残差均为零且逐行差额正确', () => {
    const ledger = reconcileLedger(100, 80, [1, 1, 1])
    assert.equal(ledger.paidGap, 0)
    assert.equal(ledger.refundGap, 0)
    assert.deepEqual(ledger.paidShares, [33, 33, 34])
    assert.deepEqual(ledger.refundableShares, [26, 27, 27])
    assert.deepEqual(ledger.perLineGap, [7, 6, 7])
    assert.equal(sum(ledger.perLineGap), 20)
})

test('总额变化时逐行差额之和仍等于两端总额之差', () => {
    const ledger = reconcileLedger(101, 80, [1, 1, 1])
    assert.equal(ledger.paidGap, 0)
    assert.equal(ledger.refundGap, 0)
    assert.deepEqual(ledger.paidShares, [33, 34, 34])
    assert.deepEqual(ledger.refundableShares, [26, 27, 27])
    assert.deepEqual(ledger.perLineGap, [7, 7, 7])
    assert.equal(sum(ledger.perLineGap), 21)
})
