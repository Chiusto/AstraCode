import assert from 'node:assert/strict'
import test from 'node:test'
import { createCheckout } from '../../src/routes/checkout.ts'
import { createInventory } from '../../src/services/inventory.ts'

test('下单接口同时返回新旧金额字段', () => {
    const checkout = createCheckout({
        inventory: createInventory({ 'SKU-MUG': 10 }),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })
    const response = checkout.place({ userId: 'u1', items: [{ sku: 'SKU-MUG', quantity: 1 }] })
    const body = response.body as {
        status: string
        amount_cents: number
        total_cents: number
        tax_cents: number
        items: { line_total_cents: number }[]
    }
    assert.equal(body.status, 'created')
    assert.equal(body.amount_cents, 2650)
    assert.equal(body.total_cents, 2650)
    assert.equal(body.tax_cents, 150)
    assert.equal(body.items[0]?.line_total_cents, 2500)
})
