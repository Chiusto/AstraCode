import assert from 'node:assert/strict'
import test from 'node:test'
import { splitInstallments } from '../../src/billing/installments.ts'

function sum(values: readonly number[]): number {
    return values.reduce((total, value) => total + value, 0)
}

test('余分从第一期开始补足且总额守恒', () => {
    assert.deepEqual(splitInstallments(100, 3), [34, 33, 33])
    assert.equal(sum(splitInstallments(100, 3)), 100)
})

test('余分多于一期时逐期补 1 分', () => {
    assert.deepEqual(splitInstallments(10, 4), [3, 3, 2, 2])
    assert.equal(sum(splitInstallments(10, 4)), 10)
})

test('期数大于总额时靠前的期保留 1 分', () => {
    assert.deepEqual(splitInstallments(2, 5), [1, 1, 0, 0, 0])
})

test('大额不整除时每期差额不超过 1 分', () => {
    const amounts = splitInstallments(1000, 6)
    assert.deepEqual(amounts, [167, 167, 167, 167, 166, 166])
    assert.equal(sum(amounts), 1000)
})

test('非正金额按零处理', () => {
    assert.deepEqual(splitInstallments(-100, 3), [0, 0, 0])
})

test('多期时靠前不小于靠后且严格守恒', () => {
    const amounts = splitInstallments(12345, 7)
    assert.equal(sum(amounts), 12345)
    for (let index = 1; index < amounts.length; index++) {
        assert.ok((amounts[index - 1] ?? 0) >= (amounts[index] ?? 0))
    }
    assert.equal((amounts[0] ?? 0) - (amounts[amounts.length - 1] ?? 0), 1)
})
