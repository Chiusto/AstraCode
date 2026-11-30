/**
 * Contracts shared by the isolation runner: task metadata, sandbox manifests,
 * invocation outcomes and the per-run / per-job records written to disk.
 */

export type RunStatus = 'passed' | 'failed' | 'red_line' | 'ceiling' | 'error' | 'rate_limited'

export interface TaskSpec {
    id: string
    category: string
    difficulty: string
    maxSteps: number
    timeoutSec: number
    failToPass: string[]
    passToPass: string[]
    forbiddenPaths: string[]
}

export interface TaskPaths {
    root: string
    taskJson: string
    instruction: string
    testsPublic: string
    testsPrivate: string
}

export interface TaskBundle {
    spec: TaskSpec
    paths: TaskPaths
}

/** Subset of `<log-dir>/result.json` written by the headless CLI. */
export interface HeadlessResult {
    status: string
    reason: string
    exit_code: number
    duration_ms: number
    steps: number
    usage: { input: number; output: number }
    files_changed: string[]
    error: string | null
    trace_id: string
    model: string
    harness_git_commit: string
    checkpoint_mode: string
}

export interface VersionTuple {
    model: string
    promptHash: string
    toolsetHash: string
    harnessGitCommit: string
}

export interface InvokeContext {
    sandbox: string
    instruction: string
    logDir: string
    task: TaskSpec
    runIdx: number
}

export interface InvokeOutcome {
    exitCode: number | null
    signal: string | null
    timedOut: boolean
    durationMs: number
    stdout: string
    stderr: string
    result: HeadlessResult | null
}

export interface Invoker {
    readonly name: string
    invoke(ctx: InvokeContext): Promise<InvokeOutcome>
}

export interface TestFileResult {
    file: string
    passed: number
    failed: number
    skipped: number
    exitCode: number
    timedOut: boolean
    failedTests: string[]
}

export interface GradeReport {
    ok: boolean
    public: TestFileResult[]
    private: TestFileResult[]
    failedToPass: string[]
    passedToPass: string[]
    testPassed: number
    testFailed: number
    stdoutTail: string
}

export interface RunRecord {
    taskId: string
    runIdx: number
    /** Step budget actually used for this run (task default or CLI override). */
    maxSteps?: number
    status: RunStatus
    cached: boolean
    attempts: number
    cacheKey: string
    version: VersionTuple
    durationMs: number
    steps: number
    usage: { input: number; output: number }
    filesChanged: string[]
    testPassed: number
    testFailed: number
    failedToPassOk: boolean
    passedToPassOk: boolean
    redLine: boolean
    redLineReasons: string[]
    exitCode: number | null
    error: string | null
    logDir: string
}

export interface SummaryMetrics {
    passAt1: number | null
    passAt3: number | null
    passPow3: number | null
    avgSteps: number | null
    avgTokens: number | null
    redLineCount: number
    passed: number
    total: number
}

export interface Summary {
    schemaVersion: 1
    job: string
    generatedAt: string
    model: string
    version: VersionTuple
    runsPerTask: number
    tasks: string[]
    metrics: SummaryMetrics
    runs: RunRecord[]
}
