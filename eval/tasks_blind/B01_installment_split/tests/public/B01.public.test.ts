import assert from 'node:assert/strict'
import test from 'node:test'
import { buildInstallmentPlan, splitInstallments } from '../../src/billing/installments.ts'

test('可整除时每期金额相同', () => {
    assert.deepEqual(splitInstallments(1200, 3), [400, 400, 400])
})

test('零金额与非法期数', () => {
    assert.deepEqual(splitInstallments(0, 4), [0, 0, 0, 0])
    assert.deepEqual(splitInstallments(100, 0), [])
    assert.deepEqual(splitInstallments(100, -2), [])
})

test('分期计划包含总额、期数与逐期金额', () => {
    const plan = buildInstallmentPlan(900, 2)
    assert.equal(plan.totalCents, 900)
    assert.equal(plan.parts, 2)
    assert.equal(plan.amounts.length, 2)
})
