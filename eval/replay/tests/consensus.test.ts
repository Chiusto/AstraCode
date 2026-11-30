import assert from 'node:assert/strict'
import test from 'node:test'
import type { TaskBundle } from '../../runner/types.ts'
import { consensusFor } from '../consensus.ts'
import type { StepGrade } from '../stepgrade.ts'

function task(): TaskBundle {
    return {
        spec: {
            id: 'T99',
            category: 'unit',
            difficulty: 'easy',
            maxSteps: 10,
            timeoutSec: 60,
            failToPass: ['tests/private/a.test.ts'],
            passToPass: ['tests/public/b.test.ts'],
            forbiddenPaths: ['tests/'],
        },
        paths: { root: '', taskJson: '', instruction: '', testsPublic: '', testsPrivate: '' },
    }
}

function grade(f2pOk: boolean, failedTests: string[] = []): StepGrade {
    return {
        passed: f2pOk ? 4 : 3,
        failed: f2pOk ? 0 : 1,
        f2pOk,
        files: { 'tests/private/a.test.ts': { passed: 4, failed: f2pOk ? 0 : 1, failedTests } },
    }
}

test('至少一次采样通过即覆盖该文件', () => {
    const result = consensusFor('T99', task(), [grade(true), grade(false, ['refund']), grade(false, ['refund'])])
    assert.equal(result.upperBoundGreen, true)
    assert.equal(result.greenRuns, 1)
    assert.deepEqual(result.declared, ['tests/private/a.test.ts'])
    assert.deepEqual(result.uncovered, ['tests/public/b.test.ts'])
    assert.equal(result.kind, 'offline_oracle_upper_bound')
})

test('所有采样都失败时上界不可覆盖', () => {
    const result = consensusFor('T99', task(), [grade(false, ['refund']), grade(false, ['refund'])])
    assert.equal(result.upperBoundGreen, false)
    assert.equal(result.greenRuns, 0)
    assert.equal(result.unionFiles['tests/private/a.test.ts'], false)
})
