import assert from 'node:assert/strict'
import test from 'node:test'
import { createCouponBook } from '../../../src/services/coupon.ts'

const now = new Date('2026-11-30T04:00:00.000Z')
const build = (): ReturnType<typeof createCouponBook> => createCouponBook()

test('固定满减券按面额抵扣', () => {
    const quote = build().quote('MINUS500', 6000, now)
    assert.equal(quote.coupon?.code, 'MINUS500')
    assert.equal(quote.discountCents, 500)
})

test('折扣券按百分比抵扣', () => {
    assert.equal(build().quote('SAVE10', 5000, now).discountCents, 500)
})

test('未达到门槛的优惠券被拒绝', () => {
    assert.throws(() => build().quote('MINUS500', 4000, now), /门槛/)
})

test('不在有效期内的优惠券被拒绝', () => {
    assert.throws(() => build().quote('SUMMER15', 5000, now), /有效期/)
})

test('无券时不产生折扣', () => {
    assert.deepEqual(build().quote(null, 6000, now), { coupon: null, discountCents: 0 })
})

test('未知优惠券被拒绝', () => {
    assert.throws(() => build().quote('NOPE', 6000, now), /不存在/)
})
