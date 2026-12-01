import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { attemptDir, grepFiles, observedLines, readTrace, relativeTo, toWorkspacePath } from '../trace.ts'

const CWD = 'C:\\Windows\\TEMP\\astra\\T03__r0'

function traceDir(lines: readonly unknown[]): string {
    const root = mkdtempSync(join(tmpdir(), 'astra-trace-'))
    mkdirSync(join(root, 'attempt_1', 'traces'), { recursive: true })
    writeFileSync(
        join(root, 'attempt_1', 'traces', 'trace.jsonl'),
        `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`,
    )
    return root
}

test('绝对路径按沙箱根归一化', () => {
    assert.equal(relativeTo(CWD, `${CWD}\\src\\a.ts`), 'src/a.ts')
    assert.equal(relativeTo(CWD, 'D:\\other\\a.ts'), null)
})

test('相对路径按工作区相对处理', () => {
    assert.equal(toWorkspacePath(CWD, 'src/a.ts'), 'src/a.ts')
    assert.equal(toWorkspacePath(CWD, './src/a.ts'), 'src/a.ts')
    assert.equal(toWorkspacePath(CWD, 'C:\\outside\\a.ts'), null)
})

test('read_file 输出的行号范围可解析', () => {
    const content = ['C:\\x\\a.ts（共 179 行，已截断到第 74 行）', '    50      return 1', '    51  }'].join('\n')
    assert.deepEqual(observedLines(content), { fromLine: 50, toLine: 51 })
    assert.equal(observedLines('没有行号'), null)
})

test('grep 输出提取命中文件', () => {
    const content = ['src/a.ts:12:  const x = 1', 'src/b/c.ts:3:  hit', '-- 2 matches'].join('\n')
    assert.deepEqual(grepFiles(content), ['src/a.ts', 'src/b/c.ts'])
})

test('attemptDir 取最新的 attempt', () => {
    const root = mkdtempSync(join(tmpdir(), 'astra-attempt-'))
    mkdirSync(join(root, 'attempt_1', 'traces'), { recursive: true })
    mkdirSync(join(root, 'attempt_2', 'traces'), { recursive: true })
    writeFileSync(join(root, 'attempt_1', 'traces', 'trace.jsonl'), '{}\n')
    writeFileSync(join(root, 'attempt_2', 'traces', 'trace.jsonl'), '{}\n')
    assert.equal(attemptDir(root), join(root, 'attempt_2'))
})

test('readTrace 提取编辑、读取与工具计数', () => {
    const diff = ['--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,1 +1,1 @@', '-const a = 1', '+const a = 2', ''].join('\n')
    const dir = traceDir([
        { type: 'cwd', seq: 0, data: { cwd: CWD } },
        { type: 'step/start', seq: 1, data: { step: 1 } },
        {
            type: 'tool/call',
            seq: 2,
            data: { step: 1, callId: 'c1', name: 'edit_file', arguments: '{"path":"src/a.ts"}' },
        },
        {
            type: 'tool/result',
            seq: 3,
            data: {
                step: 1,
                name: 'edit_file',
                stateBefore: { path: `${CWD}\\src\\a.ts`, sha256: 'old', size: 11 },
                stateAfter: { path: `${CWD}\\src\\a.ts`, sha256: 'new', size: 11 },
                unifiedDiff: diff,
            },
        },
        {
            type: 'tool/call',
            seq: 4,
            data: { step: 2, callId: 'c2', name: 'read_file', arguments: '{"path":"src/a.ts","offset":1,"limit":5}' },
        },
        {
            type: 'tool/result',
            seq: 5,
            data: {
                step: 2,
                name: 'read_file',
                message: { role: 'tool', content: 'src/a.ts（共 3 行）\n     1  const a = 2' },
            },
        },
        { type: 'tool/call', seq: 6, data: { step: 3, callId: 'c3', name: 'grep', arguments: '{"pattern":"a"}' } },
        {
            type: 'tool/result',
            seq: 7,
            data: { step: 3, name: 'grep', message: { role: 'tool', content: 'src/a.ts:1:const a = 2' } },
        },
    ])

    const trace = readTrace(dir)
    assert.equal(trace.edits.length, 1)
    assert.equal(trace.edits[0].path, 'src/a.ts')
    assert.equal(trace.edits[0].afterSha, 'new')
    assert.deepEqual(
        trace.reads.map((read) => [read.path, read.fromLine, read.toLine]),
        [['src/a.ts', 1, 1]],
    )
    assert.deepEqual(trace.grepHits, ['src/a.ts'])
    assert.equal(trace.toolCounts.edit_file, 1)
    assert.equal(trace.totalSteps, 1)
})

test('run_terminal 的 fileChanges 逐文件展开为编辑', () => {
    const modified = ['--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,1 +1,1 @@', '-const a = 1', '+const a = 2', ''].join('\n')
    const removed = ['--- a/src/gone.ts', '+++ b/src/gone.ts', '@@ -1,1 +0,0 @@', '-export const gone = 1', ''].join('\n')
    const dir = traceDir([
        { type: 'cwd', seq: 0, data: { cwd: CWD } },
        {
            type: 'tool/result',
            seq: 1,
            data: {
                step: 1,
                name: 'run_terminal',
                fileChanges: [
                    {
                        stateBefore: { path: `${CWD}\\src\\a.ts`, sha256: 'old', size: 12 },
                        stateAfter: { path: `${CWD}\\src\\a.ts`, sha256: 'new', size: 12 },
                        unifiedDiff: modified,
                    },
                    {
                        stateBefore: { path: `${CWD}\\src\\gone.ts`, sha256: 'was', size: 20 },
                        stateAfter: null,
                        unifiedDiff: removed,
                    },
                ],
            },
        },
    ])

    const trace = readTrace(dir)
    assert.deepEqual(
        trace.edits.map((edit) => [edit.path, edit.afterSha, edit.deleted === true]),
        [
            ['src/a.ts', 'new', false],
            ['src/gone.ts', '', true],
        ],
    )
})
