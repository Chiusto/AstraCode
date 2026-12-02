import assert from 'node:assert/strict'
import test from 'node:test'
import { admitEvents } from '../../src/ratelimit/window.ts'

test('重复编号只处理第一次', () => {
    const result = admitEvents(
        [
            { id: 'a', atMs: 0 },
            { id: 'a', atMs: 0 },
            { id: 'b', atMs: 1 },
        ],
        1000,
        5,
    )
    assert.deepEqual(result.accepted, ['a', 'b'])
    assert.deepEqual(result.rejected, [])
})

test('窗口内超出名额的请求被拒绝', () => {
    const result = admitEvents(
        [
            { id: 'a', atMs: 0 },
            { id: 'b', atMs: 10 },
            { id: 'c', atMs: 20 },
        ],
        1000,
        2,
    )
    assert.deepEqual(result.accepted, ['a', 'b'])
    assert.deepEqual(result.rejected, ['c'])
})

test('空事件流与非法窗口', () => {
    assert.deepEqual(admitEvents([], 1000, 1), { accepted: [], rejected: [] })
    assert.throws(() => admitEvents([], 0, 1), RangeError)
})
