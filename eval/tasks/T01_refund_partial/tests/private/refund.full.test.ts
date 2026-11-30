import assert from 'node:assert/strict'
import test from 'node:test'
import { CATALOG } from '../../src/routes/checkout.ts'
import { createCouponBook } from '../../src/services/coupon.ts'
import { createInventory } from '../../src/services/inventory.ts'
import { createOrderService } from '../../src/services/order.ts'

function build(): { service: ReturnType<typeof createOrderService>; inventory: ReturnType<typeof createInventory> } {
    const inventory = createInventory({ 'SKU-MUG': 10, 'SKU-COFFEE': 10 })
    const service = createOrderService({
        catalog: CATALOG,
        inventory,
        coupons: createCouponBook(),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })
    return { service, inventory }
}

test('使用优惠券的订单全额退款等于实付并恢复全部库存', () => {
    const { service, inventory } = build()
    const order = service.create(
        'u1',
        [
            { sku: 'SKU-MUG', quantity: 2 },
            { sku: 'SKU-COFFEE', quantity: 1 },
        ],
        'MINUS500',
    )
    service.pay(order.id)

    const refund = service.refund(order.id, [
        { sku: 'SKU-MUG', quantity: 2 },
        { sku: 'SKU-COFFEE', quantity: 1 },
    ])
    assert.equal(refund.refundCents, 11978)
    assert.equal(refund.status, 'refunded')
    assert.equal(inventory.available('SKU-MUG'), 10)
    assert.equal(inventory.available('SKU-COFFEE'), 10)
})
