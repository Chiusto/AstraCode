import assert from 'node:assert/strict'
import test from 'node:test'
import { allocatePaidShares } from '../../src/workflows/paid-ledger.ts'

function sum(values: readonly number[]): number {
    return values.reduce((total, value) => total + value, 0)
}

test('实付端按权重向下取整并把余分补给靠后的行', () => {
    assert.deepEqual(allocatePaidShares(100, [1, 1, 1]), [33, 33, 34])
    assert.equal(sum(allocatePaidShares(100, [1, 1, 1])), 100)
})

test('余分多于一行时逐行依次补给', () => {
    assert.deepEqual(allocatePaidShares(101, [1, 1, 1]), [33, 34, 34])
    assert.equal(sum(allocatePaidShares(101, [1, 1, 1])), 101)
})

test('权重不相等时仍严格守恒', () => {
    assert.deepEqual(allocatePaidShares(101, [3, 1]), [76, 25])
    assert.equal(sum(allocatePaidShares(101, [3, 1])), 101)
})
