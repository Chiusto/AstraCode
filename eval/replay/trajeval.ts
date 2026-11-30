import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { inspectPatch } from '../oracle/patch.ts'
import { functionRanges, functionsInRange, innermostFunctions } from './ast.ts'
import type { Hunk } from './files.ts'
import { loadWorkspace } from './files.ts'
import type { Workspace } from './files.ts'
import type { ReplayOutcome, ReplayedStep } from './state.ts'

/** Exclusive failure buckets of the TRAJEVAL cascade (threshold 0.5 on recall). */
export type FailBucket = 'Search-Fail' | 'Read-Fail' | 'Edit-Localization-Fail' | 'Edit-Quality' | 'Unclassified'

export interface StageScore {
    precision: number
    recall: number
    hit: string[]
    observed: string[]
}

export interface TrajectoryEval {
    targetFiles: string[]
    targetFunctions: string[]
    search: StageScore
    read: StageScore
    edit: StageScore
    bucket: FailBucket
    /** False when the run only has a verified prefix, so ratios cover a prefix of the trace. */
    complete: boolean
}

function ratio(hit: number, total: number): number {
    return total === 0 ? 1 : hit / total
}

function score(observed: Iterable<string>, target: readonly string[]): StageScore {
    const seen = [...new Set(observed)].sort()
    const targetSet = new Set(target)
    const hit = seen.filter((name) => targetSet.has(name))
    return {
        precision: ratio(hit.length, seen.length),
        recall: ratio(hit.length, targetSet.size),
        hit,
        observed: seen,
    }
}

/** Reference anchors of a task, resolved against the pristine fixture. */
export function targetAnchors(fixtureDir: string, taskDir: string): { files: string[]; functions: string[] } {
    const patch = readFileSync(join(taskDir, 'solution', 'reference.patch'), 'utf8')
    const parsed = inspectPatch(fixtureDir, patch)
    return { files: [...parsed.files].sort(), functions: [...parsed.functions].sort() }
}

/** File text as it stood just before `seq` (pristine when the edit had not happened yet). */
function textBefore(steps: readonly ReplayedStep[], pristine: Workspace, path: string, seq: number): string | null {
    let text = pristine.files.get(path) ?? null
    for (const step of steps) {
        if (step.edit.seq >= seq) break
        if (step.edit.path === path) text = step.after
    }
    return text
}

/** Files expanded from `list_dir` arguments using the file set the step could see. */
function listedFiles(dirs: readonly string[], workspace: Workspace): string[] {
    const files = [...workspace.files.keys()]
    return dirs.flatMap((dir) => {
        if (dir === '.' || dir === '') return files
        const prefix = dir.endsWith('/') ? dir : `${dir}/`
        return files.filter((file) => file.startsWith(prefix))
    })
}

/** New-side line numbers of every added line in a hunk (deletions fall back to the hunk start). */
function addedLineNumbers(hunk: Hunk): number[] {
    const lines: number[] = []
    let line = hunk.newStart
    for (const entry of hunk.lines) {
        if (entry.type === '+') {
            lines.push(line)
            line++
        } else if (entry.type === ' ') {
            line++
        }
    }
    return lines.length > 0 ? lines : [hunk.newStart]
}

/**
 * TRAJEVAL three-stage alignment for one replayed run.
 *
 * Search works on files; Read and Edit on function names, all resolved with the
 * same detector the Oracle uses for $H^*$, so the two sides never disagree on
 * what "the target function" is. An edit is attributed to the innermost function
 * enclosing its added lines, otherwise a callback would steal credit from the
 * function the model actually changed.
 */
export function evaluateTrace(outcome: ReplayOutcome, taskDir: string): TrajectoryEval {
    const anchors = targetAnchors(outcome.fixtureDir, taskDir)
    const pristine = loadWorkspace(outcome.fixtureDir)
    const finalWorkspace = outcome.workspace

    const touched = new Set<string>()
    for (const read of outcome.trace.reads) touched.add(read.path)
    for (const step of outcome.steps) touched.add(step.edit.path)
    for (const hit of outcome.trace.grepHits) if (finalWorkspace.files.has(hit)) touched.add(hit)
    for (const file of listedFiles(outcome.trace.listed, pristine)) touched.add(file)

    const readFunctions: string[] = []
    for (const read of outcome.trace.reads) {
        const text = textBefore(outcome.steps, pristine, read.path, read.seq)
        if (text === null) continue
        const lines = text.split('\n')
        for (const fn of functionsInRange(functionRanges(lines), read.fromLine, read.toLine)) readFunctions.push(fn)
    }

    const editFunctions: string[] = []
    for (const step of outcome.steps) {
        const lines = step.after.split('\n')
        const ranges = functionRanges(lines)
        for (const hunk of step.hunks) {
            for (const fn of innermostFunctions(ranges, addedLineNumbers(hunk))) editFunctions.push(fn)
        }
    }

    const search = score(touched, anchors.files)
    const read = score(readFunctions, anchors.functions)
    const edit = score(editFunctions, anchors.functions)

    let bucket: FailBucket = 'Unclassified'
    if (outcome.complete) {
        if (search.recall < 0.5) bucket = 'Search-Fail'
        else if (read.recall < 0.5) bucket = 'Read-Fail'
        else if (edit.recall < 0.5) bucket = 'Edit-Localization-Fail'
        else bucket = 'Edit-Quality'
    }

    return {
        targetFiles: anchors.files,
        targetFunctions: anchors.functions,
        search,
        read,
        edit,
        bucket,
        complete: outcome.complete,
    }
}
