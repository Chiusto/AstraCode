/**
 * Minimal unified-diff applier and symbol extractor for task reference patches.
 *
 * Only what the fixtures need is supported: modifying existing text files with
 * exact context. Everything is deterministic and dependency free, so it behaves
 * the same inside an OS temp directory as inside a checkout.
 *
 * @module @astra/eval/oracle/patch
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

interface HunkLine {
    type: ' ' | '-' | '+'
    text: string
}

interface Hunk {
    oldStart: number
    lines: HunkLine[]
}

interface FilePatch {
    path: string
    hunks: Hunk[]
}

export interface PatchChange {
    path: string
    /** 1-based line numbers in the patched file that were added. */
    addedLines: number[]
    /** Patched content, used for symbol extraction. */
    content: string
}

export interface ParsedPatch {
    /** Files touched by at least one added line. */
    files: string[]
    /** Functions enclosing those added lines. */
    functions: string[]
}

const FILE_HEADER = /^diff --git a\/(.+) b\/(.+)$/
const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@ ?(.*)$/

function stripPrefix(path: string): string {
    return path.replace(/^[ab]\//, '')
}

function parsePatchText(text: string): FilePatch[] {
    const files: FilePatch[] = []
    let current: FilePatch | null = null
    let hunk: Hunk | null = null

    for (const line of text.split('\n')) {
        const fileMatch = FILE_HEADER.exec(line)
        if (fileMatch) {
            current = { path: stripPrefix(fileMatch[2] ?? ''), hunks: [] }
            files.push(current)
            hunk = null
            continue
        }
        const hunkMatch = HUNK_HEADER.exec(line)
        if (hunkMatch && current !== null) {
            hunk = { oldStart: Number(hunkMatch[1]), lines: [] }
            current.hunks.push(hunk)
            continue
        }
        if (hunk === null || line.startsWith('\\')) continue
        const marker = line[0]
        if (marker === ' ' || marker === '-' || marker === '+') {
            hunk.lines.push({ type: marker, text: line.slice(1) })
        }
    }
    return files
}

const FUNCTION_PATTERNS: readonly RegExp[] = [
    /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
    /^\s*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{]+)?\{\s*$/,
]

const NOT_FUNCTION = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function'])

/** Function name declared on this single line, or null. Shared by Oracle anchors and replay. */
export function functionNameAt(line: string): string | null {
    for (const pattern of FUNCTION_PATTERNS) {
        const name = pattern.exec(line)?.[1]
        if (name !== undefined && !NOT_FUNCTION.has(name)) return name
    }
    return null
}

/** Nearest enclosing function name above a 1-based line, or null. */
export function enclosingFunction(lines: readonly string[], lineNumber: number): string | null {
    for (let index = Math.min(lineNumber, lines.length) - 1; index >= 0; index--) {
        const name = functionNameAt(lines[index] ?? '')
        if (name !== null) return name
    }
    return null
}

function buildChanges(base: string, patchText: string): PatchChange[] {
    const files = parsePatchText(patchText)
    if (files.length === 0) throw new Error('补丁为空或格式无法识别')

    return files.map((file) => {
        const path = join(base, file.path)
        if (!existsSync(path)) throw new Error(`补丁目标不存在：${file.path}`)
        const original = readFileSync(path, 'utf8').split('\n')
        const result: string[] = []
        const addedLines: number[] = []
        let position = 0

        for (const hunk of file.hunks) {
            const start = hunk.oldStart - 1
            if (start < position) throw new Error(`${file.path}：hunk 顺序重叠`)
            while (position < start) result.push(original[position++] ?? '')

            for (const line of hunk.lines) {
                if (line.type === '+') {
                    result.push(line.text)
                    addedLines.push(result.length)
                    continue
                }
                const actual = original[position]
                if (actual !== line.text) {
                    throw new Error(
                        `${file.path}:${position + 1} 上下文不匹配：期望 ${JSON.stringify(line.text)}，实际 ${JSON.stringify(actual)}`,
                    )
                }
                if (line.type === ' ') result.push(line.text)
                position++
            }
        }
        while (position < original.length) result.push(original[position++] ?? '')
        return { path: file.path, addedLines, content: result.join('\n') }
    })
}

function summarize(changes: readonly PatchChange[]): ParsedPatch {
    const touched = changes.filter((change) => change.addedLines.length > 0)
    const functions = new Set<string>()
    for (const change of touched) {
        const lines = change.content.split('\n')
        for (const lineNumber of change.addedLines) {
            const name = enclosingFunction(lines, lineNumber)
            if (name !== null) functions.add(name)
        }
    }
    return { files: touched.map((change) => change.path), functions: [...functions].sort() }
}

/** Verify that a patch applies cleanly without writing anything. */
export function inspectPatch(root: string, patchText: string): ParsedPatch {
    return summarize(buildChanges(resolve(root), patchText))
}

/** Apply a patch to `root` and report the touched files and functions. */
export function applyPatch(root: string, patchText: string): ParsedPatch {
    const base = resolve(root)
    const changes = buildChanges(base, patchText)
    for (const change of changes) {
        const path = join(base, change.path)
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, change.content, 'utf8')
    }
    return summarize(changes)
}
