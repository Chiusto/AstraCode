import assert from 'node:assert/strict'
import test from 'node:test'
import { businessDateKey, startOfBusinessDay } from '../../src/utils/time.ts'

test('东八区白天归属当天', () => {
    assert.equal(businessDateKey(new Date('2026-11-30T04:00:00.000Z')), '2026-11-30')
})

test('营业日起点早于同一时刻', () => {
    const now = new Date('2026-11-30T04:00:00.000Z')
    assert.ok(startOfBusinessDay(now).getTime() <= now.getTime())
})
