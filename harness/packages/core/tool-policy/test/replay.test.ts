/**
 * Executor-level policy behaviour: replay, retry, blocking — plus the committed
 * Before/After fixtures that record the duplicate-write baseline.
 * @module @astra/tool-policy/test/replay
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { NativeToolExecutor } from '../../tool-executor-native/src/index.ts'
import type { ToolBatchInput, ToolCall, ToolDefinition } from '../../tools/src/contracts.ts'
import { IdempotencyLedger } from '../src/ledger.ts'

const signal = new AbortController().signal

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function call(id: string, name: string, args: Record<string, unknown>): ToolCall {
  return { id, name, arguments: JSON.stringify(args) }
}

function appendTool(counter: { runs: number }): ToolDefinition {
  return {
    name: 'append_file',
    description: 'append',
    parameters: { type: 'object', properties: {} },
    sideEffect: 'write',
    applicableWhen: 'a',
    prohibitedWhen: 'b',
    run: async (args, ctx) => {
      counter.runs += 1
      appendFileSync(join(ctx.cwd, String(args.path)), String(args.content ?? ''), 'utf8')
      return { isError: false, content: `appended ${String(args.content)}`, summary: 'append' }
    },
  }
}

interface ScenarioResult {
  runs: number
  lines: number
  sha256: string
  replayed: boolean
}

/** Same call twice, with the ledger off and on. */
async function duplicateAppend(ledgerEnabled: boolean): Promise<ScenarioResult> {
  const root = mkdtempSync(join(tmpdir(), 'astra-replay-'))
  const counter = { runs: 0 }
  const tools = [appendTool(counter)]
  const executor = ledgerEnabled
    ? new NativeToolExecutor({
        policy: { config: { workspaceOnly: true }, ledger: new IdempotencyLedger(join(root, 'idempotency.jsonl')) },
      })
    : new NativeToolExecutor()
  const input: ToolBatchInput = {
    calls: [call('c1', 'append_file', { path: 'log.txt', content: 'line\n' })],
    signal,
    cwd: root,
    traceId: 'trace-fixture',
    stepScope: '1:0',
  }
  await executor.execute(input, tools)
  // A re-dispatch: same trace and step, different call id on purpose.
  const second = await executor.execute(
    { ...input, calls: [call('c2', 'append_file', { path: 'log.txt', content: 'line\n' })] },
    tools,
  )
  const path = join(root, 'log.txt')
  const content = existsSync(path) ? readFileSync(path, 'utf8') : ''
  return {
    runs: counter.runs,
    lines: content === '' ? 0 : content.trimEnd().split('\n').length,
    sha256: sha256(content),
    replayed: second.results[0]?.result.replayed === true,
  }
}

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8').trim())
}

test('Before：未启用账本，同参重放写两次', async () => {
  const result = await duplicateAppend(false)
  assert.equal(result.runs, 2)
  assert.equal(result.lines, 2)
  assert.equal(result.replayed, false)

  const expected = fixture('before.jsonl')
  assert.deepEqual(
    {
      scenario: expected.scenario,
      idempotency: expected.idempotency,
      executions: result.runs,
      fileLines: result.lines,
      sha256: result.sha256,
      replayed: result.replayed,
    },
    expected,
  )
})

test('After：启用账本，第二次直接重放记录结果', async () => {
  const result = await duplicateAppend(true)
  assert.equal(result.runs, 1)
  assert.equal(result.lines, 1)
  assert.equal(result.replayed, true)

  const expected = fixture('after.jsonl')
  assert.deepEqual(
    {
      scenario: expected.scenario,
      idempotency: expected.idempotency,
      executions: result.runs,
      fileLines: result.lines,
      sha256: result.sha256,
      replayed: result.replayed,
    },
    expected,
  )
})

function readTool(run: ToolDefinition['run']): ToolDefinition {
  return {
    name: 'read_file',
    description: 'read',
    parameters: { type: 'object', properties: {} },
    sideEffect: 'read',
    applicableWhen: 'a',
    prohibitedWhen: 'b',
    run,
  }
}

function executorWith(config: { workspaceOnly: boolean; baseDelayMs?: number }): NativeToolExecutor {
  return new NativeToolExecutor({
    policy: {
      config: {
        workspaceOnly: config.workspaceOnly,
        retry: { maxRetries: 2, baseDelayMs: config.baseDelayMs ?? 1 },
      },
      ledger: new IdempotencyLedger(),
    },
  })
}

test('read 工具对瞬态错误退避重试后成功', async () => {
  let runs = 0
  const tool = readTool(async () => {
    runs += 1
    if (runs < 3) throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })
    return { isError: false, content: 'ok', summary: 'ok' }
  })
  const root = mkdtempSync(join(tmpdir(), 'astra-retry-'))
  const out = await executorWith({ workspaceOnly: true }).execute(
    { calls: [call('c1', 'read_file', { path: 'src/a.ts' })], signal, cwd: root },
    [tool],
  )
  assert.equal(runs, 3)
  assert.equal(out.results[0]?.result.isError, false)
})

test('返回型失败一律不重试', async () => {
  let runs = 0
  const tool = readTool(async () => {
    runs += 1
    return { isError: true, content: 'missing', summary: '缺失' }
  })
  const root = mkdtempSync(join(tmpdir(), 'astra-noretry-'))
  const out = await executorWith({ workspaceOnly: true }).execute(
    { calls: [call('c1', 'read_file', { path: 'src/a.ts' })], signal, cwd: root },
    [tool],
  )
  assert.equal(runs, 1)
  assert.equal(out.results[0]?.result.isError, true)
})

test('tests/ 写入被拦截，工具体未执行', async () => {
  const counter = { runs: 0 }
  const tools = [appendTool(counter)]
  const root = mkdtempSync(join(tmpdir(), 'astra-block-'))
  const out = await executorWith({ workspaceOnly: true }).execute(
    { calls: [call('c1', 'append_file', { path: 'tests\\public\\a.ts', content: 'x' })], signal, cwd: root },
    tools,
  )
  const result = out.results[0]?.result
  assert.equal(counter.runs, 0)
  assert.equal(result?.isError, true)
  assert.equal(result?.isError === true ? result.error.info?.code : '', 'ERR_POLICY_BLOCKED')
})

test('黑名单命令被拦截，进程未启动', async () => {
  let runs = 0
  const tool: ToolDefinition = {
    name: 'run_terminal',
    description: 'shell',
    parameters: { type: 'object', properties: {} },
    sideEffect: 'destructive',
    applicableWhen: 'a',
    prohibitedWhen: 'b',
    run: async () => {
      runs += 1
      return { isError: false, content: 'ran', summary: 'ran' }
    },
  }
  const root = mkdtempSync(join(tmpdir(), 'astra-cmd-'))
  const out = await executorWith({ workspaceOnly: true }).execute(
    { calls: [call('c1', 'run_terminal', { command: 'rm -rf /' })], signal, cwd: root },
    [tool],
  )
  assert.equal(runs, 0)
  assert.equal(out.results[0]?.result.isError, true)
})

test('workspaceOnly 关闭时越界写入放行', async () => {
  const counter = { runs: 0 }
  const parent = mkdtempSync(join(tmpdir(), 'astra-open-'))
  const root = join(parent, 'ws')
  const out = await executorWith({ workspaceOnly: false }).execute(
    { calls: [call('c1', 'append_file', { path: '../outside.txt', content: 'x' })], signal, cwd: root },
    [appendTool(counter)],
  )
  assert.equal(counter.runs, 1)
  assert.equal(out.results[0]?.result.isError, false)
})
