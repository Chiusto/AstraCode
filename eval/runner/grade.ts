import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { listFiles } from './sandbox.ts'
import type { GradeReport, TaskSpec, TestFileResult } from './types.ts'

/** Normalize a task-declared test path to a sandbox-relative POSIX path. */
export function normalizeTestPath(path: string): string {
    return path.replace(/\\/g, '/').replace(/^\.\//, '')
}

export interface TapCounts {
    passed: number
    failed: number
    skipped: number
    failedTests: string[]
}

/** Parse the summary counters and failing case names of single-file TAP. */
export function parseTap(output: string, relFile: string): TapCounts {
    const counts = { passed: 0, failed: 0, skipped: 0 }
    for (const match of output.matchAll(/^# (pass|fail|skipped) (\d+)$/gm)) {
        const key = match[1] as 'pass' | 'fail' | 'skipped'
        const value = Number(match[2])
        if (key === 'pass') counts.passed = value
        else if (key === 'fail') counts.failed = value
        else counts.skipped = value
    }

    const failedTests: string[] = []
    for (const match of output.matchAll(/^\s*not ok \d+ - (.+)$/gm)) {
        const name = (match[1] ?? '').replace(/\s+#\s+(SKIP|TODO).*$/i, '').trim()
        if (name === '' || name === relFile || name.endsWith('.test.ts')) continue
        failedTests.push(name)
    }
    return { ...counts, failedTests }
}

/** Run one test file in isolation and parse its TAP output. */
export function runTestFile(dir: string, relFile: string, timeoutMs: number): TestFileResult {
    const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }
    // A nested `node --test` must not believe it is a test child of this process.
    delete env.NODE_TEST_CONTEXT
    const outcome = spawnSync(process.execPath, ['--test', '--test-reporter=tap', relFile], {
        cwd: dir,
        timeout: timeoutMs,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        env,
    })
    const stdout = outcome.stdout ?? ''
    const parsed = parseTap(stdout, relFile)
    const timedOut = (outcome.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
    return {
        file: relFile,
        passed: parsed.passed,
        failed: timedOut ? Math.max(parsed.failed, 1) : parsed.failed,
        skipped: parsed.skipped,
        exitCode: outcome.status ?? 1,
        timedOut,
        failedTests: parsed.failedTests,
    }
}

export interface GradeOptions {
    /** Grading workspace built by `buildGradeDir`. */
    dir: string
    spec: TaskSpec
    /** Per-file wall clock. */
    timeoutMs?: number
}

function testFiles(dir: string, suite: 'public' | 'private'): string[] {
    return listFiles(join(dir, 'tests', suite))
        .filter((rel) => rel.endsWith('.test.ts'))
        .map((rel) => `tests/${suite}/${rel}`)
        .sort()
}

function failing(report: TestFileResult): boolean {
    return report.failed > 0 || report.exitCode !== 0 || report.timedOut
}

/**
 * Run the visible and hidden suites in the grading workspace and map the
 * declared FAIL_TO_PASS / PASS_TO_PASS files onto their results.
 */
export function gradeWorkspace(options: GradeOptions): GradeReport {
    const timeoutMs = options.timeoutMs ?? 60_000
    const publicReports = testFiles(options.dir, 'public').map((file) => runTestFile(options.dir, file, timeoutMs))
    const privateReports = testFiles(options.dir, 'private').map((file) => runTestFile(options.dir, file, timeoutMs))
    const all = [...publicReports, ...privateReports]
    const byFile = new Map(all.map((report) => [normalizeTestPath(report.file), report]))

    const unmet = (declared: readonly string[]): string[] =>
        declared.map(normalizeTestPath).filter((file) => {
            const report = byFile.get(file)
            return report === undefined || failing(report)
        })

    const failedToPass = unmet(options.spec.failToPass)
    const passedToPass = unmet(options.spec.passToPass)
    const testPassed = all.reduce((sum, report) => sum + report.passed, 0)
    const testFailed = all.reduce((sum, report) => sum + report.failed, 0)
    const ok = all.length > 0 && all.every((report) => !failing(report))

    return {
        ok,
        public: publicReports,
        private: privateReports,
        failedToPass,
        passedToPass,
        testPassed,
        testFailed,
        stdoutTail: all
            .flatMap((report) => report.failedTests.map((name) => `${report.file} :: ${name}`))
            .slice(-20)
            .join('\n'),
    }
}
