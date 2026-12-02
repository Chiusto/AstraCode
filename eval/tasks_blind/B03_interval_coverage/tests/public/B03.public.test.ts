import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeIntervals, totalCoveredMs } from '../../src/reporting/coverage.ts'

test('重叠区间合并为一段', () => {
    assert.deepEqual(mergeIntervals([{ startMs: 0, endMs: 60 }, { startMs: 30, endMs: 90 }]), [
        { startMs: 0, endMs: 90 },
    ])
})

test('首尾相接的区间合并为一段', () => {
    assert.deepEqual(mergeIntervals([{ startMs: 0, endMs: 10 }, { startMs: 10, endMs: 20 }]), [
        { startMs: 0, endMs: 20 },
    ])
})

test('非法区间被丢弃', () => {
    assert.deepEqual(
        mergeIntervals([
            { startMs: 10, endMs: 10 },
            { startMs: 20, endMs: 10 },
        ]),
        [],
    )
})

test('不重叠区间总量直接相加', () => {
    assert.equal(
        totalCoveredMs([
            { startMs: 0, endMs: 10 },
            { startMs: 20, endMs: 30 },
        ]),
        20,
    )
    assert.equal(totalCoveredMs([]), 0)
})

test('合并不会修改输入', () => {
    const input = [
        { startMs: 0, endMs: 60 },
        { startMs: 30, endMs: 90 },
    ]
    mergeIntervals(input)
    assert.deepEqual(input, [
        { startMs: 0, endMs: 60 },
        { startMs: 30, endMs: 90 },
    ])
})
