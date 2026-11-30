import assert from 'node:assert/strict'
import test from 'node:test'
import { CATALOG } from '../../../src/routes/checkout.ts'
import { createCouponBook } from '../../../src/services/coupon.ts'
import { createInventory } from '../../../src/services/inventory.ts'
import { createOrderService } from '../../../src/services/order.ts'

const clock = { now: () => new Date('2026-11-30T04:00:00.000Z') }

function build(): { service: ReturnType<typeof createOrderService>; inventory: ReturnType<typeof createInventory> } {
    const inventory = createInventory({ 'SKU-MUG': 10, 'SKU-COFFEE': 10 })
    const service = createOrderService({ catalog: CATALOG, inventory, coupons: createCouponBook(), clock })
    return { service, inventory }
}

test('quote 计算小计、税费与总额', () => {
    const { service } = build()
    const quote = service.quote([{ sku: 'SKU-MUG', quantity: 2 }])
    assert.equal(quote.subtotalCents, 5000)
    assert.equal(quote.taxCents, 300)
    assert.equal(quote.totalCents, 5300)
    assert.equal(quote.couponCode, null)
})

test('quote 应用优惠券后按折后金额计税', () => {
    const { service } = build()
    const quote = service.quote([{ sku: 'SKU-COFFEE', quantity: 1 }], 'MINUS500')
    assert.equal(quote.discountCents, 500)
    assert.equal(quote.taxCents, 378)
    assert.equal(quote.totalCents, 6678)
})

test('create 预占库存并生成待支付订单', () => {
    const { service, inventory } = build()
    const order = service.create('u1', [{ sku: 'SKU-MUG', quantity: 2 }])
    assert.equal(order.status, 'created')
    assert.equal(order.totalCents, 5300)
    assert.equal(inventory.available('SKU-MUG'), 8)
})

test('pay 提交预占并记录实付金额', () => {
    const { service } = build()
    const created = service.create('u1', [{ sku: 'SKU-MUG', quantity: 1 }])
    const paid = service.pay(created.id)
    assert.equal(paid.status, 'paid')
    assert.equal(paid.paidCents, paid.totalCents)
    assert.notEqual(paid.paidAt, null)
})

test('cancel 释放库存并将订单置为已取消', () => {
    const { service, inventory } = build()
    const created = service.create('u1', [{ sku: 'SKU-MUG', quantity: 2 }])
    const cancelled = service.cancel(created.id)
    assert.equal(cancelled.status, 'cancelled')
    assert.equal(inventory.available('SKU-MUG'), 10)
})

test('全额退款将订单置为 refunded 并记录退款金额', () => {
    const { service } = build()
    const created = service.create('u1', [{ sku: 'SKU-MUG', quantity: 2 }])
    service.pay(created.id)
    const refund = service.refund(created.id, [{ sku: 'SKU-MUG', quantity: 2 }])
    assert.equal(refund.refundCents, 5300)
    assert.equal(refund.status, 'refunded')
    assert.deepEqual(refund.lines, [{ sku: 'SKU-MUG', quantity: 2, refundCents: 5300 }])
})

test('未知订单返回 NOT_FOUND', () => {
    const { service } = build()
    assert.throws(
        () => service.get('ord_missing'),
        (error: unknown) => error instanceof Error && 'code' in error && error.code === 'ERR_NOT_FOUND',
    )
})
