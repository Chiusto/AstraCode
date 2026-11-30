import { functionNameAt } from '../oracle/patch.ts'

/** A function body as a 1-based inclusive line range. Ranges may nest. */
export interface FunctionRange {
    name: string
    start: number
    end: number
}

/** Drop line comments and string/template contents so braces inside them do not count. */
function codeOnly(line: string): string {
    return line
        .replace(/\/\/.*$/, '')
        .replace(/'(?:[^'\\]|\\.)*'/g, "''")
        .replace(/"(?:[^"\\]|\\.)*"/g, '""')
        .replace(/`(?:[^`\\]|\\.)*`/g, '``')
}

/** Line index where the body opened on `startLine` closes, or null for expression bodies. */
function bodyEnd(lines: readonly string[], startLine: number, fromColumn: number): number | null {
    const first = codeOnly(lines[startLine] ?? '').indexOf('{', fromColumn)
    if (first < 0) return null
    let depth = 0
    for (let index = startLine; index < lines.length; index++) {
        const text = codeOnly(lines[index] ?? '')
        for (let column = index === startLine ? first : 0; column < text.length; column++) {
            const char = text[column]
            if (char === '{') depth++
            else if (char === '}') {
                depth--
                if (depth === 0) return index + 1
            }
        }
    }
    return lines.length
}

/**
 * Function ranges of a TypeScript file, in file order, brace-matched so a
 * callback declared inside a body does not silently truncate its enclosing
 * function. Nested ranges are kept: callers pick the innermost one they need.
 */
export function functionRanges(lines: readonly string[]): FunctionRange[] {
    const ranges: FunctionRange[] = []
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index] ?? ''
        const name = functionNameAt(line)
        if (name === null) continue
        const column = line.indexOf(name)
        const end = bodyEnd(lines, index, Math.max(0, column)) ?? index + 1
        ranges.push({ name, start: index + 1, end })
    }
    return ranges
}

/** Names of functions whose body intersects the inclusive 1-based range. */
export function functionsInRange(ranges: readonly FunctionRange[], fromLine: number, toLine: number): string[] {
    const hit = ranges.filter((range) => range.start <= toLine && range.end >= fromLine).map((range) => range.name)
    return [...new Set(hit)]
}

/** Innermost function containing `line` (smallest span), or null. */
export function innermostFunction(ranges: readonly FunctionRange[], line: number): FunctionRange | null {
    let best: FunctionRange | null = null
    for (const range of ranges) {
        if (line < range.start || line > range.end) continue
        if (best === null || range.end - range.start < best.end - best.start) best = range
    }
    return best
}

/** Names of the innermost functions enclosing any of the given lines. */
export function innermostFunctions(ranges: readonly FunctionRange[], lines: readonly number[]): string[] {
    const names = new Set<string>()
    for (const line of lines) {
        const hit = innermostFunction(ranges, line)
        if (hit !== null) names.add(hit.name)
    }
    return [...names]
}

/** Names of every function declared in the file. */
export function allFunctions(lines: readonly string[]): string[] {
    return [...new Set(functionRanges(lines).map((range) => range.name))]
}

/** Text of the innermost function containing `line`, or null. */
export function functionTextAt(lines: readonly string[], line: number): string | null {
    const ranges = functionRanges(lines)
    const hit = innermostFunction(ranges, line)
    if (hit === null) return null
    return lines.slice(hit.start - 1, hit.end).join('\n')
}

/** Text of a named function body, or null when the file does not declare it. */
export function functionTextByName(lines: readonly string[], name: string): string | null {
    const range = functionRanges(lines).find((candidate) => candidate.name === name)
    if (range === undefined) return null
    return lines.slice(range.start - 1, range.end).join('\n')
}
