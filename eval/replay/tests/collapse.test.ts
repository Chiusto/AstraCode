import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { detectCollapse } from '../collapse.ts'
import type { Hunk } from '../files.ts'
import type { ReplayOutcome, ReplayedStep } from '../state.ts'
import type { StepGrade } from '../stepgrade.ts'

const HEADER = 'export function target(x: number): number {'
const FOOTER = '}'

function fixture(returnLine: string): string {
    const root = mkdtempSync(join(tmpdir(), 'astra-collapse-'))
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src', 'a.ts'), `${HEADER}\n    ${returnLine}\n${FOOTER}\n`, 'utf8')
    return root
}

function hunkAt(line: number): Hunk {
    return { oldStart: line, oldCount: 1, newStart: line, newCount: 1, lines: [{ type: '+', text: '    return x' }] }
}

function step(index: number, text: string): ReplayedStep {
    return {
        index,
        edit: {
            seq: index + 1,
            step: index + 1,
            tool: 'edit_file',
            path: 'src/a.ts',
            beforeSha: null,
            afterSha: '',
            diff: '',
        },
        hunks: [hunkAt(2)],
        before: null,
        after: text,
        workspace: { files: new Map([['src/a.ts', text]]) },
    }
}

function grade(passed: number, f2pOk: boolean, failed = 0, failedTests: string[] = []): StepGrade {
    return {
        passed,
        failed,
        f2pOk,
        files: { 'tests/private/a.test.ts': { passed, failed, failedTests } },
    }
}

function outcome(root: string, steps: ReplayedStep[]): ReplayOutcome {
    return {
        trace: {
            tracePath: '',
            cwd: '',
            edits: steps.map((item) => item.edit),
            reads: [],
            listed: [],
            grepHits: [],
            toolCounts: {},
            totalSteps: steps.length,
            outside: [],
        },
        fixtureDir: root,
        steps,
        workspace: steps.at(-1)?.workspace ?? { files: new Map() },
        drift: null,
        complete: true,
        workspaceHash: '',
    }
}

const anchors = { files: ['src/a.ts'], functions: ['target'] }

test('目标函数被改回基线时标注 Overwrite', () => {
    const root = fixture('return x')
    const fixed = `${HEADER}\n    return x + 1\n${FOOTER}\n`
    const reverted = `${HEADER}\n    return x\n${FOOTER}\n`
    const steps = [step(0, fixed), step(1, reverted)]
    const report = detectCollapse({
        outcome: outcome(root, steps),
        steps: [grade(3, true), grade(1, false, 1)],
        final: grade(1, false, 1),
        anchors,
        passed: false,
    })
    assert.equal(report.overwrite, true)
    assert.equal(report.primary, 'Overwrite')
})

test('中途通过后回落且未回退基线时标注 Midway Regression', () => {
    const root = fixture('return x')
    const first = `${HEADER}\n    return x + 1\n${FOOTER}\n`
    const second = `${HEADER}\n    return x + 2\n${FOOTER}\n`
    const steps = [step(0, first), step(1, second)]
    const report = detectCollapse({
        outcome: outcome(root, steps),
        steps: [grade(3, true), grade(1, false, 1)],
        final: grade(1, false, 1),
        anchors,
        passed: false,
    })
    assert.equal(report.midwayRegression, true)
    assert.equal(report.overwrite, false)
    assert.equal(report.primary, 'Midway Regression')
})

test('同一函数反复修改且通过数不增时标注 Thrash', () => {
    const root = fixture('return x')
    const text = `${HEADER}\n    return x + 1\n${FOOTER}\n`
    const steps = [step(0, text), step(1, text), step(2, text)]
    const report = detectCollapse({
        outcome: outcome(root, steps),
        steps: [grade(1, false, 1), grade(1, false, 1), grade(1, false, 1)],
        final: grade(1, false, 1),
        anchors,
        passed: false,
    })
    assert.equal(report.thrash, true)
})

test('已通过的轨迹不做崩溃标注', () => {
    const root = fixture('return x')
    const steps = [step(0, `${HEADER}\n    return x + 1\n${FOOTER}\n`)]
    const report = detectCollapse({
        outcome: outcome(root, steps),
        steps: [grade(3, true)],
        final: grade(3, true),
        anchors,
        passed: true,
    })
    assert.equal(report.primary, null)
    assert.equal(report.evidence.length, 0)
})
