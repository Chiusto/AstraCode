import assert from 'node:assert/strict'
import test from 'node:test'
import { createInventory } from '../../../src/services/inventory.ts'

const build = (): ReturnType<typeof createInventory> => createInventory({ 'SKU-A': 5, 'SKU-B': 2 })

test('reserve 扣减可用库存并生成预占', () => {
    const inventory = build()
    const reservation = inventory.reserve('ord_1', [{ sku: 'SKU-A', quantity: 2 }])
    assert.equal(reservation.status, 'held')
    assert.equal(inventory.available('SKU-A'), 3)
})

test('reserve 库存不足时抛错且不扣减任何库存', () => {
    const inventory = build()
    assert.throws(() => inventory.reserve('ord_1', [{ sku: 'SKU-A', quantity: 9 }]), /库存不足/)
    assert.equal(inventory.available('SKU-A'), 5)
})

test('commit 标记预占已提交', () => {
    const inventory = build()
    const reservation = inventory.reserve('ord_1', [{ sku: 'SKU-A', quantity: 1 }])
    assert.equal(inventory.commit(reservation.id).status, 'committed')
})

test('release 释放预占并回补库存', () => {
    const inventory = build()
    const reservation = inventory.reserve('ord_1', [{ sku: 'SKU-A', quantity: 2 }])
    inventory.release(reservation.id)
    assert.equal(inventory.available('SKU-A'), 5)
    assert.deepEqual(inventory.snapshot(), { 'SKU-A': 5, 'SKU-B': 2 })
})
