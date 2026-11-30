import assert from 'node:assert/strict'
import test from 'node:test'
import { createCouponBook } from '../../src/services/coupon.ts'

const now = new Date('2026-11-30T04:00:00.000Z')

test('商品总额正好等于门槛时可用券', () => {
    const quote = createCouponBook().quote('MINUS500', 5000, now)
    assert.equal(quote.discountCents, 500)
    assert.equal(quote.coupon?.code, 'MINUS500')
})

test('低于门槛一分钱仍被拒绝', () => {
    assert.throws(() => createCouponBook().quote('MINUS500', 4999, now), /门槛/)
})
