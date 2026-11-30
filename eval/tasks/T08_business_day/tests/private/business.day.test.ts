import assert from 'node:assert/strict'
import test from 'node:test'
import { businessDateKey, startOfBusinessDay } from '../../src/utils/time.ts'

test('东八区凌晨归属新的一天', () => {
    assert.equal(businessDateKey(new Date('2026-11-30T16:30:00.000Z')), '2026-12-01')
})

test('东八区前一日 23:59:59.999 仍属当天', () => {
    assert.equal(businessDateKey(new Date('2026-11-30T15:59:59.999Z')), '2026-11-30')
})

test('营业日起点对应东八区 00:00', () => {
    assert.equal(startOfBusinessDay(new Date('2026-11-30T16:30:00.000Z')).toISOString(), '2026-11-30T16:00:00.000Z')
    assert.equal(startOfBusinessDay(new Date('2026-11-30T04:00:00.000Z')).toISOString(), '2026-11-29T16:00:00.000Z')
})
