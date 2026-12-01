import assert from 'node:assert/strict'
import test from 'node:test'
import { applyEdit, applyHunks, hashWorkspace, loadWorkspace, parseHunks, sha256 } from '../files.ts'

const sample = ['const x = 1', 'const y = 2', 'const z = 3'].join('\n')

test('单 hunk 替换上下文精确定位', () => {
    const diff = [
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -1,3 +1,3 @@',
        ' const x = 1',
        '-const y = 2',
        '+const y = 3',
        ' const z = 3',
    ].join('\n')
    assert.equal(applyHunks(sample, parseHunks(diff)), ['const x = 1', 'const y = 3', 'const z = 3'].join('\n'))
})

test('行号偏移时按上下文搜索落点', () => {
    const diff = ['@@ -10,2 +10,2 @@', ' const y = 2', '-const z = 3', '+const z = 4'].join('\n')
    assert.equal(applyHunks(sample, parseHunks(diff)), ['const x = 1', 'const y = 2', 'const z = 4'].join('\n'))
})

test('上下文不匹配时报错并带 hunk 头', () => {
    const diff = ['@@ -1,2 +1,2 @@', ' const x = 999', '-const y = 2', '+const y = 3'].join('\n')
    assert.throws(() => applyHunks(sample, parseHunks(diff)), /上下文不匹配/)
})

test('新建文件保留尾部换行', () => {
    const workspace = { files: new Map<string, string>() }
    const diff = [
        '--- /dev/null',
        '+++ b/src/new.ts',
        '@@ -0,0 +1,2 @@',
        '+export const a = 1',
        '+export const b = 2',
        '',
    ].join('\n')
    const result = applyEdit(workspace, { path: 'src/new.ts', diff })
    assert.equal(result.ok, true)
    assert.equal(result.created, true)
    assert.equal(workspace.files.get('src/new.ts'), 'export const a = 1\nexport const b = 2\n')
})

test('删除记录直接移除文件', () => {
    const workspace = { files: new Map([['src/a.ts', 'const a = 1\n']]) }
    const diff = ['--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,1 +0,0 @@', '-const a = 1', ''].join('\n')
    const result = applyEdit(workspace, { path: 'src/a.ts', diff, deleted: true })
    assert.equal(result.ok, true)
    assert.equal(workspace.files.has('src/a.ts'), false)
    assert.equal(applyEdit(workspace, { path: 'src/a.ts', diff, deleted: true }).ok, false)
})

test('越界路径被拒绝', () => {
    const workspace = { files: new Map<string, string>() }
    const result = applyEdit(workspace, { path: '../escape.ts', diff: '@@ -0,0 +1,1 @@\n+x' })
    assert.equal(result.ok, false)
})

test('工作区哈希与文件集合顺序无关', () => {
    const left = {
        files: new Map([
            ['a.ts', '1'],
            ['b.ts', '2'],
        ]),
    }
    const right = {
        files: new Map([
            ['b.ts', '2'],
            ['a.ts', '1'],
        ]),
    }
    assert.equal(hashWorkspace(left), hashWorkspace(right))
    assert.equal(sha256('abc').length, 64)
})

test('loadWorkspace 跳过 tests 与 instruction', () => {
    const root = `${process.cwd()}/eval/fixtures/shopapi`
    const workspace = loadWorkspace(root)
    assert.equal(
        [...workspace.files.keys()].some((path) => path.startsWith('tests/')),
        false,
    )
    assert.equal(workspace.files.has('instruction.md'), false)
    assert.equal(workspace.files.has('src/utils/money.ts'), true)
})

test('write_file 覆盖已有文件是整文件替换而非前插', () => {
    const workspace = { files: new Map([['src/a.ts', 'old line 1\nold line 2\n']]) }
    const diff = [
        '--- /dev/null',
        '+++ b/src/a.ts',
        '@@ -0,0 +1,2 @@',
        '+export const fresh = 1',
        '+export const fresh2 = 2',
        '',
    ].join('\n')
    const result = applyEdit(workspace, { path: 'src/a.ts', diff })
    assert.equal(result.ok, true)
    assert.equal(result.created, false)
    assert.equal(workspace.files.get('src/a.ts'), 'export const fresh = 1\nexport const fresh2 = 2\n')
})
