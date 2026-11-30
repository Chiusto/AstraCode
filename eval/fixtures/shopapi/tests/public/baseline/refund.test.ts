import assert from 'node:assert/strict'
import test from 'node:test'
import { createCheckout } from '../../../src/routes/checkout.ts'
import { createInventory } from '../../../src/services/inventory.ts'

function build(): { checkout: ReturnType<typeof createCheckout> } {
    const checkout = createCheckout({
        inventory: createInventory({ 'SKU-MUG': 10, 'SKU-COFFEE': 10 }),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })
    return { checkout }
}

test('refund 路由完成全额退款', () => {
    const { checkout } = build()
    const placed = checkout.place({ userId: 'u1', items: [{ sku: 'SKU-MUG', quantity: 1 }] })
    const order = placed.body as { id: string; amount_cents: number }
    checkout.orderService.pay(order.id)

    const response = checkout.refund({ orderId: order.id, items: [{ sku: 'SKU-MUG', quantity: 1 }] })
    assert.equal(response.status, 200)
    const body = response.body as { status: string; refundCents: number }
    assert.equal(body.status, 'refunded')
    assert.equal(body.refundCents, order.amount_cents)
})

test('refund 路由对未知订单返回订单不存在错误', () => {
    const { checkout } = build()
    const response = checkout.refund({ orderId: 'ord_missing', items: [{ sku: 'SKU-MUG', quantity: 1 }] })
    const body = response.body as { code: string }
    assert.equal(body.code, 'ERR_NOT_FOUND')
})
