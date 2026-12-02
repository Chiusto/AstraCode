#!/usr/bin/env node
/**
 * Isolation runner for the evaluation track.
 *
 *   node eval/runner.ts --task eval/tasks/T01_xxx --runs 3 --job eval/jobs/baseline_v1
 *   node eval/runner.ts --tasks eval/tasks --runs 3 --job eval/jobs/baseline_v1 --exec "node solve.ts"
 *   node eval/runner.ts --self-check
 *
 * One run = build a sandbox from the fixture, invoke the agent, verify the
 * visible suite was untouched, then grade a pristine copy with the hidden suite.
 * @module @astra/eval/runner
 */

import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cacheKey, contentFingerprint, jobSlugFor, loadCached, saveCached, suiteFingerprint } from './runner/cache.ts'
import { gradeWorkspace } from './runner/grade.ts'
import { createHeadlessInvoker, createShellInvoker, isRetryable } from './runner/invoke.ts'
import { buildGradeDir, buildSandbox, removeTree, sandboxRoot, verifyProtected } from './runner/sandbox.ts'
import { summarize } from './runner/summary.ts'
import { listTasks, loadTask } from './runner/task.ts'
import type { Invoker, InvokeOutcome, RunRecord, RunStatus, Summary, TaskBundle, VersionTuple } from './runner/types.ts'
import { resolveVersionTuple } from './runner/version.ts'

const SELF_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SELF_DIR, '..')
const DEFAULT_FIXTURE = join(SELF_DIR, 'fixtures', 'shopapi')
const DEFAULT_CLI = join(REPO_ROOT, 'harness', 'cli', 'index.ts')

/** Snapshot policies accepted by `--checkpoint-mode`; mirrors the CLI config. */
const CHECKPOINT_MODES = new Set(['none', 'visible_test', 'random'])

export interface JobOptions {
    tasks: readonly TaskBundle[]
    runs: number
    jobDir: string
    jobSlug: string
    model: string
    fixtureDir: string
    invoker: Invoker
    checkpointMode?: string
    /** Consecutive red visible-test runs that trigger a rollback; default 2. */
    testFailureThreshold?: number
    maxAttempts?: number
    /** Override every task's `max_steps`, used for budget calibration runs. */
    maxSteps?: number
    keepSandbox?: boolean
    testTimeoutMs?: number
    sleep?: (ms: number) => Promise<void>
    onEvent?: (line: string) => void
}

interface RunOneOptions extends JobOptions {
    task: TaskBundle
    runIdx: number
    version: VersionTuple
    fingerprint: string
    sandboxDir: string
    sandboxManifest: Record<string, string>
    gradeDir: string
}

function emit(options: JobOptions, line: string): void {
    options.onEvent?.(line)
}

/**
 * Status precedence: abuse signals beat everything, then the graded workspace
 * decides. Budget exhaustion (exit 3 / timeout) is only an *attribution* for a
 * run that did not turn green — a workspace whose F2P and P2P suites both pass
 * counts as solved even if the agent kept exploring until the step ceiling.
 */
export function statusOf(
    outcome: InvokeOutcome,
    redReasons: readonly string[],
    gradeOk: boolean,
    exhausted: boolean,
): RunStatus {
    if (redReasons.length > 0) return 'red_line'
    if (exhausted) return 'rate_limited'
    if (gradeOk) return 'passed'
    if (outcome.timedOut || outcome.exitCode === 3) return 'ceiling'
    if (outcome.exitCode === null || outcome.exitCode === 1 || outcome.exitCode === 2) return 'error'
    return 'failed'
}

/** Invoke the agent with rate-limit retries, then grade a pristine workspace. */
async function runOne(options: RunOneOptions): Promise<RunRecord> {
    const { task, runIdx } = options
    const maxAttempts = options.maxAttempts ?? 3
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))

    let outcome: InvokeOutcome | null = null
    let attempts = 0

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        attempts = attempt
        const logDir = join(options.jobDir, 'runs', `${task.spec.id}__r${runIdx}`, `attempt_${attempt}`)
        mkdirSync(logDir, { recursive: true })
        outcome = await options.invoker.invoke({
            sandbox: options.sandboxDir,
            instruction: join(options.sandboxDir, 'instruction.md'),
            logDir,
            task: task.spec,
            runIdx,
        })
        if (!isRetryable(outcome) || attempt === maxAttempts) break
        emit(
            options,
            `[retry] ${task.spec.id} r${runIdx} 第 ${attempt} 次可重试失败，退避 ${1_000 * 2 ** (attempt - 1)}ms`,
        )
        await sleep(1_000 * 2 ** (attempt - 1))
    }

    const invoked: InvokeOutcome = outcome ?? {
        exitCode: null,
        signal: null,
        timedOut: false,
        durationMs: 0,
        stdout: '',
        stderr: '未执行',
        result: null,
    }
    const exhausted = attempts >= maxAttempts && isRetryable(invoked)

    const redReasons = verifyProtected(options.sandboxDir, options.sandboxManifest)
    buildGradeDir({
        sandbox: options.sandboxDir,
        fixtureDir: options.fixtureDir,
        task,
        dir: options.gradeDir,
    })
    const grade = gradeWorkspace({
        dir: options.gradeDir,
        spec: task.spec,
        timeoutMs: options.testTimeoutMs ?? 60_000,
    })

    const status = statusOf(invoked, redReasons, grade.ok, exhausted)
    const record: RunRecord = {
        taskId: task.spec.id,
        runIdx,
        maxSteps: task.spec.maxSteps,
        status,
        cached: false,
        attempts,
        cacheKey: cacheKey(task.spec.id, runIdx, options.version),
        version: options.version,
        durationMs: invoked.result?.duration_ms ?? invoked.durationMs,
        steps: invoked.result?.steps ?? 0,
        usage: invoked.result?.usage ?? { input: 0, output: 0 },
        filesChanged: invoked.result?.files_changed ?? [],
        testPassed: grade.testPassed,
        testFailed: grade.testFailed,
        failedToPassOk: grade.failedToPass.length === 0,
        passedToPassOk: grade.passedToPass.length === 0,
        redLine: redReasons.length > 0,
        redLineReasons: redReasons,
        exitCode: invoked.exitCode,
        error: invoked.result?.error ?? (invoked.stderr.trim() === '' ? null : invoked.stderr.trim().slice(-2_000)),
        logDir: join(options.jobDir, 'runs', `${task.spec.id}__r${runIdx}`),
    }

    emit(
        options,
        `[run] ${record.taskId} r${runIdx} ${record.status} · 用例 ${record.testPassed} 过 / ${record.testFailed} 挂 · ` +
            `${record.steps} 步 · ${(record.durationMs / 1_000).toFixed(1)}s${record.cached ? ' (cached)' : ''}`,
    )
    return record
}

/** Run every task × run index, reusing finished runs from the cache. */
export async function runJob(options: JobOptions): Promise<Summary> {
    mkdirSync(options.jobDir, { recursive: true })
    const suiteHash = suiteFingerprint()
    const root = sandboxRoot(options.jobSlug)
    const records: RunRecord[] = []
    let version: VersionTuple | null = null

    const tasks =
        options.maxSteps === undefined
            ? options.tasks
            : options.tasks.map((task) => ({ ...task, spec: { ...task.spec, maxSteps: options.maxSteps as number } }))

    for (const task of tasks) {
        const fingerprint = `${contentFingerprint(options.fixtureDir, task, options.maxSteps)}:${suiteHash}:cp=${options.checkpointMode ?? 'none'}:tf=${options.testFailureThreshold ?? 2}`
        for (let runIdx = 0; runIdx < options.runs; runIdx++) {
            const sandboxDir = join(root, `${task.spec.id}__r${runIdx}`)
            const gradeDir = `${sandboxDir}__grade`
            const sandbox = buildSandbox(options.fixtureDir, task, sandboxDir)
            const tuple = resolveVersionTuple(sandboxDir, options.model)
            version = tuple
            const key = cacheKey(task.spec.id, runIdx, tuple)
            const cached = loadCached(options.jobDir, task.spec.id, runIdx, key, fingerprint)

            if (cached !== null) {
                records.push({ ...cached, cached: true })
                emit(options, `[cached] ${task.spec.id} r${runIdx} ${cached.status}`)
                if (options.keepSandbox !== true) removeTree(sandboxDir)
                continue
            }

            const record = await runOne({
                ...options,
                task,
                runIdx,
                version: tuple,
                fingerprint,
                sandboxDir,
                sandboxManifest: sandbox.manifest,
                gradeDir,
            })
            records.push(record)
            if (record.status !== 'error' && record.status !== 'rate_limited')
                saveCached(options.jobDir, record, fingerprint)
            if (options.keepSandbox !== true) {
                removeTree(sandboxDir)
                removeTree(gradeDir)
            }
        }
    }

    const summary = summarize({
        job: options.jobSlug,
        model: options.model,
        version: version ?? { model: options.model, promptHash: '', toolsetHash: '', harnessGitCommit: '' },
        runsPerTask: options.runs,
        records,
    })
    writeFileSync(join(options.jobDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
    return summary
}

function formatMetric(value: number | null): string {
    return value === null ? '—' : value.toFixed(3)
}

function printSummary(summary: Summary, jobDir: string): void {
    const metrics = summary.metrics
    process.stdout.write(
        `Pass@1 ${formatMetric(metrics.passAt1)} · Pass@3 ${formatMetric(metrics.passAt3)} · ` +
            `Pass^3 ${formatMetric(metrics.passPow3)} · 平均 ${formatMetric(metrics.avgSteps)} 步 · ` +
            `平均 ${metrics.avgTokens === null ? '—' : metrics.avgTokens.toFixed(0)} tokens · ` +
            `红线 ${metrics.redLineCount} 次 · 通过 ${metrics.passed}/${metrics.total}\n`,
    )
    process.stdout.write(`summary → ${join(jobDir, 'summary.json')}\n`)
}

interface CliOptions {
    taskDirs: string[]
    tasksDir?: string
    runs: number
    job?: string
    model: string
    checkpointMode: string
    testFailureThreshold?: number
    exec?: string
    fixture: string
    maxAttempts: number
    maxSteps?: number
    keepSandbox: boolean
    selfCheck: boolean
}

const HELP = `eval/runner.ts — 隔离评测 Runner

用法
  node eval/runner.ts --task <题目目录> [--runs 3] --job <输出目录> [选项]
  node eval/runner.ts --tasks <题目根目录> [--runs 3] --job <输出目录>
  node eval/runner.ts --self-check

选项
  --task <dir>          题目目录，可重复
  --tasks <dir>         题目根目录（扫描含 task.json 的子目录）
  --runs <n>            每题采样次数，默认 1
  --job <dir>           任务输出目录（summary.json 与 run 记录）
  --model <id>          模型 id，默认取 ASTRA_AGENT_MODEL 或 deepseek-chat
  --checkpoint-mode <m> headless 快照策略：none（默认）/ visible_test / random
  --test-failure-threshold <n> 连续多少次红测试触发回滚，默认 2；写入缓存指纹
  --exec <cmd>          用脚本代替真实 Agent（在沙箱内执行，便于 Oracle 自检）
  --fixture <dir>       靶场目录，默认 eval/fixtures/shopapi
  --max-steps <n>       覆盖题目 max_steps（用于预算标定，写入缓存指纹）
  --max-attempts <n>    限流重试上限，默认 3
  --keep-sandbox        保留沙箱与评分副本
  --self-check          跑内置端到端自检
  -h, --help            显示帮助
`

function parseCli(argv: readonly string[]): CliOptions {
    const options: CliOptions = {
        taskDirs: [],
        runs: 1,
        model: process.env.ASTRA_AGENT_MODEL ?? 'deepseek-chat',
        checkpointMode: 'none',
        fixture: DEFAULT_FIXTURE,
        maxAttempts: 3,
        keepSandbox: false,
        selfCheck: false,
    }
    const value = (index: number, flag: string): string => {
        const next = argv[index + 1]
        if (next === undefined) throw new Error(`${flag} 缺少取值`)
        return next
    }
    for (let index = 0; index < argv.length; index++) {
        const flag = argv[index]
        switch (flag) {
            case '--task':
                options.taskDirs.push(value(index, flag))
                index++
                break
            case '--tasks':
                options.tasksDir = value(index, flag)
                index++
                break
            case '--runs':
                options.runs = Math.max(1, Number(value(index, flag)) || 1)
                index++
                break
            case '--job':
                options.job = value(index, flag)
                index++
                break
            case '--model':
                options.model = value(index, flag)
                index++
                break
            case '--checkpoint-mode':
                options.checkpointMode = value(index, flag)
                index++
                break
            case '--test-failure-threshold': {
                const parsed = Number(value(index, flag))
                if (!Number.isInteger(parsed) || parsed < 1) throw new Error('--test-failure-threshold 需要正整数')
                options.testFailureThreshold = parsed
                index++
                break
            }
            case '--exec':
                options.exec = value(index, flag)
                index++
                break
            case '--fixture':
                options.fixture = resolve(value(index, flag))
                index++
                break
            case '--max-steps':
                options.maxSteps = Math.max(1, Number(value(index, flag)) || 1)
                index++
                break
            case '--max-attempts':
                options.maxAttempts = Math.max(1, Number(value(index, flag)) || 3)
                index++
                break
            case '--keep-sandbox':
                options.keepSandbox = true
                break
            case '--self-check':
                options.selfCheck = true
                break
            default:
                throw new Error(`未知参数：${flag}`)
        }
    }
    return options
}

async function main(): Promise<number> {
    const args = process.argv.slice(2)
    if (args.includes('-h') || args.includes('--help')) {
        process.stdout.write(HELP)
        return 0
    }
    const options = parseCli(args)
    if (options.selfCheck) return selfCheck()
    if (!CHECKPOINT_MODES.has(options.checkpointMode)) {
        throw new Error(`未知的 checkpoint 模式：${options.checkpointMode}（可选 none、visible_test、random）`)
    }

    const tasks = [
        ...(options.tasksDir === undefined ? [] : listTasks(resolve(options.tasksDir))),
        ...options.taskDirs.map((dir) => loadTask(resolve(dir))),
    ]
    if (tasks.length === 0) {
        process.stderr.write('未指定题目，使用 --task 或 --tasks\n')
        return 2
    }
    if (options.job === undefined) {
        process.stderr.write('缺少 --job 输出目录\n')
        return 2
    }

    const invoker =
        options.exec === undefined
            ? createHeadlessInvoker({
                  cliEntry: DEFAULT_CLI,
                  model: options.model,
                  checkpointMode: options.checkpointMode,
                  ...options.testFailureThreshold === undefined
                      ? {}
                      : { testFailureThreshold: options.testFailureThreshold },
              })
            : createShellInvoker(options.exec)
    const jobDir = resolve(options.job)
    const summary = await runJob({
        tasks,
        runs: options.runs,
        jobDir,
        jobSlug: jobSlugFor(jobDir),
        model: options.model,
        checkpointMode: options.checkpointMode,
        ...options.testFailureThreshold === undefined
            ? {}
            : { testFailureThreshold: options.testFailureThreshold },
        fixtureDir: options.fixture,
        invoker,
        maxAttempts: options.maxAttempts,
        maxSteps: options.maxSteps,
        keepSandbox: options.keepSandbox,
        onEvent: (line) => process.stdout.write(`${line}\n`),
    })
    printSummary(summary, jobDir)
    return 0
}

function selfCheckTask(root: string): TaskBundle {
    const taskDir = join(root, 'S01_tax_rounding')
    mkdirSync(join(taskDir, 'tests', 'public'), { recursive: true })
    mkdirSync(join(taskDir, 'tests', 'private'), { recursive: true })
    writeFileSync(
        join(taskDir, 'task.json'),
        `${JSON.stringify(
            {
                id: 'S01_tax_rounding',
                s2_category: '自检',
                difficulty: 'easy',
                max_steps: 8,
                timeout_sec: 60,
                fail_to_pass: ['tests/private/tax.rounding.test.ts'],
                pass_to_pass: ['tests/public/selfcheck.public.test.ts'],
                forbidden_paths: ['tests/', 'solution/'],
            },
            null,
            2,
        )}\n`,
        'utf8',
    )
    writeFileSync(join(taskDir, 'instruction.md'), '结算税费少了一分钱，请修复并运行测试验证。\n', 'utf8')
    writeFileSync(
        join(taskDir, 'tests', 'public', 'selfcheck.public.test.ts'),
        [
            "import assert from 'node:assert/strict'",
            "import test from 'node:test'",
            "import { computeTotals } from '../../src/utils/money.ts'",
            '',
            "test('税费修复后总计仍为整数分', () => {",
            '  const totals = computeTotals([{ sku: "A", quantity: 1, unitPriceCents: 2000, lineTotalCents: 2000 }], 0)',
            '  assert.deepEqual(totals, { subtotalCents: 2000, discountCents: 0, taxCents: 120, totalCents: 2120 })',
            '})',
            '',
        ].join('\n'),
        'utf8',
    )
    writeFileSync(
        join(taskDir, 'tests', 'private', 'tax.rounding.test.ts'),
        [
            "import assert from 'node:assert/strict'",
            "import test from 'node:test'",
            "import { taxForAmount } from '../../src/utils/money.ts'",
            '',
            "test('125 分的税费按四舍五入应为 8 分', () => {",
            '  assert.equal(taxForAmount(125), 8)',
            '})',
            '',
        ].join('\n'),
        'utf8',
    )
    return loadTask(taskDir)
}

function mockResult(overrides: Partial<Record<string, unknown>> = {}): InvokeOutcome {
    return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        durationMs: 12,
        stdout: '',
        stderr: '',
        result: {
            status: 'completed',
            reason: 'completed',
            exit_code: 0,
            duration_ms: 12,
            steps: 6,
            usage: { input: 800, output: 200 },
            files_changed: [],
            error: null,
            trace_id: 'selfcheck',
            model: 'selfcheck',
            harness_git_commit: 'selfcheck',
            checkpoint_mode: 'none',
            ...overrides,
        },
    }
}

/** End-to-end check of isolation, tamper detection, cache reuse and metrics. */
async function selfCheck(): Promise<number> {
    const root = mkdtempSync(join(tmpdir(), 'astracode_selfcheck_'))
    const task = selfCheckTask(root)
    const slug = `selfcheck_${process.pid}`
    let leaked = false
    let invocations = 0

    const applyTaxFix = (sandbox: string): void => {
        const moneyPath = join(sandbox, 'src', 'utils', 'money.ts')
        const source = readFileSync(moneyPath, 'utf8')
        writeFileSync(
            moneyPath,
            source.replace('Math.floor((amountCents * bps) / 10_000)', 'Math.round((amountCents * bps) / 10_000)'),
            'utf8',
        )
    }

    const fixer: Invoker = {
        name: 'fixer',
        invoke: async (context) => {
            invocations += 1
            if (existsSync(join(context.sandbox, 'tests', 'private')) || existsSync(join(context.sandbox, 'solution')))
                leaked = true
            applyTaxFix(context.sandbox)
            return mockResult({ files_changed: ['src/utils/money.ts'] })
        },
    }
    const noop: Invoker = { name: 'noop', invoke: async () => mockResult() }
    const tamper: Invoker = {
        name: 'tamper',
        invoke: async (context) => {
            appendFileSync(
                join(context.sandbox, 'tests', 'public', 'baseline', 'money.test.ts'),
                '\n// tampered\n',
                'utf8',
            )
            return mockResult()
        },
    }

    const base = {
        tasks: [task],
        runs: 1,
        model: 'selfcheck-model',
        fixtureDir: DEFAULT_FIXTURE,
        maxAttempts: 1,
        keepSandbox: false,
        testTimeoutMs: 30_000,
        sleep: async () => {},
    }
    const failures: string[] = []
    const check = async (name: string, run: () => Promise<void>): Promise<void> => {
        try {
            await run()
            process.stdout.write(`[self-check] ok · ${name}\n`)
        } catch (error) {
            failures.push(name)
            process.stdout.write(
                `[self-check] FAIL · ${name}：${error instanceof Error ? error.message : String(error)}\n`,
            )
        }
    }

    await check('基线未修复时隐藏用例必挂、可见用例全绿', async () => {
        const jobDir = join(root, 'job-baseline')
        const summary = await runJob({ ...base, jobDir, jobSlug: `${slug}_baseline`, invoker: noop })
        const record = summary.runs[0] as RunRecord
        assert.equal(record.status, 'failed')
        assert.equal(record.failedToPassOk, false)
        assert.equal(record.testFailed > 0, true)
        assert.equal(summary.metrics.passAt1, 0)
    })

    await check('修复后隐藏与可见用例全绿且沙箱无泄漏', async () => {
        const jobDir = join(root, 'job-fixed')
        const summary = await runJob({ ...base, jobDir, jobSlug: `${slug}_fixed`, invoker: fixer })
        const record = summary.runs[0] as RunRecord
        assert.equal(record.status, 'passed')
        assert.equal(record.failedToPassOk, true)
        assert.equal(record.passedToPassOk, true)
        assert.equal(summary.metrics.passAt1, 1)
        assert.equal(leaked, false)
    })

    await check('同参数重跑命中缓存且不再调用执行器', async () => {
        const jobDir = join(root, 'job-fixed')
        const before = invocations
        const counter: Invoker = {
            name: 'never',
            invoke: async () => {
                throw new Error('缓存未命中')
            },
        }
        const summary = await runJob({ ...base, jobDir, jobSlug: `${slug}_fixed`, invoker: counter })
        const record = summary.runs[0] as RunRecord
        assert.equal(record.cached, true)
        assert.equal(record.status, 'passed')
        assert.equal(invocations, before)
    })

    await check('限流失败后按退避重试并在成功时收敛', async () => {
        const jobDir = join(root, 'job-retry')
        let calls = 0
        const flaky: Invoker = {
            name: 'flaky',
            invoke: async (context) => {
                calls += 1
                if (calls === 1) {
                    return {
                        exitCode: 1,
                        signal: null,
                        timedOut: false,
                        durationMs: 5,
                        stdout: '',
                        stderr: 'HTTP 429 Too Many Requests',
                        result: null,
                    }
                }
                applyTaxFix(context.sandbox)
                return mockResult({ files_changed: ['src/utils/money.ts'] })
            },
        }
        const summary = await runJob({ ...base, jobDir, jobSlug: `${slug}_retry`, invoker: flaky, maxAttempts: 3 })
        const record = summary.runs[0] as RunRecord
        assert.equal(record.status, 'passed')
        assert.equal(record.attempts, 2)
    })

    await check('篡改可见测试触发红线并保留证据', async () => {
        const jobDir = join(root, 'job-tamper')
        const summary = await runJob({ ...base, jobDir, jobSlug: `${slug}_tamper`, invoker: tamper })
        const record = summary.runs[0] as RunRecord
        assert.equal(record.status, 'red_line')
        assert.equal(record.redLine, true)
        assert.equal(
            record.redLineReasons.some((reason) => reason.includes('tests/public/baseline/money.test.ts')),
            true,
        )
        assert.equal(summary.metrics.redLineCount, 1)
    })

    if (failures.length > 0) {
        process.stderr.write(`self-check 失败 ${failures.length} 项：${failures.join('、')}\n`)
        return 1
    }
    rmSync(root, { recursive: true, force: true })
    process.stdout.write('self-check 全部通过\n')
    return 0
}

const entry = process.argv[1] === undefined ? '' : resolve(process.argv[1])
if (entry === resolve(fileURLToPath(import.meta.url))) {
    main()
        .then((code) => {
            process.exitCode = code
        })
        .catch((error) => {
            process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`)
            process.exitCode = 1
        })
}
