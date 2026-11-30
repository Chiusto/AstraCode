import assert from 'node:assert/strict'
import test from 'node:test'
import { isWithinWindow } from '../../src/utils/time.ts'

const startsAt = '2026-11-01T00:00:00.000+08:00'
const endsAt = '2026-11-30T23:59:59.999+08:00'

test('有效期最后一毫秒仍然可用', () => {
    assert.equal(isWithinWindow(new Date('2026-11-30T15:59:59.999Z'), startsAt, endsAt), true)
})

test('有效期结束后一毫秒不可用', () => {
    assert.equal(isWithinWindow(new Date('2026-11-30T16:00:00.000Z'), startsAt, endsAt), false)
})

test('有效期开始时刻可用', () => {
    assert.equal(isWithinWindow(new Date('2026-10-31T16:00:00.000Z'), startsAt, endsAt), true)
})
