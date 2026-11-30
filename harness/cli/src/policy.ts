/**
 * Build the executor policy for one shell: ledger file plus router switches.
 * @module @astra/cli/policy
 */

import { join } from 'node:path'
import { IdempotencyLedger } from '../../packages/core/tool-policy/src/index.ts'
import type { PolicyConfig } from '../../packages/core/tool-policy/src/index.ts'
import type { ToolPolicyRuntime } from '../../packages/core/tool-executor-native/src/index.ts'
import type { CliConfig } from './config.ts'

/** Ledger path for a run that has its own output directory. */
export function runLedgerPath(logDir: string): string {
  return join(logDir, 'idempotency.jsonl')
}

/** Ledger path for an interactive shell, which has no run directory. */
export function sessionLedgerPath(sessionDir: string): string {
  return join(sessionDir, 'idempotency.jsonl')
}

export function createPolicy(config: CliConfig, ledgerPath: string): ToolPolicyRuntime {
  const policy: PolicyConfig = {
    workspaceOnly: config.workspaceOnly,
    ...config.blockedCommands === undefined ? {} : { blockedCommands: config.blockedCommands },
  }
  return { config: policy, ledger: new IdempotencyLedger(ledgerPath) }
}
