#!/usr/bin/env node
/**
 * Dual-track aggregation across evaluation jobs.
 *
 *   node eval/aggregate.ts --job A=eval/jobs/baseline-none
 *   node eval/aggregate.ts --job A=eval/jobs/baseline-none --job B=eval/jobs/checkpoint-visible \
 *     --json eval/jobs/w3.json --report eval/jobs/w3.md
 *
 * T01–T10 is the `main` track (baseline robustness); T11–T13 is the
 * `collapse_stress` track (deep-water rescue). The two tracks are always
 * aggregated and reported separately so their means never get mixed.
 * @module @astra/eval/aggregate
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { computeMetrics } from './runner/summary.ts'
import type { RunRecord, RunStatus } from './runner/types.ts'

export type Track = 'main' | 'collapse_stress' | 'other'

/** T01–T10 are the main control set; T11–T13 are the collapse-stress set. */
const MAIN_MAX = 10
const STRESS_MAX = 13

export function trackOf(taskId: string): Track {
    const match = /^T(\d+)_/.exec(taskId)
    if (match === null) return 'other'
    const index = Number(match[1])
    if (index >= 1 && index <= MAIN_MAX) return 'main'
    if (index > MAIN_MAX && index <= STRESS_MAX) return 'collapse_stress'
    return 'other'
}

interface CheckpointMeta {
    mode: string | null
    saved: number
    rolledBack: number
}

export interface RunView {
    track: Track
    taskId: string
    runIdx: number
    status: RunStatus
    passed: boolean
    maxSteps: number | null
    steps: number
    usage: { input: number; output: number }
    durationMs: number
    redLine: boolean
    exitCode: number | null
    checkpointMode: string | null
    checkpoints: { saved: number; rolledBack: number }
    /** Replay label: `Passed` for green runs, a shape name for labelled failures, null when unannotated. */
    collapse: string | null
}

function readCachedRecords(jobDir: string): RunRecord[] {
    const runsDir = join(jobDir, 'runs')
    if (!existsSync(runsDir)) return []
    const records: RunRecord[] = []
    for (const name of readdirSync(runsDir)) {
        if (!name.endsWith('.json')) continue
        try {
            const parsed = JSON.parse(readFileSync(join(runsDir, name), 'utf8')) as { record?: RunRecord }
            if (parsed.record !== undefined) records.push(parsed.record)
        } catch {
            // A corrupt cache entry is skipped.
        }
    }
    return records
}

/**
 * Union of `summary.json` and the per-run cache files. A job directory reused
 * across several runner invocations keeps only the last invocation's summary, so
 * trusting it alone silently drops earlier tasks.
 */
function readRuns(jobDir: string): RunRecord[] {
    const cached = readCachedRecords(jobDir)
    const summaryPath = join(jobDir, 'summary.json')
    if (!existsSync(summaryPath)) return cached
    try {
        const summary = JSON.parse(readFileSync(summaryPath, 'utf8')) as { runs?: RunRecord[] }
        if (!Array.isArray(summary.runs)) return cached
        const runs = [...summary.runs]
        const seen = new Set(runs.map((record) => `${record.taskId}__r${record.runIdx}`))
        for (const record of cached) {
            const key = `${record.taskId}__r${record.runIdx}`
            if (!seen.has(key)) {
                seen.add(key)
                runs.push(record)
            }
        }
        return runs
    } catch {
        return cached
    }
}

function readCheckpointMeta(jobDir: string, record: RunRecord): CheckpointMeta {
    const runDir = join(jobDir, 'runs', `${record.taskId}__r${record.runIdx}`)
    if (!existsSync(runDir)) return { mode: null, saved: 0, rolledBack: 0 }
    const attempts = readdirSync(runDir)
        .filter((name) => /^attempt_\d+$/.test(name))
        .map((name) => Number(name.slice('attempt_'.length)))
        .sort((left, right) => right - left)
    for (const attempt of attempts) {
        const path = join(runDir, `attempt_${attempt}`, 'result.json')
        if (!existsSync(path)) continue
        try {
            const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
                checkpoint_mode?: unknown
                checkpoints?: { saved?: unknown; rolled_back?: unknown }
            }
            return {
                mode: typeof parsed.checkpoint_mode === 'string' ? parsed.checkpoint_mode : null,
                saved: typeof parsed.checkpoints?.saved === 'number' ? parsed.checkpoints.saved : 0,
                rolledBack: typeof parsed.checkpoints?.rolled_back === 'number' ? parsed.checkpoints.rolled_back : 0,
            }
        } catch {
            // Try the previous attempt; an unreadable result is treated as no metadata.
        }
    }
    return { mode: null, saved: 0, rolledBack: 0 }
}

/** `taskId__rN` → primary collapse label, from `<job>/replay/collapse_report.json`. */
function readCollapseLabels(jobDir: string): Map<string, string> {
    const labels = new Map<string, string>()
    const path = join(jobDir, 'replay', 'collapse_report.json')
    if (!existsSync(path)) return labels
    try {
        const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
            runs?: Array<{ taskId?: unknown; runIdx?: unknown; shapes?: { primary?: unknown } | null }>
        }
        for (const run of parsed.runs ?? []) {
            if (typeof run.taskId !== 'string' || typeof run.runIdx !== 'number') continue
            const primary = typeof run.shapes?.primary === 'string' ? run.shapes.primary : 'Unclassified'
            labels.set(`${run.taskId}__r${run.runIdx}`, primary)
        }
    } catch {
        // A malformed report means collapse labels are simply unavailable.
    }
    return labels
}

/**
 * Re-apply the runner's status precedence on disk records: red line first, then a
 * workspace whose F2P/P2P suites are all green counts as passed even when the run
 * burned the step budget. Older `summary.json` files predate that fix, so trusting
 * their `status` field would under-count solved runs.
 */
function effectiveStatus(record: RunRecord): RunStatus {
    if (record.redLine) return 'red_line'
    const green = record.testFailed === 0 && record.failedToPassOk && record.passedToPassOk
    return green ? 'passed' : record.status
}

/** Load one experiment group; repeated job directories are merged, first record wins. */
export function loadGroup(jobDirs: readonly string[]): RunView[] {
    const seen = new Set<string>()
    const views: RunView[] = []
    for (const raw of jobDirs) {
        const jobDir = resolve(raw)
        const labels = readCollapseLabels(jobDir)
        for (const record of readRuns(jobDir)) {
            const key = `${record.taskId}__r${record.runIdx}`
            if (seen.has(key)) {
                process.stderr.write(`[warn] 重复的 run ${key}（${jobDir}），保留首次出现的记录\n`)
                continue
            }
            seen.add(key)
            const checkpoint = readCheckpointMeta(jobDir, record)
            const status = effectiveStatus(record)
            const passed = status === 'passed'
            views.push({
                track: trackOf(record.taskId),
                taskId: record.taskId,
                runIdx: record.runIdx,
                status,
                passed,
                maxSteps: record.maxSteps ?? null,
                steps: record.steps,
                usage: record.usage,
                durationMs: record.durationMs,
                redLine: record.redLine,
                exitCode: record.exitCode,
                checkpointMode: checkpoint.mode,
                checkpoints: { saved: checkpoint.saved, rolledBack: checkpoint.rolledBack },
                collapse: passed ? 'Passed' : (labels.get(key) ?? null),
            })
        }
    }
    return views
}

export interface TrackMetrics {
    track: Track
    tasks: number
    runs: number
    passed: number
    passRate: number | null
    passAt1: number | null
    passAt3: number | null
    passPow3: number | null
    avgSteps: number | null
    avgTokens: number | null
    redLineCount: number
    /** Passed runs that still burned the step budget (`exitCode === 3`). */
    solvedAfterCeiling: number
    statusCounts: Record<string, number>
    collapse: {
        failingRuns: number
        annotated: number
        hits: number
        hitRate: number | null
        shapes: Record<string, number>
    }
    checkpoint: { modes: string[]; runsWithRollback: number; rescues: number; rescueRate: number | null }
}

function ratio(numerator: number, denominator: number): number | null {
    if (denominator === 0) return null
    return Math.round((numerator / denominator) * 10_000) / 10_000
}

export function trackMetrics(track: Track, views: readonly RunView[]): TrackMetrics {
    const summary = computeMetrics(views, 3)
    const statusCounts: Record<string, number> = {}
    for (const view of views) statusCounts[view.status] = (statusCounts[view.status] ?? 0) + 1

    const failing = views.filter((view) => !view.passed)
    const annotated = failing.filter((view) => view.collapse !== null)
    const labelled = annotated.filter((view) => view.collapse !== 'Unclassified')
    const shapes: Record<string, number> = {}
    for (const view of labelled) {
        const shape = view.collapse as string
        shapes[shape] = (shapes[shape] ?? 0) + 1
    }

    const rolled = views.filter((view) => view.checkpoints.rolledBack > 0)
    const rescues = rolled.filter((view) => view.passed)
    const modes = [
        ...new Set(views.map((view) => view.checkpointMode).filter((mode): mode is string => mode !== null)),
    ].sort()

    return {
        track,
        tasks: new Set(views.map((view) => view.taskId)).size,
        runs: views.length,
        passed: summary.passed,
        passRate: ratio(summary.passed, views.length),
        passAt1: summary.passAt1,
        passAt3: summary.passAt3,
        passPow3: summary.passPow3,
        avgSteps: summary.avgSteps,
        avgTokens: summary.avgTokens,
        redLineCount: summary.redLineCount,
        solvedAfterCeiling: views.filter((view) => view.passed && view.exitCode === 3).length,
        statusCounts,
        collapse: {
            failingRuns: failing.length,
            annotated: annotated.length,
            hits: labelled.length,
            hitRate: ratio(labelled.length, annotated.length),
            shapes,
        },
        checkpoint: {
            modes,
            runsWithRollback: rolled.length,
            rescues: rescues.length,
            rescueRate: ratio(rescues.length, rolled.length),
        },
    }
}

export interface TaskRow {
    taskId: string
    track: Track
    runs: number
    passed: number
    avgSteps: number | null
    statusCounts: Record<string, number>
}

export interface GroupReport {
    label: string
    jobs: string[]
    tracks: TrackMetrics[]
    tasks: TaskRow[]
    /** Per-run rows, kept so the gate can compute Pass@k for regression guards. */
    runs: RunView[]
}

export interface AggregatePayload {
    schema: 1
    generatedAt: string
    tracks: Record<Track, string[]>
    groups: GroupReport[]
    runs: RunView[]
}

function taskRows(views: readonly RunView[]): TaskRow[] {
    const ids = [...new Set(views.map((view) => view.taskId))].sort()
    return ids.map((taskId) => {
        const group = views.filter((view) => view.taskId === taskId)
        const statusCounts: Record<string, number> = {}
        for (const view of group) statusCounts[view.status] = (statusCounts[view.status] ?? 0) + 1
        const steps = group.reduce((sum, view) => sum + view.steps, 0)
        return {
            taskId,
            track: group[0]?.track ?? 'other',
            runs: group.length,
            passed: group.filter((view) => view.passed).length,
            avgSteps: group.length === 0 ? null : Math.round((steps / group.length) * 10_000) / 10_000,
            statusCounts,
        }
    })
}

export function buildReport(groups: readonly { label: string; jobs: string[]; views: RunView[] }[]): AggregatePayload {
    const tracks: Record<Track, string[]> = { main: [], collapse_stress: [], other: [] }
    for (const group of groups) {
        for (const view of group.views) {
            const list = tracks[view.track]
            if (!list.includes(view.taskId)) list.push(view.taskId)
        }
    }
    const ordered: Record<Track, string[]> = {
        main: tracks.main.sort(),
        collapse_stress: tracks.collapse_stress.sort(),
        other: tracks.other.sort(),
    }

    return {
        schema: 1,
        generatedAt: new Date().toISOString(),
        tracks: ordered,
        groups: groups.map((group) => ({
            label: group.label,
            jobs: group.jobs.map((job) => resolve(job)),
            tracks: (['main', 'collapse_stress', 'other'] as const)
                .map((track) =>
                    trackMetrics(
                        track,
                        group.views.filter((view) => view.track === track),
                    ),
                )
                .filter((metrics) => metrics.runs > 0),
            tasks: taskRows(group.views),
            runs: group.views,
        })),
        runs: groups.flatMap((group) => group.views),
    }
}

function metric(value: number | null, digits = 3): string {
    return value === null ? '—' : value.toFixed(digits)
}

function counts(values: Record<string, number>): string {
    const entries = Object.entries(values).sort((left, right) => right[1] - left[1])
    return entries.length === 0 ? '—' : entries.map(([name, count]) => `${name} ${count}`).join(' · ')
}

function trackOfGroup(group: GroupReport, track: Track): TrackMetrics | null {
    return group.tracks.find((metrics) => metrics.track === track) ?? null
}

/** Markdown report with one table per track, so main and stress means stay apart. */
export function renderMarkdown(payload: AggregatePayload): string {
    const lines: string[] = []
    lines.push('# W3 双轨聚合报告', '')
    lines.push(`- 生成时间：${payload.generatedAt}`)
    lines.push(`- 主基准（main）：${payload.tracks.main.join('、') || '无数据'}`)
    lines.push(`- 深水专项（collapse_stress）：${payload.tracks.collapse_stress.join('、') || '无数据'}`)
    lines.push('')

    lines.push('## 一、主基准稳健性（T01–T10）', '')
    lines.push('| 组 | Runs | 通过 | Pass@1 | Pass@3 | Pass^3 | 平均步数 | 平均 Tokens | 红线 | 熔断后仍绿 |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const group of payload.groups) {
        const metrics = trackOfGroup(group, 'main')
        if (metrics === null) continue
        lines.push(
            `| ${group.label} | ${metrics.runs} | ${metrics.passed} | ${metric(metrics.passAt1)} | ` +
                `${metric(metrics.passAt3)} | ${metric(metrics.passPow3)} | ${metric(metrics.avgSteps)} | ` +
                `${metric(metrics.avgTokens, 0)} | ${metrics.redLineCount} | ${metrics.solvedAfterCeiling} |`,
        )
    }
    lines.push('')

    lines.push('## 二、深水区专项（T11–T13）', '')
    lines.push('| 组 | Runs | 通过 | Pass@1 | Pass@3 | Pass^3 | Collapse 命中 | 回滚触发 | 回滚挽救率 |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const group of payload.groups) {
        const metrics = trackOfGroup(group, 'collapse_stress')
        if (metrics === null) continue
        const hit =
            metrics.collapse.hitRate === null
                ? '—'
                : `${metric(metrics.collapse.hitRate)}（${metrics.collapse.hits}/${metrics.collapse.annotated}）`
        const rescue =
            metrics.checkpoint.rescueRate === null
                ? '—'
                : `${metric(metrics.checkpoint.rescueRate)}（${metrics.checkpoint.rescues}/${metrics.checkpoint.runsWithRollback}）`
        lines.push(
            `| ${group.label} | ${metrics.runs} | ${metrics.passed} | ${metric(metrics.passAt1)} | ` +
                `${metric(metrics.passAt3)} | ${metric(metrics.passPow3)} | ${hit} | ` +
                `${metrics.checkpoint.runsWithRollback} | ${rescue} |`,
        )
    }
    lines.push('')

    lines.push('## 三、逐题明细', '')
    lines.push('| 组 | 题 | 轨道 | Runs | 通过 | 平均步数 | 状态分布 |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- |')
    for (const group of payload.groups) {
        for (const task of group.tasks) {
            lines.push(
                `| ${group.label} | ${task.taskId} | ${task.track} | ${task.runs} | ${task.passed} | ` +
                    `${metric(task.avgSteps)} | ${counts(task.statusCounts)} |`,
            )
        }
    }
    lines.push('')

    lines.push('## 四、口径说明', '')
    lines.push('- 轨道按题号切分：`T01–T10` 记 `main`，`T11–T13` 记 `collapse_stress`，其余记 `other`，三者互不混算。')
    lines.push(
        '- `Pass@1` 为各题通过率均值；`Pass@3` 要求每题至少三次采样且至少一次通过；`Pass^3` 要求每题全部采样通过。',
    )
    lines.push(
        '- 状态按评分结果重算：红线优先，F2P/P2P 全绿即记 `passed`，不会因旧 `summary.json` 的 `ceiling` 低估通过率。',
    )
    lines.push(
        '- `Collapse 命中` 只统计已由 `eval/replay.ts --collapse` 标注的失败轨迹，分母是已标注失败数；未跑重放的组显示 `—`。',
    )
    lines.push(
        '- `回滚挽救率` 为发生回滚且最终判绿的 run 占发生回滚 run 的比例；A 组（`checkpoint_mode = none`）恒为 `—`。',
    )
    lines.push('- `熔断后仍绿` 统计已判 `passed` 但 `exitCode = 3` 的 run，即先解出、后继续探索的样本。')
    lines.push('')
    return `${lines.join('\n')}\n`
}

interface CliOptions {
    jobs: { label: string; dir: string }[]
    json?: string
    report?: string
    help: boolean
}

const USAGE = `eval/aggregate.ts — 双轨实验聚合统计

用法
  node eval/aggregate.ts --job <label>=<job 目录> [--job ...] [--json <path>] [--report <path>]

选项
  --job <label>=<dir>  实验组；可重复，同一 label 的多个目录会合并（不给 label 时取目录名）
  --json <path>        写出结构化汇总 JSON（每条 run 带 track 字段）
  --report <path>      写出 Markdown 报告（主基准与深水专项分表）
  -h, --help           显示帮助

轨道
  T01–T10 记 main（主基准稳健性）；T11–T13 记 collapse_stress（深水区挽救）。
`

function parseArgs(argv: readonly string[]): CliOptions {
    const options: CliOptions = { jobs: [], help: false }
    for (let index = 0; index < argv.length; index++) {
        const flag = argv[index]
        if (flag === '-h' || flag === '--help') {
            options.help = true
            continue
        }
        const next = argv[index + 1]
        if (next === undefined) throw new Error(`${flag} 缺少取值`)
        switch (flag) {
            case '--job': {
                const separator = next.indexOf('=')
                const label = separator === -1 ? basename(resolve(next)) : next.slice(0, separator)
                const dir = separator === -1 ? next : next.slice(separator + 1)
                if (label === '' || dir === '') throw new Error(`--job 需要 <label>=<dir>：${next}`)
                options.jobs.push({ label, dir })
                break
            }
            case '--json':
                options.json = next
                break
            case '--report':
                options.report = next
                break
            default:
                throw new Error(`未知参数：${flag}`)
        }
        index++
    }
    return options
}

async function main(): Promise<number> {
    const options = parseArgs(process.argv.slice(2))
    if (options.help) {
        process.stdout.write(USAGE)
        return 0
    }
    if (options.jobs.length === 0) {
        process.stdout.write(USAGE)
        return 2
    }

    const labels = [...new Set(options.jobs.map((job) => job.label))]
    const groups = labels.map((label) => {
        const dirs = options.jobs.filter((job) => job.label === label).map((job) => job.dir)
        for (const dir of dirs) {
            if (!existsSync(resolve(dir))) throw new Error(`作业目录不存在：${dir}`)
        }
        return { label, jobs: dirs, views: loadGroup(dirs) }
    })
    if (groups.every((group) => group.views.length === 0)) {
        process.stderr.write('所有作业目录都没有可读的 run 记录\n')
        return 2
    }

    const payload = buildReport(groups)
    for (const group of payload.groups) {
        for (const metrics of group.tracks) {
            process.stdout.write(
                `[${group.label}/${metrics.track}] ${metrics.passed}/${metrics.runs} 通过 · ` +
                    `Pass@1 ${metric(metrics.passAt1)} · Pass@3 ${metric(metrics.passAt3)} · ` +
                    `平均 ${metric(metrics.avgSteps)} 步\n`,
            )
        }
    }
    gitIgnoreNote(options.json ?? options.report)

    if (options.json !== undefined) {
        const path = resolve(options.json)
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
        process.stdout.write(`汇总 JSON → ${path}\n`)
    }
    if (options.report !== undefined) {
        const path = resolve(options.report)
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, renderMarkdown(payload), 'utf8')
        process.stdout.write(`Markdown → ${path}\n`)
    }
    return 0
}

/** Keep experiment artefacts out of the change set; `eval/jobs/` is already ignored. */
function gitIgnoreNote(path: string | undefined): void {
    if (path === undefined) return
    if (!/eval[\\/](jobs|runs)[\\/]/.test(resolve(path))) {
        process.stderr.write('[warn] 输出不在 eval/jobs 下，提交前确认是否应入库\n')
    }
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
