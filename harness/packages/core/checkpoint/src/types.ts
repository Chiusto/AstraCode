/**
 * Checkpoint vocabulary shared by the store, the controller and the CLI.
 * @module @astra/checkpoint/types
 */

/** Snapshot policy. `none` records nothing and never restores. */
export type CheckpointMode = 'none' | 'visible_test' | 'random'

/** Why a snapshot was taken. */
export type CheckpointSaveReason = 'tests-green' | 'random-interval'

/** Why a snapshot was restored. */
export type RollbackReason = 'consecutive-test-failures' | 'budget-exhausted'

/** Restores allowed per task; the evaluation locks this for every arm. */
export const DEFAULT_MAX_ROLLBACKS = 2
/** Consecutive failing `run_tests` calls that trigger a restore. */
export const DEFAULT_TEST_FAILURE_THRESHOLD = 2
/** Editing steps between snapshots in `random` mode. */
export const DEFAULT_CHECKPOINT_INTERVAL = 2
/**
 * Steps that must remain when the budget guard fires: one to redo the edit and
 * one to verify it, so a restore is never immediately followed by `max_steps`.
 */
export const BUDGET_RESERVE_STEPS = 2

/** Effective policy for one run. */
export interface CheckpointPolicy {
  mode: CheckpointMode
  maxRollbacks: number
  failureThreshold: number
  /** Editing steps between snapshots; only `random` uses it. */
  editInterval: number
  /** Ceiling passed to the loop, needed by the budget guard. */
  maxSteps: number
}
