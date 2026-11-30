import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadTask } from './runner/task.ts'
import type { TaskBundle } from './runner/types.ts'
import { detectCollapse } from './replay/collapse.ts'
import type { CollapseReport } from './replay/collapse.ts'
import { consensusFor } from './replay/consensus.ts'
import type { TaskConsensus } from './replay/consensus.ts'
import { renderMarkdown } from './replay/report.ts'
import type { ReportRow } from './replay/report.ts'
import { replayTrace } from './replay/state.ts'
import type { ReplayOutcome } from './replay/state.ts'
import { gradeStep, pool } from './replay/stepgrade.ts'
import type { StepGrade } from './replay/stepgrade.ts'
import { evaluateTrace, targetAnchors } from './replay/trajeval.ts'
import type { TrajectoryEval } from './replay/trajeval.ts'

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
    /** Status recorded by the runner (`passed` means the final workspace was green). */
    status: string | null
    /** Final workspace graded green, from the record or the re-graded snapshot. */
    passed: boolean
    complete: boolean
    edits: number
    replayed: number
    workspaceHash: string
    drift: ReplayOutcome['drift']
    trajeval: TrajectoryEval | null
    /** Failure bucket; `Passed` for green runs, which the cascade does not apply to. */
    bucket: string
    steps: StepReport[] | null
    final: StepGrade | null
    /** First edit whose private suite is fully green, or null. */
    firstGreenStep: number | null
    collapse: CollapseReport | null
}

const USAGE = `eval/replay.ts — 轨迹重放与过程诊断

用法
  node eval/replay.ts --run <run 目录> [--steps]
  node eval/replay.ts --job <job 目录> [--steps] [--collapse] [--consensus]
  node eval/replay.ts --job <job 目录> --verify

选项
  --run <dir>         单个 run 目录（含 attempt_N/traces/trace.jsonl）
  --job <dir>         作业目录，扫描 runs/*/ 下所有 run
  --tasks <dir>       题目根目录，默认 eval/tasks
  --fixture <dir>     靶场目录，默认 eval/fixtures/shopapi
  --steps             对每个变更步离线跑 tests/private
  --collapse          标注 Coherence Collapse（隐含 --steps）
  --consensus         计算离线 Parallel-Sample Consensus 上界（隐含 --steps）
  --collapse-report <path>  写出 collapse_report.json（形态计数与逐条证据）
  --report <path>     写出 Markdown 诊断报告
  --json <path>       写出结构化重放报告
  --concurrency <n>   并行 run 数，默认 4
  --verify            逐步比对 stateAfter.sha256，存在断链则退出码 1
  -h, --help          显示帮助
`

function parseArgs(argv: readonly string[]): Record<string, string> & { flags: Set<string> } {
    const values: Record<string, string> = {}
    const flags = new Set<string>()
    const takesValue = new Set([
        '--run',
        '--job',
        '--tasks',
        '--fixture',
        '--json',
        '--concurrency',
        '--report',
        '--collapse-report',
    ])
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
    collapse: boolean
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
    let final: StepGrade | null = null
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
            steps.push({ index: step.index, seq: step.edit.seq, step: step.edit.step, path: step.edit.path, ...grade })
        }
        const last = steps.at(-1)
        final =
            last ??
            (await gradeStep({
                workspace: outcome.workspace,
                task,
                fixtureDir: options.fixtureDir,
                workRoot: options.workRoot,
                timeoutMs: options.timeoutMs,
            }))
        // An incomplete replay only knows a prefix, so its "final" grade is not the
        // run's final state. Drop it instead of feeding a wrong sample to Consensus.
        if (!outcome.complete) final = null
    }

    const passed = record.green || (final?.f2pOk === true && final.failed === 0)
    const bucket = passed ? 'Passed' : (trajeval?.bucket ?? 'Unclassified')

    let collapse: CollapseReport | null = null
    if (options.collapse && task !== null && steps !== null && final !== null) {
        collapse = detectCollapse({
            outcome,
            steps,
            final,
            anchors: targetAnchors(options.fixtureDir, taskDir),
            passed,
        })
    }

    return {
        taskId: target.taskId,
        runIdx: target.runIdx,
        runDir: target.dir,
        status: record.status,
        passed,
        complete: outcome.complete,
        edits: outcome.trace.edits.length,
        replayed: outcome.steps.length,
        workspaceHash: outcome.workspaceHash,
        drift: outcome.drift,
        trajeval,
        bucket,
        steps,
        final,
        firstGreenStep,
        collapse,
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
    const parts = [
        `编辑 ${report.edits}`,
        `校验 ${report.replayed}/${report.edits}`,
        report.complete ? '完整' : 'replay_incomplete',
    ]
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
    if (report.collapse !== null && report.collapse.primary !== null) parts.push(`崩溃 ${report.collapse.primary}`)
    if (report.drift !== null) parts.push(`断链 ${report.drift.path}@seq${report.drift.seq}`)
    return `${head} ${parts.join(' · ')}`
}

function toRow(report: RunReport): ReportRow {
    const steps = report.steps
    return {
        taskId: report.taskId,
        runIdx: report.runIdx,
        status: report.status,
        passed: report.passed,
        complete: report.complete,
        edits: report.edits,
        replayed: report.replayed,
        bucket: report.bucket,
        search: report.trajeval === null ? null : [report.trajeval.search.precision, report.trajeval.search.recall],
        read: report.trajeval === null ? null : [report.trajeval.read.precision, report.trajeval.read.recall],
        edit: report.trajeval === null ? null : [report.trajeval.edit.precision, report.trajeval.edit.recall],
        stepsGreen: steps === null ? null : steps.filter((step) => step.f2pOk).length,
        stepsTotal: steps === null ? null : steps.length,
        firstGreenStep: report.firstGreenStep,
        collapse: report.collapse === null || report.collapse.primary === null ? [] : [report.collapse.primary],
        drift: report.drift === null ? null : `${report.drift.path}@seq${report.drift.seq}`,
    }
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

    const needSteps = args.flags.has('--steps') || args.flags.has('--collapse') || args.flags.has('--consensus')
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
                    steps: needSteps,
                    collapse: args.flags.has('--collapse'),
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
    for (const report of reports) buckets.set(report.bucket, (buckets.get(report.bucket) ?? 0) + 1)
    process.stdout.write(
        `重放完整 ${complete}/${reports.length} (${rate.toFixed(1)}%) · 编辑步 ${edits} · 校验 ${replayed} · 断链 ${reports.length - complete}\n`,
    )
    process.stdout.write(`归因桶：${[...buckets].map(([name, count]) => `${name} ${count}`).join(' · ')}\n`)

    const consensus: TaskConsensus[] = []
    if (args.flags.has('--consensus')) {
        const byTask = new Map<string, StepGrade[]>()
        for (const report of reports) {
            if (report.final === null) continue
            const list = byTask.get(report.taskId) ?? []
            list.push(report.final)
            byTask.set(report.taskId, list)
        }
        for (const [taskId, finals] of [...byTask].sort()) {
            const taskDir = join(tasksDir, taskId)
            if (!existsSync(join(taskDir, 'task.json'))) continue
            consensus.push(consensusFor(taskId, loadTask(taskDir), finals))
        }
        const bound = consensus.filter((item) => item.upperBoundGreen).length
        process.stdout.write(`Consensus 上界（offline_oracle_upper_bound）：${bound}/${consensus.length} 题可覆盖\n`)
    }

    if (args.flags.has('--collapse')) {
        const collapsed = reports.filter((report) => report.collapse !== null && report.collapse.primary !== null)
        const shapes = new Map<string, number>()
        for (const report of collapsed) {
            const primary = report.collapse?.primary ?? ''
            shapes.set(primary, (shapes.get(primary) ?? 0) + 1)
        }
        process.stdout.write(
            `Collapse 标注：${collapsed.length} 条轨迹 · ${[...shapes].map(([name, count]) => `${name} ${count}`).join(' · ') || '无'}\n`,
        )
    }

    if (args['--collapse-report'] !== undefined) {
        const path = resolve(args['--collapse-report'])
        mkdirSync(dirname(path), { recursive: true })
        const failing = reports.filter((report) => !report.passed)
        const counts: Record<string, number> = {}
        for (const report of failing) {
            const shape = report.collapse?.primary ?? 'Unclassified'
            counts[shape] = (counts[shape] ?? 0) + 1
        }
        const payload = {
            generatedAt: new Date().toISOString(),
            totalRuns: reports.length,
            failingRuns: failing.length,
            counts,
            runs: failing.map((report) => ({
                taskId: report.taskId,
                runIdx: report.runIdx,
                shapes:
                    report.collapse === null
                        ? []
                        : {
                              midwayRegression: report.collapse.midwayRegression,
                              overwrite: report.collapse.overwrite,
                              thrash: report.collapse.thrash,
                              nearCorrect: report.collapse.nearCorrect,
                              primary: report.collapse.primary,
                              evidence: report.collapse.evidence,
                          },
            })),
        }
        writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
        process.stdout.write(`Collapse 报告 → ${path}\n`)
    }

    if (args['--json'] !== undefined) {
        const path = resolve(args['--json'])
        mkdirSync(dirname(path), { recursive: true })
        const payload = { fixture: fixtureDir, generatedAt: new Date().toISOString(), runs: reports, consensus }
        writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
        process.stdout.write(`报告 → ${path}\n`)
    }

    if (args['--report'] !== undefined) {
        const path = resolve(args['--report'])
        mkdirSync(dirname(path), { recursive: true })
        const markdown = renderMarkdown({ runs: reports.map(toRow), consensus, fixture: fixtureDir })
        writeFileSync(path, markdown, 'utf8')
        process.stdout.write(`Markdown → ${path}\n`)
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
