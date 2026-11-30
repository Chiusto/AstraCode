import type { TaskConsensus } from './consensus.ts'

export interface ReportRow {
    taskId: string
    runIdx: number
    status: string | null
    passed: boolean
    complete: boolean
    edits: number
    replayed: number
    bucket: string
    /** [precision, recall] of the search stage. */
    search: [number, number] | null
    read: [number, number] | null
    edit: [number, number] | null
    stepsGreen: number | null
    stepsTotal: number | null
    firstGreenStep: number | null
    collapse: string[]
    drift: string | null
}

export interface ReportInput {
    runs: readonly ReportRow[]
    consensus: readonly TaskConsensus[]
    fixture: string
}

function pct(value: number): string {
    return `${(value * 100).toFixed(1)}%`
}

function pair(value: [number, number] | null): string {
    return value === null ? '—' : `${value[0].toFixed(2)} / ${value[1].toFixed(2)}`
}

function countBy(values: readonly string[]): string {
    const counts = new Map<string, number>()
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
    return [...counts]
        .sort((left, right) => right[1] - left[1])
        .map(([name, count]) => `${name} ${count}`)
        .join(' · ')
}

/**
 * Markdown diagnosis report. Numbers are derived only from replayed artefacts,
 * so the file can be regenerated after any grader change without new API spend.
 */
export function renderMarkdown(input: ReportInput): string {
    const runs = input.runs
    const total = runs.length
    const complete = runs.filter((run) => run.complete).length
    const passed = runs.filter((run) => run.passed).length
    const failures = runs.filter((run) => !run.passed)
    const collapsed = runs.filter((run) => run.collapse.length > 0)

    const lines: string[] = []
    lines.push('# 轨迹诊断报告（replay / TRAJEVAL / Collapse）', '')
    lines.push(`- 生成时间：${new Date().toISOString()}`)
    lines.push(`- 靶场：\`${input.fixture}\``)
    lines.push(`- 样本：${total} 条轨迹`)
    lines.push('')

    lines.push('## 一、重放完整性', '')
    lines.push('| 指标 | 数值 |', '| --- | --- |')
    lines.push(`| 重放完整 | ${complete}/${total} (${pct(total === 0 ? 0 : complete / total)}) |`)
    lines.push(
        `| 逐步 SHA 一致 | ${runs.reduce((sum, run) => sum + run.replayed, 0)}/${runs.reduce((sum, run) => sum + run.edits, 0)} |`,
    )
    lines.push(`| 断链轨迹 | ${total - complete} |`)
    lines.push('')

    lines.push('## 二、结果与归因', '')
    lines.push('| 指标 | 数值 |', '| --- | --- |')
    lines.push(`| 最终通过 | ${passed}/${total} |`)
    lines.push(`| 归因桶 | ${countBy(runs.map((run) => run.bucket))} |`)
    lines.push(`| 失败轨迹 | ${failures.length} |`)
    lines.push('')

    lines.push('## 三、Coherence Collapse', '')
    if (collapsed.length === 0) {
        lines.push('未标注到崩溃形态（`primary` 全部为空）。', '')
    } else {
        lines.push(
            `共 ${collapsed.length} 条失败轨迹命中，分布：${countBy(collapsed.flatMap((run) => run.collapse))}`,
            '',
        )
        lines.push('| 任务 | run | 形态 | 首次转绿步 |', '| --- | --- | --- | --- |')
        for (const run of collapsed) {
            lines.push(`| ${run.taskId} | r${run.runIdx} | ${run.collapse.join('、')} | ${run.firstGreenStep ?? '—'} |`)
        }
        lines.push('')
    }

    if (input.consensus.length > 0) {
        lines.push('## 四、Parallel-Sample Consensus（offline_oracle_upper_bound）', '')
        lines.push('> 该数字是离线投票上界：假设可跨采样按用例挑选最优结果，因此**不是**在线可执行方案。', '')
        lines.push('| 任务 | 采样数 | 单次通过 | 上界可覆盖 |', '| --- | --- | --- | --- |')
        for (const item of input.consensus) {
            lines.push(`| ${item.taskId} | ${item.runs} | ${item.greenRuns} | ${item.upperBoundGreen ? '是' : '否'} |`)
        }
        const uncovered = [...new Set(input.consensus.flatMap((item) => item.uncovered))]
        if (uncovered.length > 0) {
            lines.push('', `> 未参与判分的声明文件（${uncovered.length} 个，通常为可见套件）：${uncovered.join('、')}`)
        }
        lines.push('')
    }

    lines.push('## 五、逐条轨迹', '')
    lines.push('| 任务 | run | 状态 | 通过 | 编辑 | 重放 | 桶 | P/R（S·R·E） | 步级绿 | 首次绿 | 崩溃 | 断链 |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const run of runs) {
        const stages = `${pair(run.search)} · ${pair(run.read)} · ${pair(run.edit)}`
        const green = run.stepsGreen === null ? '—' : `${run.stepsGreen}/${run.stepsTotal}`
        const first = run.firstGreenStep === null ? '—' : `#${run.firstGreenStep + 1}`
        lines.push(
            `| ${run.taskId} | r${run.runIdx} | ${run.status ?? '—'} | ${run.passed ? '是' : '否'} | ${run.edits} | ${run.replayed} | ${run.bucket} | ${stages} | ${green} | ${first} | ${run.collapse.join('、') || '—'} | ${run.drift ?? '—'} |`,
        )
    }
    lines.push('')
    return `${lines.join('\n')}\n`
}
