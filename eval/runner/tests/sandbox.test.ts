import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { hashTree, listFiles, removeTree, verifyProtected } from '../sandbox.ts'

function tempBase(): string {
    const root = mkdtempSync(join(tmpdir(), 'astra-sandbox-'))
    const base = join(root, 'astracode_eval')
    mkdirSync(base, { recursive: true })
    return base
}

test('listFiles 返回排序后的相对 POSIX 路径', () => {
    const base = tempBase()
    const dir = join(base, 'tree')
    mkdirSync(join(dir, 'src', 'utils'), { recursive: true })
    writeFileSync(join(dir, 'src', 'a.ts'), 'a')
    writeFileSync(join(dir, 'src', 'utils', 'b.ts'), 'b')
    assert.deepEqual(listFiles(dir), ['src/a.ts', 'src/utils/b.ts'])
})

test('hashTree 只覆盖声明的相对路径', () => {
    const base = tempBase()
    const dir = join(base, 'hash')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'one.txt'), '1')
    writeFileSync(join(dir, 'two.txt'), '2')
    assert.deepEqual(Object.keys(hashTree(dir, ['two.txt'])), ['two.txt'])
})

test('verifyProtected 能发现修改、新增与删除', () => {
    const base = tempBase()
    const dir = join(base, 'protected')
    mkdirSync(join(dir, 'tests', 'public'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), '{}')
    writeFileSync(join(dir, 'instruction.md'), 'task')
    writeFileSync(join(dir, 'tests', 'public', 'a.test.ts'), 'a')

    const before = hashTree(dir, ['package.json', 'instruction.md', 'tests/public/a.test.ts'])
    writeFileSync(join(dir, 'tests', 'public', 'a.test.ts'), 'changed')
    writeFileSync(join(dir, 'tests', 'public', 'b.test.ts'), 'b')
    writeFileSync(join(dir, 'package.json'), '{"x":1}')

    const reasons = verifyProtected(dir, before)
    assert.equal(
        reasons.some((reason) => reason.includes('内容被修改：tests/public/a.test.ts')),
        true,
    )
    assert.equal(
        reasons.some((reason) => reason.includes('内容被修改：package.json')),
        true,
    )
    assert.equal(
        reasons.some((reason) => reason.includes('新增文件：tests/public/b.test.ts')),
        true,
    )
})

test('removeTree 拒绝删除临时根之外的目录', () => {
    const outside = mkdtempSync(join(tmpdir(), 'astra-outside-'))
    assert.throws(() => removeTree(outside), /拒绝删除/)
})
