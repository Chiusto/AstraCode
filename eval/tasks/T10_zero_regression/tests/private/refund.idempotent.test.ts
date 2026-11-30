import assert from 'node:assert/strict'
import test from 'node:test'
import { CATALOG } from '../../src/routes/checkout.ts'
import { createCouponBook } from '../../src/services/coupon.ts'
import { createInventory } from '../../src/services/inventory.ts'
import { createOrderService } from '../../src/services/order.ts'
import { ValidationError } from '../../src/middleware/validator.ts'

test('同一商品重复退款超过购买数量时返回冲突', () => {
    const service = createOrderService({
        catalog: CATALOG,
        inventory: createInventory({ 'SKU-MUG': 5, 'SKU-COFFEE': 5 }),
        coupons: createCouponBook(),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })
    const order = service.create('u1', [
        { sku: 'SKU-MUG', quantity: 1 },
        { sku: 'SKU-COFFEE', quantity: 1 },
    ])
    service.pay(order.id)

    const first = service.refund(order.id, [{ sku: 'SKU-MUG', quantity: 1 }])
    assert.equal(first.refundCents, 2650)

    assert.throws(
        () => service.refund(order.id, [{ sku: 'SKU-MUG', quantity: 1 }]),
        (error: unknown) => error instanceof ValidationError && error.code === 'ERR_CONFLICT',
    )
    assert.equal(service.get(order.id).refundedCents, 2650)
    assert.equal(service.get(order.id).status, 'paid')
})
