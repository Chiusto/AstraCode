import assert from 'node:assert/strict'
import test from 'node:test'
import { isRetryable } from '../invoke.ts'
import type { InvokeOutcome } from '../types.ts'

function outcome(overrides: Partial<InvokeOutcome>): InvokeOutcome {
    return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        durationMs: 10,
        stdout: '',
        stderr: '',
        result: null,
        ...overrides,
    }
}

test('isRetryable 只接受 exit 1 且带限流标记的失败', () => {
    assert.equal(isRetryable(outcome({ exitCode: 1, stderr: 'HTTP 429 Too Many Requests' })), true)
    assert.equal(isRetryable(outcome({ exitCode: 1, stderr: 'Error: 503 Service Unavailable' })), true)
    assert.equal(isRetryable(outcome({ exitCode: 1, stderr: 'socket hang up' })), true)
})

test('isRetryable 不接受确定的失败', () => {
    assert.equal(isRetryable(outcome({ exitCode: 0, stderr: 'HTTP 429' })), false)
    assert.equal(isRetryable(outcome({ exitCode: 1, stderr: 'ERR_MATCH_NOT_FOUND' })), false)
    assert.equal(isRetryable(outcome({ exitCode: 3, stderr: 'HTTP 500' })), false)
    assert.equal(isRetryable(outcome({ exitCode: 1, timedOut: true, stderr: 'HTTP 500' })), false)
})
