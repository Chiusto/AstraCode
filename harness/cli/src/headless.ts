/**
 * Headless runner: one task, no readline, structured artefacts and exit codes.
 *
 * Exit codes are part of the contract with the evaluation runner:
 *   0  the turn ran to a verdict (an unsolved task still counts)
 *   1  the harness itself failed (uncaught error, model error)
 *   2  usage or configuration error
 *   3  a ceiling tripped (steps, timeout, consecutive tool failures)
 *
 * @module @astra/cli/headless
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { runExclusive } from '../../packages/core/agent/src/index.ts'
import { harnessGitCommit } from '../../packages/core/agent-loop/src/run-info.ts'
import { runTurn } from '../../packages/core/agent-loop/src/index.ts'
import { WorkspaceCheckpointController, WorkspaceStore } from '../../packages/core/checkpoint/src/index.ts'
import type { SessionEvent } from '../../packages/core/session/src/index.ts'
import { NativeToolExecutor } from '../../packages/core/tool-executor-native/src/index.ts'
import { createSystemPrompt } from './prompt.ts'
import { createPolicy, runLedgerPath } from './policy.ts'
import type { AppState } from './repl.ts'
import { renderTraceMarkdown } from './trace-md.ts'

/** Ran to a verdict, solved or not. */
export const EXIT_OK = 0
/** Harness crash or model error. */
export const EXIT_FAILURE = 1
/** Usage or configuration error. */
export const EXIT_USAGE = 2
/** A ceiling tripped: steps, wall clock or consecutive tool failures. */
export const EXIT_CEILING = 3

export type RunStatus = 'completed' | 'blocked' | 'aborted' | 'error'

/** The machine-readable record written to `<log-dir>/result.json`. */
interface RunRecord {
  schema_version: 1
  task_file: string | null
  workspace: string
  session_id: string
  trace_id: string
  model: string
  harness_git_commit: string
  checkpoint_mode: string
  status: RunStatus
  reason: string
  exit_code: number
  duration_ms: number
  steps: number
  usage: { input: number; output: number }
  files_changed: string[]
  limits: { max_steps: number; timeout_ms: number; max_tool_failures: number }
  checkpoints: { saved: number; rolled_back: number; last_id: string | null }
  idempotency: { recorded: number; replayed: number; blocked: number }
  error: string | null
}

export interface HeadlessOptions {
  /** The single user message. */
  instruction: string
  /** Directory receiving `result.json`, `trace.md` and `tool-output/`. */
  logDir: string
  /** Instruction file, recorded for attribution. */
  taskFile?: string
}

/** Workspace-relative POSIX path when inside it, otherwise the absolute path. */
function displayPath(path: string, workspace: string): string {
  if (!isAbsolute(path)) return path
  const rel = relative(workspace, path)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : path
}

/** Trace id of the newest turn, so a crashed run still reports one. */
function lastTraceId(events: readonly SessionEvent[]): string {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event !== undefined && event.type === 'turn/start') return event.data.traceId
  }
  return ''
}

/** Files the turn wrote, derived from recorded post-change states. */
function changedFiles(events: readonly SessionEvent[], traceId: string, workspace: string): string[] {
  const seen = new Set<string>()
  for (const event of events) {
    if (event.type !== 'tool/result') continue
    if (traceId !== '' && event.traceId !== traceId) continue
    const after = event.data.stateAfter
    if (after !== undefined && after !== null) seen.add(displayPath(after.path, workspace))
    for (const change of event.data.fileChanges ?? []) {
      const state = change.stateAfter ?? change.stateBefore
      if (state !== null) seen.add(displayPath(state.path, workspace))
    }
  }
  return [...seen].sort()
}

/** Run one task to completion and leave `result.json` plus `trace.md` behind. */
export async function runHeadless(state: AppState, options: HeadlessOptions): Promise<number> {
  const { config } = state
  const resultPath = join(options.logDir, 'result.json')
  const reportPath = join(options.logDir, 'trace.md')
  const toolOutputDir = join(options.logDir, 'tool-output')
  mkdirSync(toolOutputDir, { recursive: true })

  // Snapshots live beside the trace, outside the workspace; the store also
  // excludes the log directory in case a caller nests one inside the other.
  if (config.checkpointMode !== 'none' && config.testCommand === undefined) {
    process.stderr.write('[note] 未配置 test_command，run_tests 不会注册，checkpoint 不会产生快照。\n')
  }
  const checkpoint = config.checkpointMode === 'none'
    ? undefined
    : new WorkspaceCheckpointController({
        store: new WorkspaceStore({
          root: config.cwd,
          checkpointDir: join(options.logDir, 'checkpoints'),
          excludeRoots: [options.logDir],
        }),
        policy: {
          mode: config.checkpointMode,
          maxRollbacks: config.maxRollbacks,
          failureThreshold: config.testFailureThreshold,
          editInterval: config.checkpointInterval,
          maxSteps: config.maxSteps,
        },
      })

  const llm = state.createLlm()
  const compaction = state.createCompaction(llm, (text) => process.stderr.write(`[compact] ${text}\n`))
  const policy = createPolicy(config, runLedgerPath(options.logDir))
  const executor = new NativeToolExecutor({ approve: async () => true, policy })
  const controller = new AbortController()

  let status: RunStatus = 'error'
  let reason = 'error'
  let exitCode = EXIT_FAILURE
  let traceId = ''
  let steps = 0
  let usage = { input: 0, output: 0 }
  let errorMessage: string | null = null
  let answer = ''
  let timedOut = false
  let runStartedAt = Date.now()

  // The budget covers reasoning and tooling only: config loading and process
  // start-up are excluded so every task gets the same window.
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, config.timeoutMs)

  try {
    runStartedAt = Date.now()
    const result = await runExclusive(state.agent, () => runTurn(
      state.agent,
      { text: options.instruction, signal: controller.signal },
      {
        llm,
        tools: state.tools,
        executor,
        systemPrompt: createSystemPrompt(config, state.tools),
        selection: { provider: llm.provider, model: config.model },
        maxSteps: config.maxSteps,
        maxTokens: config.maxTokens,
        temperature: config.temperature,
        compaction: config.autoCompact ? compaction : undefined,
        timeContext: config.timeContext ? {} : false,
        maxToolFailures: config.maxToolFailures,
        spillDir: toolOutputDir,
        checkpointMode: config.checkpointMode,
        checkpoint,
      },
      {
        onText: (chunk) => {
          answer += chunk
          process.stdout.write(chunk)
        },
        onReasoning: () => {},
        onToolCall: (call) => {
          const preview = call.arguments.replace(/\s+/g, ' ').slice(0, 120)
          process.stderr.write(`[tool] ${call.name} ${preview}\n`)
        },
        onToolResult: (_call, toolResult) => {
          process.stderr.write(`[tool] ${toolResult.isError ? 'failed' : 'ok'} · ${toolResult.summary}\n`)
        },
        onNotice: (text) => process.stderr.write(`[note] ${text}\n`),
      },
    ))

    traceId = result.traceId
    steps = result.steps
    usage = { input: result.usage.inputTokens, output: result.usage.outputTokens }
    if (answer.length === 0) process.stdout.write('（模型没有返回内容）\n')
    process.stdout.write('\n')

    switch (result.reason) {
      case 'completed':
      case 'max-tokens':
        status = 'completed'
        reason = result.reason
        exitCode = EXIT_OK
        break
      case 'max-steps':
        status = 'completed'
        reason = 'max-steps'
        exitCode = EXIT_CEILING
        break
      case 'blocked':
        status = 'blocked'
        reason = 'tool-failures'
        exitCode = EXIT_CEILING
        break
      case 'aborted':
        status = 'aborted'
        reason = timedOut ? 'timeout' : 'aborted'
        exitCode = EXIT_CEILING
        break
      default:
        status = 'error'
        reason = 'error'
        exitCode = EXIT_FAILURE
        break
    }
  } catch (error) {
    errorMessage = error instanceof Error ? error.message : String(error)
    if (timedOut) {
      status = 'aborted'
      reason = 'timeout'
      exitCode = EXIT_CEILING
    } else {
      status = 'error'
      reason = 'error'
      exitCode = EXIT_FAILURE
    }
    process.stderr.write(`[error] ${errorMessage}\n`)
  } finally {
    clearTimeout(timer)
    if (traceId === '') traceId = lastTraceId(state.session.events())
    const finishedAt = Date.now()
    const checkpointSummary = checkpoint?.summary()
    // Both files are written synchronously in this block: the audit trail is
    // complete before the caller exits, so a crash cannot truncate it.
    try {
      const record: RunRecord = {
        schema_version: 1,
        task_file: options.taskFile ?? null,
        workspace: config.cwd,
        session_id: state.session.id,
        trace_id: traceId,
        model: config.model,
        harness_git_commit: harnessGitCommit(),
        checkpoint_mode: config.checkpointMode,
        status,
        reason,
        exit_code: exitCode,
        duration_ms: Math.max(0, finishedAt - runStartedAt),
        steps,
        usage,
        files_changed: changedFiles(state.session.events(), traceId, config.cwd),
        limits: {
          max_steps: config.maxSteps,
          timeout_ms: config.timeoutMs,
          max_tool_failures: config.maxToolFailures,
        },
        checkpoints: {
          saved: checkpointSummary?.saved ?? 0,
          rolled_back: checkpointSummary?.rolledBack ?? 0,
          last_id: checkpointSummary?.lastId ?? null,
        },
        idempotency: executor.stats(),
        error: errorMessage,
      }
      writeFileSync(resultPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
      writeFileSync(reportPath, renderTraceMarkdown(state.session.events(), {
        ...options.taskFile === undefined ? {} : { taskFile: options.taskFile },
        workspace: config.cwd,
        traceId,
        model: config.model,
        harnessGitCommit: record.harness_git_commit,
        status,
        reason,
        durationMs: record.duration_ms,
        steps,
        usage: record.usage,
        resultPath,
        ...state.session.tracePath === undefined ? {} : { traceJsonlPath: state.session.tracePath },
        toolOutputDir,
      }), 'utf8')
    } catch (error) {
      process.stderr.write(`[note] 无法写入运行报告：${error instanceof Error ? error.message : String(error)}\n`)
    }
    process.stderr.write(
      `[done] ${((finishedAt - runStartedAt) / 1000).toFixed(1)}s · ↑${usage.input} ↓${usage.output}` +
        ` · session ${state.session.id} · trace ${traceId === '' ? '(未记录)' : traceId}` +
        ` · status ${status}/${reason}\n`,
    )
  }

  return exitCode
}
