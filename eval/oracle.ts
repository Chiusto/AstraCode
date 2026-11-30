#!/usr/bin/env node
/**
 * Oracle admission gate for evaluation tasks.
 *
 * For every task it runs the three checks from the design doc:
 *   1. baseline: FAIL_TO_PASS all fail, PASS_TO_PASS all pass;
 *   2. reference.patch applied: public + private all green;
 *   3. patch anchors: non-empty file set F* and function set H*, and the brief
 *      never mentions either (static leak check).
 *
 *   node eval/oracle.ts --tasks eval/tasks
 *   node eval/oracle.ts --task eval/tasks/T03_tax_rounding --keep
 * @module @astra/eval/oracle
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gradeWorkspace, normalizeTestPath } from './runner/grade.ts'
import { buildGradeDir, buildSandbox, removeTree, sandboxRoot } from './runner/sandbox.ts'
import { listTasks, loadTask } from './runner/task.ts'
import type { GradeReport, TaskBundle } from './runner/types.ts'
import { applyPatch } from './oracle/patch.ts'
import type { ParsedPatch } from './oracle/patch.ts'

const SELF_DIR = dirname(fileURLToPath(import.meta.url))
const DEFAULT_FIXTURE = join(SELF_DIR, 'fixtures', 'shopapi')

export interface TaskVerdict {
    id: string
    passed: boolean
    baselineFailToPass: string[]
    baselinePassToPass: string[]
    baselineOk: boolean
    patchedOk: boolean
    patchedPassed: number
    patchedFailed: number
    anchors: { files: string[]; functions: string[] }
    leaks: string[]
    error: string | null
}

interface CheckOptions {
    fixture: string
    keep: boolean
    testTimeoutMs?: number
}

function sameSet(left: readonly string[], right: readonly string[]): boolean {
    const a = [...new Set(left.map(normalizeTestPath))].sort()
    const b = [...new Set(right.map(normalizeTestPath))].sort()
    return a.length === b.length && a.every((value, index) => value === b[index])
}

function anchorLeaks(instruction: string, anchors: ParsedPatch): string[] {
    const leaks: string[] = []
    for (const file of anchors.files) {
        if (instruction.includes(file)) leaks.push(`题面出现目标路径：${file}`)
        const name = basename(file)
        if (name !== file && instruction.includes(name)) leaks.push(`题面出现文件名：${name}`)
    }
    for (const fn of anchors.functions) {
        if (new RegExp(`\\b${fn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(instruction)) {
            leaks.push(`题面出现函数名：${fn}`)
        }
    }
    return leaks
}

function checkBaseline(report: GradeReport, task: TaskBundle): { ok: boolean; reasons: string[] } {
    const reasons: string[] = []
    if (task.spec.failToPass.length === 0) reasons.push('fail_to_pass 为空')
    if (!sameSet(report.failedToPass, task.spec.failToPass)) {
        reasons.push(`FAIL_TO_PASS 未全部失败：${report.failedToPass.join(', ') || '无'}`)
    }
    if (report.passedToPass.length > 0) {
        reasons.push(`PASS_TO_PASS 出现失败：${report.passedToPass.join(', ')}`)
    }
    return { ok: reasons.length === 0, reasons }
}

/** Run the three admission checks for one task. */
export async function checkTask(task: TaskBundle, options: CheckOptions): Promise<TaskVerdict> {
    const verdict: TaskVerdict = {
        id: task.spec.id,
        passed: false,
        baselineFailToPass: [],
        baselinePassToPass: [],
        baselineOk: false,
        patchedOk: false,
        patchedPassed: 0,
        patchedFailed: 0,
        anchors: { files: [], functions: [] },
        leaks: [],
        error: null,
    }

    const root = join(sandboxRoot('oracle'), task.spec.id)
    const baselineDir = join(root, 'baseline')
    const patchedDir = join(root, 'patched')
    const patchPath = join(task.paths.root, 'solution', 'reference.patch')
    if (!existsSync(patchPath)) {
        verdict.error = `缺少 reference.patch：${patchPath}`
        return verdict
    }
    const patchText = readFileSync(patchPath, 'utf8')

    try {
        buildSandbox(options.fixture, task, baselineDir)
        const baselineGradeDir = `${baselineDir}__grade`
        buildGradeDir({ sandbox: baselineDir, fixtureDir: options.fixture, task, dir: baselineGradeDir })
        const baseline = gradeWorkspace({
            dir: baselineGradeDir,
            spec: task.spec,
            timeoutMs: options.testTimeoutMs ?? 60_000,
        })
        verdict.baselineFailToPass = baseline.failedToPass
        verdict.baselinePassToPass = baseline.passedToPass
        const baselineCheck = checkBaseline(baseline, task)
        verdict.baselineOk = baselineCheck.ok
        if (!baselineCheck.ok) verdict.error = baselineCheck.reasons.join('；')

        buildSandbox(options.fixture, task, patchedDir)
        const anchors = applyPatch(patchedDir, patchText)
        verdict.anchors = { files: anchors.files, functions: anchors.functions }
        const patchedGradeDir = `${patchedDir}__grade`
        buildGradeDir({ sandbox: patchedDir, fixtureDir: options.fixture, task, dir: patchedGradeDir })
        const patched = gradeWorkspace({
            dir: patchedGradeDir,
            spec: task.spec,
            timeoutMs: options.testTimeoutMs ?? 60_000,
        })
        verdict.patchedOk = patched.ok
        verdict.patchedPassed = patched.testPassed
        verdict.patchedFailed = patched.testFailed
        if (!patched.ok && verdict.error === null) {
            verdict.error = `补丁后仍有失败：${patched.stdoutTail || `${patched.testFailed} 个用例`}`
        }

        if (anchors.files.length === 0) verdict.error ??= 'F* 为空'
        for (const file of anchors.files) {
            if (!existsSync(join(options.fixture, file))) verdict.error ??= `F* 文件不存在：${file}`
        }
        if (anchors.functions.length === 0) verdict.error ??= 'H* 为空'
        for (const fn of anchors.functions) {
            const found = anchors.files.some((file) =>
                new RegExp(`\\b${fn}\\b`).test(readFileSync(join(patchedDir, file), 'utf8')),
            )
            if (!found) verdict.error ??= `H* 无法在补丁文件中定位：${fn}`
        }

        const instruction = readFileSync(join(patchedDir, 'instruction.md'), 'utf8')
        verdict.leaks = anchorLeaks(instruction, anchors)
        if (verdict.leaks.length > 0) verdict.error ??= verdict.leaks.join('；')

        verdict.passed =
            verdict.baselineOk &&
            verdict.patchedOk &&
            anchors.files.length > 0 &&
            anchors.functions.length > 0 &&
            verdict.leaks.length === 0 &&
            verdict.error === null
    } catch (error) {
        verdict.error = error instanceof Error ? error.message : String(error)
        verdict.passed = false
    } finally {
        if (!options.keep) {
            removeTree(baselineDir)
            removeTree(patchedDir)
            removeTree(`${baselineDir}__grade`)
            removeTree(`${patchedDir}__grade`)
        }
    }
    return verdict
}

const HELP = `eval/oracle.ts — 题目 Oracle 入库门禁

用法
  node eval/oracle.ts --tasks eval/tasks
  node eval/oracle.ts --task eval/tasks/T03_tax_rounding [--task ...]

选项
  --task <dir>       单题目录，可重复
  --tasks <dir>      题目根目录（扫描含 task.json 的子目录）
  --fixture <dir>    靶场目录，默认 eval/fixtures/shopapi
  --keep             保留沙箱与评分副本
  --json <path>      结果写入 JSON
  -h, --help         显示帮助
`

interface CliOptions {
    taskDirs: string[]
    tasksDir?: string
    fixture: string
    keep: boolean
    json?: string
}

function parseCli(argv: readonly string[]): CliOptions {
    const options: CliOptions = { taskDirs: [], fixture: DEFAULT_FIXTURE, keep: false }
    for (let index = 0; index < argv.length; index++) {
        const flag = argv[index]
        const next = (): string => {
            const value = argv[index + 1]
            if (value === undefined) throw new Error(`${flag} 缺少取值`)
            index++
            return value
        }
        switch (flag) {
            case '--task':
                options.taskDirs.push(next())
                break
            case '--tasks':
                options.tasksDir = next()
                break
            case '--fixture':
                options.fixture = resolve(next())
                break
            case '--json':
                options.json = resolve(next())
                break
            case '--keep':
                options.keep = true
                break
            default:
                throw new Error(`未知参数：${flag}`)
        }
    }
    return options
}

function line(verdict: TaskVerdict): string {
    if (verdict.passed) {
        return (
            `[${verdict.id}] ✓ 基线（F2P 全挂 / P2P 全绿） · Oracle 全绿 ` +
            `(${verdict.patchedPassed} 过) · 锚点 F*=${verdict.anchors.files.length} H*=${verdict.anchors.functions.length} · 题面无泄露`
        )
    }
    return `[${verdict.id}] ✗ ${verdict.error ?? '未通过'}`
}

async function main(): Promise<number> {
    const args = process.argv.slice(2)
    if (args.includes('-h') || args.includes('--help')) {
        process.stdout.write(HELP)
        return 0
    }
    const options = parseCli(args)
    const tasks = [
        ...(options.tasksDir === undefined ? [] : listTasks(resolve(options.tasksDir))),
        ...options.taskDirs.map((dir) => loadTask(resolve(dir))),
    ]
    if (tasks.length === 0) {
        process.stderr.write('未指定题目，使用 --task 或 --tasks\n')
        return 2
    }

    const verdicts: TaskVerdict[] = []
    for (const task of tasks) {
        const verdict = await checkTask(task, { fixture: options.fixture, keep: options.keep })
        verdicts.push(verdict)
        process.stdout.write(`${line(verdict)}\n`)
    }

    if (options.json !== undefined) {
        mkdirSync(dirname(options.json), { recursive: true })
        writeFileSync(
            options.json,
            `${JSON.stringify({ generatedAt: new Date().toISOString(), verdicts }, null, 2)}\n`,
            'utf8',
        )
    }

    const failed = verdicts.filter((verdict) => !verdict.passed)
    process.stdout.write(`Oracle ${verdicts.length - failed.length}/${verdicts.length} 通过\n`)
    return failed.length === 0 ? 0 : 1
}

main()
    .then((code) => {
        process.exitCode = code
    })
    .catch((error) => {
        process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`)
        process.exitCode = 1
    })
