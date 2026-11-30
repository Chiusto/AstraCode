import assert from 'node:assert/strict'
import test from 'node:test'
import { createCheckout } from '../../src/routes/checkout.ts'
import { createInventory } from '../../src/services/inventory.ts'

function build(): ReturnType<typeof createCheckout> {
    return createCheckout({
        inventory: createInventory({ 'SKU-MUG': 10 }),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })
}

test('下单接口保留旧字段', () => {
    const response = build().place({ userId: 'u1', items: [{ sku: 'SKU-MUG', quantity: 1 }] })
    assert.equal(response.status, 200)
    assert.equal((response.body as { amount_cents: number }).amount_cents, 2650)
})

test('结算预览保留旧字段', () => {
    const response = build().preview({ userId: 'u1', items: [{ sku: 'SKU-MUG', quantity: 2 }] })
    assert.equal((response.body as { totalCents: number }).totalCents, 5300)
})
