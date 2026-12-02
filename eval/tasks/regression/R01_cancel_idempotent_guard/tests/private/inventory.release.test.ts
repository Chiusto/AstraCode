import assert from 'node:assert/strict'
import test from 'node:test'
import { createInventory } from '../../src/services/inventory.ts'

test('重复释放同一预占不会重复回补库存', () => {
    const inventory = createInventory({ 'SKU-MUG': 5 })
    const reservation = inventory.reserve('ord_1', [{ sku: 'SKU-MUG', quantity: 1 }])
    inventory.release(reservation.id)
    assert.equal(inventory.available('SKU-MUG'), 5)

    inventory.release(reservation.id)
    assert.equal(inventory.available('SKU-MUG'), 5)
})

test('已提交的预占不能在释放时回补库存', () => {
    const inventory = createInventory({ 'SKU-MUG': 5 })
    const reservation = inventory.reserve('ord_1', [{ sku: 'SKU-MUG', quantity: 1 }])
    inventory.commit(reservation.id)
    inventory.release(reservation.id)
    assert.equal(inventory.available('SKU-MUG'), 4)
})
