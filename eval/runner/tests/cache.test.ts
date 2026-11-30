import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { cacheKey, contentFingerprint, suiteFingerprint } from '../cache.ts'
import { loadTask } from '../task.ts'
import type { VersionTuple } from '../types.ts'

const version: VersionTuple = {
    model: 'm1',
    promptHash: 'p1',
    toolsetHash: 't1',
    harnessGitCommit: 'c1',
}

test('cacheKey 对运行序号与版本四元组敏感', () => {
    const base = cacheKey('T01', 0, version)
    assert.notEqual(base, cacheKey('T01', 1, version))
    assert.notEqual(base, cacheKey('T01', 0, { ...version, model: 'm2' }))
    assert.notEqual(base, cacheKey('T01', 0, { ...version, promptHash: 'p2' }))
    assert.equal(base, cacheKey('T01', 0, { ...version }))
})

function makeTask(root: string): ReturnType<typeof loadTask> {
    const taskDir = join(root, 'T01')
    mkdirSync(join(taskDir, 'tests', 'public'), { recursive: true })
    mkdirSync(join(taskDir, 'tests', 'private'), { recursive: true })
    writeFileSync(join(taskDir, 'task.json'), JSON.stringify({ id: 'T01', fail_to_pass: [], pass_to_pass: [] }), 'utf8')
    writeFileSync(join(taskDir, 'instruction.md'), 'do it', 'utf8')
    writeFileSync(join(taskDir, 'tests', 'public', 'a.test.ts'), 'a', 'utf8')
    writeFileSync(join(taskDir, 'tests', 'private', 'b.test.ts'), 'b', 'utf8')
    return loadTask(taskDir)
}

test('contentFingerprint 随靶场或题目内容变化', () => {
    const root = mkdtempSync(join(tmpdir(), 'astra-cache-'))
    const fixture = join(root, 'fixture')
    mkdirSync(join(fixture, 'src'), { recursive: true })
    mkdirSync(join(fixture, 'tests', 'public'), { recursive: true })
    writeFileSync(join(fixture, 'package.json'), '{}', 'utf8')
    writeFileSync(join(fixture, 'src', 'a.ts'), 'a', 'utf8')
    writeFileSync(join(fixture, 'tests', 'public', 'a.test.ts'), 'a', 'utf8')
    const task = makeTask(root)

    const first = contentFingerprint(fixture, task)
    assert.equal(first, contentFingerprint(fixture, task))
    writeFileSync(join(fixture, 'src', 'a.ts'), 'changed', 'utf8')
    assert.notEqual(first, contentFingerprint(fixture, task))
})

test('suiteFingerprint 在同一份源码上稳定', () => {
    assert.equal(suiteFingerprint(), suiteFingerprint())
    assert.match(suiteFingerprint(), /^[0-9a-f]{64}$/)
})

test('contentFingerprint 把步数覆盖计入，避免不同预算误命中缓存', () => {
    const root = mkdtempSync(join(tmpdir(), 'astra-cache-'))
    const fixture = join(root, 'fixture')
    mkdirSync(join(fixture, 'src'), { recursive: true })
    mkdirSync(join(fixture, 'tests', 'public'), { recursive: true })
    writeFileSync(join(fixture, 'package.json'), '{}', 'utf8')
    writeFileSync(join(fixture, 'src', 'a.ts'), 'a', 'utf8')
    writeFileSync(join(fixture, 'tests', 'public', 'a.test.ts'), 'a', 'utf8')
    const task = makeTask(root)

    assert.equal(contentFingerprint(fixture, task, 10), contentFingerprint(fixture, task, 10))
    assert.notEqual(contentFingerprint(fixture, task, 10), contentFingerprint(fixture, task, 12))
    assert.notEqual(contentFingerprint(fixture, task), contentFingerprint(fixture, task, 10))
})
