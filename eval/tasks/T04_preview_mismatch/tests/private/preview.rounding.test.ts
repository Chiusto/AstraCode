import assert from 'node:assert/strict'
import test from 'node:test'
import { createCheckout } from '../../src/routes/checkout.ts'
import { createInventory } from '../../src/services/inventory.ts'

const catalog = new Map([
    ['SKU-PEN', { sku: 'SKU-PEN', name: '签字笔', unitPriceCents: 125 }],
    ['SKU-INK', { sku: 'SKU-INK', name: '墨水', unitPriceCents: 125 }],
])

test('多行订单的结算金额与下单一致', () => {
    const checkout = createCheckout({
        inventory: createInventory({ 'SKU-PEN': 5, 'SKU-INK': 5 }),
        catalog,
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })

    const items = [
        { sku: 'SKU-PEN', quantity: 1 },
        { sku: 'SKU-INK', quantity: 1 },
    ]
    const preview = checkout.preview({ userId: 'u1', items })
    const placed = checkout.place({ userId: 'u1', items })

    const previewBody = preview.body as { totalCents: number }
    const orderBody = placed.body as { amount_cents: number }
    assert.equal(previewBody.totalCents, 265)
    assert.equal(orderBody.amount_cents, 265)
})
