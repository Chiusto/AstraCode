/**
 * Five-minute triage view: one Markdown summary per run, rendered from the
 * session log. Pure function; the caller owns the file path and the flushing.
 * @module @astra/cli/trace-md
 */

import type { SessionEvent } from '../../packages/core/session/src/index.ts'

/** Everything the header needs that is not already in the event log. */
export interface TraceMarkdownMeta {
  /** Instruction file, when the task came from one. */
  taskFile?: string
  workspace: string
  traceId: string
  model: string
  harnessGitCommit: string
  status: string
  reason: string
  durationMs: number
  steps: number
  usage: { input: number; output: number }
  resultPath: string
  traceJsonlPath?: string
  toolOutputDir: string
}

const pad = (value: number, width = 2): string => String(value).padStart(width, '0')

/** Local wall-clock time with milliseconds; the log stores epoch millis. */
function clock(millis: number): string {
  const date = new Date(millis)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
}

function duration(millis: number | undefined): string {
  if (millis === undefined) return '—'
  return millis < 1_000 ? `${millis} ms` : `${(millis / 1_000).toFixed(1)} s`
}

/** A table cell never carries a pipe or a newline. */
function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function shortHash(hash: string | undefined): string {
  return hash === undefined || hash === '' ? '—' : hash.slice(0, 12)
}

/** Added / removed line counts of a unified diff. */
function diffStat(diff: string | undefined): string {
  if (diff === undefined || diff === '') return '—'
  let added = 0
  let removed = 0
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added += 1
    else if (line.startsWith('-') && !line.startsWith('---')) removed += 1
  }
  return `+${added} / -${removed}`
}

/** Render one run as Markdown; empty sections are omitted rather than stubbed. */
export function renderTraceMarkdown(
  events: readonly SessionEvent[],
  meta: TraceMarkdownMeta,
): string {
  // A resumed session keeps earlier turns in the same log; only this task's
  // events belong in this run's report.
  const scoped = meta.traceId === '' ? events : events.filter((event) => event.traceId === meta.traceId)
  const lines: string[] = []

  lines.push(`# 运行记录 ${meta.traceId === '' ? '(未记录)' : meta.traceId}`, '')
  lines.push(`- 任务：${meta.taskFile ?? '（来自命令行输入）'}`)
  lines.push(`- 状态：${meta.status}（${meta.reason}）`)
  lines.push(`- 模型：${meta.model}`)
  lines.push(`- harness 提交：${meta.harnessGitCommit}`)
  lines.push(`- 耗时：${duration(meta.durationMs)} · 步数 ${meta.steps} · ↑${meta.usage.input} ↓${meta.usage.output}`)
  lines.push(`- 工作区：${meta.workspace}`)
  lines.push(`- 结果：${meta.resultPath}`)
  if (meta.traceJsonlPath !== undefined) lines.push(`- 事件流：${meta.traceJsonlPath}`)
  lines.push(`- 工具原文：${meta.toolOutputDir}`)
  lines.push('')

  // One row per accepted tool call, joined with the result that answered it.
  const results = new Map<string, SessionEvent<'tool/result'>>()
  for (const event of scoped) {
    if (event.type === 'tool/result') {
      const message = event.data.message as { tool_call_id?: string } | undefined
      if (message?.tool_call_id !== undefined) results.set(message.tool_call_id, event)
    }
  }
  const calls = scoped.filter((event) => event.type === 'tool/call')
  lines.push('## 时间线', '')
  if (calls.length === 0) {
    lines.push('（本轮没有调用工具）')
  } else {
    lines.push('| 步 | 工具 | 耗时 | 状态 | 时间 |')
    lines.push('| --- | --- | --- | --- | --- |')
    for (const call of calls) {
      if (call.type !== 'tool/call') continue
      const result = results.get(call.data.callId)
      const data = result?.type === 'tool/result' ? result.data : undefined
      const status = data === undefined
        ? '无结果'
        : data.replayed === true
          ? '重放'
          : data.error?.code === 'ERR_POLICY_BLOCKED'
            ? '**拦截**'
            : data.error !== undefined ? '**失败**' : '成功'
      lines.push(
        `| ${call.data.stepIndex + 1} | ${cell(call.data.name)} | ${duration(result?.type === 'tool/result' ? result.data.durationMs : undefined)} | ${status} | ${clock(call.time)} |`,
      )
    }
  }
  lines.push('')

  const checkpoints = scoped.filter(
    (event) => event.type === 'checkpoint/save' || event.type === 'checkpoint/rollback',
  )
  if (checkpoints.length > 0) {
    lines.push('## Checkpoint', '')
    lines.push('| 时间 | 动作 | 检查点 | 说明 |')
    lines.push('| --- | --- | --- | --- |')
    for (const event of checkpoints) {
      if (event.type === 'checkpoint/save') {
        const data = (event as SessionEvent<'checkpoint/save'>).data
        const why = data.reason === 'tests-green' ? '可见测试通过' : '随机间隔'
        lines.push(`| ${clock(event.time)} | 保存 | ${data.checkpointId} | 第 ${data.step} 步 · ${data.files} 个文件 · ${why} |`)
      } else if (event.type === 'checkpoint/rollback') {
        const data = (event as SessionEvent<'checkpoint/rollback'>).data
        const why = data.reason === 'consecutive-test-failures' ? '连续测试失败' : '步数预算'
        lines.push(
          `| ${clock(event.time)} | **回滚** | ${data.checkpointId} | 第 ${data.step} 步 · 恢复 ${data.restored} · 删除 ${data.removed} · ${why} |`,
        )
      }
    }
    lines.push('')
  }

  const changes = scoped.filter(
    (event) =>
      event.type === 'tool/result' &&
      (event.data.stateBefore !== undefined ||
        event.data.stateAfter !== undefined ||
        event.data.fileChanges !== undefined),
  )
  if (changes.length > 0) {
    lines.push('## 文件变更', '')
    lines.push('| 文件 | 变更前 | 变更后 | Diff |')
    lines.push('| --- | --- | --- | --- |')
    for (const event of changes) {
      if (event.type !== 'tool/result') continue
      if (event.data.fileChanges !== undefined) {
        for (const change of event.data.fileChanges) {
          const path = change.stateAfter?.path ?? change.stateBefore?.path ?? '—'
          lines.push(
            `| ${cell(path)} | ${shortHash(change.stateBefore?.sha256)} | ${shortHash(change.stateAfter?.sha256)} | ${diffStat(change.unifiedDiff)} |`,
          )
        }
        continue
      }
      const path = event.data.stateAfter?.path ?? event.data.stateBefore?.path ?? '—'
      lines.push(
        `| ${cell(path)} | ${shortHash(event.data.stateBefore?.sha256)} | ${shortHash(event.data.stateAfter?.sha256)} | ${diffStat(event.data.unifiedDiff)} |`,
      )
    }
    lines.push('')
  }

  const failures = scoped.filter(
    (event) => event.type === 'tool/result' && event.data.error !== undefined,
  )
  if (failures.length > 0) {
    lines.push('## 错误', '')
    lines.push('| 步 | 代码 | 可重试 | 消息 |')
    lines.push('| --- | --- | --- | --- |')
    for (const event of failures) {
      if (event.type !== 'tool/result') continue
      const error = event.data.error
      if (error === undefined) continue
      lines.push(
        `| ${event.data.stepIndex + 1} | **${cell(error.code)}** | ${error.retryable ? '是' : '否'} | ${cell(error.message.slice(0, 300))} |`,
      )
    }
    lines.push('')
  }

  const spills = scoped.filter((event) => event.type === 'tool/result' && event.data.spill !== undefined)
  if (spills.length > 0) {
    lines.push('## 工具原文', '')
    for (const event of spills) {
      if (event.type !== 'tool/result' || event.data.spill === undefined) continue
      const spill = event.data.spill
      const parts = [spill.stdout, spill.stderr].filter((item): item is string => item !== undefined)
      const note = spill.truncated === true ? '（超过上限，尾部已丢弃）' : ''
      lines.push(`- 步 ${event.data.stepIndex + 1}：${spill.bytes} 字节 ${note}`)
      for (const part of parts) lines.push(`  - ${part}`)
    }
    lines.push('')
  }

  return lines.join('\n')
}
