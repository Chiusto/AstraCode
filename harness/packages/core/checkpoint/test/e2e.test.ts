/**
 * End-to-end rollback: a scripted model against a real workspace, real tools
 * and the real store. No network, no API key — the point is the wiring.
 * @module @astra/checkpoint/test/e2e
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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
import { WorkspaceCheckpointController, WorkspaceStore } from '../src/index.ts'

/** A model that replays a fixed script, one array of chunks per request. */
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

const ORIGINAL = 'export const ok = true\n'

function writeWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'astra-e2e-'))
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src/order.ts'), ORIGINAL, 'utf8')
  // Public check: red as soon as the source says BROKEN. Exit code is the
  // only signal the checkpoint policy is allowed to read.
  writeFileSync(
    join(root, 'check.js'),
    "const fs = require('node:fs')\nconst code = fs.readFileSync('src/order.ts', 'utf8')\nprocess.exit(code.includes('BROKEN') ? 1 : 0)\n",
    'utf8',
  )
  return root
}

test('绿色测试存档、连续失败后回滚并注入提示', async () => {
  const root = writeWorkspace()
  const session = createSession(mkdtempSync(join(tmpdir(), 'astra-e2e-sessions-')), {
    alias: 'fake',
    cwd: root,
  })
  const store = new WorkspaceStore({
    root,
    checkpointDir: mkdtempSync(join(tmpdir(), 'astra-e2e-ck-')),
  })
  const checkpoint = new WorkspaceCheckpointController({
    store,
    policy: { mode: 'visible_test', maxRollbacks: 2, failureThreshold: 2, editInterval: 2, maxSteps: 6 },
  })

  const llm = new ScriptedLlm([
    call('c1', 'run_tests', {}),
    call('c2', 'write_file', { path: 'src/order.ts', content: 'BROKEN\n' }),
    call('c3', 'run_tests', {}),
    call('c4', 'run_tests', {}),
  ])
  const tools = createTools({ testCommand: 'node check.js' })
  assert.equal(tools.some((tool) => tool.name === 'run_tests'), true)

  const result = await runTurn(
    createAgent(session),
    { text: '把 order.ts 改坏，再看看', signal: new AbortController().signal },
    {
      llm: llm as unknown as Parameters<typeof runTurn>[2]['llm'],
      tools,
      executor: new NativeToolExecutor({ approve: async () => true }),
      systemPrompt: () => 'test',
      selection: { provider: 'fake', model: 'fake' },
      maxSteps: 6,
      // One failure would trip the A1 breaker if red tests counted as tool errors.
      maxToolFailures: 1,
      checkpoint,
    },
    { onText: () => {}, onReasoning: () => {} },
  )

  const events = session.events()
  const types = events.map((event) => event.type)
  const saveIndex = types.indexOf('checkpoint/save')
  const rollbackIndex = types.indexOf('checkpoint/rollback')

  assert.equal(result.reason, 'completed', '红测试不得触发工具失败熔断')
  assert.equal(saveIndex >= 0, true, '绿色测试应写入检查点')
  assert.equal(rollbackIndex > saveIndex, true, '连续失败应回滚到该检查点')

  const saved = events[saveIndex] as SessionEvent<'checkpoint/save'>
  assert.equal(saved.data.reason, 'tests-green')
  assert.equal(saved.data.mode, 'visible_test')

  const rolled = events[rollbackIndex] as SessionEvent<'checkpoint/rollback'>
  assert.equal(rolled.data.reason, 'consecutive-test-failures')
  assert.equal(rolled.data.checkpointId, saved.data.checkpointId)
  assert.equal(rolled.data.rollbackIndex, 1)
  assert.equal(rolled.data.restored > 0, true)

  assert.equal(readFileSync(join(root, 'src/order.ts'), 'utf8'), ORIGINAL, '文件应恢复')

  const notice = events.find(
    (event) => event.type === 'user/message'
      && (event as SessionEvent<'user/message'>).data.source.kind === 'checkpoint-rollback',
  ) as SessionEvent<'user/message'> | undefined
  assert.ok(notice, '回滚后应注入一条用户可见提示')
  assert.equal(notice.data.message.role, 'user')
  assert.equal(/private|hidden/i.test(String(notice.data.message.content)), false)

  const failures = events.filter(
    (event) => event.type === 'tool/result' && (event as SessionEvent<'tool/result'>).data.exitCode === 1,
  ) as SessionEvent<'tool/result'>[]
  assert.equal(failures.length, 2, '两次红测试都应记录 exitCode')
  assert.equal(failures[0]?.data.error?.code, 'TEST_FAILED')
  assert.equal(failures[0]?.data.name, 'run_tests')

  assert.deepEqual(checkpoint.summary(), { saved: 1, rolledBack: 1, lastId: saved.data.checkpointId })
})
