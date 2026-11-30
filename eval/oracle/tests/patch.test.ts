import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { applyPatch, enclosingFunction, inspectPatch } from '../patch.ts'

function workspace(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'astra-patch-'))
    for (const [path, content] of Object.entries(files)) {
        const target = join(root, path)
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, content, 'utf8')
    }
    return root
}

const single = `diff --git a/src/utils/money.ts b/src/utils/money.ts
--- a/src/utils/money.ts
+++ b/src/utils/money.ts
@@ -1,3 +1,3 @@
 export function applyBps(amount: number, bps: number): number {
-    return Math.floor(amount / bps)
+    return Math.round(amount / bps)
 }
`

test('applyPatch 替换目标行并解析出文件与函数', () => {
    const root = workspace({
        'src/utils/money.ts':
            'export function applyBps(amount: number, bps: number): number {\n    return Math.floor(amount / bps)\n}\n',
    })
    const parsed = applyPatch(root, single)
    assert.deepEqual(parsed.files, ['src/utils/money.ts'])
    assert.deepEqual(parsed.functions, ['applyBps'])
    assert.match(readFileSync(join(root, 'src/utils/money.ts'), 'utf8'), /Math\.round/)
})

test('inspectPatch 校验上下文但不写文件', () => {
    const root = workspace({
        'src/utils/money.ts':
            'export function applyBps(amount: number, bps: number): number {\n    return Math.floor(amount / bps)\n}\n',
    })
    const parsed = inspectPatch(root, single)
    assert.deepEqual(parsed.functions, ['applyBps'])
    assert.match(readFileSync(join(root, 'src/utils/money.ts'), 'utf8'), /Math\.floor/)
})

test('上下文不匹配时报告文件与行号', () => {
    const root = workspace({
        'src/utils/money.ts':
            'export function applyBps(amount: number, bps: number): number {\n    return amount + bps\n}\n',
    })
    assert.throws(() => inspectPatch(root, single), /money\.ts:2 上下文不匹配/)
})

test('applyPatch 支持多文件补丁', () => {
    const root = workspace({
        'a.ts': 'const a = 1\n',
        'b.ts': 'const b = 2\n',
    })
    const patch = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -1,1 +1,1 @@
-const a = 1
+const a = 10
diff --git a/b.ts b/b.ts
--- a/b.ts
+++ b/b.ts
@@ -1,1 +1,1 @@
-const b = 2
+const b = 20
`
    const parsed = applyPatch(root, patch)
    assert.deepEqual(parsed.files, ['a.ts', 'b.ts'])
    assert.equal(readFileSync(join(root, 'a.ts'), 'utf8'), 'const a = 10\n')
    assert.equal(readFileSync(join(root, 'b.ts'), 'utf8'), 'const b = 20\n')
})

test('enclosingFunction 忽略控制流关键字并向上查找', () => {
    const lines = ['export function outer() {', '    if (ready) {', '        return 1', '    }', '}']
    assert.equal(enclosingFunction(lines, 3), 'outer')
})
