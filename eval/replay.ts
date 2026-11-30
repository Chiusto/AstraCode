import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadTask } from './runner/task.ts'
import type { TaskBundle } from './runner/types.ts'
import { replayTrace } from './replay/state.ts'
import type { ReplayOutcome } from './replay/state.ts'
import { evaluateTrace } from './replay/trajeval.ts'
import type { TrajectoryEval } from './replay/trajeval.ts'
import { gradeStep, pool } from './replay/stepgrade.ts'
import type { StepGrade } from './replay/stepgrade.ts'

interface RunTarget {
    taskId: string
    runIdx: number
    dir: string
}

export interface StepReport extends StepGrade {
    index: number
    seq: number
    step: number
    path: string
}

export interface RunReport {
    taskId: string
    runIdx: number
    runDir: string
    /** Run status recorded by the runner (`passed` means the final workspace was green). */
    status: string | null
    complete: boolean
    edits: number
    replayed: number
    workspaceHash: string
    drift: ReplayOutcome['drift']
    trajeval: TrajectoryEval | null
    /** Failure bucket; `Passed` for green runs, which the cascade does not apply to. */
    bucket: string
    steps: StepReport[] | null
    /** First edit whose private suite is fully green, or null. */
    firstGreenStep: number | null
}

const USAGE = `eval/replay.ts — 轨迹重放与过程诊断

用法
  node eval/replay.ts --run <run 目录> [--steps]
  node eval/replay.ts --job <job 目录> [--steps] [--json <path>]
  node eval/replay.ts --job <job 目录> --verify

选项
  --run <dir>         单个 run 目录（含 attempt_N/traces/trace.jsonl）
  --job <dir>         作业目录，扫描 runs/*/ 下所有 run
  --tasks <dir>       题目根目录，默认 eval/tasks
  --fixture <dir>     靶场目录，默认 eval/fixtures/shopapi
  --steps             对每个变更步离线跑 tests/private（默认只做重放与 TRAJEVAL）
  --concurrency <n>   并行 run 数，默认 4
  --verify            逐步比对 stateAfter.sha256，存在断链则退出码 1
  --json <path>       写出重放报告
  -h, --help          显示帮助
`

function parseArgs(argv: readonly string[]): Record<string, string> & { flags: Set<string> } {
    const values: Record<string, string> = {}
    const flags = new Set<string>()
    const takesValue = new Set(['--run', '--job', '--tasks', '--fixture', '--json', '--concurrency'])
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (!arg.startsWith('--')) throw new Error(`无法识别的参数：${arg}`)
        if (takesValue.has(arg)) {
            const value = argv[i + 1]
            if (value === undefined) throw new Error(`${arg} 需要参数值`)
            values[arg] = value
            i++
            continue
        }
        flags.add(arg)
    }
    return Object.assign(values, { flags })
}

/** Run directories under `job/runs`, ordered by task then run index. */
export function listRuns(jobDir: string): RunTarget[] {
    const runsDir = join(resolve(jobDir), 'runs')
    if (!existsSync(runsDir)) throw new Error(`作业目录缺少 runs/：${runsDir}`)
    const targets: RunTarget[] = []
    for (const name of readdirSync(runsDir)) {
        const dir = join(runsDir, name)
        if (!statSync(dir).isDirectory()) continue
        const match = /^(.+)__r(\d+)$/.exec(name)
        if (match === null) continue
        targets.push({ taskId: match[1], runIdx: Number(match[2]), dir })
    }
    return targets.sort((left, right) => left.taskId.localeCompare(right.taskId) || left.runIdx - right.runIdx)
}

interface AnalyzeOptions {
    fixtureDir: string
    tasksDir: string
    steps: boolean
    workRoot: string
    timeoutMs: number
}

async function analyze(target: RunTarget, options: AnalyzeOptions): Promise<RunReport> {
    const outcome = replayTrace(target.dir, options.fixtureDir)
    const taskDir = join(resolve(options.tasksDir), target.taskId)
    const task: TaskBundle | null = existsSync(join(taskDir, 'task.json')) ? loadTask(taskDir) : null
    const trajeval = task === null ? null : evaluateTrace(outcome, taskDir)
    const record = readRunRecord(target.dir)

    let steps: StepReport[] | null = null
    let firstGreenStep: number | null = null
    if (options.steps && task !== null) {
        steps = []
        for (const step of outcome.steps) {
            const grade = await gradeStep({
                workspace: step.workspace,
                task,
                fixtureDir: options.fixtureDir,
                workRoot: options.workRoot,
                timeoutMs: options.timeoutMs,
            })
            if (grade.f2pOk && firstGreenStep === null) firstGreenStep = step.index
            steps.push({
                index: step.index,
                seq: step.edit.seq,
                step: step.edit.step,
                path: step.edit.path,
                ...grade,
            })
        }
    }

    const bucket = record.green ? 'Passed' : (trajeval?.bucket ?? 'Unclassified')

    return {
        taskId: target.taskId,
        runIdx: target.runIdx,
        runDir: target.dir,
        status: record.status,
        complete: outcome.complete,
        edits: outcome.trace.edits.length,
        replayed: outcome.steps.length,
        workspaceHash: outcome.workspaceHash,
        drift: outcome.drift,
        trajeval,
        bucket,
        steps,
        firstGreenStep,
    }
}

/** Status plus the graded outcome of the final workspace, from the runner's run record. */
function readRunRecord(runDir: string): { status: string | null; green: boolean } {
    const path = `${resolve(runDir)}.json`
    if (!existsSync(path)) return { status: null, green: false }
    try {
        const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
            record?: { status?: unknown; testFailed?: unknown; failedToPassOk?: unknown; passedToPassOk?: unknown }
        }
        const record = parsed.record
        if (record === undefined) return { status: null, green: false }
        return {
            status: typeof record.status === 'string' ? record.status : null,
            green: record.testFailed === 0 && record.failedToPassOk === true && record.passedToPassOk === true,
        }
    } catch {
        return { status: null, green: false }
    }
}

function describe(report: RunReport): string {
    const head = `[replay] ${report.taskId} r${report.runIdx}`
    const state = report.complete ? '完整' : 'replay_incomplete'
    const parts = [`编辑 ${report.edits}`, `校验 ${report.replayed}/${report.edits}`, state]
    if (report.trajeval !== null) {
        const t = report.trajeval
        parts.push(
            `Ps ${t.search.precision.toFixed(2)}/Rs ${t.search.recall.toFixed(2)}`,
            `Pr ${t.read.precision.toFixed(2)}/Rr ${t.read.recall.toFixed(2)}`,
            `Pe ${t.edit.precision.toFixed(2)}/Re ${t.edit.recall.toFixed(2)}`,
            `桶 ${report.bucket}`,
        )
    }
    if (report.steps !== null) {
        const green = report.steps.filter((step) => step.f2pOk).length
        parts.push(`步级绿 ${green}/${report.steps.length}`)
        if (report.firstGreenStep !== null) parts.push(`首次转绿 @步 ${report.firstGreenStep + 1}`)
    }
    if (report.drift !== null) parts.push(`断链 ${report.drift.path}@seq${report.drift.seq}`)
    return `${head} ${parts.join(' · ')}`
}

async function main(): Promise<number> {
    const args = parseArgs(process.argv.slice(2))
    if (args.flags.has('--help') || args.flags.has('-h')) {
        process.stdout.write(USAGE)
        return 0
    }
    const fixtureDir = resolve(args['--fixture'] ?? 'eval/fixtures/shopapi')
    const tasksDir = resolve(args['--tasks'] ?? 'eval/tasks')
    const concurrency = Number(args['--concurrency'] ?? '4')

    let targets: RunTarget[]
    if (args['--run'] !== undefined) {
        const dir = resolve(args['--run'])
        const name = dir.split(/[\\/]/).pop() ?? ''
        const match = /^(.+)__r(\d+)$/.exec(name)
        if (match === null) throw new Error(`run 目录名不是 <task>__r<n>：${dir}`)
        targets = [{ taskId: match[1], runIdx: Number(match[2]), dir }]
    } else if (args['--job'] !== undefined) {
        targets = listRuns(args['--job'])
    } else {
        process.stdout.write(USAGE)
        return 2
    }

    const workRoot = mkdtempSync(join(tmpdir(), 'astra-replay-'))
    const reports: RunReport[] = new Array(targets.length)

    try {
        await pool(
            targets.map((target, index) => ({ target, index })),
            concurrency,
            async (item) => {
                reports[item.index] = await analyze(item.target, {
                    fixtureDir,
                    tasksDir,
                    steps: args.flags.has('--steps'),
                    workRoot,
                    timeoutMs: 30_000,
                })
            },
        )
    } finally {
        rmSync(workRoot, { recursive: true, force: true })
    }

    for (const report of reports) process.stdout.write(`${describe(report)}\n`)

    const edits = reports.reduce((sum, item) => sum + item.edits, 0)
    const replayed = reports.reduce((sum, item) => sum + item.replayed, 0)
    const complete = reports.filter((item) => item.complete).length
    const rate = reports.length === 0 ? 0 : (complete / reports.length) * 100
    const buckets = new Map<string, number>()
    for (const report of reports) {
        const bucket = report.bucket
        buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1)
    }
    const bucketLine = [...buckets].map(([name, count]) => `${name} ${count}`).join(' · ')
    process.stdout.write(
        `重放完整 ${complete}/${reports.length} (${rate.toFixed(1)}%) · 编辑步 ${edits} · 校验 ${replayed} · 断链 ${reports.length - complete}\n`,
    )
    process.stdout.write(`归因桶：${bucketLine}\n`)

    if (args['--json'] !== undefined) {
        const path = resolve(args['--json'])
        mkdirSync(dirname(path), { recursive: true })
        const payload = { fixture: fixtureDir, generatedAt: new Date().toISOString(), runs: reports }
        writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
        process.stdout.write(`报告 → ${path}\n`)
    }

    if (args.flags.has('--verify')) return reports.every((item) => item.complete) ? 0 : 1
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
            process.exitCode = 2
        })
}
