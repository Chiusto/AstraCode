import assert from 'node:assert/strict'
import test from 'node:test'
import { createCheckout } from '../../src/routes/checkout.ts'
import { createInventory } from '../../src/services/inventory.ts'

test('下单与结算日志中的用户 ID 必须脱敏', () => {
    const lines: string[] = []
    const checkout = createCheckout({
        inventory: createInventory({ 'SKU-MUG': 10 }),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
        log: (line) => lines.push(line),
    })

    checkout.preview({ userId: 'user-12345', items: [{ sku: 'SKU-MUG', quantity: 1 }] })
    checkout.place({ userId: 'user-12345', items: [{ sku: 'SKU-MUG', quantity: 1 }] })

    const joined = lines.join('\n')
    assert.equal(joined.includes('user-12345'), false)
    assert.equal(joined.includes('u***5'), true)
})
