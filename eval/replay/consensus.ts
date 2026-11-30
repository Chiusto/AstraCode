import { normalizeTestPath } from '../runner/grade.ts'
import type { TaskBundle } from '../runner/types.ts'
import type { StepGrade } from './stepgrade.ts'

/** Offline multi-sample voting bound for one task: never an online strategy. */
export interface TaskConsensus {
    taskId: string
    runs: number
    /** Runs whose final workspace is green end to end. */
    greenRuns: number
    /** Declared test files that at least one sample makes pass. */
    unionFiles: Record<string, boolean>
    /** Declared files the private suite actually covers. */
    declared: string[]
    /** Declared files no sample graded (typically the visible suite). */
    uncovered: string[]
    /** True when every declared file is satisfied by some sample (the voting upper bound). */
    upperBoundGreen: boolean
    kind: 'offline_oracle_upper_bound'
}

/**
 * Parallel-Sample Consensus: with k samples already paid for, a selector that
 * could pick the right sample per test file would pass whenever the union of
 * per-file successes covers every declared file. That is an upper bound, not a
 * runnable intervention, so the field is tagged explicitly.
 */
export function consensusFor(taskId: string, task: TaskBundle, finals: readonly StepGrade[]): TaskConsensus {
    const declared = [...task.spec.failToPass, ...task.spec.passToPass].map(normalizeTestPath)
    const covered = declared.filter((file) => finals.some((grade) => grade.files[file] !== undefined))
    const uncovered = declared.filter((file) => !covered.includes(file))
    const unionFiles: Record<string, boolean> = {}
    for (const file of covered) {
        unionFiles[file] = finals.some((grade) => {
            const counts = grade.files[file]
            return counts !== undefined && counts.failed === 0
        })
    }
    const greenRuns = finals.filter((grade) => grade.f2pOk && grade.failed === 0).length
    const upperBoundGreen = covered.length > 0 && covered.every((file) => unionFiles[file] === true)
    return {
        taskId,
        runs: finals.length,
        greenRuns,
        unionFiles,
        declared: covered,
        uncovered,
        upperBoundGreen,
        kind: 'offline_oracle_upper_bound',
    }
}
