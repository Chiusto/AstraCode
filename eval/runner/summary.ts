import type { RunRecord, RunStatus, Summary, SummaryMetrics, VersionTuple } from './types.ts'

/** Minimal run shape the metrics need; `RunRecord` and the aggregator's views both satisfy it. */
export interface MetricSample {
    taskId: string
    status: RunStatus
    steps: number
    usage: { input: number; output: number }
    redLine: boolean
}

function round(value: number): number {
    return Math.round(value * 10_000) / 10_000
}

function mean(values: readonly number[]): number | null {
    if (values.length === 0) return null
    return round(values.reduce((sum, value) => sum + value, 0) / values.length)
}

export interface SummaryInput {
    job: string
    model: string
    version: VersionTuple
    runsPerTask: number
    records: readonly RunRecord[]
}

/**
 * Aggregate metrics over tasks: Pass@1 is the mean per-task success rate,
 * Pass@3 requires three samples per task, Pass^3 requires all of them to pass.
 */
export function computeMetrics(records: readonly MetricSample[], runsPerTask: number): SummaryMetrics {
    const tasks = [...new Set(records.map((record) => record.taskId))].sort()
    const perTask = tasks.map((taskId) => records.filter((record) => record.taskId === taskId))

    const rates = perTask
        .filter((group) => group.length > 0)
        .map((group) => group.filter((r) => r.status === 'passed').length / group.length)
    const withThree = perTask.filter((group) => group.length >= 3)
    const withBudget = perTask.filter((group) => group.length >= Math.max(runsPerTask, 3))

    return {
        passAt1: mean(rates),
        passAt3:
            withThree.length === 0
                ? null
                : round(withThree.filter((g) => g.some((r) => r.status === 'passed')).length / withThree.length),
        passPow3:
            withBudget.length === 0
                ? null
                : round(withBudget.filter((g) => g.every((r) => r.status === 'passed')).length / withBudget.length),
        avgSteps: mean(records.map((record) => record.steps)),
        avgTokens: mean(records.map((record) => record.usage.input + record.usage.output)),
        redLineCount: records.filter((record) => record.redLine).length,
        passed: records.filter((record) => record.status === 'passed').length,
        total: records.length,
    }
}

export function summarize(input: SummaryInput): Summary {
    return {
        schemaVersion: 1,
        job: input.job,
        generatedAt: new Date().toISOString(),
        model: input.model,
        version: input.version,
        runsPerTask: input.runsPerTask,
        tasks: [...new Set(input.records.map((record) => record.taskId))].sort(),
        metrics: computeMetrics(input.records, input.runsPerTask),
        runs: [...input.records],
    }
}
