/**
 * Checkpoint package: workspace snapshots plus the restore state machine.
 * @module @astra/checkpoint
 */

export {
  DEFAULT_CHECKPOINT_INTERVAL,
  DEFAULT_MAX_ROLLBACKS,
  DEFAULT_TEST_FAILURE_THRESHOLD,
  BUDGET_RESERVE_STEPS,
} from './types.ts'
export type {
  CheckpointMode,
  CheckpointPolicy,
  CheckpointSaveReason,
  RollbackReason,
} from './types.ts'

export {
  DEFAULT_IGNORE_DIRS,
  DEFAULT_IGNORE_PATHS,
  WorkspaceStore,
} from './store.ts'
export type { CheckpointManifest, FileEntry, WorkspaceStoreOptions } from './store.ts'

export { WorkspaceCheckpointController } from './controller.ts'
export type {
  CheckpointAction,
  CheckpointController,
  CheckpointRollbackAction,
  CheckpointSaveAction,
  ObservedToolResult,
  StepObservation,
  WorkspaceCheckpointOptions,
} from './controller.ts'
