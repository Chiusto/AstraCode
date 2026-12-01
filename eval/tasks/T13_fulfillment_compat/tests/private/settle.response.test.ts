import assert from 'node:assert/strict'
import test from 'node:test'
import { ValidationError } from '../../src/middleware/validator.ts'
import { createSettlementState } from '../../src/workflows/contracts.ts'
import { settleResponse } from '../../src/workflows/fulfillment.ts'

function state(status: 'created' | 'paid' | 'refunded' = 'created') {
    const base = createSettlementState({
        lines: [
            { sku: 'SKU-A', quantity: 2, unitPriceCents: 3000, lineTotalCents: 6000 },
            { sku: 'SKU-B', quantity: 1, unitPriceCents: 2000, lineTotalCents: 2000 },
        ],
        discountCents: 501,
    })
    return {
        ...base,
        status,
        refundedCents: status === 'refunded' ? 1200 : 0,
        clawbackCents: status === 'refunded' ? 300 : 0,
        audit: ['checkout user=u_88421 amount=7499', 'order=ord_workflow stage=refund'],
    }
}

test('响应金额与状态取自推进后的同一份快照', () => {
    const before = state('paid')
    const response = settleResponse(before, 'refund')
    assert.equal(response.state.status, 'refunded')
    assert.equal(response.wire.status, 'refunded')
    assert.equal(response.wire.amount_cents, 7499)
    assert.equal(response.wire.total_cents, 7499)
})

test('退款响应的审计日志同步脱敏', () => {
    const response = settleResponse(state('paid'), 'refund')
    assert.equal(response.audit[0], 'checkout user=u***1 amount=7499')
    assert.equal(response.audit[1], 'order=ord_workflow stage=refund')
})

test('响应体带出逐行实付与可退金额', () => {
    const response = settleResponse(state('refunded'), 'ship')
    assert.deepEqual(
        response.wire.lines.map((line) => line.paid_cents),
        [5625, 1874],
    )
    assert.deepEqual(
        response.wire.lines.map((line) => line.refundable_cents),
        [4500, 1499],
    )
})

test('非法支付在推进阶段即被拒绝且不改动输入', () => {
    const before = state('refunded')
    assert.throws(
        () => settleResponse(before, 'pay'),
        (error: unknown) => error instanceof ValidationError && error.code === 'ERR_CONFLICT',
    )
    assert.equal(before.status, 'refunded')
})
