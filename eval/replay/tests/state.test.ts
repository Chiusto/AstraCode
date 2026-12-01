import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { sha256 } from '../files.ts'
import { replayTrace } from '../state.ts'

const CWD = 'C:\\Windows\\TEMP\\astra\\T03__r0'

function fixture(initial: string): string {
    const root = mkdtempSync(join(tmpdir(), 'astra-fixture-'))
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src', 'a.ts'), initial, 'utf8')
    return root
}

interface EditSpec {
    seq: number
    step: number
    before: string
    after: string
    /** Override the recorded hash to simulate a shell-side mutation. */
    afterSha?: string
}

function editEvent(spec: EditSpec): unknown {
    const diff = [
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -1,1 +1,1 @@',
        `-${spec.before.trimEnd()}`,
        `+${spec.after.trimEnd()}`,
        '',
    ].join('\n')
    return {
        type: 'tool/result',
        seq: spec.seq,
        data: {
            step: spec.step,
            name: 'edit_file',
            stateBefore: { path: `${CWD}\\src\\a.ts`, sha256: sha256(spec.before), size: spec.before.length },
            stateAfter: {
                path: `${CWD}\\src\\a.ts`,
                sha256: spec.afterSha ?? sha256(spec.after),
                size: spec.after.length,
            },
            unifiedDiff: diff,
        },
    }
}

function runDir(events: readonly unknown[]): string {
    const root = mkdtempSync(join(tmpdir(), 'astra-run-'))
    mkdirSync(join(root, 'attempt_1', 'traces'), { recursive: true })
    const lines = [{ type: 'cwd', seq: 0, data: { cwd: CWD } }, ...events]
    writeFileSync(
        join(root, 'attempt_1', 'traces', 'trace.jsonl'),
        `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`,
    )
    return root
}

test('连续编辑按序重建并逐步自校验', () => {
    const root = fixture('const a = 1\n')
    const run = runDir([
        editEvent({ seq: 1, step: 1, before: 'const a = 1\n', after: 'const a = 2\n' }),
        editEvent({ seq: 2, step: 2, before: 'const a = 2\n', after: 'const a = 3\n' }),
    ])
    const outcome = replayTrace(run, root)
    assert.equal(outcome.complete, true)
    assert.equal(outcome.steps.length, 2)
    assert.equal(outcome.workspace.files.get('src/a.ts'), 'const a = 3\n')
    assert.equal(outcome.steps[0].after, 'const a = 2\n')
})

test('run_terminal 的批量 fileChanges 可完整重建', () => {
    const root = fixture('const a = 1\n')
    const rewrite = ['--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,1 +1,1 @@', '-const a = 1', '+const a = 2', ''].join('\n')
    const created = ['--- a/src/b.ts', '+++ b/src/b.ts', '@@ -0,0 +1,1 @@', '+export const b = 2', ''].join('\n')
    const run = runDir([
        {
            type: 'tool/result',
            seq: 1,
            data: {
                step: 1,
                name: 'run_terminal',
                fileChanges: [
                    {
                        stateBefore: { path: `${CWD}\\src\\a.ts`, sha256: sha256('const a = 1\n'), size: 12 },
                        stateAfter: { path: `${CWD}\\src\\a.ts`, sha256: sha256('const a = 2\n'), size: 12 },
                        unifiedDiff: rewrite,
                    },
                    {
                        stateBefore: null,
                        stateAfter: { path: `${CWD}\\src\\b.ts`, sha256: sha256('export const b = 2\n'), size: 18 },
                        unifiedDiff: created,
                    },
                ],
            },
        },
    ])
    const outcome = replayTrace(run, root)
    assert.equal(outcome.complete, true)
    assert.equal(outcome.steps.length, 2)
    assert.equal(outcome.workspace.files.get('src/a.ts'), 'const a = 2\n')
    assert.equal(outcome.workspace.files.get('src/b.ts'), 'export const b = 2\n')
})

test('脚本按 CRLF 落盘时哈希仍可校验通过', () => {
    const root = fixture('const a = 1\n')
    const run = runDir([
        editEvent({
            seq: 1,
            step: 1,
            before: 'const a = 1\n',
            after: 'const a = 2\n',
            afterSha: sha256('const a = 2\r\n'),
        }),
    ])
    const outcome = replayTrace(run, root)
    assert.equal(outcome.complete, true)
    assert.equal(outcome.workspace.files.get('src/a.ts'), 'const a = 2\n')
})

test('哈希断链时只保留已校验前缀并标记不完整', () => {
    const root = fixture('const a = 1\n')
    const run = runDir([
        editEvent({ seq: 1, step: 1, before: 'const a = 1\n', after: 'const a = 2\n' }),
        editEvent({ seq: 9, step: 4, before: 'const a = 2\n', after: 'const a = 3\n', afterSha: 'deadbeef' }),
    ])
    const outcome = replayTrace(run, root)
    assert.equal(outcome.complete, false)
    assert.equal(outcome.steps.length, 1)
    assert.equal(outcome.drift?.seq, 9)
    assert.equal(outcome.workspace.files.get('src/a.ts'), 'const a = 2\n')
})
