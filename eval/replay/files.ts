import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { listFiles } from '../runner/sandbox.ts'

/** A reconstructed workspace: workspace-relative path -> file text. */
export interface Workspace {
    files: Map<string, string>
}

export interface HunkLine {
    type: ' ' | '-' | '+'
    text: string
}

export interface Hunk {
    oldStart: number
    oldCount: number
    newStart: number
    newCount: number
    lines: HunkLine[]
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

export function sha256(text: string): string {
    return createHash('sha256').update(text).digest('hex')
}

/** Text files that make up the agent-visible workspace (tests are layered in later). */
export function loadWorkspace(root: string): Workspace {
    const base = resolve(root)
    const files = new Map<string, string>()
    for (const rel of listFiles(base)) {
        if (rel.startsWith('tests/') || rel === 'instruction.md') continue
        const path = join(base, rel)
        try {
            files.set(rel, readFileSync(path, 'utf8'))
        } catch {
            // Binary or unreadable files never participate in a code edit.
        }
    }
    return { files }
}

export function cloneWorkspace(workspace: Workspace): Workspace {
    return { files: new Map(workspace.files) }
}

export function parseHunks(diff: string): Hunk[] {
    const hunks: Hunk[] = []
    let current: Hunk | null = null
    for (const line of diff.split('\n')) {
        const header = HUNK_HEADER.exec(line)
        if (header !== null) {
            current = {
                oldStart: Number(header[1]),
                oldCount: header[2] === undefined ? 1 : Number(header[2]),
                newStart: Number(header[3]),
                newCount: header[4] === undefined ? 1 : Number(header[4]),
                lines: [],
            }
            hunks.push(current)
            continue
        }
        if (current === null) continue
        if (line.startsWith('\\')) continue
        if (line.startsWith('--- ') || line.startsWith('+++ ')) continue
        const marker = line[0]
        if (marker === ' ' || marker === '-' || marker === '+')
            current.lines.push({ type: marker, text: line.slice(1) })
    }
    return hunks
}

/** Index where `expected` sits if the block matches there, else the first match nearby. */
function locate(lines: readonly string[], block: readonly string[], expected: number): number {
    const matches = (at: number): boolean => {
        if (at < 0 || at + block.length > lines.length) return false
        for (let i = 0; i < block.length; i++) if (lines[at + i] !== block[i]) return false
        return true
    }
    if (matches(expected)) return expected
    for (let delta = 1; delta <= Math.max(64, lines.length); delta++) {
        if (matches(expected - delta)) return expected - delta
        if (matches(expected + delta)) return expected + delta
    }
    return -1
}

/** Apply a unified diff to `text`. Throws with the failing hunk header when context drifts. */
export function applyHunks(text: string, hunks: readonly Hunk[]): string {
    const lines = text === '' ? [] : text.split('\n')
    let offset = 0
    for (const hunk of hunks) {
        const oldLines = hunk.lines.filter((line) => line.type !== '+').map((line) => line.text)
        const newLines = hunk.lines.filter((line) => line.type !== '-').map((line) => line.text)
        const expected = Math.max(0, hunk.oldStart - 1 + offset)
        const at = locate(lines, oldLines, Math.min(expected, lines.length))
        if (at < 0) {
            throw new Error(`上下文不匹配：@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`)
        }
        lines.splice(at, oldLines.length, ...newLines)
        offset += newLines.length - oldLines.length
    }
    return lines.join('\n')
}

export interface ApplyResult {
    path: string
    ok: boolean
    reason?: string
    /** True when the edit created a file the replay had never seen. */
    created?: boolean
}

/** `write_file` emits a whole-file diff from /dev/null, even when it overwrites an existing file. */
export function isFullReplacement(diff: string): boolean {
    const hunks = parseHunks(diff)
    return hunks.length === 1 && hunks[0].oldStart === 0 && hunks[0].oldCount === 0
}

/** Apply one recorded edit in place; the workspace is left untouched on failure. */
export function applyEdit(
    workspace: Workspace,
    edit: { path: string; diff: string; deleted?: boolean },
): ApplyResult {
    if (edit.path.startsWith('..') || edit.path.includes('/../')) {
        return { path: edit.path, ok: false, reason: '路径越界' }
    }
    // A deleted file has no post-state; the diff only documents the removal.
    if (edit.deleted === true) {
        if (!workspace.files.has(edit.path)) return { path: edit.path, ok: false, reason: '删除目标不存在' }
        workspace.files.delete(edit.path)
        return { path: edit.path, ok: true }
    }
    const current = workspace.files.get(edit.path)
    const created = current === undefined
    const replacement = isFullReplacement(edit.diff)
    try {
        // A whole-file rewrite must discard the old text, not prepend to it.
        const applied = applyHunks(replacement ? '' : (current ?? ''), parseHunks(edit.diff))
        // A full rewrite has no context line to carry the trailing newline, so the
        // diff prints the newline but never as content.
        const next = replacement && edit.diff.endsWith('\n') && !applied.endsWith('\n') ? `${applied}\n` : applied
        workspace.files.set(edit.path, next)
        return { path: edit.path, ok: true, created }
    } catch (error) {
        return { path: edit.path, ok: false, reason: error instanceof Error ? error.message : String(error) }
    }
}

/** Rebuild an empty `src/`-style tree from a workspace (used to grade a step). */
export function materialize(workspace: Workspace, dir: string): void {
    for (const [rel, content] of workspace.files) {
        const path = join(dir, rel)
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, content, 'utf8')
    }
}

/** Full-tree hash of a workspace, sorted so the value is stable. */
export function hashWorkspace(workspace: Workspace): string {
    const hash = createHash('sha256')
    for (const rel of [...workspace.files.keys()].sort()) {
        hash.update(`${rel}\u0000${sha256(workspace.files.get(rel) ?? '')}\n`)
    }
    return hash.digest('hex')
}

export function hasFile(workspace: Workspace, rel: string): boolean {
    return workspace.files.has(rel)
}

export function readWorkspaceFile(workspace: Workspace, rel: string): string | null {
    const value = workspace.files.get(rel)
    return value === undefined ? null : value
}

export function assertWritable(root: string): void {
    if (!existsSync(root)) mkdirSync(root, { recursive: true })
}
