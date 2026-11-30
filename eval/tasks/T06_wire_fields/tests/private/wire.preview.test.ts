import assert from 'node:assert/strict'
import test from 'node:test'
import { createCheckout } from '../../src/routes/checkout.ts'
import { createInventory } from '../../src/services/inventory.ts'

test('结算预览同时返回新旧金额字段', () => {
    const checkout = createCheckout({
        inventory: createInventory({ 'SKU-MUG': 10 }),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })
    const response = checkout.preview({ userId: 'u1', items: [{ sku: 'SKU-MUG', quantity: 2 }] })
    const body = response.body as { totalCents: number; total_cents: number }
    assert.equal(body.totalCents, 5300)
    assert.equal(body.total_cents, 5300)
})
