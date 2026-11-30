/**
 * Shared contracts for the shopapi fixture: every amount is an integer number
 * of cents, and services only exchange these types.
 */

export type Cents = number

export type OrderStatus = 'created' | 'paid' | 'cancelled' | 'refunded'

export type ReservationStatus = 'held' | 'committed' | 'released'

export type CouponKind = 'fixed' | 'percent'

export type ValidationCode =
    | 'ERR_INVALID_ARGUMENT'
    | 'ERR_NOT_FOUND'
    | 'ERR_CONFLICT'
    | 'ERR_OUT_OF_STOCK'
    | 'ERR_COUPON_REJECTED'
    | 'ERR_INTERNAL'

export interface HttpError {
    status: number
    code: ValidationCode
    message: string
}

export interface Product {
    sku: string
    name: string
    unitPriceCents: Cents
}

export type Catalog = ReadonlyMap<string, Product>

export interface CartLine {
    sku: string
    quantity: number
}

export interface PricedLine extends CartLine {
    unitPriceCents: Cents
    lineTotalCents: Cents
}

export interface Coupon {
    code: string
    kind: CouponKind
    /** Cents for `fixed`, whole percent for `percent`. */
    value: number
    minSubtotalCents: Cents
    startsAt: string
    endsAt: string
}

export interface CouponQuote {
    coupon: Coupon | null
    discountCents: Cents
}

export interface CouponBook {
    find(code: string): Coupon | undefined
    quote(code: string | null | undefined, subtotalCents: Cents, now: Date): CouponQuote
}

export interface Totals {
    subtotalCents: Cents
    discountCents: Cents
    taxCents: Cents
    totalCents: Cents
}

export interface Quote extends Totals {
    lines: PricedLine[]
    couponCode: string | null
}

export interface Order extends Totals {
    id: string
    userId: string
    status: OrderStatus
    lines: PricedLine[]
    couponCode: string | null
    paidCents: Cents
    refundedCents: Cents
    reservationId: string
    createdAt: string
    paidAt: string | null
}

export interface Reservation {
    id: string
    orderId: string
    lines: CartLine[]
    status: ReservationStatus
}

export interface RefundLine {
    sku: string
    quantity: number
    refundCents: Cents
}

export interface RefundResult {
    orderId: string
    refundCents: Cents
    lines: RefundLine[]
    status: OrderStatus
}

export interface Clock {
    now(): Date
}

export interface Inventory {
    available(sku: string): number
    reserve(orderId: string, lines: readonly CartLine[]): Reservation
    commit(reservationId: string): Reservation
    release(reservationId: string): Reservation
    restore(lines: readonly CartLine[]): void
    snapshot(): Record<string, number>
}
