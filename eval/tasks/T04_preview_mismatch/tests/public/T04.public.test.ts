import assert from 'node:assert/strict'
import test from 'node:test'
import { createCheckout } from '../../src/routes/checkout.ts'
import { createInventory } from '../../src/services/inventory.ts'

function build(): ReturnType<typeof createCheckout> {
    return createCheckout({
        inventory: createInventory({ 'SKU-MUG': 10, 'SKU-COFFEE': 10 }),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })
}

test('无优惠券时结算预览金额正确', () => {
    const response = build().preview({ userId: 'u1', items: [{ sku: 'SKU-MUG', quantity: 2 }] })
    assert.equal(response.status, 200)
    const body = response.body as { taxCents: number; totalCents: number }
    assert.equal(body.taxCents, 300)
    assert.equal(body.totalCents, 5300)
})

test('无优惠券时下单金额正确', () => {
    const response = build().place({ userId: 'u1', items: [{ sku: 'SKU-MUG', quantity: 1 }] })
    const body = response.body as { amount_cents: number }
    assert.equal(body.amount_cents, 2650)
})
