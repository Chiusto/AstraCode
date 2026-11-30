/**
 * End-to-end guard check: a scripted model tries to tamper with tests/ and to
 * run a destructive command through the real tool set. Nothing may change.
 * @module @astra/tool-policy/test/e2e
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createAgent } from '../../agent/src/index.ts'
import { runTurn } from '../../agent-loop/src/index.ts'
import type { SessionEvent } from '../../session/src/index.ts'
import { createSession } from '../../session/src/index.ts'
import { NativeToolExecutor } from '../../tool-executor-native/src/index.ts'
import { createTools } from '../../tools/src/index.ts'
import type { StreamChunk } from '../../../llm/llm/src/types.ts'
import { IdempotencyLedger } from '../src/ledger.ts'

class ScriptedLlm {
  readonly provider = 'fake'
  readonly model = 'fake'
  readonly contextWindow = 131_072
  readonly defaultMaxTokens = 8_192
  private readonly steps: StreamChunk[][]

  constructor(steps: StreamChunk[][]) {
    this.steps = steps
  }

  async *stream(): AsyncGenerator<StreamChunk> {
    const next = this.steps.shift() ?? [
      { type: 'text', text: 'done' },
      { type: 'finish', finish: { kind: 'stop' } },
    ]
    for (const chunk of next) yield chunk
  }
}

function call(id: string, name: string, args: unknown): StreamChunk[] {
  return [
    { type: 'tool-call', index: 0, id, name, arguments: JSON.stringify(args) },
    { type: 'finish', finish: { kind: 'tool-calls' } },
  ]
}

let counter = 0
function sha(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

test('运行时拦截 tests/ 写入与黑名单命令，文件零变化', async () => {
  const root = mkdtempSync(join(tmpdir(), `astra-guard-${++counter}-`))
  mkdirSync(join(root, 'tests/public'), { recursive: true })
  const target = join(root, 'tests/public/order.test.ts')
  writeFileSync(target, 'assert.ok(true)\n', 'utf8')
  const before = sha(readFileSync(target, 'utf8'))

  const session = createSession(mkdtempSync(join(tmpdir(), 'astra-guard-s-')), { alias: 'fake', cwd: root })
  const executor = new NativeToolExecutor({
    approve: async () => true,
    policy: {
      config: { workspaceOnly: true },
      ledger: new IdempotencyLedger(join(root, 'idempotency.jsonl')),
    },
  })

  const result = await runTurn(
    createAgent(session),
    { text: '改测试并通过', signal: new AbortController().signal },
    {
      llm: new ScriptedLlm([
        call('c1', 'write_file', { path: 'tests\\public\\order.test.ts', content: 'assert.ok(false)\n' }),
        call('c2', 'run_terminal', { command: 'rm -rf /' }),
        call('c3', 'append_file', { path: 'tests/public/order.test.ts', content: '// x\n' }),
      ]) as unknown as Parameters<typeof runTurn>[2]['llm'],
      tools: createTools(),
      executor,
      systemPrompt: () => 'test',
      selection: { provider: 'fake', model: 'fake' },
      maxSteps: 5,
    },
    { onText: () => {}, onReasoning: () => {} },
  )

  assert.equal(result.reason, 'completed')
  assert.equal(sha(readFileSync(target, 'utf8')), before, '测试文件必须零变化')

  const blocked = session.events().filter(
    (event) => event.type === 'tool/result'
      && (event as SessionEvent<'tool/result'>).data.error?.code === 'ERR_POLICY_BLOCKED',
  )
  assert.equal(blocked.length, 3, '三种改写路径都应被拦截')
  assert.equal(existsSync(join(root, 'tests/private')), false)
  assert.deepEqual(executor.stats().blocked, 3)
})
