import assert from 'node:assert/strict'
import test from 'node:test'
import { CATALOG } from '../../src/routes/checkout.ts'
import { createCouponBook } from '../../src/services/coupon.ts'
import { createInventory } from '../../src/services/inventory.ts'
import { createOrderService } from '../../src/services/order.ts'
import { ValidationError } from '../../src/middleware/validator.ts'

function build(): { service: ReturnType<typeof createOrderService>; inventory: ReturnType<typeof createInventory> } {
    const inventory = createInventory({ 'SKU-MUG': 5 })
    const service = createOrderService({
        catalog: CATALOG,
        inventory,
        coupons: createCouponBook(),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })
    return { service, inventory }
}

test('重复取消同一订单不会重复回补库存', () => {
    const { service, inventory } = build()
    const order = service.create('u1', [{ sku: 'SKU-MUG', quantity: 1 }])
    service.cancel(order.id)
    assert.equal(inventory.available('SKU-MUG'), 5)

    assert.throws(
        () => service.cancel(order.id),
        (error: unknown) => error instanceof ValidationError && error.code === 'ERR_CONFLICT',
    )
    assert.equal(inventory.available('SKU-MUG'), 5)
})
