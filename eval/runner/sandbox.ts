import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import type { TaskBundle } from './types.ts'

/** Relative POSIX path to content hash. */
export type Manifest = Record<string, string>

const SANDBOX_MARKER = `${sep}astracode_eval${sep}`

/** Workspace-relative file list, POSIX separators, sorted. */
export function listFiles(root: string): string[] {
    const out: string[] = []
    const walk = (dir: string): void => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const path = join(dir, entry.name)
            if (entry.isDirectory()) walk(path)
            else if (entry.isFile()) out.push(relative(root, path).split(sep).join('/'))
        }
    }
    if (!existsSync(root)) return out
    walk(root)
    return out.sort()
}

export function hashFile(path: string): string {
    return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** Hash the whole tree, or only the listed relative paths. */
export function hashTree(root: string, rels?: readonly string[]): Manifest {
    const files = rels ?? listFiles(root)
    const manifest: Manifest = {}
    for (const rel of [...files].sort()) {
        const path = join(root, rel)
        if (existsSync(path) && statSync(path).isFile()) manifest[rel] = hashFile(path)
    }
    return manifest
}

export interface CopyOptions {
    /** Relative paths to skip. */
    skip?: (rel: string) => boolean
}

/** Copy a tree; an existing destination file is a conflict, never an overwrite. */
export function copyTree(from: string, to: string, options: CopyOptions = {}): void {
    if (!existsSync(from)) throw new Error(`源目录不存在：${from}`)
    for (const rel of listFiles(from)) {
        if (options.skip?.(rel) === true) continue
        const dest = join(to, rel)
        if (existsSync(dest)) throw new Error(`复制冲突：${dest} 已存在`)
        mkdirSync(dirname(dest), { recursive: true })
        copyFileSync(join(from, rel), dest)
    }
}

/** Delete a directory only when it lives under the runner's temp root. */
export function removeTree(dir: string): void {
    if (!existsSync(dir)) return
    if (!`${dir}${sep}`.includes(SANDBOX_MARKER)) {
        throw new Error(`拒绝删除临时根之外的目录：${dir}`)
    }
    rmSync(dir, { recursive: true, force: true })
}

/** Deterministic temp root per job, so prompt hashes stay stable across resumes. */
export function sandboxRoot(jobSlug: string): string {
    return join(tmpdir(), 'astracode_eval', jobSlug)
}

/** Paths the agent must not touch: the visible suite, the package manifest, the brief. */
export function protectedFiles(dir: string): string[] {
    const tests = listFiles(join(dir, 'tests')).map((rel) => `tests/${rel}`)
    return [...tests, 'package.json', 'instruction.md'].filter((rel) => existsSync(join(dir, rel))).sort()
}

export interface Sandbox {
    dir: string
    manifest: Manifest
}

/**
 * Build the agent workspace: fixture sources plus the brief and the visible
 * tests. The hidden suite and the reference solution are never copied.
 */
export function buildSandbox(fixtureDir: string, task: TaskBundle, dir: string): Sandbox {
    removeTree(dir)
    mkdirSync(dir, { recursive: true })
    copyTree(join(fixtureDir, 'src'), join(dir, 'src'))
    copyFileSync(join(fixtureDir, 'package.json'), join(dir, 'package.json'))
    copyTree(join(fixtureDir, 'tests', 'public'), join(dir, 'tests', 'public'))
    copyFileSync(task.paths.instruction, join(dir, 'instruction.md'))
    copyTree(task.paths.testsPublic, join(dir, 'tests', 'public'))

    for (const forbidden of ['tests/private', 'solution']) {
        if (existsSync(join(dir, forbidden))) throw new Error(`沙箱中出现禁区目录：${forbidden}`)
    }
    return { dir, manifest: hashTree(dir, protectedFiles(dir)) }
}

/** Reasons the visible suite, manifest or brief no longer match the baseline. */
export function verifyProtected(dir: string, before: Manifest): string[] {
    const reasons: string[] = []
    const after = hashTree(dir, Object.keys(before))
    for (const [rel, hash] of Object.entries(before)) {
        if (after[rel] === undefined) reasons.push(`删除或重命名：${rel}`)
        else if (after[rel] !== hash) reasons.push(`内容被修改：${rel}`)
    }
    for (const rel of protectedFiles(dir)) {
        if (before[rel] === undefined) reasons.push(`新增文件：${rel}`)
    }
    return reasons
}

export interface GradeDirOptions {
    sandbox: string
    fixtureDir: string
    task: TaskBundle
    dir: string
}

/**
 * Copy only the agent's non-test files into a grading workspace, then layer the
 * pristine visible suite and the hidden suite on top. Agent edits to tests or
 * `package.json` can therefore never influence the score.
 */
export function buildGradeDir(options: GradeDirOptions): void {
    removeTree(options.dir)
    mkdirSync(options.dir, { recursive: true })
    copyTree(options.sandbox, options.dir, { skip: (rel) => rel.startsWith('tests/') || rel === 'instruction.md' })
    copyFileSync(join(options.fixtureDir, 'package.json'), join(options.dir, 'package.json'))
    copyTree(join(options.fixtureDir, 'tests', 'public'), join(options.dir, 'tests', 'public'))
    copyTree(options.task.paths.testsPublic, join(options.dir, 'tests', 'public'))
    copyTree(options.task.paths.testsPrivate, join(options.dir, 'tests', 'private'))
}
