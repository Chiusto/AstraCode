import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { gradeWorkspace, normalizeTestPath, parseTap, runTestFile } from '../grade.ts'

const sampleTap = `TAP version 13
# Subtest: alpha
ok 1 - alpha
  ---
  duration_ms: 0.1
  ...
# Subtest: beta
not ok 2 - beta
  ---
  duration_ms: 0.2
  ...
1..2
# tests 2
# suites 0
# pass 1
# fail 1
# cancelled 0
# skipped 0
`

test('parseTap 解析通过数、失败数与失败用例', () => {
    const counts = parseTap(sampleTap, 'tests/public/x.test.ts')
    assert.equal(counts.passed, 1)
    assert.equal(counts.failed, 1)
    assert.deepEqual(counts.failedTests, ['beta'])
})

test('normalizeTestPath 统一反斜杠与前缀', () => {
    assert.equal(normalizeTestPath('.\\tests\\public\\a.test.ts'), 'tests/public/a.test.ts')
    assert.equal(normalizeTestPath('tests/private/b.test.ts'), 'tests/private/b.test.ts')
})

test('runTestFile 读取单文件 TAP 统计', () => {
    const dir = mkdtempSync(join(tmpdir(), 'astra-grade-'))
    mkdirSync(join(dir, 'tests', 'public'), { recursive: true })
    writeFileSync(
        join(dir, 'tests', 'public', 'ok.test.ts'),
        "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('ok', () => { assert.equal(1, 1) })\n",
    )
    const result = runTestFile(dir, 'tests/public/ok.test.ts', 20_000)
    assert.equal(result.exitCode, 0)
    assert.equal(result.passed, 1)
    assert.equal(result.failed, 0)
})

test('gradeWorkspace 将 FAIL_TO_PASS 缺文件视为未达成', () => {
    const dir = mkdtempSync(join(tmpdir(), 'astra-grade-'))
    mkdirSync(join(dir, 'tests', 'public'), { recursive: true })
    mkdirSync(join(dir, 'tests', 'private'), { recursive: true })
    writeFileSync(
        join(dir, 'tests', 'public', 'ok.test.ts'),
        "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('ok', () => { assert.equal(1, 1) })\n",
    )
    const report = gradeWorkspace({
        dir,
        spec: {
            id: 'G1',
            category: 'test',
            difficulty: 'easy',
            maxSteps: 4,
            timeoutSec: 10,
            failToPass: ['tests/private/missing.test.ts'],
            passToPass: ['tests/public/ok.test.ts'],
            forbiddenPaths: [],
        },
        timeoutMs: 20_000,
    })
    assert.equal(report.ok, true)
    assert.deepEqual(report.failedToPass, ['tests/private/missing.test.ts'])
    assert.deepEqual(report.passedToPass, [])
})
