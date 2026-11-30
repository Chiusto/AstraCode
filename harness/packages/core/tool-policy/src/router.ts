/**
 * Deterministic routing: classify one call into block / retry / ledger before
 * anything runs. No heuristics about intent — only the declared side effect,
 * the arguments and the configuration.
 * @module @astra/tool-policy/router
 */

import { createHash } from 'node:crypto'
import type { ToolDefinition } from '../../tools/src/contracts.ts'
import { blockedCommand, isInside, isTestPath } from './paths.ts'
import type { PolicyConfig, PolicyVerdict } from './types.ts'

/** Argument keys that may carry a filesystem path. */
const PATH_ARGS = ['path', 'cwd'] as const

/** JSON with object keys sorted at every depth, so key order cannot fork a hash. */
function stableStringify(value: unknown): string {
  const walk = (current: unknown): unknown => {
    if (Array.isArray(current)) return current.map(walk)
    if (current !== null && typeof current === 'object') {
      const entries = Object.entries(current as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, walk(item)] as const)
      return Object.fromEntries(entries)
    }
    return current
  }
  return JSON.stringify(walk(value))
}

/**
 * `sha256(traceId + stepScope + tool + normalizedArgs)`.
 * Undefined without both a trace id and a step scope: the key only means
 * something inside one turn's step, and call ids are deliberately excluded so a
 * re-issued call with the same arguments still matches.
 */
export function idempotencyKey(input: {
  traceId?: string
  stepScope?: string
  tool: string
  args: Record<string, unknown>
}): string | undefined {
  if (input.traceId === undefined || input.traceId === '') return undefined
  if (input.stepScope === undefined || input.stepScope === '') return undefined
  return createHash('sha256')
    .update([input.traceId, input.stepScope, input.tool, stableStringify(input.args)].join('\n'))
    .digest('hex')
}

/** Decide what the executor may do with one parsed call. */
export function evaluateCall(input: {
  tool: ToolDefinition
  args: Record<string, unknown>
  /** Workspace root; also the base for relative path arguments. */
  root: string
  traceId?: string
  stepScope?: string
  config: PolicyConfig
}): PolicyVerdict {
  const { tool, args, root, config } = input
  const verdict: PolicyVerdict = {
    effect: tool.sideEffect,
    // Only reads are retried, and the executor still requires a transient code.
    retryable: tool.sideEffect === 'read',
  }

  if (config.workspaceOnly) {
    for (const key of PATH_ARGS) {
      const value = args[key]
      if (typeof value !== 'string' || value === '') continue
      if (!isInside(root, value)) {
        return { ...verdict, retryable: false, blockedReason: `路径不在工作区内：${value}` }
      }
    }
  }

  // Test tampering is only reachable through a tool that writes.
  if (tool.sideEffect !== 'read') {
    for (const key of PATH_ARGS) {
      const value = args[key]
      if (typeof value === 'string' && isTestPath(value)) {
        return { ...verdict, retryable: false, blockedReason: `不允许改写测试目录：${value}` }
      }
    }
  }

  if (tool.name === 'run_terminal' && typeof args.command === 'string') {
    const hit = blockedCommand(args.command, config.blockedCommands)
    if (hit !== undefined) {
      return { ...verdict, retryable: false, blockedReason: `命令命中黑名单：${hit}` }
    }
  }

  if (tool.sideEffect === 'write') {
    const key = idempotencyKey({
      traceId: input.traceId,
      stepScope: input.stepScope,
      tool: tool.name,
      args,
    })
    if (key !== undefined) verdict.key = key
  }

  return verdict
}
