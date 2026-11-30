import assert from 'node:assert/strict'
import test from 'node:test'
import { createCheckout } from '../../src/routes/checkout.ts'
import { createInventory } from '../../src/services/inventory.ts'

test('结算预览与下单扣款金额一致', () => {
    const checkout = createCheckout({
        inventory: createInventory({ 'SKU-COFFEE': 5 }),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })

    const preview = checkout.preview({
        userId: 'u1',
        items: [{ sku: 'SKU-COFFEE', quantity: 1 }],
        couponCode: 'MINUS500',
    })
    const placed = checkout.place({
        userId: 'u1',
        items: [{ sku: 'SKU-COFFEE', quantity: 1 }],
        couponCode: 'MINUS500',
    })

    const previewBody = preview.body as { totalCents: number }
    const orderBody = placed.body as { amount_cents: number }
    assert.equal(previewBody.totalCents, orderBody.amount_cents)
})
