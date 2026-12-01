/**
 * Tool policy vocabulary: side-effect classes, retry knobs, verdicts, ledger
 * records. Kept separate from the executor so the router stays unit-testable.
 * @module @astra/tool-policy/types
 */

import type { FileChange, ToolSideEffect } from '../../tools/src/contracts.ts'

export type { ToolSideEffect }

/** Canonical code for a call rejected before it touched anything. */
export const POLICY_BLOCKED = 'ERR_POLICY_BLOCKED'

export interface RetryPolicy {
  /** Extra attempts after the first one; `2` means up to three calls. */
  maxRetries: number
  /** First backoff step; later attempts multiply by three. */
  baseDelayMs: number
}

/** Default: two retries, 100 ms then 300 ms. */
export const DEFAULT_RETRY_POLICY: RetryPolicy = { maxRetries: 2, baseDelayMs: 100 }

/** Runtime switches for the router. */
export interface PolicyConfig {
  /** Reject path arguments that resolve outside the workspace root. */
  workspaceOnly: boolean
  /** Extra `run_terminal` patterns, compiled case-insensitively as regex sources. */
  blockedCommands?: readonly string[]
  retry?: RetryPolicy
}

/** What the executor should do with one call. */
export interface PolicyVerdict {
  effect: ToolSideEffect
  /** Only `read` tools are retried, and only on transient failures. */
  retryable: boolean
  /** Set when the call must not run at all. */
  blockedReason?: string
  /** Present for `write` tools when trace id and step scope are both known. */
  key?: string
}

/** One durable idempotency record, mirrored to JSONL. */
export interface LedgerRecord {
  key: string
  tool: string
  /** `turn:stepIndex` of the batch that produced it. */
  step: string
  at: string
  isError: boolean
  content: string
  summary: string
  exitCode?: number
  fileChange?: FileChange
  fileChanges?: FileChange[]
  /** Set when the stored content was cut at the ledger's size cap. */
  truncated?: boolean
}
