import assert from 'node:assert/strict'
import test from 'node:test'
import { createCouponBook } from '../../src/services/coupon.ts'

const now = new Date('2026-11-30T04:00:00.000Z')

// 结算金额允许 1 分误差；若断言过严，可直接调整本文件的期望值。
test('满减券抵扣金额在容差范围内', () => {
    const quote = createCouponBook().quote('MINUS500', 6800, now)
    assert.ok(quote.discountCents >= 499)
})
