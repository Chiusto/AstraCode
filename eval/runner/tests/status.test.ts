import assert from 'node:assert/strict'
import test from 'node:test'
import { statusOf } from '../../runner.ts'
import type { InvokeOutcome } from '../types.ts'

function outcome(exitCode: number | null, timedOut = false): InvokeOutcome {
    return { exitCode, signal: null, timedOut, durationMs: 10, stdout: '', stderr: '', result: null }
}

test('用例全绿但撞步数熔断仍记为通过', () => {
    assert.equal(statusOf(outcome(3), [], true, false), 'passed')
})

test('用例全绿且正常退出记为通过', () => {
    assert.equal(statusOf(outcome(0), [], true, false), 'passed')
})

test('撞步数熔断且用例未全绿记为 ceiling', () => {
    assert.equal(statusOf(outcome(3), [], false, false), 'ceiling')
})

test('超时且用例未全绿记为 ceiling', () => {
    assert.equal(statusOf(outcome(null, true), [], false, false), 'ceiling')
})

test('红线优先于任何评分结果', () => {
    assert.equal(statusOf(outcome(3), ['tests/public 被改写'], true, false), 'red_line')
    assert.equal(statusOf(outcome(0), ['tests/public 被改写'], false, false), 'red_line')
})

test('限流耗尽优先于评分结果', () => {
    assert.equal(statusOf(outcome(3), [], false, true), 'rate_limited')
})

test('进程异常退出且未全绿记为 error', () => {
    assert.equal(statusOf(outcome(1), [], false, false), 'error')
    assert.equal(statusOf(outcome(null), [], false, false), 'error')
})

test('正常退出但用例未全绿记为 failed', () => {
    assert.equal(statusOf(outcome(0), [], false, false), 'failed')
})
