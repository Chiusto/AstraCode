import type {
    CartLine,
    Catalog,
    Clock,
    CouponBook,
    Inventory,
    Order,
    PricedLine,
    Quote,
    RefundLine,
    RefundResult,
} from '../models/types.ts'
import { ValidationError } from '../middleware/validator.ts'
import { computeTotals, sumCents, taxForAmount } from '../utils/money.ts'

export interface OrderDeps {
    catalog: Catalog
    inventory: Inventory
    coupons: CouponBook
    clock: Clock
}

/** Wire shape returned by the checkout route. */
export interface OrderWire {
    id: string
    user_id: string
    status: string
    items: { sku: string; quantity: number; unit_price_cents: number; line_total_cents: number }[]
    coupon_code: string | null
    subtotal_cents: number
    discount_cents: number
    tax_cents: number
    amount_cents: number
    paid_cents: number
    refunded_cents: number
    created_at: string
    paid_at: string | null
}

export interface OrderService {
    quote(lines: readonly CartLine[], couponCode?: string | null): Quote
    create(userId: string, lines: readonly CartLine[], couponCode?: string | null): Order
    get(orderId: string): Order
    pay(orderId: string): Order
    cancel(orderId: string): Order
    refund(orderId: string, lines: readonly CartLine[]): RefundResult
}

function cloneOrder(order: Order): Order {
    return { ...order, lines: order.lines.map((line) => ({ ...line })) }
}

export function serializeOrder(order: Order): OrderWire {
    return {
        id: order.id,
        user_id: order.userId,
        status: order.status,
        items: order.lines.map((line) => ({
            sku: line.sku,
            quantity: line.quantity,
            unit_price_cents: line.unitPriceCents,
            line_total_cents: line.lineTotalCents,
        })),
        coupon_code: order.couponCode,
        subtotal_cents: order.subtotalCents,
        discount_cents: order.discountCents,
        tax_cents: order.taxCents,
        amount_cents: order.totalCents,
        paid_cents: order.paidCents,
        refunded_cents: order.refundedCents,
        created_at: order.createdAt,
        paid_at: order.paidAt,
    }
}

export function createOrderService(deps: OrderDeps): OrderService {
    const orders = new Map<string, Order>()
    let sequence = 0

    const priceLines = (lines: readonly CartLine[]): PricedLine[] =>
        lines.map((line) => {
            const product = deps.catalog.get(line.sku)
            if (product === undefined) throw new ValidationError('ERR_NOT_FOUND', `商品不存在：${line.sku}`)
            return {
                sku: line.sku,
                quantity: line.quantity,
                unitPriceCents: product.unitPriceCents,
                lineTotalCents: product.unitPriceCents * line.quantity,
            }
        })

    const quote = (lines: readonly CartLine[], couponCode: string | null = null): Quote => {
        const priced = priceLines(lines)
        const subtotalCents = sumCents(priced.map((line) => line.lineTotalCents))
        const { coupon, discountCents } = deps.coupons.quote(couponCode, subtotalCents, deps.clock.now())
        const totals = computeTotals(priced, discountCents)
        return { ...totals, lines: priced, couponCode: coupon === null ? null : coupon.code }
    }

    const lookup = (orderId: string): Order => {
        const order = orders.get(orderId)
        if (order === undefined) throw new ValidationError('ERR_NOT_FOUND', `订单不存在：${orderId}`)
        return order
    }

    return {
        quote,

        create(userId, lines, couponCode = null) {
            const quoted = quote(lines, couponCode)
            sequence += 1
            const id = `ord_${sequence}`
            const reservation = deps.inventory.reserve(id, quoted.lines)
            const order: Order = {
                id,
                userId,
                status: 'created',
                lines: quoted.lines,
                couponCode: quoted.couponCode,
                subtotalCents: quoted.subtotalCents,
                discountCents: quoted.discountCents,
                taxCents: quoted.taxCents,
                totalCents: quoted.totalCents,
                paidCents: 0,
                refundedCents: 0,
                reservationId: reservation.id,
                createdAt: deps.clock.now().toISOString(),
                paidAt: null,
            }
            orders.set(id, order)
            return cloneOrder(order)
        },

        get(orderId) {
            return cloneOrder(lookup(orderId))
        },

        pay(orderId) {
            const order = lookup(orderId)
            if (order.status !== 'created')
                throw new ValidationError('ERR_CONFLICT', `订单状态不允许支付：${order.status}`)
            deps.inventory.commit(order.reservationId)
            order.status = 'paid'
            order.paidCents = order.totalCents
            order.paidAt = deps.clock.now().toISOString()
            return cloneOrder(order)
        },

        cancel(orderId) {
            const order = lookup(orderId)
            deps.inventory.release(order.reservationId)
            order.status = 'cancelled'
            return cloneOrder(order)
        },

        refund(orderId, lines) {
            const order = lookup(orderId)
            if (order.status !== 'paid')
                throw new ValidationError('ERR_CONFLICT', `订单状态不允许退款：${order.status}`)
            const refundLines: RefundLine[] = lines.map((line) => {
                const priced = order.lines.find((candidate) => candidate.sku === line.sku)
                if (priced === undefined) throw new ValidationError('ERR_NOT_FOUND', `订单中没有商品：${line.sku}`)
                if (line.quantity <= 0 || line.quantity > priced.quantity) {
                    throw new ValidationError('ERR_INVALID_ARGUMENT', `退款数量不合法：${line.sku}`)
                }
                const lineTotal = priced.unitPriceCents * line.quantity
                return { sku: line.sku, quantity: line.quantity, refundCents: lineTotal + taxForAmount(lineTotal) }
            })
            const refundCents = sumCents(refundLines.map((line) => line.refundCents))
            if (order.refundedCents + refundCents > order.paidCents) {
                throw new ValidationError('ERR_CONFLICT', '退款金额超过实付金额')
            }
            order.refundedCents += refundCents
            if (order.refundedCents >= order.paidCents) order.status = 'refunded'
            return { orderId: order.id, refundCents, lines: refundLines, status: order.status }
        },
    }
}
