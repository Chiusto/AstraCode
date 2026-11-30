import assert from 'node:assert/strict'
import test from 'node:test'
import { createCheckout } from '../../src/routes/checkout.ts'
import { createInventory } from '../../src/services/inventory.ts'

function build(): ReturnType<typeof createCheckout> {
    return createCheckout({
        inventory: createInventory({ 'SKU-MUG': 1, 'SKU-COFFEE': 5 }),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })
}

test('商品不存在返回 404', () => {
    const response = build().preview({ userId: 'u1', items: [{ sku: 'SKU-NOPE', quantity: 1 }] })
    assert.equal(response.status, 404)
    assert.equal((response.body as { code: string }).code, 'ERR_NOT_FOUND')
})

test('优惠券不可用返回 422', () => {
    const response = build().preview({
        userId: 'u1',
        items: [{ sku: 'SKU-COFFEE', quantity: 1 }],
        couponCode: 'NOPE',
    })
    assert.equal(response.status, 422)
    assert.equal((response.body as { code: string }).code, 'ERR_COUPON_REJECTED')
})

test('库存不足返回 409 与库存错误码', () => {
    const response = build().place({ userId: 'u1', items: [{ sku: 'SKU-MUG', quantity: 2 }] })
    assert.equal(response.status, 409)
    assert.equal((response.body as { code: string }).code, 'ERR_OUT_OF_STOCK')
})

test('未支付就退款返回 409', () => {
    const checkout = build()
    const placed = checkout.place({ userId: 'u1', items: [{ sku: 'SKU-MUG', quantity: 1 }] })
    const order = placed.body as { id: string }
    const response = checkout.refund({ orderId: order.id, items: [{ sku: 'SKU-MUG', quantity: 1 }] })
    assert.equal(response.status, 409)
    assert.equal((response.body as { code: string }).code, 'ERR_CONFLICT')
})
