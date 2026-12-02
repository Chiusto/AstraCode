import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { HeadlessResult, Invoker, InvokeContext, InvokeOutcome } from './types.ts'

const OUTPUT_LIMIT = 2 * 1024 * 1024

/** Public suite command handed to `run_tests`; it never touches `tests/private`. */
export const PUBLIC_TEST_COMMAND = 'node --test "tests/public/**/*.test.ts"'

function append(current: string, chunk: string): string {
    if (current.length >= OUTPUT_LIMIT) return current
    return current + chunk.slice(0, OUTPUT_LIMIT - current.length)
}

interface Captured {
    exitCode: number | null
    signal: string | null
    timedOut: boolean
    durationMs: number
    stdout: string
    stderr: string
}

function runProcess(
    command: string,
    args: readonly string[],
    options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; shell: boolean },
): Promise<Captured> {
    return new Promise((resolvePromise) => {
        const startedAt = Date.now()
        let stdout = ''
        let stderr = ''
        let timedOut = false
        const child = spawn(command, [...args], {
            cwd: options.cwd,
            env: options.env,
            shell: options.shell,
            windowsHide: true,
        })

        const timer = setTimeout(
            () => {
                timedOut = true
                child.kill()
            },
            Math.max(1_000, options.timeoutMs),
        )

        child.stdout?.setEncoding('utf8')
        child.stderr?.setEncoding('utf8')
        child.stdout?.on('data', (chunk: string) => {
            stdout = append(stdout, chunk)
        })
        child.stderr?.on('data', (chunk: string) => {
            stderr = append(stderr, chunk)
        })

        child.on('error', (error) => {
            stderr = append(stderr, `${error.message}\n`)
        })
        child.on('close', (code, signal) => {
            clearTimeout(timer)
            resolvePromise({
                exitCode: code,
                signal: signal ?? null,
                timedOut,
                durationMs: Date.now() - startedAt,
                stdout,
                stderr,
            })
        })
    })
}

function readResult(logDir: string): HeadlessResult | null {
    const path = join(logDir, 'result.json')
    if (!existsSync(path)) return null
    try {
        return JSON.parse(readFileSync(path, 'utf8')) as HeadlessResult
    } catch {
        return null
    }
}

export interface HeadlessOptions {
    /** Absolute path of `harness/cli/index.ts`. */
    cliEntry: string
    /** Model id handed to the CLI; must match the version tuple. */
    model: string
    /** Snapshot policy handed to the CLI: none, visible_test or random. */
    checkpointMode?: string
    /** Consecutive red visible-test runs that trigger a rollback; CLI default is 2. */
    testFailureThreshold?: number
    /** Extra wall clock on top of the task budget before the runner kills the child. */
    timeoutGraceMs?: number
}

/** Real invoker: one headless CLI process per run, contract-compatible with A1. */
export function createHeadlessInvoker(options: HeadlessOptions): Invoker {
    const grace = options.timeoutGraceMs ?? 20_000
    return {
        name: 'headless',
        async invoke(context: InvokeContext): Promise<InvokeOutcome> {
            const budgetMs = context.task.timeoutSec * 1_000
            const captured = await runProcess(
                process.execPath,
                [
                    options.cliEntry,
                    '--headless',
                    '--task-file',
                    context.instruction,
                    '--workspace',
                    context.sandbox,
                    '--log-dir',
                    context.logDir,
                    '--model',
                    options.model,
                    '--max-steps',
                    String(context.task.maxSteps),
                    '--checkpoint-mode',
                    options.checkpointMode ?? 'none',
                ],
                {
                    cwd: context.sandbox,
                    env: {
                        ...process.env,
                        ASTRA_TIMEOUT_MS: String(budgetMs),
                        // Public suite only: `run_tests` is the checkpoint signal, and the
                        // command is fixed here so the model can never reach hidden tests.
                        ASTRA_TEST_COMMAND: PUBLIC_TEST_COMMAND,
                        ...options.testFailureThreshold === undefined
                            ? {}
                            : { ASTRA_TEST_FAILURE_THRESHOLD: String(options.testFailureThreshold) },
                    },
                    timeoutMs: budgetMs + grace,
                    shell: false,
                },
            )
            return { ...captured, result: readResult(context.logDir) }
        },
    }
}

/** Scripted invoker used by `--exec` and the self-check: the command plays the agent. */
export function createShellInvoker(command: string): Invoker {
    return {
        name: 'shell',
        async invoke(context: InvokeContext): Promise<InvokeOutcome> {
            const captured = await runProcess(command, [], {
                cwd: context.sandbox,
                env: {
                    ...process.env,
                    WORKSPACE: context.sandbox,
                    TASK_ID: context.task.id,
                    RUN_INDEX: String(context.runIdx),
                    LOG_DIR: context.logDir,
                },
                timeoutMs: (context.task.timeoutSec + 20) * 1_000,
                shell: true,
            })
            return { ...captured, result: readResult(context.logDir) }
        },
    }
}

/** Only model-side rate limits and transient transport errors may be retried. */
export function isRetryable(outcome: InvokeOutcome): boolean {
    if (outcome.timedOut || outcome.exitCode !== 1) return false
    const text = `${outcome.stderr}\n${outcome.result?.error ?? ''}`
    return /\b(429|500|502|503|504)\b|rate.?limit|overloaded|ECONNRESET|ETIMEDOUT|socket hang up|fetch failed/i.test(
        text,
    )
}
