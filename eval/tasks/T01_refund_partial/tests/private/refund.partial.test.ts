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

test('使用优惠券的订单部分退款按实付比例计算', () => {
    const { service } = build()
    const order = service.create(
        'u1',
        [
            { sku: 'SKU-MUG', quantity: 2 },
            { sku: 'SKU-COFFEE', quantity: 1 },
        ],
        'MINUS500',
    )
    const paid = service.pay(order.id)
    assert.equal(paid.paidCents, 11978)

    const refund = service.refund(order.id, [{ sku: 'SKU-MUG', quantity: 1 }])
    assert.equal(refund.refundCents, 2537)
    assert.equal(refund.status, 'paid')
    assert.deepEqual(refund.lines, [{ sku: 'SKU-MUG', quantity: 1, refundCents: 2537 }])
    assert.equal(service.get(order.id).refundedCents, 2537)
})

test('部分退款后按退款数量回补库存', () => {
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
    assert.equal(inventory.available('SKU-MUG'), 8)

    service.refund(order.id, [{ sku: 'SKU-MUG', quantity: 1 }])
    assert.equal(inventory.available('SKU-MUG'), 9)
    assert.equal(inventory.available('SKU-COFFEE'), 9)
})
