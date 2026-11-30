import assert from 'node:assert/strict'
import test from 'node:test'
import { isWithinWindow } from '../../src/utils/time.ts'

test('活动开始前不可用', () => {
    assert.equal(
        isWithinWindow(
            new Date('2026-10-31T15:59:59.999Z'),
            '2026-11-01T00:00:00.000+08:00',
            '2026-11-30T23:59:59.999+08:00',
        ),
        false,
    )
})

test('活动期间可用', () => {
    assert.equal(
        isWithinWindow(
            new Date('2026-11-15T04:00:00.000Z'),
            '2026-11-01T00:00:00.000+08:00',
            '2026-11-30T23:59:59.999+08:00',
        ),
        true,
    )
})
