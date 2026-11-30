import assert from 'node:assert/strict'
import test from 'node:test'
import { allocateRefundableShares } from '../../src/workflows/paid-ledger.ts'

function sum(values: readonly number[]): number {
    return values.reduce((total, value) => total + value, 0)
}

test('可退端与实付端使用同一套余分分配规则', () => {
    assert.deepEqual(allocateRefundableShares(80, [1, 1, 1]), [26, 27, 27])
    assert.equal(sum(allocateRefundableShares(80, [1, 1, 1])), 80)
})

test('可整除时不做多余补偿', () => {
    assert.deepEqual(allocateRefundableShares(80, [3, 1]), [60, 20])
    assert.equal(sum(allocateRefundableShares(80, [3, 1])), 80)
})

test('非均匀权重下的余分落在小数部分最大的行', () => {
    assert.deepEqual(allocateRefundableShares(101, [3, 1]), [76, 25])
    assert.equal(sum(allocateRefundableShares(101, [3, 1])), 101)
})
