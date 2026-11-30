import assert from 'node:assert/strict'
import test from 'node:test'
import { createSettlementState } from '../../src/workflows/contracts.ts'
import { redactAuditLog } from '../../src/workflows/fulfillment.ts'

function state(status: 'paid' | 'refunded') {
    const base = createSettlementState({
        lines: [{ sku: 'SKU-A', quantity: 2, unitPriceCents: 3000, lineTotalCents: 6000 }],
        discountCents: 501,
    })
    return {
        ...base,
        status,
        audit: ['checkout user=u_88421 amount=7499', 'order=ord_workflow stage=refund', 'user=u_88421 retry=0'],
    }
}

test('退款态日志脱敏用户标识，其它字段逐字保留', () => {
    const before = state('refunded')
    const lines = redactAuditLog(before)
    assert.equal(lines[0], 'checkout user=u***1 amount=7499')
    assert.equal(lines[1], 'order=ord_workflow stage=refund')
    assert.equal(lines[2], 'user=u***1 retry=0')
    assert.equal(lines.every((line) => !line.includes('u_88421')), true)
})

test('非退款态日志原样返回', () => {
    const before = state('paid')
    assert.deepEqual(redactAuditLog(before), before.audit)
})
