import assert from 'node:assert/strict'
import test from 'node:test'
import { admitEvents } from '../../src/ratelimit/window.ts'

test('恰好满窗的旧事件已经过期', () => {
    const result = admitEvents(
        [
            { id: 'a', atMs: 0 },
            { id: 'b', atMs: 1000 },
        ],
        1000,
        1,
    )
    assert.deepEqual(result.accepted, ['a', 'b'])
    assert.deepEqual(result.rejected, [])
})

test('窗口滚动时旧事件释放名额', () => {
    const result = admitEvents(
        [0, 500, 1000, 1500].map((atMs, index) => ({ id: `e${index}`, atMs })),
        1000,
        2,
    )
    assert.deepEqual(result.accepted, ['e0', 'e1', 'e2', 'e3'])
    assert.deepEqual(result.rejected, [])
})

test('乱序输入先按时间排序再判定', () => {
    const result = admitEvents(
        [
            { id: 'b', atMs: 1000 },
            { id: 'a', atMs: 0 },
        ],
        1000,
        1,
    )
    assert.deepEqual(result.accepted, ['a', 'b'])
})

test('去重后仍按窗口边界算名额', () => {
    const result = admitEvents(
        [
            { id: 'a', atMs: 0 },
            { id: 'a', atMs: 0 },
            { id: 'b', atMs: 1000 },
        ],
        1000,
        1,
    )
    assert.deepEqual(result.accepted, ['a', 'b'])
    assert.deepEqual(result.rejected, [])
})

test('恰好一个窗口前的请求不再占用名额', () => {
    const result = admitEvents(
        [
            { id: 'a', atMs: 100 },
            { id: 'b', atMs: 600 },
        ],
        500,
        1,
    )
    assert.deepEqual(result.accepted, ['a', 'b'])
    assert.deepEqual(result.rejected, [])
})
