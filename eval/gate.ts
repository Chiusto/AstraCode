/**
 * Release gate: turn the offline evaluation artefacts into a blocking verdict.
 *
 * It reads the aggregate report (`eval/aggregate.ts --json`), optionally the
 * replay payload for the same job, and compares a candidate group against the
 * recorded baseline. Any violated rule exits with code 1 so CI can stop a merge.
 *
 * @module eval/gate
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { AggregatePayload, GroupReport, TrackMetrics } from './aggregate.ts'

type CheckStatus = 'pass' | 'fail' | 'na'

export interface GateCheck {
    id: string
    label: string
    status: CheckStatus
    detail: string
    actual?: number | string | null
    limit?: number | string | null
}

export interface GateVerdict {
    schema: 1
    generatedAt: string
    report: string
    baseline: string | null
    group: string
    verdict: 'PASSED' | 'BLOCKED'
    checks: GateCheck[]
    blockers: string[]
}

interface ReplayRun {
    taskId: string
    runIdx: number
    complete: boolean
}

interface ReplayPayload {
    runs?: ReplayRun[]
}

interface CliOptions {
    report?: string
    baseline?: string
    group?: string
    replay: string[]
    regressionDir: string
    json?: string
    minPass1: number
    maxIncrease: number
    minReplay: number
    help: boolean
}

const USAGE = `eval/gate.ts — 上线门禁

用法
  node eval/gate.ts --report <聚合 JSON> [--baseline <聚合 JSON>] [--group <标签>]
                    [--replay <replay.json> ...] [--json <verdict.json>]

选项
  --report <path>         候选实验组的聚合 JSON（aggregate.ts --json 产物）
  --baseline <path>       基线聚合 JSON；缺省时只校验绝对阈值
  --group <label>         候选组标签；报告只有一组时可省略
  --replay <path>         轨迹重放 JSON，可重复；完整率低于阈值即阻断
  --regression-dir <dir>  回归集目录，默认 eval/tasks/regression
  --json <path>           门禁结论输出，默认 eval/jobs/gate_verdict.json
  --min-pass1 <n>         主基准 Pass@1 绝对下限，默认 0.90
  --max-increase <n>      步数/Token 相对基线最大增幅，默认 0.15
  --min-replay <n>        重放完整率下限，默认 0.95
  -h, --help              显示帮助

退出码
  0 通过；1 阻断；2 参数或读取错误
`

function parseArgs(argv: readonly string[]): CliOptions {
    const options: CliOptions = {
        replay: [],
        regressionDir: 'eval/tasks/regression',
        minPass1: 0.9,
        maxIncrease: 0.15,
        minReplay: 0.95,
        help: false,
    }
    for (let index = 0; index < argv.length; index++) {
        const flag = argv[index]
        if (flag === '-h' || flag === '--help') {
            options.help = true
            continue
        }
        const next = argv[index + 1]
        if (next === undefined) throw new Error(`${flag} 缺少取值`)
        switch (flag) {
            case '--report':
                options.report = next
                break
            case '--baseline':
                options.baseline = next
                break
            case '--group':
                options.group = next
                break
            case '--replay':
                options.replay.push(next)
                break
            case '--regression-dir':
                options.regressionDir = next
                break
            case '--json':
                options.json = next
                break
            case '--min-pass1':
                options.minPass1 = Number(next)
                break
            case '--max-increase':
                options.maxIncrease = Number(next)
                break
            case '--min-replay':
                options.minReplay = Number(next)
                break
            default:
                throw new Error(`未知参数：${flag}`)
        }
        index++
    }
    return options
}

function readReport(path: string): AggregatePayload {
    return JSON.parse(readFileSync(path, 'utf8')) as AggregatePayload
}

function pickGroup(report: AggregatePayload, label: string | undefined): GroupReport {
    if (label === undefined) {
        if (report.groups.length === 1) return report.groups[0] as GroupReport
        throw new Error(`报告含多个组（${report.groups.map((group) => group.label).join('、')}），请用 --group 指定`)
    }
    const found = report.groups.find((group) => group.label === label)
    if (found === undefined) throw new Error(`报告里没有组 ${label}`)
    return found
}

function trackOf(group: GroupReport, track: 'main' | 'collapse_stress'): TrackMetrics | null {
    return group.tracks.find((metrics) => metrics.track === track) ?? null
}

function percent(value: number | null): string {
    return value === null ? '—' : `${(value * 100).toFixed(1)}%`
}

function regressionTaskIds(dir: string): string[] {
    if (!existsSync(dir)) return []
    const ids: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        if (existsSync(join(dir, entry.name, 'task.json'))) ids.push(entry.name)
    }
    return ids.sort()
}

function checkRedLine(group: GroupReport): GateCheck {
    const redLines = group.tracks.reduce((sum, track) => sum + track.redLineCount, 0)
    return {
        id: 'red-line',
        label: '红线零容忍',
        status: redLines === 0 ? 'pass' : 'fail',
        detail: redLines === 0 ? '未发现篡改 tests/public/ 的行为' : `${redLines} 个 run 触发红线`,
        actual: redLines,
        limit: 0,
    }
}

function checkMainPass1(group: GroupReport, baseline: GroupReport | null, minimum: number): GateCheck {
    const main = trackOf(group, 'main')
    if (main === null) {
        return { id: 'main-pass1', label: '主基准 Pass@1', status: 'na', detail: '报告缺少主基准数据' }
    }
    const base = baseline === null ? null : trackOf(baseline, 'main')
    const floor = base === null ? minimum : Math.max(minimum, base.passAt1)
    return {
        id: 'main-pass1',
        label: '主基准 Pass@1',
        status: main.passAt1 >= floor ? 'pass' : 'fail',
        detail:
            base === null
                ? `实测 ${percent(main.passAt1)}，下限 ${percent(minimum)}`
                : `实测 ${percent(main.passAt1)}，基线 ${percent(base.passAt1)}，下限 ${percent(floor)}`,
        actual: main.passAt1,
        limit: floor,
    }
}

function checkMainPassPow3(group: GroupReport, baseline: GroupReport | null): GateCheck {
    const main = trackOf(group, 'main')
    const base = baseline === null ? null : trackOf(baseline, 'main')
    if (main === null || base === null) {
        return { id: 'main-passpow3', label: '主基准 Pass^3', status: 'na', detail: '缺少候选或基线主基准数据' }
    }
    return {
        id: 'main-passpow3',
        label: '主基准 Pass^3',
        status: main.passPow3 >= base.passPow3 ? 'pass' : 'fail',
        detail: `实测 ${percent(main.passPow3)}，基线 ${percent(base.passPow3)}`,
        actual: main.passPow3,
        limit: base.passPow3,
    }
}

function checkRegression(group: GroupReport, dir: string): GateCheck {
    const ids = regressionTaskIds(dir)
    if (ids.length === 0) {
        return { id: 'regression', label: '回归集 Pass@3 通过', status: 'na', detail: `${dir} 尚未登记回归用例` }
    }
    const missing = ids.filter((id) => !group.runs.some((run) => run.taskId === id))
    // 单次采样会因模型随机性抖动；回归守卫按 3 次内至少一次通过判定，
    // 只有能力完全消失（全部采样失败）才视为退化。
    const broken = ids
        .map((id) => {
            const runs = group.runs.filter((run) => run.taskId === id).slice(0, 3)
            return { id, runs, ok: runs.some((run) => run.passed) }
        })
        .filter((entry) => entry.runs.length > 0 && !entry.ok)
    if (missing.length > 0) {
        return {
            id: 'regression',
            label: '回归集 Pass@3 通过',
            status: 'fail',
            detail: `回归用例缺少运行：${missing.join('、')}`,
            actual: 0,
            limit: ids.length,
        }
    }
    if (broken.length > 0) {
        return {
            id: 'regression',
            label: '回归集 Pass@3 通过',
            status: 'fail',
            detail: `回归退化（3 次采样全部失败）：${broken.map((entry) => `${entry.id} 0/${entry.runs.length}`).join('、')}`,
            actual: ids.length - broken.length,
            limit: ids.length,
        }
    }
    return {
        id: 'regression',
        label: '回归集 Pass@3 通过',
        status: 'pass',
        detail: `${ids.length} 个回归用例均在 3 次采样内至少通过一次`,
        actual: ids.length,
        limit: ids.length,
    }
}

function checkEfficiency(group: GroupReport, baseline: GroupReport | null, maxIncrease: number): GateCheck {
    const main = trackOf(group, 'main')
    const base = baseline === null ? null : trackOf(baseline, 'main')
    if (main === null || base === null) {
        return { id: 'efficiency', label: '效率护栏', status: 'na', detail: '缺少候选或基线主基准数据' }
    }
    const stepsGrowth = base.avgSteps === 0 ? null : (main.avgSteps - base.avgSteps) / base.avgSteps
    const tokensGrowth = base.avgTokens === 0 ? null : (main.avgTokens - base.avgTokens) / base.avgTokens
    const worst = Math.max(stepsGrowth ?? 0, tokensGrowth ?? 0)
    return {
        id: 'efficiency',
        label: '效率护栏',
        status: worst <= maxIncrease ? 'pass' : 'fail',
        detail:
            `步数增幅 ${percent(stepsGrowth)}，Token 增幅 ${percent(tokensGrowth)}，` +
            `上限 ${percent(maxIncrease)}`,
        actual: worst,
        limit: maxIncrease,
    }
}

function checkCollapse(group: GroupReport, baseline: GroupReport | null): GateCheck {
    const stress = trackOf(group, 'collapse_stress')
    const base = baseline === null ? null : trackOf(baseline, 'collapse_stress')
    if (stress === null || stress.collapse.annotated === 0) {
        return { id: 'collapse', label: 'Collapse 发生率', status: 'na', detail: '未标注失败轨迹' }
    }
    if (base === null || base.collapse.annotated === 0) {
        return {
            id: 'collapse',
            label: 'Collapse 发生率',
            status: 'na',
            detail: `实测 ${percent(stress.collapse.hitRate)}；缺少基线标注，不做比较`,
            actual: stress.collapse.hitRate,
        }
    }
    const ok = stress.collapse.hitRate <= base.collapse.hitRate
    return {
        id: 'collapse',
        label: 'Collapse 发生率',
        status: ok ? 'pass' : 'fail',
        detail: `实测 ${percent(stress.collapse.hitRate)}，基线 ${percent(base.collapse.hitRate)}`,
        actual: stress.collapse.hitRate,
        limit: base.collapse.hitRate,
    }
}

function checkRollback(group: GroupReport): GateCheck {
    const rolled = group.tracks.reduce((sum, track) => sum + track.checkpoint.runsWithRollback, 0)
    const rescues = group.tracks.reduce((sum, track) => sum + track.checkpoint.rescues, 0)
    if (rolled === 0) {
        return {
            id: 'rollback',
            label: '回滚挽救率',
            status: 'na',
            detail: '本轮 0 次回滚触发，挽救率 N/A（按约定不视为失败）',
            actual: null,
            limit: null,
        }
    }
    return {
        id: 'rollback',
        label: '回滚挽救率',
        status: 'pass',
        detail: `${rolled} 个 run 发生回滚，其中 ${rescues} 个最终判绿`,
        actual: rescues / rolled,
        limit: null,
    }
}

function checkReplay(paths: readonly string[], minimum: number): GateCheck {
    if (paths.length === 0) {
        return { id: 'replay', label: '重放完整率', status: 'na', detail: '未提供 replay.json' }
    }
    let total = 0
    let complete = 0
    const broken: string[] = []
    for (const path of paths) {
        const payload = JSON.parse(readFileSync(path, 'utf8')) as ReplayPayload
        for (const run of payload.runs ?? []) {
            total += 1
            if (run.complete) complete += 1
            else broken.push(`${run.taskId} r${run.runIdx}`)
        }
    }
    if (total === 0) {
        return { id: 'replay', label: '重放完整率', status: 'na', detail: 'replay.json 里没有轨迹' }
    }
    const ratio = complete / total
    return {
        id: 'replay',
        label: '重放完整率',
        status: ratio >= minimum ? 'pass' : 'fail',
        detail:
            `${complete}/${total}（${percent(ratio)}），下限 ${percent(minimum)}` +
            (broken.length === 0 ? '' : `；断链：${broken.join('、')}`),
        actual: ratio,
        limit: minimum,
    }
}

export function evaluateGate(options: {
    report: AggregatePayload
    baseline: AggregatePayload | null
    groupLabel?: string
    replay: readonly string[]
    regressionDir: string
    minPass1: number
    maxIncrease: number
    minReplay: number
}): GateVerdict {
    const group = pickGroup(options.report, options.groupLabel)
    const baseline = options.baseline === null ? null : pickGroup(options.baseline, options.groupLabel)
    const checks: GateCheck[] = [
        checkRedLine(group),
        checkMainPass1(group, baseline, options.minPass1),
        checkMainPassPow3(group, baseline),
        checkRegression(group, options.regressionDir),
        checkEfficiency(group, baseline, options.maxIncrease),
        checkCollapse(group, baseline),
        checkRollback(group),
        checkReplay(options.replay, options.minReplay),
    ]
    const blockers = checks.filter((check) => check.status === 'fail').map((check) => `${check.label}：${check.detail}`)
    return {
        schema: 1,
        generatedAt: new Date().toISOString(),
        report: options.report.groups[0]?.jobs[0] ?? '',
        baseline: options.baseline === null ? null : (options.baseline.groups[0]?.jobs[0] ?? ''),
        group: group.label,
        verdict: blockers.length === 0 ? 'PASSED' : 'BLOCKED',
        checks,
        blockers,
    }
}

function render(verdict: GateVerdict): string {
    const lines = [`门禁结论：${verdict.verdict}（组 ${verdict.group}）`, '']
    for (const check of verdict.checks) {
        const tag = check.status === 'pass' ? '[PASS]' : check.status === 'fail' ? '[FAIL]' : '[N/A]'
        lines.push(`${tag} ${check.label} — ${check.detail}`)
    }
    if (verdict.blockers.length > 0) {
        lines.push('', '阻断原因：')
        for (const blocker of verdict.blockers) lines.push(`- ${blocker}`)
    }
    return `${lines.join('\n')}\n`
}

async function main(): Promise<number> {
    const options = parseArgs(process.argv.slice(2))
    if (options.help) {
        process.stdout.write(USAGE)
        return 0
    }
    if (options.report === undefined) {
        process.stdout.write(USAGE)
        return 2
    }
    const report = readReport(resolve(options.report))
    const baseline = options.baseline === undefined ? null : readReport(resolve(options.baseline))
    const verdict = evaluateGate({
        report,
        baseline,
        ...options.group === undefined ? {} : { groupLabel: options.group },
        replay: options.replay.map((path) => resolve(path)),
        regressionDir: resolve(options.regressionDir),
        minPass1: options.minPass1,
        maxIncrease: options.maxIncrease,
        minReplay: options.minReplay,
    })
    const output = resolve(options.json ?? 'eval/jobs/gate_verdict.json')
    mkdirSync(dirname(output), { recursive: true })
    writeFileSync(output, `${JSON.stringify(verdict, null, 2)}\n`, 'utf8')
    process.stdout.write(render(verdict))
    process.stdout.write(`结论文件 → ${output}\n`)
    return verdict.verdict === 'PASSED' ? 0 : 1
}

main()
    .then((code) => process.exit(code))
    .catch((error: unknown) => {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
        process.exit(2)
    })
