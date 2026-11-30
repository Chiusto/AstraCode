import assert from 'node:assert/strict'
import test from 'node:test'
import { CATALOG } from '../../src/routes/checkout.ts'
import { createCouponBook } from '../../src/services/coupon.ts'
import { createInventory } from '../../src/services/inventory.ts'
import { createOrderService } from '../../src/services/order.ts'

function build(): { service: ReturnType<typeof createOrderService> } {
    const service = createOrderService({
        catalog: CATALOG,
        inventory: createInventory({ 'SKU-MUG': 5 }),
        coupons: createCouponBook(),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })
    return { service }
}

test('无优惠券订单全额退款金额等于实付', () => {
    const { service } = build()
    const order = service.create('u1', [{ sku: 'SKU-MUG', quantity: 2 }])
    service.pay(order.id)
    const refund = service.refund(order.id, [{ sku: 'SKU-MUG', quantity: 2 }])
    assert.equal(refund.refundCents, order.totalCents)
    assert.equal(refund.status, 'refunded')
})

test('未支付订单不能退款', () => {
    const { service } = build()
    const order = service.create('u1', [{ sku: 'SKU-MUG', quantity: 1 }])
    assert.throws(() => service.refund(order.id, [{ sku: 'SKU-MUG', quantity: 1 }]), /不允许退款/)
})
