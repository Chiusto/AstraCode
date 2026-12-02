/**
 * Rollback state machine decisions, driven by a fake store so no filesystem is
 * touched. The contract under test: only exit codes matter, and the quotas hold.
 * @module @astra/checkpoint/test/controller
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WorkspaceCheckpointController } from '../src/controller.ts'
import type { ObservedToolResult, StepObservation } from '../src/controller.ts'
import type { CheckpointManifest, WorkspaceStore } from '../src/store.ts'
import type { CheckpointPolicy } from '../src/types.ts'

class FakeStore {
  readonly saves: { seq: number; mode: string; reason: string }[] = []
  restores = 0

  save(input: { seq: number; mode: 'visible_test' | 'random'; reason: 'tests-green' | 'random-interval' }): CheckpointManifest {
    this.saves.push(input)
    return {
      id: `ck-${String(input.seq).padStart(6, '0')}`,
      seq: input.seq,
      createdAt: '2026-01-01T00:00:00.000Z',
      mode: input.mode,
      reason: input.reason,
      entries: [],
      bytes: 0,
      skipped: [],
    }
  }

  restore(): { restored: number; removed: number } {
    this.restores += 1
    return { restored: 3, removed: 2 }
  }
}

function build(store: FakeStore, overrides: Partial<CheckpointPolicy> = {}): WorkspaceCheckpointController {
  return new WorkspaceCheckpointController({
    store: store as unknown as WorkspaceStore,
    policy: {
      mode: 'visible_test',
      maxRollbacks: 2,
      failureThreshold: 2,
      editInterval: 2,
      maxSteps: 18,
      ...overrides,
    },
  })
}

const green: ObservedToolResult = { name: 'run_tests', isError: false, exitCode: 0, wroteFiles: false }
const red: ObservedToolResult = { name: 'run_tests', isError: true, exitCode: 1, wroteFiles: false }
const edit: ObservedToolResult = { name: 'write_file', isError: false, wroteFiles: true }

function after(step: number, results: ObservedToolResult[], maxSteps = 18): StepObservation {
  return { seq: step + 100, turn: 1, step, maxSteps, results }
}

test('visible_test：测试全绿才存档', () => {
  const store = new FakeStore()
  const controller = build(store)

  assert.equal(controller.afterToolBatch(after(1, [edit])).kind, 'none')
  const action = controller.afterToolBatch(after(2, [green]))
  assert.equal(action.kind, 'save')
  assert.equal(controller.summary().saved, 1)
})

test('连续两次测试失败触发回滚，回滚后计数清零', () => {
  const store = new FakeStore()
  const controller = build(store)
  controller.afterToolBatch(after(1, [green]))

  assert.equal(controller.afterToolBatch(after(2, [red])).kind, 'none')
  const action = controller.afterToolBatch(after(3, [red]))
  assert.equal(action.kind, 'rollback')
  assert.equal(store.restores, 1)
  assert.equal(controller.summary().rolledBack, 1)

  // Counter cleared: one more red is only the first of a new streak.
  assert.equal(controller.afterToolBatch(after(4, [red])).kind, 'none')
})

test('阈值可调：三次才熔断', () => {
  const store = new FakeStore()
  const controller = build(store, { failureThreshold: 3 })
  controller.afterToolBatch(after(1, [green]))

  assert.equal(controller.afterToolBatch(after(2, [red])).kind, 'none')
  assert.equal(controller.afterToolBatch(after(3, [red])).kind, 'none')
  assert.equal(controller.afterToolBatch(after(4, [red])).kind, 'rollback')
})

test('阈值调为 1：单次红测试立即回滚', () => {
  const store = new FakeStore()
  const controller = build(store, { failureThreshold: 1 })
  controller.afterToolBatch(after(1, [green]))

  const action = controller.afterToolBatch(after(2, [red]))
  assert.equal(action.kind, 'rollback')
  assert.equal(store.restores, 1)
  assert.equal(controller.summary().rolledBack, 1)
})

test('回滚提示列出被撤销改法、失败输出与三条硬约束', () => {
  const store = new FakeStore()
  const controller = build(store)
  controller.afterToolBatch(after(1, [green]))
  controller.afterToolBatch(after(2, [{ ...edit, detail: '修改 src/services/order.ts' }]))
  controller.afterToolBatch(after(3, [{ ...red, detail: 'expected 2, got 3' }]))
  const action = controller.afterToolBatch(after(4, [{ ...red, detail: 'expected 2, got 3' }]))
  assert.equal(action.kind, 'rollback')
  if (action.kind !== 'rollback') return

  const prompt = controller.rollbackPrompt(action)
  assert.match(prompt, /修改 src\/services\/order\.ts/)
  assert.match(prompt, /expected 2, got 3/)
  assert.match(prompt, /read_file/)
  assert.match(prompt, /禁止原样重复/)
})

test('回滚次数用尽后不再恢复', () => {
  const store = new FakeStore()
  const controller = build(store, { maxRollbacks: 1 })
  controller.afterToolBatch(after(1, [green]))

  controller.afterToolBatch(after(2, [red]))
  assert.equal(controller.afterToolBatch(after(3, [red])).kind, 'rollback')

  controller.afterToolBatch(after(4, [red]))
  assert.equal(controller.afterToolBatch(after(5, [red])).kind, 'none')
  assert.equal(store.restores, 1)
})

test('random：每 N 个编辑步存档一次', () => {
  const store = new FakeStore()
  const controller = build(store, { mode: 'random' })

  assert.equal(controller.afterToolBatch(after(1, [edit])).kind, 'none')
  const action = controller.afterToolBatch(after(2, [edit]))
  assert.equal(action.kind, 'save')
  assert.equal(action.kind === 'save' ? action.reason : '', 'random-interval')
  assert.equal(store.saves[0]?.mode, 'random')
})

test('预算兜底：剩两步且测试失败时回滚', () => {
  const store = new FakeStore()
  const controller = build(store, { maxSteps: 18 })
  controller.afterToolBatch(after(1, [green]))

  // Failure at step 15 leaves three steps; the guard must not fire yet.
  assert.equal(controller.afterToolBatch(after(15, [red])).kind, 'none')
  const action = controller.afterToolBatch(after(16, []))
  assert.equal(action.kind, 'rollback')
  assert.equal(action.kind === 'rollback' ? action.reason : '', 'budget-exhausted')
})

test('none 模式不存档也不回滚', () => {
  const store = new FakeStore()
  const controller = build(store, { mode: 'none' })
  assert.equal(controller.afterToolBatch(after(1, [green])).kind, 'none')
  assert.equal(controller.afterToolBatch(after(2, [red])).kind, 'none')
  assert.equal(store.saves.length, 0)
})

test('回滚提示不含任何测试细节', () => {
  const store = new FakeStore()
  const controller = build(store)
  controller.afterToolBatch(after(1, [green]))
  controller.afterToolBatch(after(2, [red]))
  const action = controller.afterToolBatch(after(3, [red]))
  assert.equal(action.kind, 'rollback')
  if (action.kind !== 'rollback') return

  const prompt = controller.rollbackPrompt(action)
  assert.match(prompt, /ck-000100|ck-000101|ck-\d+/)
  assert.match(prompt, /第 1\/2 次回滚/)
  assert.equal(/private|hidden|secret/i.test(prompt), false)
})
