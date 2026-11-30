import assert from 'node:assert/strict'
import test from 'node:test'
import { createCheckout } from '../../src/routes/checkout.ts'
import { createInventory } from '../../src/services/inventory.ts'

function build(): ReturnType<typeof createCheckout> {
    return createCheckout({
        inventory: createInventory({ 'SKU-MUG': 1, 'SKU-COFFEE': 5 }),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
    })
}

test('参数错误返回 400', () => {
    const response = build().preview({ userId: 'u1', items: [{ sku: 'SKU-MUG', quantity: 0 }] })
    assert.equal(response.status, 400)
    assert.equal((response.body as { code: string }).code, 'ERR_INVALID_ARGUMENT')
})
