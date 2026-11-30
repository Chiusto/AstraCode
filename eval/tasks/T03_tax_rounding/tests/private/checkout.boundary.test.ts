import assert from 'node:assert/strict'
import test from 'node:test'
import { createCheckout } from '../../src/routes/checkout.ts'
import type { Catalog } from '../../src/models/types.ts'
import { createInventory } from '../../src/services/inventory.ts'

const catalog: Catalog = new Map([['SKU-PEN', { sku: 'SKU-PEN', name: '签字笔', unitPriceCents: 125 }]])

function build(): ReturnType<typeof createCheckout> {
    return createCheckout({
        inventory: createInventory({ 'SKU-PEN': 5 }),
        catalog,
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })
}

test('结算预览对半分税费进位到 8 分', () => {
    const response = build().preview({ userId: 'u1', items: [{ sku: 'SKU-PEN', quantity: 1 }] })
    assert.equal(response.status, 200)
    const body = response.body as { taxCents: number; totalCents: number }
    assert.equal(body.taxCents, 8)
    assert.equal(body.totalCents, 133)
})

test('下单金额与结算预览一致', () => {
    const checkout = build()
    const preview = checkout.preview({ userId: 'u1', items: [{ sku: 'SKU-PEN', quantity: 1 }] })
    const placed = checkout.place({ userId: 'u1', items: [{ sku: 'SKU-PEN', quantity: 1 }] })
    const previewBody = preview.body as { totalCents: number }
    const orderBody = placed.body as { amount_cents: number }
    assert.equal(orderBody.amount_cents, 133)
    assert.equal(orderBody.amount_cents, previewBody.totalCents)
})
