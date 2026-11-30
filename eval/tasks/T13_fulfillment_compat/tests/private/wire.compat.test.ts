import assert from 'node:assert/strict'
import test from 'node:test'
import { createSettlementState } from '../../src/workflows/contracts.ts'
import { toFulfillmentWire } from '../../src/workflows/fulfillment.ts'

function state() {
    return createSettlementState({
        lines: [
            { sku: 'SKU-A', quantity: 2, unitPriceCents: 3000, lineTotalCents: 6000 },
            { sku: 'SKU-B', quantity: 1, unitPriceCents: 2000, lineTotalCents: 2000 },
        ],
        discountCents: 501,
    })
}

test('历史字段与规范字段都等于实付减退款减追扣', () => {
    const before = { ...state(), refundedCents: 1200, clawbackCents: 501 }
    const wire = toFulfillmentWire(before)
    assert.equal(wire.amount_cents, 5798)
    assert.equal(wire.total_cents, 5798)
    assert.equal(wire.amount_cents, wire.total_cents)
})

test('无退款时两个字段仍一致并保留商品行', () => {
    const wire = toFulfillmentWire(state())
    assert.equal(wire.amount_cents, 7499)
    assert.equal(wire.total_cents, 7499)
    assert.equal(wire.items.length, 2)
    assert.equal(wire.items[0]?.sku, 'SKU-A')
})
