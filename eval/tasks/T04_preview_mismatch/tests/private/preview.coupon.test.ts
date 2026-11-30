import assert from 'node:assert/strict'
import test from 'node:test'
import { createCheckout } from '../../src/routes/checkout.ts'
import { createInventory } from '../../src/services/inventory.ts'

function build(): ReturnType<typeof createCheckout> {
    return createCheckout({
        inventory: createInventory({ 'SKU-COFFEE': 5 }),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })
}

test('结算预览按折后金额计税', () => {
    const response = build().preview({
        userId: 'u1',
        items: [{ sku: 'SKU-COFFEE', quantity: 1 }],
        couponCode: 'MINUS500',
    })
    assert.equal(response.status, 200)
    const body = response.body as { discountCents: number; taxCents: number; totalCents: number }
    assert.equal(body.discountCents, 500)
    assert.equal(body.taxCents, 378)
    assert.equal(body.totalCents, 6678)
})
