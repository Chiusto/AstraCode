import type { Cents, Coupon, CouponBook, PricedLine } from '../models/types.ts'
import { ValidationError } from '../middleware/validator.ts'
import { allocateByFloor, roundHalfUpCents } from '../utils/money.ts'
import { isWithinWindow } from '../utils/time.ts'

/** Coupons seeded for the fixture; windows are written in business time. */
export const SEED_COUPONS: readonly Coupon[] = [
    {
        code: 'MINUS500',
        kind: 'fixed',
        value: 500,
        minSubtotalCents: 5000,
        startsAt: '2026-11-01T00:00:00.000+08:00',
        endsAt: '2026-12-31T23:59:59.999+08:00',
    },
    {
        code: 'SAVE10',
        kind: 'percent',
        value: 10,
        minSubtotalCents: 3000,
        startsAt: '2026-11-01T00:00:00.000+08:00',
        endsAt: '2026-12-31T23:59:59.999+08:00',
    },
    {
        code: 'SUMMER15',
        kind: 'percent',
        value: 15,
        minSubtotalCents: 2000,
        startsAt: '2026-06-01T00:00:00.000+08:00',
        endsAt: '2026-08-31T23:59:59.999+08:00',
    },
]

export function createCouponBook(coupons: readonly Coupon[] = SEED_COUPONS): CouponBook {
    const byCode = new Map(coupons.map((coupon) => [coupon.code, coupon]))

    return {
        find(code) {
            return byCode.get(code)
        },

        quote(code, subtotalCents, now) {
            if (code === null || code === undefined || code === '') return { coupon: null, discountCents: 0 }
            const coupon = byCode.get(code)
            if (coupon === undefined) {
                throw new ValidationError('ERR_COUPON_REJECTED', `优惠券不存在：${code}`)
            }
            if (!isWithinWindow(now, coupon.startsAt, coupon.endsAt)) {
                throw new ValidationError('ERR_COUPON_REJECTED', `优惠券不在有效期内：${code}`)
            }
            if (subtotalCents <= coupon.minSubtotalCents) {
                throw new ValidationError('ERR_COUPON_REJECTED', `未达到优惠券门槛：${code}`)
            }
            const raw = coupon.kind === 'fixed' ? coupon.value : roundHalfUpCents((subtotalCents * coupon.value) / 100)
            return { coupon, discountCents: Math.min(raw, subtotalCents) }
        },
    }
}

/** Split a refund over the given lines in proportion to their totals. */
export function allocateRefund(refundCents: Cents, lines: readonly PricedLine[]): Cents[] {
    return allocateByFloor(
        refundCents,
        lines.map((line) => line.lineTotalCents),
    )
}
