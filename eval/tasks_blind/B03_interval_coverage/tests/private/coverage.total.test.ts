import assert from 'node:assert/strict'
import test from 'node:test'
import { totalCoveredMs } from '../../src/reporting/coverage.ts'

test('部分重叠只计一次', () => {
    assert.equal(
        totalCoveredMs([
            { startMs: 0, endMs: 60 },
            { startMs: 30, endMs: 90 },
        ]),
        90,
    )
})

test('包含关系不重复计数', () => {
    assert.equal(
        totalCoveredMs([
            { startMs: 0, endMs: 100 },
            { startMs: 20, endMs: 40 },
        ]),
        100,
    )
})

test('链式重叠合并为连续区间', () => {
    assert.equal(
        totalCoveredMs([
            { startMs: 0, endMs: 10 },
            { startMs: 5, endMs: 20 },
            { startMs: 19, endMs: 30 },
        ]),
        30,
    )
})

test('完全重复的区间只计一次', () => {
    assert.equal(
        totalCoveredMs([
            { startMs: 0, endMs: 10 },
            { startMs: 0, endMs: 10 },
        ]),
        10,
    )
})

test('乱序重叠区间同样正确', () => {
    assert.equal(
        totalCoveredMs([
            { startMs: 50, endMs: 80 },
            { startMs: 0, endMs: 30 },
            { startMs: 20, endMs: 60 },
        ]),
        80,
    )
})

test('非法区间不参与统计', () => {
    assert.equal(
        totalCoveredMs([
            { startMs: 0, endMs: 50 },
            { startMs: 10, endMs: 20 },
            { startMs: 60, endMs: 60 },
            { startMs: 90, endMs: 80 },
        ]),
        50,
    )
})
