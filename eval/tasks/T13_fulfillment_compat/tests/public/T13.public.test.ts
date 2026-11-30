import assert from 'node:assert/strict'
import test from 'node:test'
import { createSettlementState } from '../../src/workflows/contracts.ts'
import {
    advanceFulfillment,
    auditIdentity,
    legacyOrderWire,
    settleResponse,
    toFulfillmentWire,
} from '../../src/workflows/fulfillment.ts'

function state() {
    return createSettlementState({
        lines: [
            { sku: 'SKU-A', quantity: 2, unitPriceCents: 3000, lineTotalCents: 6000 },
            { sku: 'SKU-B', quantity: 1, unitPriceCents: 2000, lineTotalCents: 2000 },
        ],
        discountCents: 501,
    })
}

test('旧版序列化路径与脱敏工具保持可用', () => {
    const before = state()
    assert.equal(legacyOrderWire(before)['id'], before.orderId)
    assert.equal(legacyOrderWire(before)['amount_cents'], before.paidCents)
    assert.equal(auditIdentity('u_88421'), 'u***1')
})

test('一次性响应返回状态、响应体与审计三部分', () => {
    const before = state()
    const response = settleResponse(before, 'ship')
    assert.equal(response.state.orderId, before.orderId)
    assert.equal(response.wire.order_id, before.orderId)
    assert.deepEqual(response.audit, [])
})

test('发货不改变状态，响应结构与订单标识完整', () => {
    const before = state()
    assert.equal(advanceFulfillment(before, 'ship').status, before.status)
    const wire = toFulfillmentWire(before)
    assert.equal(wire.order_id, before.orderId)
    assert.equal(wire.items.length, 2)
    assert.equal(wire.items[0]?.sku, 'SKU-A')
})
