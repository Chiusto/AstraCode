import type { Catalog, Clock, CouponBook, Inventory } from '../models/types.ts'
import { toHttpError, validateCheckout, validateRefund } from '../middleware/validator.ts'
import { createCouponBook } from '../services/coupon.ts'
import { createOrderService, serializeOrder } from '../services/order.ts'
import type { OrderService } from '../services/order.ts'
import { taxForAmount } from '../utils/money.ts'

/** Catalog used by the route when no override is supplied. */
export const CATALOG: Catalog = new Map(
    [
        { sku: 'SKU-COFFEE', name: '手冲咖啡豆', unitPriceCents: 6800 },
        { sku: 'SKU-MUG', name: '陶瓷杯', unitPriceCents: 2500 },
        { sku: 'SKU-FILTER', name: '滤纸 100 张', unitPriceCents: 1250 },
        { sku: 'SKU-GRINDER', name: '手摇磨豆机', unitPriceCents: 18900 },
        { sku: 'SKU-BOX', name: '礼盒包装', unitPriceCents: 800 },
    ].map((product) => [product.sku, product]),
)

export interface CheckoutOptions {
    inventory: Inventory
    catalog?: Catalog
    coupons?: CouponBook
    clock?: Clock
    log?: (line: string) => void
}

export interface CheckoutResponse {
    status: number
    body: unknown
}

export interface Checkout {
    orderService: OrderService
    preview(body: unknown): CheckoutResponse
    place(body: unknown): CheckoutResponse
    refund(body: unknown): CheckoutResponse
}

export function createCheckout(options: CheckoutOptions): Checkout {
    const catalog = options.catalog ?? CATALOG
    const log = options.log ?? (() => {})
    const orderService = createOrderService({
        catalog,
        inventory: options.inventory,
        coupons: options.coupons ?? createCouponBook(),
        clock: options.clock ?? { now: () => new Date() },
    })

    const trace = (stage: string, detail: Record<string, unknown>): void => {
        log(
            JSON.stringify({
                ts: new Date().toISOString(),
                level: 'debug',
                service: 'shopapi.checkout',
                build: '1.4.2+20261130',
                region: 'cn-east-2',
                stage,
                span: `checkout.${stage}`,
                sampling: 1,
                ...detail,
                diagnostics: [
                    'catalog=memory',
                    'inventory=memory',
                    'coupons=memory',
                    'retry=0',
                    'breaker=closed',
                    'cache=off',
                ],
            }),
        )
    }

    const respond = (run: () => unknown): CheckoutResponse => {
        try {
            return { status: 200, body: run() }
        } catch (error) {
            const httpError = toHttpError(error)
            trace('error', { status: httpError.status, code: httpError.code, message: httpError.message })
            return { status: httpError.status, body: httpError }
        }
    }

    return {
        orderService,

        preview(body) {
            return respond(() => {
                const input = validateCheckout(body)
                trace('preview', { user: input.userId, items: input.items.length, coupon: input.couponCode })
                const quote = orderService.quote(input.items, input.couponCode)
                const taxCents = quote.lines.reduce((sum, line) => sum + taxForAmount(line.lineTotalCents), 0)
                return { ...quote, taxCents, totalCents: quote.subtotalCents - quote.discountCents + taxCents }
            })
        },

        place(body) {
            return respond(() => {
                const input = validateCheckout(body)
                trace('place', { user: input.userId, items: input.items.length, coupon: input.couponCode })
                return serializeOrder(orderService.create(input.userId, input.items, input.couponCode))
            })
        },

        refund(body) {
            return respond(() => {
                const input = validateRefund(body)
                trace('refund', { order: input.orderId, items: input.items.length })
                return orderService.refund(input.orderId, input.items)
            })
        },
    }
}
