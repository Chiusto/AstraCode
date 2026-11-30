import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeTestPath, parseTap } from '../runner/grade.ts'
import { buildGradeDir, listFiles } from '../runner/sandbox.ts'
import type { TaskBundle } from '../runner/types.ts'
import { materialize } from './files.ts'
import type { Workspace } from './files.ts'

export interface StepGrade {
    passed: number
    failed: number
    /** Every declared FAIL_TO_PASS file passes at this snapshot. */
    f2pOk: boolean
    files: Record<string, { passed: number; failed: number; failedTests: string[] }>
}

export interface StepGraderOptions {
    workspace: Workspace
    task: TaskBundle
    fixtureDir: string
    /** Scratch root; each call gets its own subdirectory. */
    workRoot: string
    timeoutMs?: number
}

interface FileResult {
    passed: number
    failed: number
    failedTests: string[]
}

/** Async twin of `runTestFile` so several steps or runs can be graded at once. */
function runFile(dir: string, relFile: string, timeoutMs: number): Promise<FileResult> {
    return new Promise((resolve) => {
        const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }
        delete env.NODE_TEST_CONTEXT
        const child = spawn(process.execPath, ['--test', '--test-reporter=tap', relFile], {
            cwd: dir,
            env,
            stdio: ['ignore', 'pipe', 'pipe'],
        })
        let stdout = ''
        let settled = false
        const finish = (value: FileResult): void => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            resolve(value)
        }
        const timer = setTimeout(() => {
            child.kill('SIGKILL')
            finish({ passed: 0, failed: 1, failedTests: [] })
        }, timeoutMs)
        child.stdout.on('data', (chunk: Buffer) => {
            if (stdout.length < 8 * 1024 * 1024) stdout += chunk.toString('utf8')
        })
        child.stderr.on('data', () => {})
        child.on('error', () => finish({ passed: 0, failed: 1, failedTests: [] }))
        child.on('close', (code) => {
            const parsed = parseTap(stdout, relFile)
            const failed = code !== 0 && parsed.failed === 0 ? 1 : parsed.failed
            return finish({ passed: parsed.passed, failed, failedTests: parsed.failedTests })
        })
    })
}

async function pool<T>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
    let cursor = 0
    const size = Math.max(1, Math.min(concurrency, items.length))
    await Promise.all(
        Array.from({ length: size }, async () => {
            while (cursor < items.length) {
                const index = cursor++
                await worker(items[index])
            }
        }),
    )
}

/**
 * Grade one reconstructed snapshot: materialise it, layer the pristine visible
 * suite plus the hidden suite on top, then run only the private files.
 */
export async function gradeStep(options: StepGraderOptions): Promise<StepGrade> {
    const timeoutMs = options.timeoutMs ?? 30_000
    const root = mkdtempSync(join(options.workRoot, 'step-'))
    const sandbox = join(root, 'sandbox')
    const grade = join(root, 'grade')
    try {
        mkdirSync(sandbox, { recursive: true })
        materialize(options.workspace, sandbox)
        buildGradeDir({ sandbox, fixtureDir: options.fixtureDir, task: options.task, dir: grade })

        const files = listFiles(join(grade, 'tests', 'private'))
            .filter((rel) => rel.endsWith('.test.ts'))
            .map((rel) => `tests/private/${rel}`)
            .sort()

        const results = new Map<string, FileResult>()
        await pool(files, 2, async (file) => {
            results.set(file, await runFile(grade, file, timeoutMs))
        })

        const byFile = new Map([...results].map(([file, counts]) => [normalizeTestPath(file), counts]))
        const failing = (file: string): boolean => {
            const counts = byFile.get(normalizeTestPath(file))
            return counts === undefined || counts.failed > 0
        }
        const declared = options.task.spec.failToPass.filter((file) => file.includes('/private/'))
        const f2pOk = declared.length > 0 && declared.every((file) => !failing(file))

        let passed = 0
        let failed = 0
        const summary: StepGrade['files'] = {}
        for (const [file, counts] of results) {
            passed += counts.passed
            failed += counts.failed
            summary[normalizeTestPath(file)] = counts
        }
        return { passed, failed, f2pOk, files: summary }
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
}

export { pool }
