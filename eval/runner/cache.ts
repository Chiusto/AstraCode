import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hashTree } from './sandbox.ts'
import type { RunRecord, TaskBundle, VersionTuple } from './types.ts'

const RUNNER_DIR = fileURLToPath(new URL('.', import.meta.url))
const ENTRY_FILE = resolve(RUNNER_DIR, '..', 'runner.ts')

export interface CacheEntry {
    schema: 1
    cacheKey: string
    fingerprint: string
    record: RunRecord
}

/** Stable key over (task, run index, version quadruple). */
export function cacheKey(taskId: string, runIdx: number, version: VersionTuple): string {
    const canonical = [taskId, runIdx, version.model, version.promptHash, version.toolsetHash, version.harnessGitCommit]
    return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex')
}

/**
 * Fingerprint of the evaluation suite itself: every runner source file plus the
 * entry point. Touch the grader or the sandbox logic and cached runs are dropped.
 */
export function suiteFingerprint(): string {
    const local = readdirSync(RUNNER_DIR)
        .filter((name) => name.endsWith('.ts'))
        .sort()
        .map((name) => join(RUNNER_DIR, name))
    const files = [...local, ENTRY_FILE]
    const hash = createHash('sha256')
    for (const file of files) {
        hash.update(file.slice(RUNNER_DIR.length))
        hash.update(readFileSync(file))
    }
    return hash.digest('hex')
}

/** Content fingerprint of the fixture and one task, guarding cached runs. */
export function contentFingerprint(fixtureDir: string, task: TaskBundle, maxSteps?: number): string {
    const fixture = {
        src: hashTree(join(fixtureDir, 'src')),
        tests: hashTree(join(fixtureDir, 'tests', 'public')),
        packageJson: hashTree(fixtureDir, ['package.json']),
    }
    const taskFiles = hashTree(task.paths.root)
    return createHash('sha256').update(JSON.stringify({ fixture, taskFiles, maxSteps }), 'utf8').digest('hex')
}

export function runRecordPath(jobDir: string, taskId: string, runIdx: number): string {
    return join(jobDir, 'runs', `${taskId}__r${runIdx}.json`)
}

/**
 * Temp sandbox folder name: stable for one job path (so the prompt hash and the
 * cache key survive a resume) but distinct across jobs that share a basename.
 */
export function jobSlugFor(jobDir: string): string {
    const name = basename(jobDir).replace(/[^A-Za-z0-9._-]/g, '_') || 'job'
    const digest = createHash('sha256').update(jobDir, 'utf8').digest('hex').slice(0, 8)
    return `${name}_${digest}`
}

/** Look up a finished run; a key or fingerprint mismatch is a cache miss. */
export function loadCached(
    jobDir: string,
    taskId: string,
    runIdx: number,
    key: string,
    fingerprint: string,
): RunRecord | null {
    const path = runRecordPath(jobDir, taskId, runIdx)
    if (!existsSync(path)) return null
    try {
        const entry = JSON.parse(readFileSync(path, 'utf8')) as CacheEntry
        if (entry.schema !== 1 || entry.cacheKey !== key || entry.fingerprint !== fingerprint) return null
        return entry.record
    } catch {
        return null
    }
}

export function saveCached(jobDir: string, record: RunRecord, fingerprint: string): void {
    const path = runRecordPath(jobDir, record.taskId, record.runIdx)
    mkdirSync(dirname(path), { recursive: true })
    const entry: CacheEntry = { schema: 1, cacheKey: record.cacheKey, fingerprint, record }
    const temporary = `${path}.tmp`
    writeFileSync(temporary, `${JSON.stringify(entry, null, 2)}\n`, 'utf8')
    renameSync(temporary, path)
}
