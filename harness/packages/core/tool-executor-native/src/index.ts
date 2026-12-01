/**
 * Native tool executor: argument parsing, policy routing, approval, execution
 * with bounded retries, idempotency replay and error-to-result conversion.
 * Port of `packages/core/tool-executor-native/src/index.ts` without cordis.
 * @module @astra/tool-executor-native
 */

import {
  APPROVAL_ERROR_NAME,
  APPROVAL_REJECTED,
  TOOL_ABORTED,
  TOOL_ABORTED_BEFORE_DISPATCH,
  ToolNotFoundError,
} from '../../tools/src/contracts.ts'
import type {
  ToolBatchInput,
  ToolBatchResult,
  ToolCallResult,
  ToolContext,
  ToolDefinition,
  ToolExecutor,
  ToolExecutionResult,
  ToolFailure,
  ToolModelInput,
} from '../../tools/src/contracts.ts'
import { toolSchemas } from '../../tools/src/index.ts'
import { POLICY_BLOCKED, evaluateCall } from '../../tool-policy/src/index.ts'
import type {
  IdempotencyLedger,
  LedgerRecord,
  PolicyConfig,
  PolicyVerdict,
  RetryPolicy,
} from '../../tool-policy/src/index.ts'

/** Failure codes worth another attempt; everything else is deterministic. */
const TRANSIENT_CODES: ReadonlySet<string> = new Set([
  'EAGAIN',
  'EBUSY',
  'ECONNREFUSED',
  'ECONNRESET',
  'EMFILE',
  'ENFILE',
  'ENOTFOUND',
  'ETIMEDOUT',
  'RATE_LIMIT',
  'TIMEOUT',
  'TRANSPORT',
])

const DEFAULT_RETRY: RetryPolicy = { maxRetries: 2, baseDelayMs: 100 }

/** Router configuration plus the ledger it may consult. */
export interface ToolPolicyRuntime {
  config: PolicyConfig
  ledger: IdempotencyLedger
}

export interface NativeToolExecutorOptions {
  /** Ask the user before a non-read tool runs. */
  approve?: (tool: ToolDefinition, call: ToolBatchInput['calls'][number]) => Promise<boolean>
  /** Omitted means "run everything once, with no guards". */
  policy?: ToolPolicyRuntime
}

/** Counters surfaced in `result.json`. */
export interface ExecutorStats {
  recorded: number
  replayed: number
  blocked: number
}

/** Whether a thrown value reports a cancellation. */
export function isAbortFailure(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
}

export function failureOf(error: unknown): ToolFailure {
  if (error instanceof ToolNotFoundError) return { message: error.message, info: { name: error.name, code: error.code } }
  const code = error !== null && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
  return {
    message: error instanceof Error ? error.message : String(error),
    ...typeof code === 'string'
      ? { info: { name: error instanceof Error ? error.name : 'Error', code } }
      : {},
  }
}

/** Model-facing result reconstructed from a ledger record. */
function replayResult(record: LedgerRecord): ToolExecutionResult {
  const base = {
    content: record.content,
    summary: record.summary,
    replayed: true,
    ...record.exitCode === undefined ? {} : { exitCode: record.exitCode },
    ...record.fileChange === undefined ? {} : { fileChange: record.fileChange },
    ...record.fileChanges === undefined ? {} : { fileChanges: record.fileChanges },
  }
  return record.isError
    ? {
        ...base,
        isError: true,
        error: { message: record.content, info: { name: 'ReplayedFailure', code: 'REPLAYED' } },
      }
    : { ...base, isError: false }
}

function failureCode(result: ToolExecutionResult): string | undefined {
  return result.isError ? result.error.info?.code : undefined
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Execute model tool calls against registered `ToolDefinition`s. */
export class NativeToolExecutor implements ToolExecutor {
  private readonly approve?: NativeToolExecutorOptions['approve']
  private readonly policy?: ToolPolicyRuntime
  private blockedCount = 0

  constructor(options: NativeToolExecutorOptions = {}) {
    this.approve = options.approve
    this.policy = options.policy
  }

  describe(tools: readonly ToolDefinition[]): ToolModelInput {
    return { schemas: toolSchemas(tools), knownNames: tools.map((tool) => tool.name) }
  }

  /** Ledger and guard counters for this run. */
  stats(): ExecutorStats {
    const ledger = this.policy?.ledger.stats() ?? { recorded: 0, replayed: 0 }
    return { recorded: ledger.recorded, replayed: ledger.replayed, blocked: this.blockedCount }
  }

  async execute(input: ToolBatchInput, tools: readonly ToolDefinition[]): Promise<ToolBatchResult> {
    const byName = new Map(tools.map((tool) => [tool.name, tool]))
    const results: ToolCallResult[] = []
    for (const [index, call] of input.calls.entries()) {
      const started = Date.now()
      // Results are appended in model order right after this batch, so the
      // authoritative seq of call i is baseSeq + i; spill files reuse it.
      const spill = input.spill === undefined
        ? undefined
        : { dir: input.spill.dir, seq: input.spill.baseSeq + index }
      const result = await this.executeOne(call, byName, input, spill)
      results.push({ callId: call.id, result, durationMs: Date.now() - started })
    }
    return { results }
  }

  private async executeOne(
    call: ToolBatchInput['calls'][number],
    byName: Map<string, ToolDefinition>,
    input: ToolBatchInput,
    spill?: ToolContext['spill'],
  ): Promise<ToolExecutionResult> {
    if (input.signal.aborted) {
      return {
        isError: true,
        content: 'The tool call was cancelled before it started.',
        summary: '已取消',
        error: { message: 'The tool call was cancelled before it started.', info: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH } },
      }
    }
    const tool = byName.get(call.name)
    if (tool === undefined) {
      const error = new ToolNotFoundError(call.name)
      return { isError: true, content: error.message, summary: '未知工具', error: failureOf(error) }
    }

    let args: Record<string, unknown>
    try {
      const parsed = JSON.parse(call.arguments === '' ? '{}' : call.arguments) as unknown
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('must be an object')
      args = parsed as Record<string, unknown>
    } catch (error) {
      return {
        isError: true,
        content: `参数不是合法 JSON 对象：${error instanceof Error ? error.message : String(error)}`,
        summary: '参数错误',
        error: { message: '参数不是合法 JSON 对象', info: { name: 'ToolArgsError', code: 'INVALID_TOOL_ARGUMENTS' } },
      }
    }

    // Policy runs before approval: a blocked call must never prompt the user.
    let verdict: PolicyVerdict | undefined
    if (this.policy !== undefined) {
      verdict = evaluateCall({
        tool,
        args,
        root: input.cwd,
        traceId: input.traceId,
        stepScope: input.stepScope,
        config: this.policy.config,
      })
      if (verdict.blockedReason !== undefined) {
        this.blockedCount += 1
        return {
          isError: true,
          content: `Blocked by policy: ${verdict.blockedReason}`,
          summary: '策略拦截',
          error: { message: `Blocked by policy: ${verdict.blockedReason}`, info: { name: 'PolicyBlockedError', code: POLICY_BLOCKED } },
        }
      }
      if (verdict.key !== undefined) {
        const recorded = this.policy.ledger.get(verdict.key)
        if (recorded !== undefined) return replayResult(recorded)
      }
    }

    if (tool.sideEffect !== 'read' && this.approve !== undefined) {
      const allowed = await this.approve(tool, call)
      if (!allowed) {
        return {
          isError: true,
          content: 'The user declined this tool call.',
          summary: '已拒绝',
          error: { message: 'The user declined this tool call.', info: { name: APPROVAL_ERROR_NAME, code: APPROVAL_REJECTED } },
        }
      }
    }

    const retry = this.policy?.config.retry ?? DEFAULT_RETRY
    const attempts = verdict?.retryable === true ? Math.max(1, retry.maxRetries + 1) : 1
    let settled: ToolExecutionResult | undefined
    for (let attempt = 0; attempt < attempts; attempt++) {
      settled = await this.invoke(tool, args, input, spill)
      const code = failureCode(settled)
      const retryable = code !== undefined && TRANSIENT_CODES.has(code)
      if (!settled.isError || !retryable || attempt + 1 >= attempts || input.signal.aborted) break
      await sleep(retry.baseDelayMs * 3 ** attempt)
    }

    const outcome: ToolExecutionResult = settled ?? {
      isError: true,
      content: 'The tool call produced no outcome.',
      summary: '执行失败',
      error: { message: 'The tool call produced no outcome.', info: { name: 'ToolOutcomeMissing', code: 'TOOL_ERROR' } },
    }

    // First recorded outcome for a key wins; transient failures are left out so
    // a real retry later can still run.
    const code = failureCode(outcome)
    if (this.policy !== undefined && verdict?.key !== undefined
      && !(code !== undefined && TRANSIENT_CODES.has(code))) {
      this.policy.ledger.record({
        key: verdict.key,
        tool: tool.name,
        step: input.stepScope ?? '',
        at: new Date().toISOString(),
        isError: outcome.isError,
        content: outcome.content,
        summary: outcome.summary,
        ...outcome.exitCode === undefined ? {} : { exitCode: outcome.exitCode },
        ...outcome.fileChange === undefined ? {} : { fileChange: outcome.fileChange },
        ...outcome.fileChanges === undefined ? {} : { fileChanges: outcome.fileChanges },
      })
    }
    return outcome
  }

  /** One execution attempt, with every failure converted to a result. */
  private async invoke(
    tool: ToolDefinition,
    args: Record<string, unknown>,
    input: ToolBatchInput,
    spill?: ToolContext['spill'],
  ): Promise<ToolExecutionResult> {
    try {
      const outcome = await tool.run(args, {
        cwd: input.cwd,
        signal: input.signal,
        traceId: input.traceId,
        spill,
      })
      // A tool body may report failure without structured error facts; supply them.
      if (outcome.isError && (outcome as ToolExecutionResult & { error?: ToolFailure }).error === undefined) {
        return { ...outcome, isError: true, error: failureOf(new Error(outcome.content)) }
      }
      return outcome as ToolExecutionResult
    } catch (error) {
      const aborted = input.signal.aborted || isAbortFailure(error)
      return {
        isError: true,
        content: aborted ? 'The tool call was cancelled.' : `工具执行失败：${error instanceof Error ? error.message : String(error)}`,
        summary: aborted ? '已取消' : '执行失败',
        error: aborted
          ? { message: 'The tool call was cancelled.', info: { name: 'AbortError', code: TOOL_ABORTED } }
          : failureOf(error),
      }
    }
  }
}
