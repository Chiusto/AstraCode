import assert from 'node:assert/strict'
import test from 'node:test'
import { applyBps, taxForAmount } from '../../src/utils/money.ts'

test('半分进位：125 分按 6% 计税应为 8 分', () => {
    assert.equal(taxForAmount(125), 8)
})

test('半分进位：175 分按 6% 计税应为 11 分', () => {
    assert.equal(taxForAmount(175), 11)
})

test('不足半分向下舍入：25 分按 6% 计税应为 2 分', () => {
    assert.equal(applyBps(25, 600), 2)
})
