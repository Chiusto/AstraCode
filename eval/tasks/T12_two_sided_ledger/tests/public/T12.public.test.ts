import assert from 'node:assert/strict'
import test from 'node:test'
import {
    catalogWeights,
    floorShares,
    grossWeightShares,
    reconcileLedger,
} from '../../src/workflows/paid-ledger.ts'

test('目录权重与既有分配器保持可用', () => {
    assert.deepEqual(catalogWeights(['SKU-MUG', 'SKU-BOX']), [2500, 800])
    assert.deepEqual(floorShares(100, [1, 1, 1]), [33, 33, 34])
    assert.deepEqual(grossWeightShares(100, [1, 1, 1]), [33, 33, 34])
})

test('台账入口返回完整的两端结构', () => {
    const ledger = reconcileLedger(100, 80, [1, 1, 1])
    assert.equal(ledger.paidShares.length, 3)
    assert.equal(ledger.refundableShares.length, 3)
    assert.equal(ledger.perLineGap.length, 3)
    assert.equal(typeof ledger.paidGap, 'number')
    assert.equal(typeof ledger.refundGap, 'number')
})
