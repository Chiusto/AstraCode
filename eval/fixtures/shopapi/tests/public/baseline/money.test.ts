import assert from 'node:assert/strict'
import test from 'node:test'
import { allocateByFloor, applyBps, computeTotals, sumCents, taxForAmount } from '../../../src/utils/money.ts'

test('sumCents 累加整数分', () => {
    assert.equal(sumCents([100, 250, 0]), 350)
    assert.equal(sumCents([]), 0)
})

test('applyBps 按基点换算金额', () => {
    assert.equal(applyBps(2000, 600), 120)
    assert.equal(taxForAmount(5000), 300)
})

test('allocateByFloor 在整除时按权重分摊', () => {
    const shares = allocateByFloor(900, [100, 200])
    assert.deepEqual(shares, [300, 600])
    assert.equal(sumCents(shares), 900)
})

test('computeTotals 汇总小计、折扣、税费与总额', () => {
    const totals = computeTotals([{ sku: 'SKU-A', quantity: 2, unitPriceCents: 1000, lineTotalCents: 2000 }], 200)
    assert.deepEqual(totals, { subtotalCents: 2000, discountCents: 200, taxCents: 108, totalCents: 1908 })
})

test('computeTotals 将折扣限制在小计以内', () => {
    const totals = computeTotals([{ sku: 'SKU-A', quantity: 1, unitPriceCents: 1000, lineTotalCents: 1000 }], 5000)
    assert.equal(totals.discountCents, 1000)
    assert.equal(totals.taxCents, 0)
    assert.equal(totals.totalCents, 0)
})
