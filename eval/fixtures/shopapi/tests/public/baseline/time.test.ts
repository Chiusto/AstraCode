import assert from 'node:assert/strict'
import test from 'node:test'
import { addMinutes, businessDateKey, isWithinWindow } from '../../../src/utils/time.ts'

const noon = new Date('2026-11-30T04:00:00.000Z')

test('isWithinWindow 命中有效期内的时间', () => {
    assert.equal(isWithinWindow(noon, '2026-11-01T00:00:00.000+08:00', '2026-12-31T23:59:59.999+08:00'), true)
})

test('isWithinWindow 排除窗口之外的时间', () => {
    assert.equal(isWithinWindow(noon, '2026-06-01T00:00:00.000+08:00', '2026-08-31T23:59:59.999+08:00'), false)
})

test('isWithinWindow 遇到非法时间戳时返回 false', () => {
    assert.equal(isWithinWindow(noon, 'not-a-date', '2026-12-31T23:59:59.999+08:00'), false)
})

test('businessDateKey 返回营业日日期键', () => {
    assert.equal(businessDateKey(noon), '2026-11-30')
})

test('addMinutes 平移时间', () => {
    assert.equal(addMinutes(noon, 90).toISOString(), '2026-11-30T05:30:00.000Z')
})
