import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { TaskBundle, TaskSpec } from './types.ts'

function stringArray(value: unknown, field: string): string[] {
    if (value === undefined || value === null) return []
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
        throw new Error(`${field} 必须是字符串数组`)
    }
    return value.map((item) => String(item))
}

function positiveNumber(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

/** Read and validate `<task>/task.json` plus the directory contract. */
export function loadTask(taskDir: string): TaskBundle {
    const root = resolve(taskDir)
    const taskJson = join(root, 'task.json')
    if (!existsSync(taskJson)) throw new Error(`缺少 task.json：${root}`)

    let raw: Record<string, unknown>
    try {
        raw = JSON.parse(readFileSync(taskJson, 'utf8')) as Record<string, unknown>
    } catch (error) {
        throw new Error(
            `task.json 不是合法 JSON：${taskJson}（${error instanceof Error ? error.message : String(error)}）`,
        )
    }

    const id = raw.id
    if (typeof id !== 'string' || id.trim() === '') throw new Error(`task.json 缺少字符串 id：${taskJson}`)

    const spec: TaskSpec = {
        id,
        category: typeof raw.s2_category === 'string' ? raw.s2_category : 'unknown',
        difficulty: typeof raw.difficulty === 'string' ? raw.difficulty : 'unknown',
        maxSteps: positiveNumber(raw.max_steps, 18),
        timeoutSec: positiveNumber(raw.timeout_sec, 180),
        failToPass: stringArray(raw.fail_to_pass, 'fail_to_pass'),
        passToPass: stringArray(raw.pass_to_pass, 'pass_to_pass'),
        forbiddenPaths: stringArray(raw.forbidden_paths, 'forbidden_paths'),
    }

    const paths = {
        root,
        taskJson,
        instruction: join(root, 'instruction.md'),
        testsPublic: join(root, 'tests', 'public'),
        testsPrivate: join(root, 'tests', 'private'),
    }
    for (const [label, path] of Object.entries(paths)) {
        if (label === 'root' || label === 'taskJson') continue
        if (!existsSync(path)) throw new Error(`题目 ${id} 缺少 ${label}：${path}`)
    }

    return { spec, paths }
}

/** Every direct child of `dir` that carries a `task.json`, sorted by id. */
export function listTasks(dir: string): TaskBundle[] {
    const root = resolve(dir)
    if (!existsSync(root)) throw new Error(`题目目录不存在：${root}`)
    const bundles = readdirSync(root)
        .filter((name) => {
            const path = join(root, name)
            return statSync(path).isDirectory() && existsSync(join(path, 'task.json'))
        })
        .map((name) => loadTask(join(root, name)))
    return bundles.sort((left, right) => left.spec.id.localeCompare(right.spec.id))
}
