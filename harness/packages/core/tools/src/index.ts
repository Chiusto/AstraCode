/**
 * Local tool set: shell, file read/write, exact edits, directory listing.
 * Every tool returns plain text that is fed back to the model verbatim.
 * @module @astra/tools
 */

import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { ToolSchema } from '../../../llm/llm/src/index.ts'
import { TextRetainer } from '../../../util/output-retention/src/index.ts'
import type { ToolContext, ToolDefinition, ToolResult } from './contracts.ts'
import { fileState, unifiedDiff } from './diff.ts'
import { TERMINAL_OUTPUT_BYTES, retainText } from './presentation.ts'
import { diffSnapshots, snapshotWorkspace } from './snapshot.ts'

export {
  APPROVAL_ERROR_NAME,
  APPROVAL_REJECTED,
  TOOL_ABORTED,
  TOOL_ABORTED_BEFORE_DISPATCH,
  ToolNotFoundError,
} from './contracts.ts'
export type {
  ApprovalErrorCode,
  SpillTarget,
  ToolBatchInput,
  ToolBatchResult,
  ToolCallResult,
  ToolContext,
  ToolDefinition,
  ToolErrorInfo,
  ToolExecutionFailure,
  ToolExecutionResult,
  ToolExecutionSuccess,
  ToolExecutor,
  ToolFailure,
  ToolModelInput,
  ToolResult,
  ToolSideEffect,
} from './contracts.ts'
export { TERMINAL_OUTPUT_BYTES, retainText } from './presentation.ts'

const MAX_FILE_BYTES = 2_000_000

/** Bytes one spill file may hold; beyond it the tail is dropped and flagged. */
const MAX_SPILL_BYTES = 8 * 1024 * 1024

/** Collects a full stream for one call, then writes it in a single synchronous step. */
class SpillBuffer {
  readonly path: string
  private readonly chunks: string[] = []
  private held = 0
  private dropped = 0

  constructor(path: string) {
    this.path = path
  }

  push(chunk: string): void {
    const size = Buffer.byteLength(chunk, 'utf8')
    if (this.held >= MAX_SPILL_BYTES) {
      this.dropped += size
      return
    }
    this.chunks.push(chunk)
    this.held += size
  }

  finish(): { path: string; bytes: number; truncated: boolean } {
    writeFileSync(this.path, this.chunks.join(''), 'utf8')
    return { path: this.path, bytes: this.held, truncated: this.dropped > 0 }
  }
}

/** Open a spill file for one stream; undefined when disabled or unwritable. */
function openSpill(
  target: ToolContext['spill'],
  tool: string,
  stream: 'stdout' | 'stderr',
): SpillBuffer | undefined {
  if (target === undefined) return undefined
  try {
    mkdirSync(target.dir, { recursive: true })
    return new SpillBuffer(join(target.dir, `${target.seq}-${tool}-${stream}.txt`))
  } catch {
    return undefined
  }
}

/** Write a collected stream; a failed write must not fail the tool call. */
function closeSpill(buffer: SpillBuffer | undefined): { path: string; bytes: number; truncated: boolean } | undefined {
  if (buffer === undefined) return undefined
  try {
    return buffer.finish()
  } catch {
    return undefined
  }
}

let shellCache: string | boolean | undefined

/** Prefer bash when available so the agent and the user share one dialect. */
function shellOption(): string | boolean {
  if (shellCache !== undefined) return shellCache
  if (process.platform !== 'win32') {
    shellCache = true
    return shellCache
  }
  const candidates = [
    process.env.SHELL,
    process.env.BASH,
    'C:/Program Files/Git/bin/bash.exe',
    'C:/Program Files/Git/usr/bin/bash.exe',
  ]
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      shellCache = candidate
      return shellCache
    }
  }
  shellCache = true
  return shellCache
}

const ok = (
  content: string,
  summary: string,
  diff?: ToolResult['diff'],
  fileChange?: ToolResult['fileChange'],
): ToolResult => ({
  content,
  isError: false,
  summary,
  ...diff ? { diff } : {},
  ...fileChange === undefined ? {} : { fileChange },
})
const fail = (content: string, summary: string): ToolResult => ({ content, isError: true, summary })

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  if (typeof value !== 'string' || value.length === 0) throw new Error(`参数 ${key} 必须是非空字符串`)
  return value
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key]
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
  return undefined
}

function resolveToolPath(input: string, ctx: ToolContext): string {
  let p = input.trim()
  if (p === '~') p = process.env.USERPROFILE ?? process.env.HOME ?? p
  else if (p.startsWith('~/') || p.startsWith('~\\')) {
    p = join(process.env.USERPROFILE ?? process.env.HOME ?? '', p.slice(2))
  }
  return resolve(ctx.cwd, p)
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** Run a shell command, capturing output until it exits or is cancelled. */
async function runTerminal(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const command = requireString(args, 'command')
  const cwd = optionalString(args, 'cwd') ? resolveToolPath(optionalString(args, 'cwd') as string, ctx) : ctx.cwd
  const requested = optionalNumber(args, 'timeout_ms') ?? 120_000
  const timeout = Math.min(Math.max(requested, 1_000), 600_000)

  if (!existsSync(cwd)) return fail(`目录不存在：${cwd}`, '目录不存在')

  // A heredoc or redirection bypasses the structured writers, so the source tree
  // is photographed before and after the command and any drift is recorded as a
  // normal FileChange.
  const beforeState = snapshotWorkspace(cwd)

  // Each stream keeps a byte-bounded head and tail while the process runs, so a
  // chatty command cannot grow memory without limit.
  const out = new TextRetainer({ kind: 'headTail', headBytes: 32_768, tailBytes: 8_192 })
  const err = new TextRetainer({ kind: 'headTail', headBytes: 32_768, tailBytes: 8_192 })
  // The retainer feeds the model; the spill keeps the whole stream for audit.
  const spillOut = openSpill(ctx.spill, 'run_terminal', 'stdout')
  const spillErr = openSpill(ctx.spill, 'run_terminal', 'stderr')
  let exitCode: number | null = null
  let spawnError: string | undefined
  let timedOut = false

  const child = spawn(command, {
    cwd,
    shell: shellOption(),
    windowsHide: true,
    env: {
      ...process.env,
      GIT_PAGER: 'cat',
      PAGER: 'cat',
      GIT_TERMINAL_PROMPT: '0',
      NO_COLOR: process.env.NO_COLOR ?? '',
    },
  })

  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    out.push(chunk)
    spillOut?.push(chunk)
  })
  child.stderr?.on('data', (chunk: string) => {
    err.push(chunk)
    spillErr?.push(chunk)
  })

  const kill = (): void => {
    if (child.exitCode !== null || child.signalCode !== null) return
    child.kill('SIGTERM')
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }, 1_500).unref()
  }

  const onAbort = (): void => kill()
  ctx.signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    kill()
  }, timeout)

  await new Promise<void>((done) => {
    child.on('error', (error) => {
      spawnError = error.message
      done()
    })
    child.on('close', (code) => {
      exitCode = code
      done()
    })
  })

  clearTimeout(timer)
  ctx.signal.removeEventListener('abort', onAbort)

  if (spawnError) return fail(`无法启动命令：${spawnError}`, '启动失败')

  const stdout = out.finish()
  const stderr = err.finish()
  const parts: string[] = []
  parts.push(`exit code: ${exitCode ?? 'null'}${timedOut ? `（超时 ${timeout} ms 后终止）` : ''}`)
  if (ctx.signal.aborted) parts.push('（用户取消了这次调用）')
  parts.push(`cwd: ${cwd}`)
  parts.push('--- stdout ---')
  parts.push(stdout.text.trim() === '' ? '（无输出）' : retainText(stdout.text.replace(/\s+$/, ''), TERMINAL_OUTPUT_BYTES, '需要中间内容时请缩小命令输出范围或重定向到文件后再分段读取。'))
  if (stderr.text.trim() !== '') {
    parts.push('--- stderr ---')
    parts.push(retainText(stderr.text.replace(/\s+$/, ''), TERMINAL_OUTPUT_BYTES, '需要中间内容时请缩小命令输出范围或重定向到文件后再分段读取。'))
  }

  const firstLine = (stdout.text.trim().split(/\r?\n/)[0] ?? '').slice(0, 60)
  const label = `exit ${exitCode ?? 'null'}${timedOut ? ' · 超时' : ''}`
  const spilledOut = closeSpill(spillOut)
  const spilledErr = closeSpill(spillErr)
  const spill = spilledOut === undefined && spilledErr === undefined
    ? undefined
    : {
        ...spilledOut === undefined ? {} : { stdout: spilledOut.path },
        ...spilledErr === undefined ? {} : { stderr: spilledErr.path },
        bytes: (spilledOut?.bytes ?? 0) + (spilledErr?.bytes ?? 0),
        ...spilledOut?.truncated === true || spilledErr?.truncated === true ? { truncated: true } : {},
      }
  const fileChanges = diffSnapshots(beforeState, snapshotWorkspace(cwd))
  return {
    isError: exitCode !== 0 || timedOut,
    content: parts.join('\n'),
    summary: firstLine === '' ? label : `${label} · ${firstLine}`,
    exitCode: exitCode ?? (timedOut ? 124 : 1),
    ...spill === undefined ? {} : { spill },
    ...fileChanges.length === 0
      ? {}
      : {
          fileChanges,
          // Keep the singular field populated for consumers that predate multi-file writes.
          ...fileChanges.length === 1 ? { fileChange: fileChanges[0] } : {},
        },
  }
}

/**
 * Run the harness-configured public test command. It accepts no arguments on
 * purpose: the model cannot choose a path or a command, so it can never reach
 * a hidden suite. The exit code alone decides pass/fail.
 */
async function runTests(
  command: string,
  timeoutMs: number,
  ctx: ToolContext,
): Promise<ToolResult> {
  const cwd = ctx.cwd
  if (!existsSync(cwd)) return fail(`目录不存在：${cwd}`, '目录不存在')

  const out = new TextRetainer({ kind: 'headTail', headBytes: 32_768, tailBytes: 8_192 })
  const err = new TextRetainer({ kind: 'headTail', headBytes: 32_768, tailBytes: 8_192 })
  const spillOut = openSpill(ctx.spill, 'run_tests', 'stdout')
  const spillErr = openSpill(ctx.spill, 'run_tests', 'stderr')
  let exitCode: number | null = null
  let spawnError: string | undefined
  let timedOut = false
  const timeout = Math.min(Math.max(timeoutMs, 5_000), 600_000)

  const child = spawn(command, {
    cwd,
    shell: shellOption(),
    windowsHide: true,
    env: {
      ...process.env,
      GIT_PAGER: 'cat',
      PAGER: 'cat',
      GIT_TERMINAL_PROMPT: '0',
      NO_COLOR: process.env.NO_COLOR ?? '',
    },
  })

  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    out.push(chunk)
    spillOut?.push(chunk)
  })
  child.stderr?.on('data', (chunk: string) => {
    err.push(chunk)
    spillErr?.push(chunk)
  })

  const kill = (): void => {
    if (child.exitCode !== null || child.signalCode !== null) return
    child.kill('SIGTERM')
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }, 1_500).unref()
  }

  const onAbort = (): void => kill()
  ctx.signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    kill()
  }, timeout)

  await new Promise<void>((done) => {
    child.on('error', (error) => {
      spawnError = error.message
      done()
    })
    child.on('close', (code) => {
      exitCode = code
      done()
    })
  })

  clearTimeout(timer)
  ctx.signal.removeEventListener('abort', onAbort)

  const stdout = out.finish()
  const stderr = err.finish()
  const spilledOut = closeSpill(spillOut)
  const spilledErr = closeSpill(spillErr)
  const spill = spilledOut === undefined && spilledErr === undefined
    ? undefined
    : {
        ...spilledOut === undefined ? {} : { stdout: spilledOut.path },
        ...spilledErr === undefined ? {} : { stderr: spilledErr.path },
        bytes: (spilledOut?.bytes ?? 0) + (spilledErr?.bytes ?? 0),
        ...spilledOut?.truncated === true || spilledErr?.truncated === true ? { truncated: true } : {},
      }

  if (spawnError !== undefined) {
    return {
      isError: true,
      content: `无法启动测试命令：${spawnError}\ncommand: ${command}`,
      summary: '测试启动失败',
      exitCode: 127,
      ...spill === undefined ? {} : { spill },
    }
  }

  const passed = exitCode === 0 && !timedOut
  const parts: string[] = []
  parts.push(`tests: ${passed ? 'PASS' : 'FAIL'}`)
  parts.push(`exit code: ${exitCode ?? 'null'}${timedOut ? `（超时 ${timeout} ms 后终止）` : ''}`)
  parts.push(`command: ${command}`)
  parts.push('--- stdout ---')
  parts.push(stdout.text.trim() === '' ? '（无输出）' : retainText(stdout.text.replace(/\s+$/, ''), TERMINAL_OUTPUT_BYTES, '完整输出已写入 tool-output，请缩小测试范围或直接读该文件。'))
  if (stderr.text.trim() !== '') {
    parts.push('--- stderr ---')
    parts.push(retainText(stderr.text.replace(/\s+$/, ''), TERMINAL_OUTPUT_BYTES, '完整输出已写入 tool-output，请缩小测试范围或直接读该文件。'))
  }

  return {
    isError: !passed,
    content: parts.join('\n'),
    summary: `测试${passed ? '通过' : '未通过'} · exit ${exitCode ?? 'null'}${timedOut ? ' · 超时' : ''}`,
    exitCode: exitCode ?? (timedOut ? 124 : 1),
    ...spill === undefined ? {} : { spill },
  }
}

/** Read a UTF-8 text file with line numbers. */
async function readFile(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {  const path = resolveToolPath(requireString(args, 'path'), ctx)
  if (!existsSync(path)) return fail(`文件不存在：${path}`, '文件不存在')
  const stat = statSync(path)
  if (stat.isDirectory()) return fail(`${path} 是目录，请用 list_dir`, '是目录')
  if (stat.size > MAX_FILE_BYTES) {
    return fail(`文件过大（${humanSize(stat.size)}），请用 run_terminal 分段读取`, '文件过大')
  }
  const buffer = readFileSync(path)
  if (buffer.includes(0)) return fail(`${path} 看起来是二进制文件（${humanSize(stat.size)}）`, '二进制文件')
  const text = buffer.toString('utf8').replace(/\r?\n$/, '')
  const lines = text.split(/\r?\n/)
  const offset = Math.max(0, (optionalNumber(args, 'offset') ?? 1) - 1)
  const limit = Math.max(1, optionalNumber(args, 'limit') ?? 2_000)
  const slice = lines.slice(offset, offset + limit)
  if (slice.length === 0) return ok(`（第 ${offset + 1} 行之后没有内容，共 ${lines.length} 行）`, '空范围')
  const numbered = slice
    .map((line, index) => `${String(offset + index + 1).padStart(6, ' ')}  ${line}`)
    .join('\n')
  const truncated = offset + slice.length < lines.length
  const header = `${path}（共 ${lines.length} 行${truncated ? `，已截断到第 ${offset + slice.length} 行` : ''}）`
  return ok(`${header}\n${numbered}`, `${slice.length} 行`)
}

/** Create or overwrite a file, making parent directories as needed. */
async function writeFile(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const path = resolveToolPath(requireString(args, 'path'), ctx)
  const content = typeof args.content === 'string' ? args.content : undefined
  if (content === undefined) return fail('参数 content 必须是字符串', '缺少内容')
  mkdirSync(dirname(path), { recursive: true })
  const existed = existsSync(path)
  const beforeText = existed && statSync(path).size <= MAX_FILE_BYTES ? readFileSync(path, 'utf8') : undefined
  writeFileSync(path, content, 'utf8')
  const bytes = Buffer.byteLength(content, 'utf8')
  const lines = content === '' ? 0 : content.replace(/\r?\n$/, '').split(/\r?\n/).length
  return ok(
    `${existed ? '已覆盖' : '已创建'} ${path}（${bytes} 字节，${lines} 行）`,
    `${existed ? '覆盖' : '创建'} ${path} · ${lines} 行`,
    { before: beforeText ?? '', after: content },
    {
      stateBefore: beforeText === undefined ? null : fileState(path, beforeText),
      stateAfter: fileState(path, content),
      unifiedDiff: unifiedDiff(beforeText ?? '', content, path),
    },
  )
}

/** Replace one exact occurrence (or all) of a snippet. */
async function editFile(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const path = resolveToolPath(requireString(args, 'path'), ctx)
  const oldString = requireString(args, 'old_string')
  const newString = typeof args.new_string === 'string' ? args.new_string : undefined
  if (newString === undefined) return fail('参数 new_string 必须是字符串', '缺少内容')
  if (!existsSync(path)) return fail(`文件不存在：${path}`, '文件不存在')

  const text = readFileSync(path, 'utf8')
  const count = text.split(oldString).length - 1
  if (count === 0) return fail('没有找到要替换的内容。请先用 read_file 确认原文（注意缩进与换行）。', '未匹配')
  const replaceAll = args.replace_all === true
  if (count > 1 && !replaceAll) {
    return fail(`该片段出现 ${count} 次，请提供更长的上下文，或设置 replace_all: true。`, `${count} 处匹配`)
  }
  const next = replaceAll ? text.split(oldString).join(newString) : text.replace(oldString, newString)
  writeFileSync(path, next, 'utf8')
  return ok(
    `已修改 ${path}（替换 ${replaceAll ? count : 1} 处）`,
    `修改 ${path} · ${replaceAll ? count : 1} 处`,
    { before: text, after: next },
    {
      stateBefore: fileState(path, text),
      stateAfter: fileState(path, next),
      unifiedDiff: unifiedDiff(text, next, path),
    },
  )
}

/** Append text to a file, creating it when missing. Not idempotent by design. */
async function appendFile(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const path = resolveToolPath(requireString(args, 'path'), ctx)
  const content = typeof args.content === 'string' ? args.content : undefined
  if (content === undefined) return fail('参数 content 必须是字符串', '缺少内容')
  mkdirSync(dirname(path), { recursive: true })
  const existed = existsSync(path)
  const beforeText = existed && statSync(path).size <= MAX_FILE_BYTES ? readFileSync(path, 'utf8') : ''
  appendFileSync(path, content, 'utf8')
  const afterText = beforeText + content
  const bytes = Buffer.byteLength(content, 'utf8')
  return ok(
    `${existed ? '已追加' : '已创建并写入'} ${path}（追加 ${bytes} 字节）`,
    `追加 ${path} · ${bytes} 字节`,
    { before: beforeText, after: afterText },
    {
      stateBefore: existed ? fileState(path, beforeText) : null,
      stateAfter: fileState(path, afterText),
      unifiedDiff: unifiedDiff(beforeText, afterText, path),
    },
  )
}

/** List one directory. */
async function listDir(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const path = resolveToolPath(optionalString(args, 'path') ?? '.', ctx)
  if (!existsSync(path)) return fail(`目录不存在：${path}`, '目录不存在')
  if (!statSync(path).isDirectory()) return fail(`${path} 不是目录`, '不是目录')

  const entries = readdirSync(path, { withFileTypes: true })
    .map((entry) => {
      if (entry.isDirectory()) return { name: `${entry.name}/`, size: -1 }
      try {
        return { name: entry.name, size: statSync(join(path, entry.name)).size }
      } catch {
        return { name: entry.name, size: 0 }
      }
    })
    .sort((a, b) => {
      const aDir = a.size < 0 ? 0 : 1
      const bDir = b.size < 0 ? 0 : 1
      return aDir - bDir || a.name.localeCompare(b.name)
    })

  const limit = 300
  const shown = entries.slice(0, limit)
  const lines = shown.map((entry) => (entry.size < 0 ? entry.name : `${entry.name}  ${humanSize(entry.size)}`))
  if (entries.length > limit) lines.push(`… 还有 ${entries.length - limit} 项`)
  return ok(`${path}\n${lines.join('\n') || '（空目录）'}`, `${entries.length} 项`)
}

export interface CreateToolsOptions {
  /** Command running the public test suite; registers `run_tests` only when set. */
  testCommand?: string
  /** Per-invocation timeout for `run_tests`. */
  testTimeoutMs?: number
}

/** The default tool set advertised to the model. */
export function createTools(options: CreateToolsOptions = {}): ToolDefinition[] {
  const tools: ToolDefinition[] = [
    {
      name: 'run_terminal',
      description:
        'Run a shell command in the working directory and return stdout, stderr and the exit code. ' +
        'Use it to inspect the repository, run tests or builds. GNU bash syntax on Windows.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The full command line to execute.' },
          cwd: { type: 'string', description: 'Optional working directory; defaults to the session cwd.' },
          timeout_ms: { type: 'number', description: 'Timeout in milliseconds. Default 120000, max 600000.' },
        },
        required: ['command'],
        additionalProperties: false,
      },
      sideEffect: 'destructive',
      applicableWhen: '需要运行命令、构建或检查仓库状态，且没有专用工具可用。',
      prohibitedWhen:
        '读写文件或列目录时改用专用工具；修改源码文件严禁使用 shell 重定向或 heredoc，必须用 edit_file 或 write_file；' +
        '不要用 shell 改写 tests/ 下的文件。',
      run: runTerminal,
    },
    {
      name: 'read_file',
      description: 'Read a UTF-8 text file and return it with line numbers. Use offset/limit for large files.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path, absolute or relative to the session cwd.' },
          offset: { type: 'number', description: '1-based first line to read. Default 1.' },
          limit: { type: 'number', description: 'Maximum number of lines. Default 2000.' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      sideEffect: 'read',
      applicableWhen: '已知文件路径，需要看到带行号的原文。',
      prohibitedWhen: '目录用 list_dir；大文件先确认行号范围，避免整文件读出。',
      run: readFile,
    },
    {
      name: 'write_file',
      description: 'Create or fully overwrite a UTF-8 text file. Prefer edit_file for small changes.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path, absolute or relative to the session cwd.' },
          content: { type: 'string', description: 'Complete file content.' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
      sideEffect: 'write',
      applicableWhen: '新建文件，或确实需要整体重写已有文件。',
      prohibitedWhen: '只改几行时用 edit_file，避免覆盖掉未读到的内容。',
      run: writeFile,
    },
    {
      name: 'edit_file',
      description:
        'Replace an exact snippet in a file. old_string must match the file byte for byte, ' +
        'including indentation. Fails when the snippet is missing or ambiguous.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path.' },
          old_string: { type: 'string', description: 'Exact text to replace.' },
          new_string: { type: 'string', description: 'Replacement text.' },
          replace_all: { type: 'boolean', description: 'Replace every occurrence. Default false.' },
        },
        required: ['path', 'old_string', 'new_string'],
        additionalProperties: false,
      },
      sideEffect: 'write',
      applicableWhen: '已用 read_file 确认原文，需要精确替换一处或全部片段。',
      prohibitedWhen: '未读原文、或片段可能多次出现时先确认上下文。',
      run: editFile,
    },
    {
      name: 'append_file',
      description:
        'Append UTF-8 text to a file, creating it when missing. Non-idempotent: calling it twice with the same ' +
        'arguments appends twice.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path, absolute or relative to the session cwd.' },
          content: { type: 'string', description: 'Text to append.' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
      sideEffect: 'write',
      applicableWhen: '追加日志或片段，并需要保留文件已有内容。',
      prohibitedWhen: '需要替换已有内容时用 edit_file 或 write_file。',
      run: appendFile,
    },
    {
      name: 'list_dir',
      description: 'List one directory, directories first.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Directory path. Defaults to the session cwd.' },
        },
        additionalProperties: false,
      },
      sideEffect: 'read',
      applicableWhen: '不知道目录里有什么，需要先看清结构。',
      prohibitedWhen: '已知具体文件时用 read_file，不要反复列同一层。',
      run: listDir,
    },
  ]

  // Registered only when the harness supplies a command, so `toolsetHash`
  // records whether this run could self-check at all.
  const command = options.testCommand?.trim()
  if (command !== undefined && command !== '') {
    const timeoutMs = options.testTimeoutMs ?? 120_000
    tools.push({
      name: 'run_tests',
      description: "Run this project's public test suite. Takes no arguments; the command is fixed by the harness.",
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      sideEffect: 'read',
      applicableWhen: '改完代码后需要可见测试信号，或想确认当前状态是否可用。',
      prohibitedWhen: '不要用它替代 read_file 查看具体断言；它只返回退出码与输出。',
      run: (_args, ctx) => runTests(command, timeoutMs, ctx),
    })
  }
  return tools
}

/** Convert tool definitions into the wire schemas sent to the API. */
export function toolSchemas(tools: readonly ToolDefinition[]): ToolSchema[] {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      // The provider only accepts name/description/parameters, so the two
      // selection clauses ride along in the description.
      description: `${tool.description}\nApplicable when: ${tool.applicableWhen}\nDo not use when: ${tool.prohibitedWhen}`,
      parameters: tool.parameters,
    },
  }))
}
