import assert from 'node:assert/strict'
import test from 'node:test'
import { CATALOG } from '../../src/routes/checkout.ts'
import { createCouponBook } from '../../src/services/coupon.ts'
import { createInventory } from '../../src/services/inventory.ts'
import { createOrderService } from '../../src/services/order.ts'

const clock = { now: () => new Date('2026-11-30T04:00:00.000Z') }

function build(): ReturnType<typeof createOrderService> {
    return createOrderService({
        catalog: CATALOG,
        inventory: createInventory({ 'SKU-MUG': 10, 'SKU-COFFEE': 10 }),
        coupons: createCouponBook(),
        clock,
    })
}

test('常规订单税费按分计算', () => {
    const quote = build().quote([{ sku: 'SKU-MUG', quantity: 2 }])
    assert.equal(quote.subtotalCents, 5000)
    assert.equal(quote.taxCents, 300)
    assert.equal(quote.totalCents, 5300)
})

test('折扣后按折后金额计税', () => {
    const quote = build().quote([{ sku: 'SKU-COFFEE', quantity: 1 }], 'MINUS500')
    assert.equal(quote.discountCents, 500)
    assert.equal(quote.taxCents, 378)
    assert.equal(quote.totalCents, 6678)
})

test('分摊结果总和保持不变', () => {
    const quote = build().quote([
        { sku: 'SKU-MUG', quantity: 1 },
        { sku: 'SKU-COFFEE', quantity: 1 },
    ])
    assert.equal(quote.subtotalCents, 9300)
})
