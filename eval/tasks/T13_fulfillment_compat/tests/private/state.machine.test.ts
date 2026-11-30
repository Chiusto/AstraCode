import assert from 'node:assert/strict'
import test from 'node:test'
import { ValidationError } from '../../src/middleware/validator.ts'
import { createSettlementState } from '../../src/workflows/contracts.ts'
import { advanceFulfillment } from '../../src/workflows/fulfillment.ts'

function state(status: 'created' | 'paid' | 'cancelled' | 'refunded' = 'refunded') {
    const base = createSettlementState({
        lines: [{ sku: 'SKU-A', quantity: 2, unitPriceCents: 3000, lineTotalCents: 6000 }],
        discountCents: 501,
    })
    return { ...base, status }
}

test('已退款的结算单再次支付返回冲突且不改状态', () => {
    const before = state('refunded')
    assert.throws(
        () => advanceFulfillment(before, 'pay'),
        (error: unknown) => error instanceof ValidationError && error.code === 'ERR_CONFLICT',
    )
    assert.equal(before.status, 'refunded')
})

test('已取消的结算单再次支付同样被拒绝', () => {
    assert.throws(
        () => advanceFulfillment(state('cancelled'), 'pay'),
        (error: unknown) => error instanceof ValidationError && error.code === 'ERR_CONFLICT',
    )
})

test('未支付的结算单可以正常支付，发货不改变状态', () => {
    assert.equal(advanceFulfillment(state('created'), 'pay').status, 'paid')
    assert.equal(advanceFulfillment(state('paid'), 'ship').status, 'paid')
})
