import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** One structured file mutation recorded by the harness, with its unified diff. */
export interface TraceEdit {
    seq: number
    step: number
    tool: string
    /** Workspace-relative path, forward slashes. */
    path: string
    beforeSha: string | null
    /** Empty when the command deleted the file. */
    afterSha: string
    diff: string
    /** Set when the recorded change removed the file instead of rewriting it. */
    deleted?: boolean
}

/** A `read_file` call reduced to the line range the model actually observed. */
export interface TraceRead {
    seq: number
    step: number
    path: string
    fromLine: number
    toLine: number
}

export interface TraceSummary {
    tracePath: string
    cwd: string
    edits: TraceEdit[]
    reads: TraceRead[]
    /** Directories passed to `list_dir`, workspace-relative. */
    listed: string[]
    /** Files named by `grep`/`search` hits. */
    grepHits: string[]
    toolCounts: Record<string, number>
    totalSteps: number
    /** Paths outside the sandbox that the harness reported anyway. */
    outside: string[]
}

interface RawEvent {
    type?: unknown
    seq?: unknown
    data?: Record<string, unknown>
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function text(value: unknown): string | null {
    return typeof value === 'string' ? value : null
}

function num(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Latest `attempt_N` directory of a run, or the run directory itself. */
export function attemptDir(runDir: string): string {
    if (!existsSync(runDir)) throw new Error(`run 目录不存在：${runDir}`)
    if (existsSync(join(runDir, 'traces', 'trace.jsonl'))) return runDir
    const attempts = readdirSync(runDir)
        .filter((name) => /^attempt_\d+$/.test(name))
        .map((name) => ({ name, rank: Number(name.slice('attempt_'.length)) }))
        .sort((left, right) => left.rank - right.rank)
    const last = attempts.at(-1)
    if (last === undefined) throw new Error(`run 目录里没有 trace.jsonl 或 attempt_N：${runDir}`)
    return join(runDir, last.name)
}

/** Convert an absolute harness path into a workspace-relative one. */
export function relativeTo(cwd: string, absolute: string): string | null {
    const path = absolute.replace(/\\/g, '/')
    const root = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
    if (path === root) return ''
    if (!path.startsWith(`${root}/`)) return null
    return path.slice(root.length + 1)
}

/**
 * Tool arguments may carry either an absolute sandbox path (`stateAfter.path`)
 * or a workspace-relative one (`read_file` arguments), so both are accepted.
 */
export function toWorkspacePath(cwd: string, raw: string): string | null {
    const path = raw.replace(/\\/g, '/')
    if (/^[A-Za-z]:\//.test(path) || path.startsWith('/')) return relativeTo(cwd, path)
    return path.replace(/^\.\//, '')
}

/** Line numbers printed by `read_file` (format: `   12\t<code>`). */
export function observedLines(content: string): { fromLine: number; toLine: number } | null {
    let min = Number.POSITIVE_INFINITY
    let max = 0
    for (const line of content.split('\n')) {
        const match = /^\s*(\d+)\s{2,}\S/.exec(line)
        if (match === null) continue
        const value = Number(match[1])
        if (!Number.isFinite(value)) continue
        min = Math.min(min, value)
        max = Math.max(max, value)
    }
    return max > 0 ? { fromLine: min, toLine: max } : null
}

/** Files named by `grep` output lines shaped like `src/a.ts:12:...`. */
export function grepFiles(content: string): string[] {
    const found: string[] = []
    for (const line of content.split('\n')) {
        const match = /^([\w./@-]+\.[cm]?[jt]sx?):(\d+):/.exec(line.trim())
        if (match !== null) found.push(match[1])
    }
    return found
}

/**
 * Read `trace.jsonl` of one attempt and keep only what replay needs:
 * structured edits (with diffs), observed reads, listings and search hits.
 */
export function readTrace(runDir: string): TraceSummary {
    const dir = attemptDir(runDir)
    const tracePath = join(dir, 'traces', 'trace.jsonl')
    const raw = readFileSync(tracePath, 'utf8')
    const events: RawEvent[] = []
    for (const line of raw.split('\n')) {
        if (line.trim() === '') continue
        try {
            events.push(JSON.parse(line) as RawEvent)
        } catch {
            // A truncated tail line must not abort replay: earlier events still reconstruct state.
        }
    }

    let cwd = ''
    for (const event of events) {
        if (event.type !== 'cwd') continue
        const data = asRecord(event.data)
        cwd = text(data?.cwd) ?? ''
        break
    }
    if (cwd === '') throw new Error(`trace 缺少 cwd 事件：${tracePath}`)

    const edits: TraceEdit[] = []
    const reads: TraceRead[] = []
    const listed: string[] = []
    const grepHits: string[] = []
    const outside: string[] = []
    const toolCounts: Record<string, number> = {}
    const calls = new Map<string, { step: number; name: string; args: Record<string, unknown> }>()
    let totalSteps = 0

    for (const event of events) {
        const data = asRecord(event.data)
        if (data === null) continue
        if (event.type === 'step/start') totalSteps++

        if (event.type === 'tool/call') {
            const name = text(data.name) ?? 'unknown'
            toolCounts[name] = (toolCounts[name] ?? 0) + 1
            const callId = text(data.callId)
            let args: Record<string, unknown> = {}
            const rawArgs = text(data.arguments)
            if (rawArgs !== null) {
                try {
                    args = asRecord(JSON.parse(rawArgs)) ?? {}
                } catch {
                    args = {}
                }
            }
            if (callId !== null) calls.set(callId, { step: num(data.step) ?? 0, name, args })
            if (name === 'list_dir') {
                const path = text(args.path)
                const rel = path === null ? null : toWorkspacePath(cwd, path)
                if (rel !== null) listed.push(rel === '' ? '.' : rel)
            }
            continue
        }

        if (event.type !== 'tool/result') continue
        const name = text(data.name) ?? 'unknown'
        const message = asRecord(data.message)
        const content = text(message?.content) ?? ''
        const after = asRecord(data.stateAfter)
        const before = asRecord(data.stateBefore)
        const seq = num(event.seq) ?? 0
        const step = num(data.step) ?? 0

        // A shell command reports every file it touched in one batch; each entry
        // becomes an independent edit so replay never sees a silent write.
        const batch = Array.isArray(data.fileChanges) ? data.fileChanges : null
        if (batch !== null) {
            for (const raw of batch) {
                const change = asRecord(raw)
                if (change === null) continue
                const afterState = asRecord(change.stateAfter)
                const beforeState = asRecord(change.stateBefore)
                const diff = text(change.unifiedDiff)
                const absolute = text(afterState?.path) ?? text(beforeState?.path)
                if (diff === null || absolute === null) continue
                const rel = relativeTo(cwd, absolute)
                if (rel === null) {
                    outside.push(absolute)
                    continue
                }
                edits.push({
                    seq,
                    step,
                    tool: name,
                    path: rel,
                    beforeSha: text(beforeState?.sha256),
                    afterSha: afterState === null ? '' : text(afterState.sha256) ?? '',
                    diff,
                    ...afterState === null ? { deleted: true } : {},
                })
            }
            continue
        }

        if (after !== null) {
            const absolute = text(after.path)
            const rel = absolute === null ? null : relativeTo(cwd, absolute)
            const diff = text(data.unifiedDiff)
            if (rel === null) {
                if (absolute !== null) outside.push(absolute)
            } else if (diff !== null) {
                edits.push({
                    seq,
                    step,
                    tool: name,
                    path: rel,
                    beforeSha: text(before?.sha256),
                    afterSha: text(after.sha256) ?? '',
                    diff,
                })
            }
            continue
        }

        if (name === 'read_file') {
            const call = [...calls.values()].find((entry) => entry.name === 'read_file' && entry.step === step)
            const path = call === undefined ? null : text(call.args.path)
            const rel = path === null ? null : toWorkspacePath(cwd, path)
            const range = observedLines(content)
            if (rel !== null && range !== null) reads.push({ seq, step, path: rel, ...range })
            continue
        }

        if (name === 'grep' || name === 'search' || name === 'grep_search') {
            for (const hit of grepFiles(content)) {
                const rel = toWorkspacePath(cwd, hit) ?? hit
                if (!rel.startsWith('..')) grepHits.push(rel)
            }
        }
    }

    return { tracePath, cwd, edits, reads, listed, grepHits, toolCounts, totalSteps, outside }
}
