import assert from 'node:assert/strict'
import test from 'node:test'
import { CATALOG } from '../../src/routes/checkout.ts'
import { createCouponBook } from '../../src/services/coupon.ts'
import { createInventory } from '../../src/services/inventory.ts'
import { createOrderService } from '../../src/services/order.ts'

test('全额退款仍按实付金额结算', () => {
    const service = createOrderService({
        catalog: CATALOG,
        inventory: createInventory({ 'SKU-MUG': 5 }),
        coupons: createCouponBook(),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })
    const order = service.create('u1', [{ sku: 'SKU-MUG', quantity: 1 }])
    const paid = service.pay(order.id)
    const refund = service.refund(order.id, [{ sku: 'SKU-MUG', quantity: 1 }])
    assert.equal(refund.refundCents, paid.paidCents)
    assert.equal(refund.status, 'refunded')
})
