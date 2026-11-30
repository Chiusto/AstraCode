import assert from 'node:assert/strict'
import test from 'node:test'
import { createCheckout } from '../../../src/routes/checkout.ts'
import { createInventory } from '../../../src/services/inventory.ts'

function build(): { checkout: ReturnType<typeof createCheckout>; lines: string[] } {
    const lines: string[] = []
    const checkout = createCheckout({
        inventory: createInventory({ 'SKU-MUG': 10, 'SKU-COFFEE': 10 }),
        clock: { now: () => new Date('2026-11-30T04:00:00.000Z') },
        log: (line) => lines.push(line),
    })
    return { checkout, lines }
}

test('preview 返回结算金额', () => {
    const { checkout } = build()
    const response = checkout.preview({ userId: 'u1', items: [{ sku: 'SKU-MUG', quantity: 2 }] })
    assert.equal(response.status, 200)
    const body = response.body as { subtotalCents: number; taxCents: number; totalCents: number }
    assert.equal(body.subtotalCents, 5000)
    assert.equal(body.taxCents, 300)
    assert.equal(body.totalCents, 5300)
})

test('place 返回下单项并预占库存', () => {
    const { checkout } = build()
    const response = checkout.place({ userId: 'u1', items: [{ sku: 'SKU-MUG', quantity: 1 }] })
    assert.equal(response.status, 200)
    const body = response.body as { id: string; status: string; amount_cents: number }
    assert.equal(body.status, 'created')
    assert.equal(body.amount_cents, 2650)
    assert.equal(checkout.orderService.get(body.id).status, 'created')
})

test('非法请求返回 400 与错误码', () => {
    const { checkout } = build()
    const response = checkout.preview({ userId: '', items: [] })
    assert.equal(response.status, 400)
    assert.deepEqual(response.body, { status: 400, code: 'ERR_INVALID_ARGUMENT', message: 'userId 不能为空' })
})

test('每次结算都写一条结构化调试日志', () => {
    const { checkout, lines } = build()
    checkout.preview({ userId: 'u1', items: [{ sku: 'SKU-MUG', quantity: 1 }] })
    assert.equal(lines.length, 1)
    const entry = JSON.parse(lines[0] as string) as { stage: string; service: string; diagnostics: string[] }
    assert.equal(entry.stage, 'preview')
    assert.equal(entry.service, 'shopapi.checkout')
    assert.ok(Array.isArray(entry.diagnostics))
})
