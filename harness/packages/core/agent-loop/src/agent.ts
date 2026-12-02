/**
 * Default Agent driver: one user turn, up to `maxSteps` model requests, tool
 * calls executed between them. Every request is derived from the session log;
 * pressure compaction and the time reading run at the step boundary.
 * Port of `packages/core/agent-loop/src/agent.ts` without the cordis registry,
 * queued turns and live stream frames.
 * @module @astra/agent-loop
 */

import {
  BlockAssembler,
  CONTEXT_WINDOW_EXCEEDED_CODE,
  LlmError,
  createAssistantMessage,
  toLlmFailure,
} from '../../../llm/llm/src/index.ts'
import type { Llm, TokenUsage, ToolCall, ToolSchema } from '../../../llm/llm/src/index.ts'
import { retryRequest } from '../../../llm/llm-retry/src/index.ts'
import type { RetryDecision, RetryRequest } from '../../../llm/llm-retry/src/index.ts'
import type { Agent, ModelSelection } from '../../agent/src/index.ts'
import type { TurnEndReason } from '../../session/src/index.ts'
import { ToolCallRecovery, createTraceId } from '../../session/src/index.ts'
import type { ToolDefinition, ToolExecutionResult, ToolExecutor } from '../../tools/src/index.ts'
import type { CompactionEngine } from '../../../compaction/compaction/src/index.ts'
import type { CheckpointController } from '../../checkpoint/src/index.ts'
import { harnessGitCommit, hashToolset, sha256 } from './run-info.ts'
import { injectTimeContext } from '../../../context/time-context/src/index.ts'
import type { TimeContextConfig } from '../../../context/time-context/src/index.ts'

export interface TurnHooks {
  /** Called before each model request, so the shell can show a spinner. */
  onThinking?: (turn: number, step: number) => void
  onText: (chunk: string) => void
  onReasoning: (chunk: string) => void
  /** One accepted call, before the tool body runs. */
  onToolCall?: (call: ToolCall) => void
  onToolResult?: (call: ToolCall, result: ToolExecutionResult) => void
  /** Non-fatal notes: compaction failures and turn-limit notices. */
  onNotice?: (text: string) => void
}

export interface TurnInput {
  text: string
  signal: AbortSignal
}

export interface AgentLoopOptions {
  llm: Llm
  tools: readonly ToolDefinition[]
  executor: ToolExecutor
  /** The system prompt sent with every request; recorded in the request header. */
  systemPrompt: () => string
  /** The configured route the session's model alias resolves to. */
  selection: ModelSelection
  /** Maximum model requests per turn. */
  maxSteps: number
  maxTokens?: number
  temperature?: number
  /** Pressure and overflow compaction; omitted disables both. */
  compaction?: CompactionEngine
  /** Durable time reading before each eligible step; `false` disables it. */
  timeContext?: TimeContextConfig | false
  /** Stop the turn after this many consecutive failed tool results; 0 or absent disables it. */
  maxToolFailures?: number
  /** Directory that receives the full, pre-truncation output of every tool call. */
  spillDir?: string
  /** Snapshot policy name recorded in `run/start`; behaviour belongs to A2. */
  checkpointMode?: string
  /** Snapshot/rollback state machine; omitted disables both. */
  checkpoint?: CheckpointController
  /** Overrides the retry-policy execution for a failed request. */
  retry?: (request: RetryRequest) => Promise<RetryDecision | undefined>
}

/** Why a turn stopped. Ceilings are `max-steps` and `blocked`, not crashes. */
export type TurnStopReason = 'completed' | 'max-steps' | 'blocked' | 'max-tokens' | 'aborted' | 'error'

export interface TurnResult {
  ok: boolean
  aborted: boolean
  steps: number
  seconds: number
  usage: TokenUsage
  /** Trace id recorded in this turn's `turn/start`; quote it in bug reports. */
  traceId: string
  /** Machine-readable stop reason, used by headless exit codes. */
  reason: TurnStopReason
}

/** Internal signal that the caller cancelled the turn. */
class TurnAbortedError extends Error {
  override readonly name = 'TurnAbortedError'
}

type StepEnd = 'completed' | 'max-tokens' | 'blocked'

const RETRYABLE_TOOL_CODES = new Set(['TIMEOUT', 'TRANSPORT', 'RATE_LIMIT', 'OVERLOADED'])

/** Normalize one tool failure into the trace error shape. */
function structuredToolError(
  result: ToolExecutionResult,
  toolName?: string,
): {
  code: string
  retryable: boolean
  message: string
  name?: string
} {
  const info = result.isError ? result.error.info : undefined
  // A red test run is an expected signal, not a broken tool; label it apart.
  const code = info?.code ?? (toolName === 'run_tests' ? 'TEST_FAILED' : 'TOOL_ERROR')
  return {
    code,
    retryable: RETRYABLE_TOOL_CODES.has(code),
    message: result.isError ? result.error.message : '',
    ...info?.name === undefined ? {} : { name: info.name },
  }
}

/** Commands that run the project's visible suite through the shell instead of `run_tests`. */
const SHELL_TEST_COMMAND = /(^|[\s;&|])node\s+--test\b|\b(npm|pnpm|yarn)\s+(run\s+)?test\b/

function shellRunsVisibleTests(argumentsText: string): boolean {
  try {
    const parsed = JSON.parse(argumentsText) as { command?: unknown }
    return typeof parsed.command === 'string' && SHELL_TEST_COMMAND.test(parsed.command)
  } catch {
    return SHELL_TEST_COMMAND.test(argumentsText)
  }
}

/** Compact note for a rollback prompt: edited path, or the tail of a failed run. */
function checkpointDetail(
  name: string,
  argumentsText: string,
  result: { content: string; exitCode?: number },
): string | undefined {
  if (name === 'edit_file' || name === 'write_file' || name === 'append_file') {
    try {
      const parsed = JSON.parse(argumentsText) as { path?: unknown }
      return typeof parsed.path === 'string' ? `修改 ${parsed.path}` : undefined
    } catch {
      return undefined
    }
  }
  const isTestRun = name === 'run_tests' || (name === 'run_terminal' && shellRunsVisibleTests(argumentsText))
  if (!isTestRun || result.exitCode === 0) return undefined
  const tail = result.content.split('\n').filter((line) => line.trim() !== '').slice(-4).join('\n').trim()
  return tail === '' ? undefined : tail.slice(0, 300)
}

/** Run one user turn to completion. The caller owns the agent's running status. */
export async function runTurn(
  agent: Agent,
  input: TurnInput,
  options: AgentLoopOptions,
  hooks: TurnHooks,
): Promise<TurnResult> {
  const { llm } = options
  const { session } = agent
  const { signal } = input
  const turn = session.nextTurn
  const traceId = createTraceId()
  const started = Date.now()
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 }
  const model = agent.options.model ?? options.selection.model
  const systemPrompt = options.systemPrompt()
  const runStart = {
    model,
    promptHash: sha256(systemPrompt),
    toolsetHash: hashToolset(options.tools),
    harnessGitCommit: harnessGitCommit(),
    ...options.checkpointMode === undefined ? {} : { checkpointMode: options.checkpointMode },
  }
  const maxTokens = agent.options.maxTokens ?? options.maxTokens ?? llm.defaultMaxTokens
  const temperature = agent.options.temperature ?? options.temperature
  const schemas: readonly ToolSchema[] = options.executor.describe(options.tools).schemas
  const retry = options.retry ?? retryRequest
  let steps = 0
  let turnEnd: TurnEndReason = { kind: 'completed' }
  let reason: TurnStopReason = 'completed'
  let pendingError: unknown
  /** Failed tool results since the last success, across steps and tools. */
  let consecutiveToolFailures = 0

  const addUsage = (reported?: TokenUsage): void => {
    if (reported === undefined) return
    usage.inputTokens += reported.inputTokens
    usage.outputTokens += reported.outputTokens
    usage.cacheReadTokens = (usage.cacheReadTokens ?? 0) + (reported.cacheReadTokens ?? 0)
    if (reported.totalTokens !== undefined) usage.totalTokens = (usage.totalTokens ?? 0) + reported.totalTokens
  }

  /** Keep partial output of a cancelled stream and balance its tool calls. */
  const settleInterrupted = (assembler: BlockAssembler): void => {
    const response = assembler.response()
    addUsage(response.usage)
    if (!response.text && response.toolCalls.length === 0) return
    const message = createAssistantMessage(response.text, response.toolCalls)
    const event = session.append('assistant/message', {
      turn,
      step: steps,
      message,
      interrupted: true,
      ...response.usage === undefined ? {} : { usage: response.usage },
    }, { surfaceOp: 'append' })
    if (response.toolCalls.length === 0) return
    const recovery = new ToolCallRecovery()
    recovery.observe(event)
    for (const result of recovery.results()) {
      session.append('tool/result', result.data, {
        surfaceOp: 'append',
        ...result.sourceEventSeqs === undefined ? {} : { sourceEventSeqs: result.sourceEventSeqs },
      })
    }
  }

  const recover = async (failure: ReturnType<typeof toLlmFailure>): Promise<boolean> => {
    if (options.compaction !== undefined && failure.code === CONTEXT_WINDOW_EXCEEDED_CODE) {
      const action = await options.compaction.recoverFromOverflow(agent, signal)
      if (action?.kind === 'retry') return true
    }
    const decision = await retry({
      session,
      provider: llm.provider,
      policy: llm.retryPolicy,
      turn,
      step: steps,
      failure,
      signal,
    })
    return decision !== undefined
  }

  const maxSteps = Math.max(1, options.maxSteps)

  /**
   * Let the checkpoint controller react to one finished batch, then record what
   * it did. The controller performs its own snapshot/restore I/O; a restore is
   * followed by one user-role notice so the model knows the files moved back.
   */
  const applyCheckpoint = (
    step: number,
    calls: readonly ToolCall[],
    results: readonly { callId: string; result: ToolExecutionResult }[],
  ): void => {
    const controller = options.checkpoint
    if (controller === undefined) return
    const observations = results.map(({ callId, result }) => {
      const call = calls.find((candidate) => candidate.id === callId)
      const name = call?.name ?? ''
      const detail = checkpointDetail(name, call?.arguments ?? '', result)
      return {
        name,
        isError: result.isError,
        ...result.exitCode === undefined ? {} : { exitCode: result.exitCode },
        wroteFiles: name === 'write_file' || name === 'edit_file' || name === 'run_terminal',
        ...detail === undefined ? {} : { detail },
      }
    })
    // A shell run of the visible suite is the same signal as `run_tests`: without
    // it, agents that keep using `node --test` would never trigger a checkpoint.
    if (!observations.some((item) => item.name === 'run_tests')) {
      const shell = results.find(({ callId, result }) => {
        const call = calls.find((candidate) => candidate.id === callId)
        return call?.name === 'run_terminal' && result.exitCode !== undefined && shellRunsVisibleTests(call.arguments)
      })
      if (shell !== undefined) {
        const detail = checkpointDetail(
          'run_tests',
          calls.find((candidate) => candidate.id === shell.callId)?.arguments ?? '',
          shell.result,
        )
        observations.push({
          name: 'run_tests',
          isError: shell.result.isError,
          exitCode: shell.result.exitCode as number,
          wroteFiles: false,
          ...detail === undefined ? {} : { detail },
        })
      }
    }
    const action = controller.afterToolBatch({
      seq: session.seq,
      turn,
      step,
      maxSteps,
      results: observations,
    })

    if (action.kind === 'save') {
      session.append('checkpoint/save', {
        checkpointId: action.manifest.id,
        mode: action.manifest.mode === 'random' ? 'random' : 'visible_test',
        reason: action.reason,
        turn,
        step,
        files: action.manifest.entries.length,
        bytes: action.manifest.bytes,
        ...action.manifest.reused === undefined ? {} : { reused: action.manifest.reused },
      })
      hooks.onNotice?.(
        `已保存检查点 ${action.manifest.id}（${action.reason === 'tests-green' ? '可见测试全部通过' : '随机间隔'}）`,
      )
      return
    }
    if (action.kind === 'rollback') {
      session.append('checkpoint/rollback', {
        checkpointId: action.manifest.id,
        turn,
        step,
        rollbackIndex: action.rollbackIndex,
        reason: action.reason,
        restored: action.restored,
        removed: action.removed,
      })
      session.append('user/message', {
        message: { role: 'user', content: controller.rollbackPrompt(action) },
        source: { kind: 'checkpoint-rollback', checkpointId: action.manifest.id },
      }, { surfaceOp: 'append' })
      hooks.onNotice?.(
        `已回滚到检查点 ${action.manifest.id}（第 ${action.rollbackIndex} 次，恢复 ${action.restored} 个文件）`,
      )
    }
  }

  const runStep = async (step: number): Promise<StepEnd | null> => {
    const turnStep = { turn, step }
    while (true) {
      hooks.onThinking?.(turn, step)
      session.recordRequest({
        provider: llm.provider,
        model,
        maxTokens,
        systemPrompt,
        tools: schemas,
      })
      const assembler = new BlockAssembler()
      try {
        for await (const chunk of llm.stream({ model, messages: session.messages, tools: schemas, maxTokens, temperature, signal, traceId })) {
          assembler.push(chunk)
          if (chunk.type === 'text') hooks.onText(chunk.text)
          else if (chunk.type === 'reasoning') hooks.onReasoning(chunk.text)
        }
      } catch (error) {
        const failure = toLlmFailure(error)
        if (signal.aborted || failure.code === 'ABORTED') {
          settleInterrupted(assembler)
          throw new TurnAbortedError('turn aborted')
        }
        if (!await recover(failure)) {
          if (signal.aborted) {
            settleInterrupted(assembler)
            throw new TurnAbortedError('turn aborted')
          }
          throw error instanceof LlmError ? error : LlmError.fromFailure(failure, error)
        }
        continue
      }

      const response = assembler.response()
      if (response.finish.kind === 'error' || response.finish.kind === 'aborted') {
        const failure = response.finish.failure
        if (response.finish.kind === 'aborted' || signal.aborted) {
          settleInterrupted(assembler)
          throw new TurnAbortedError('turn aborted')
        }
        if (!await recover(failure)) {
          if (signal.aborted) {
            settleInterrupted(assembler)
            throw new TurnAbortedError('turn aborted')
          }
          throw LlmError.fromFailure(failure)
        }
        continue
      }

      addUsage(response.usage)
      session.append('assistant/message', {
        ...turnStep,
        message: createAssistantMessage(response.text, response.toolCalls),
        ...response.usage === undefined ? {} : { usage: response.usage },
      }, { surfaceOp: 'append' })
      options.compaction?.noteAssistantMessage?.(agent)
      if (response.finish.kind === 'max-tokens') return 'max-tokens'
      if (response.toolCalls.length === 0) return 'completed'

      const stepUsage = response.usage
      const usageFields = stepUsage === undefined
        ? {}
        : { promptTokens: stepUsage.inputTokens, completionTokens: stepUsage.outputTokens }
      const callTimestamp = new Date().toISOString()
      for (const call of response.toolCalls) {
        session.append('tool/call', {
          ...turnStep,
          stepIndex: step - 1,
          timestamp: callTimestamp,
          callId: call.id,
          name: call.name,
          arguments: call.arguments,
          ...usageFields,
        })
        hooks.onToolCall?.(call)
      }
      const batch = await options.executor.execute(
        {
          calls: response.toolCalls,
          signal,
          cwd: session.cwd,
          traceId,
          stepScope: `${turn}:${step - 1}`,
          ...options.spillDir === undefined
            ? {}
            : { spill: { dir: options.spillDir, baseSeq: session.seq } },
        },
        options.tools,
      )
      batch.results.forEach(({ callId, result, durationMs }, index) => {
        const call = response.toolCalls[index]
        session.append('tool/result', {
          ...turnStep,
          stepIndex: step - 1,
          timestamp: new Date().toISOString(),
          durationMs: durationMs ?? 0,
          ...usageFields,
          ...call === undefined ? {} : { name: call.name },
          ...result.exitCode === undefined ? {} : { exitCode: result.exitCode },
          message: {
            role: 'tool',
            tool_call_id: callId,
            content: result.isError ? `Error: ${result.content}` : result.content,
          },
          ...result.isError ? { error: structuredToolError(result, call?.name) } : {},
          ...result.fileChange === undefined ? {} : result.fileChange,
          ...result.fileChanges === undefined ? {} : { fileChanges: result.fileChanges },
          ...result.spill === undefined ? {} : { spill: result.spill },
          ...result.replayed === true ? { replayed: true } : {},
        }, { surfaceOp: 'append' })
        if (call !== undefined) hooks.onToolResult?.(call, result)
        // One success anywhere clears the streak: alternating failures across
        // different tools is still a dead end, so the counter is tool-agnostic.
        // A red test run is the checkpoint policy's signal, not a broken tool.
        if (!result.isError) consecutiveToolFailures = 0
        else if (call?.name !== 'run_tests') consecutiveToolFailures += 1
      })
      applyCheckpoint(step, response.toolCalls, batch.results)
      const failureLimit = options.maxToolFailures ?? 0
      if (failureLimit > 0 && consecutiveToolFailures >= failureLimit) {
        hooks.onNotice?.(`连续 ${consecutiveToolFailures} 次工具调用失败，触发熔断。`)
        return 'blocked'
      }
      return null
    }
  }

  session.beginTurn(turn, traceId)
  session.append('run/start', { turn, traceId, ...runStart })
  session.append('user/message', { message: { role: 'user', content: input.text }, source: { kind: 'user' } }, { surfaceOp: 'append' })

  let ended: StepEnd | null = null
  try {
    for (let step = 1; step <= maxSteps; step++) {
      steps = step
      signal.throwIfAborted()
      if (options.compaction !== undefined) {
        try {
          await options.compaction.compactIfNeeded(agent, 'pressure', signal)
        } catch (error) {
          if (signal.aborted) throw error
          hooks.onNotice?.(`压缩上下文失败：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      if (options.timeContext !== undefined && options.timeContext !== false) {
        injectTimeContext(agent, turn, step, options.timeContext)
      }
      signal.throwIfAborted()

      session.append('step/start', { turn, step })
      const stepStart = session.seq - 1
      try {
        ended = await runStep(step)
      } catch (error) {
        // Balance any tool request the failed step left unanswered before the
        // surface becomes unreadable to the next request or a resume.
        const recovery = new ToolCallRecovery()
        for (const event of session.events().slice(stepStart)) recovery.observe(event)
        for (const result of recovery.results()) {
          session.append('tool/result', result.data, {
            surfaceOp: 'append',
            ...result.sourceEventSeqs === undefined ? {} : { sourceEventSeqs: result.sourceEventSeqs },
          })
        }
        throw error
      } finally {
        session.append('step/end', { turn, step })
      }
      if (ended !== null) break
    }
    if (ended === null) {
      reason = 'max-steps'
      turnEnd = { kind: 'completed' }
      hooks.onNotice?.(`已达到单轮最大步数 ${options.maxSteps}，停止继续调用工具。`)
    } else if (ended === 'blocked') {
      reason = 'blocked'
      turnEnd = { kind: 'blocked' }
    } else if (ended === 'max-tokens') {
      reason = 'max-tokens'
      turnEnd = { kind: 'max-tokens' }
    } else {
      reason = 'completed'
      turnEnd = { kind: 'completed' }
    }
  } catch (error) {
    if (error instanceof TurnAbortedError || signal.aborted) {
      reason = 'aborted'
      turnEnd = { kind: 'aborted' }
    } else {
      reason = 'error'
      turnEnd = { kind: 'error' }
      pendingError = error
    }
  } finally {
    session.append('turn/end', { turn, reason: turnEnd })
  }

  if (pendingError !== undefined) throw pendingError
  return {
    ok: turnEnd.kind !== 'aborted' && turnEnd.kind !== 'blocked',
    aborted: turnEnd.kind === 'aborted',
    steps,
    seconds: (Date.now() - started) / 1000,
    usage,
    traceId,
    reason,
  }
}
