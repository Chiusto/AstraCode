/**
 * Rollback state machine: decides when to snapshot and when to restore.
 *
 * It only consumes `run_tests` exit codes as a signal — never test names, never
 * hidden suites — so nothing about the private tests can leak into a prompt or
 * a trace. The controller owns its own I/O; the loop only forwards outcomes.
 * @module @astra/checkpoint/controller
 */

import type { CheckpointManifest, WorkspaceStore } from './store.ts'
import { BUDGET_RESERVE_STEPS } from './types.ts'
import type { CheckpointMode, CheckpointPolicy, CheckpointSaveReason, RollbackReason } from './types.ts'

/** One tool outcome the controller reasons about. */
export interface ObservedToolResult {
  name: string
  isError: boolean
  /** Exit code of `run_tests`; undefined for every other tool. */
  exitCode?: number
  /** Whether the call may have changed workspace files. */
  wroteFiles: boolean
  /** Short, test-agnostic note: edited path or the tail of a failing run. */
  detail?: string
}

export interface StepObservation {
  /** Seq the next appended event will receive. */
  seq: number
  turn: number
  /** 1-based index of the step that just finished. */
  step: number
  maxSteps: number
  results: readonly ObservedToolResult[]
}

export interface CheckpointSaveAction {
  kind: 'save'
  manifest: CheckpointManifest
  reason: CheckpointSaveReason
}

export interface CheckpointRollbackAction {
  kind: 'rollback'
  manifest: CheckpointManifest
  reason: RollbackReason
  /** 1-based count of restores performed so far. */
  rollbackIndex: number
  restored: number
  removed: number
}

export type CheckpointAction =
  | CheckpointSaveAction
  | CheckpointRollbackAction
  | { kind: 'none' }

export interface CheckpointController {
  readonly mode: CheckpointMode
  /** Decide and perform whatever this batch earned. */
  afterToolBatch(observation: StepObservation): CheckpointAction
  /** Structured, test-agnostic notice injected after a restore. */
  rollbackPrompt(action: CheckpointRollbackAction): string
  summary(): { saved: number; rolledBack: number; lastId?: string }
}

export interface WorkspaceCheckpointOptions {
  store: WorkspaceStore
  policy: CheckpointPolicy
}

export class WorkspaceCheckpointController implements CheckpointController {
  readonly mode: CheckpointMode
  private readonly store: WorkspaceStore
  private readonly policy: CheckpointPolicy
  private saved = 0
  private rolledBack = 0
  /** Consecutive failing `run_tests` calls; one pass clears it. */
  private failures = 0
  /** Editing steps since the last snapshot, for `random` mode. */
  private editsSinceSave = 0
  private lastTestOk: boolean | undefined
  private latest: CheckpointManifest | undefined
  /** Paths or tool notes from the edits that are about to be discarded. */
  private recentEdits: string[] = []
  /** Tail of the visible-suite output when the last run failed. */
  private lastFailure: string | undefined

  constructor(options: WorkspaceCheckpointOptions) {
    this.store = options.store
    this.policy = options.policy
    this.mode = options.policy.mode
  }

  afterToolBatch(observation: StepObservation): CheckpointAction {
    if (this.mode === 'none') return { kind: 'none' }

    const tests = observation.results.filter((result) => result.name === 'run_tests')
    const edited = observation.results.some((result) => result.wroteFiles)
    for (const result of observation.results) {
      if (result.wroteFiles && result.detail !== undefined) this.rememberEdit(result.detail)
    }

    if (tests.length > 0) {
      // The exit code is the whole signal: no parsing, no test names.
      const passed = tests.every((test) => test.exitCode === 0 && !test.isError)
      if (passed) {
        this.failures = 0
        this.lastTestOk = true
        this.lastFailure = undefined
        if (this.mode === 'visible_test') return this.save(observation, 'tests-green')
      } else {
        this.lastTestOk = false
        this.lastFailure = tests.find((test) => test.detail !== undefined)?.detail
        this.failures += 1
        if (this.failures >= this.policy.failureThreshold) {
          const action = this.rollback('consecutive-test-failures')
          if (action !== undefined) return action
        }
      }
    } else if (edited && this.mode === 'random') {
      this.editsSinceSave += 1
      if (this.editsSinceSave >= this.policy.editInterval) {
        return this.save(observation, 'random-interval')
      }
    }

    // Budget guard fires while exactly two steps remain: one to redo the edit,
    // one to verify it. Firing later would burn the restore for nothing.
    const remaining = observation.maxSteps - observation.step
    if (remaining === BUDGET_RESERVE_STEPS && this.lastTestOk === false) {
      const action = this.rollback('budget-exhausted')
      if (action !== undefined) return action
    }
    return { kind: 'none' }
  }

  rollbackPrompt(action: CheckpointRollbackAction): string {
    const trigger = action.reason === 'consecutive-test-failures'
      ? `连续 ${this.policy.failureThreshold} 次测试未通过`
      : '剩余步数不足且测试仍未通过'
    const quota = this.policy.maxRollbacks - action.rollbackIndex
    const discarded = this.recentEdits.length === 0
      ? ['- （本轮没有记录到具体文件改动）']
      : [...new Set(this.recentEdits)].slice(-3).map((item) => `- ${item}`)
    const failure = this.lastFailure === undefined
      ? '（无可见测试输出）'
      : this.lastFailure.split('\n').slice(-6).join('\n').trim().slice(0, 500)
    const prompt = [
      `工作区已回滚到检查点 ${action.manifest.id}（该检查点在可见测试全部通过时保存）。`,
      '',
      `- 触发原因：${trigger}。`,
      `- 已恢复 ${action.restored} 个文件，删除 ${action.removed} 个检查点之后新增的文件。`,
      `- 这是第 ${action.rollbackIndex}/${this.policy.maxRollbacks} 次回滚，剩余 ${quota} 次。`,
      '',
      '刚刚被撤销的改动（这些改法已被证明会破坏可见测试，禁止原样重复）：',
      ...discarded,
      '',
      '最近一次可见测试失败输出（截断）：',
      failure,
      '',
      '接下来必须遵守：',
      '1. 先用 read_file 重新核对已恢复的源码，不要凭回滚前的记忆直接改写；',
      '2. 不要重复上面列出的失败改法，换一个定位或改法；',
      '3. 改代码前先确认跨模块不变量与边界条件，再动手做最小修改。',
    ].join('\n')
    this.recentEdits = []
    this.lastFailure = undefined
    return prompt
  }

  summary(): { saved: number; rolledBack: number; lastId?: string } {
    return {
      saved: this.saved,
      rolledBack: this.rolledBack,
      ...this.latest === undefined ? {} : { lastId: this.latest.id },
    }
  }

  private save(observation: StepObservation, reason: CheckpointSaveReason): CheckpointSaveAction {
    const manifest = this.store.save({
      seq: observation.seq,
      mode: this.mode === 'random' ? 'random' : 'visible_test',
      reason,
    })
    this.latest = manifest
    this.saved += 1
    this.editsSinceSave = 0
    this.recentEdits = []
    this.lastFailure = undefined
    return { kind: 'save', manifest, reason }
  }

  /** Keep the last few edit paths/notes so a rollback can name what it undid. */
  private rememberEdit(detail: string): void {
    if (this.recentEdits[this.recentEdits.length - 1] === detail) return
    this.recentEdits.push(detail)
    if (this.recentEdits.length > 5) this.recentEdits.shift()
  }

  private rollback(reason: RollbackReason): CheckpointRollbackAction | undefined {
    if (this.latest === undefined) return undefined
    if (this.rolledBack >= this.policy.maxRollbacks) return undefined
    const { restored, removed } = this.store.restore(this.latest)
    this.rolledBack += 1
    this.failures = 0
    this.editsSinceSave = 0
    // Unknown again: only a fresh test run may re-arm the budget guard.
    this.lastTestOk = undefined
    return {
      kind: 'rollback',
      manifest: this.latest,
      reason,
      rollbackIndex: this.rolledBack,
      restored,
      removed,
    }
  }
}
