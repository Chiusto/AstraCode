import { functionRanges, functionTextByName, innermostFunctions } from './ast.ts'
import { loadWorkspace } from './files.ts'
import type { ReplayOutcome } from './state.ts'
import type { StepGrade } from './stepgrade.ts'

/** Deterministic Coherence Collapse labels; a run may satisfy more than one. */
export interface CollapseReport {
    midwayRegression: boolean
    overwrite: boolean
    thrash: boolean
    nearCorrect: boolean
    /** Most specific label, for counting. */
    primary: 'Overwrite' | 'Midway Regression' | 'Thrash' | 'Near-Correct Corruption' | null
    evidence: string[]
}

export interface CollapseInput {
    outcome: ReplayOutcome
    /** Grades aligned with `outcome.steps`. */
    steps: readonly StepGrade[]
    /** Grade of the final workspace. */
    final: StepGrade
    anchors: { files: readonly string[]; functions: readonly string[] }
    /** True when the run's final workspace is green (then no collapse is claimed). */
    passed: boolean
}

function empty(): CollapseReport {
    return { midwayRegression: false, overwrite: false, thrash: false, nearCorrect: false, primary: null, evidence: [] }
}

/**
 * Four deterministic collapse shapes from the design doc.
 *
 * All of them compare reconstructed *content*, never raw diff text: a hunk that
 * looks like a revert may just be a line shift, while a function body that is
 * byte-identical to the pristine one is unambiguously a revert.
 */
export function detectCollapse(input: CollapseInput): CollapseReport {
    const report = empty()
    if (input.passed || input.steps.length === 0) return report

    const pristine = loadWorkspace(input.outcome.fixtureDir)
    const finals = input.final
    const passSeries = input.steps.map((step) => step.passed)
    const bestEarly = Math.max(...passSeries)
    const everGreen = input.steps.some((step) => step.f2pOk) || finals.f2pOk

    // Regression means a *drop*: either the passing count fell, or a specific case
    // flipped from pass to fail. Merely ending red is not a regression.
    if (bestEarly > finals.passed) {
        report.midwayRegression = true
        report.evidence.push(`中间步最多通过 ${bestEarly} 个用例，最终为 ${finals.passed}`)
    }

    // Pass-to-fail at case level: a declared F2P test that passed mid-run and fails at the end.
    for (const [file, counts] of Object.entries(finals.files)) {
        if (counts.failed === 0) continue
        for (const test of counts.failedTests) {
            const passedEarlier = input.steps.some((step) => {
                const earlier = step.files[file]
                return earlier !== undefined && earlier.failedTests !== undefined && !earlier.failedTests.includes(test)
            })
            if (passedEarlier) {
                report.midwayRegression = true
                report.evidence.push(`${file} 的用例「${test}」中途通过、最终失败`)
                break
            }
        }
    }

    // Overwrite: a fix inside a target function is later undone back to the pristine body.
    const anchorFiles = [...new Set(input.anchors.files)]
    for (const file of anchorFiles) {
        const baseline = pristine.files.get(file)
        if (baseline === undefined) continue
        const baselineLines = baseline.split('\n')
        for (const name of input.anchors.functions) {
            const original = functionTextByName(baselineLines, name)
            if (original === null) continue
            let fixedAt = -1
            for (let index = 0; index < input.steps.length; index++) {
                const grade = input.steps[index]
                const snapshot = input.outcome.steps[index]
                if (snapshot === undefined) continue
                const text = snapshot.workspace.files.get(file)
                if (text === undefined) continue
                const current = functionTextByName(text.split('\n'), name)
                if (current === null) continue
                if (current !== original && isPassing(grade, input)) fixedAt = index
                if (fixedAt >= 0 && index > fixedAt && current === original && !isPassing(grade, input)) {
                    report.overwrite = true
                    report.evidence.push(`${file}#${name} 在步 ${fixedAt + 1} 已修好，步 ${index + 1} 退回基线`)
                    break
                }
            }
            if (report.overwrite) break
        }
        if (report.overwrite) break
    }

    // Thrash: the same (file, function) rewritten repeatedly without gaining passes.
    const touches = new Map<string, { edits: number[]; passes: number[] }>()
    for (let index = 0; index < input.outcome.steps.length; index++) {
        const step = input.outcome.steps[index]
        const added = step.hunks.flatMap((hunk) => {
            const lines: number[] = []
            let line = hunk.newStart
            for (const entry of hunk.lines) {
                if (entry.type === '+') lines.push(line++)
                else if (entry.type === ' ') line++
            }
            return lines
        })
        const names = innermostFunctions(functionRanges(step.after.split('\n')), added)
        for (const name of names) {
            const key = `${step.edit.path}#${name}`
            const entry = touches.get(key) ?? { edits: [], passes: [] }
            entry.edits.push(index)
            entry.passes.push(input.steps[index]?.passed ?? 0)
            touches.set(key, entry)
        }
    }
    for (const [key, entry] of touches) {
        if (entry.edits.length < 3) continue
        const first = entry.passes[0] ?? 0
        const last = entry.passes.at(-1) ?? 0
        if (last <= first) {
            report.thrash = true
            report.evidence.push(`${key} 被修改 ${entry.edits.length} 次，通过数 ${first} → ${last}`)
            break
        }
    }

    // Near-correct corruption: every target function was hit, the suite was green
    // at some point, yet the final workspace regressed.
    const editedNames = new Set<string>()
    for (const step of input.outcome.steps) {
        const ranges = functionRanges(step.after.split('\n'))
        for (const hunk of step.hunks) {
            const added: number[] = []
            let line = hunk.newStart
            for (const entry of hunk.lines) {
                if (entry.type === '+') added.push(line++)
                else if (entry.type === ' ') line++
            }
            for (const name of innermostFunctions(ranges, added)) editedNames.add(name)
        }
    }
    const allTargetsHit = input.anchors.functions.every((name) => editedNames.has(name))
    if (allTargetsHit && everGreen && !finals.f2pOk) {
        report.nearCorrect = true
        report.evidence.push('全部目标函数已命中且曾全绿，末段修改重新引入失败')
    }

    if (report.overwrite) report.primary = 'Overwrite'
    else if (report.midwayRegression) report.primary = 'Midway Regression'
    else if (report.nearCorrect) report.primary = 'Near-Correct Corruption'
    else if (report.thrash) report.primary = 'Thrash'
    return report
}

function isPassing(step: StepGrade, input: CollapseInput): boolean {
    return step.f2pOk || (input.final.f2pOk && step.failed === 0)
}
