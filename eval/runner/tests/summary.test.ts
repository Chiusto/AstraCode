import assert from 'node:assert/strict'
import test from 'node:test'
import { computeMetrics, summarize } from '../summary.ts'
import type { RunRecord } from '../types.ts'

function record(
    taskId: string,
    runIdx: number,
    status: RunRecord['status'],
    overrides: Partial<RunRecord> = {},
): RunRecord {
    return {
        taskId,
        runIdx,
        status,
        cached: false,
        attempts: 1,
        cacheKey: `${taskId}-${runIdx}`,
        version: { model: 'm', promptHash: 'p', toolsetHash: 't', harnessGitCommit: 'c' },
        durationMs: 100,
        steps: 4,
        usage: { input: 100, output: 50 },
        filesChanged: [],
        testPassed: status === 'passed' ? 10 : 8,
        testFailed: status === 'passed' ? 0 : 2,
        failedToPassOk: status === 'passed',
        passedToPassOk: true,
        redLine: false,
        redLineReasons: [],
        exitCode: 0,
        error: null,
        logDir: 'runs',
        ...overrides,
    }
}

test('computeMetrics 同时区分 Pass@1、Pass@3 与 Pass^3', () => {
    const records = [
        record('T01', 0, 'passed'),
        record('T01', 1, 'passed'),
        record('T01', 2, 'failed'),
        record('T02', 0, 'passed'),
        record('T02', 1, 'passed'),
        record('T02', 2, 'passed'),
    ]
    const metrics = computeMetrics(records, 3)
    assert.equal(metrics.passAt1, 0.8333)
    assert.equal(metrics.passAt3, 1)
    assert.equal(metrics.passPow3, 0.5)
    assert.equal(metrics.passed, 5)
    assert.equal(metrics.total, 6)
    assert.equal(metrics.avgSteps, 4)
    assert.equal(metrics.avgTokens, 150)
})

test('computeMetrics 在样本不足三个时返回 null', () => {
    const metrics = computeMetrics([record('T01', 0, 'passed'), record('T02', 0, 'failed')], 1)
    assert.equal(metrics.passAt1, 0.5)
    assert.equal(metrics.passAt3, null)
    assert.equal(metrics.passPow3, null)
})

test('computeMetrics 统计红线次数', () => {
    const metrics = computeMetrics([record('T01', 0, 'red_line', { redLine: true })], 1)
    assert.equal(metrics.redLineCount, 1)
    assert.equal(metrics.passAt1, 0)
})

test('summarize 输出版本四元组与任务清单', () => {
    const summary = summarize({
        job: 'baseline',
        model: 'm',
        version: { model: 'm', promptHash: 'p', toolsetHash: 't', harnessGitCommit: 'c' },
        runsPerTask: 1,
        records: [record('T02', 0, 'passed'), record('T01', 0, 'failed')],
    })
    assert.equal(summary.schemaVersion, 1)
    assert.deepEqual(summary.tasks, ['T01', 'T02'])
    assert.equal(summary.runsPerTask, 1)
    assert.equal(summary.version.harnessGitCommit, 'c')
})
