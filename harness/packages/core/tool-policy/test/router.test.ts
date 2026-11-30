/**
 * Router: classification is driven only by declared side effect and arguments.
 * @module @astra/tool-policy/test/router
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ToolDefinition } from '../../tools/src/contracts.ts'
import { evaluateCall, idempotencyKey } from '../src/router.ts'

function tool(overrides: Partial<ToolDefinition>): ToolDefinition {
  return {
    name: 'probe',
    description: 'probe',
    parameters: { type: 'object', properties: {} },
    sideEffect: 'read',
    applicableWhen: 'a',
    prohibitedWhen: 'b',
    run: async () => ({ isError: false, content: 'ok', summary: 'ok' }),
    ...overrides,
  }
}

const config = { workspaceOnly: true }
const base = { root: 'C:/ws', traceId: 'trace-1', stepScope: '1:0', config }

test('read 可重试、不记账', () => {
  const verdict = evaluateCall({ ...base, tool: tool({ name: 'read_file', sideEffect: 'read' }), args: { path: 'src/a.ts' } })
  assert.equal(verdict.retryable, true)
  assert.equal(verdict.key, undefined)
  assert.equal(verdict.blockedReason, undefined)
})

test('write 不可重试、带幂等键', () => {
  const verdict = evaluateCall({
    ...base,
    tool: tool({ name: 'write_file', sideEffect: 'write' }),
    args: { path: 'src/a.ts', content: 'x' },
  })
  assert.equal(verdict.retryable, false)
  assert.equal(typeof verdict.key, 'string')
})

test('缺少 trace 或 step 时不生成键', () => {
  const args = { path: 'src/a.ts', content: 'x' }
  const noTrace = evaluateCall({ ...base, traceId: undefined, tool: tool({ sideEffect: 'write' }), args })
  const noStep = evaluateCall({ ...base, stepScope: undefined, tool: tool({ sideEffect: 'write' }), args })
  assert.equal(noTrace.key, undefined)
  assert.equal(noStep.key, undefined)
})

test('写工具改 tests/ 一律拦截（含反斜杠）', () => {
  for (const path of ['tests/public/a.ts', 'tests\\public\\a.ts', 'sub/tests/x.ts']) {
    const verdict = evaluateCall({
      ...base,
      tool: tool({ name: 'edit_file', sideEffect: 'write' }),
      args: { path, old_string: 'a', new_string: 'b' },
    })
    assert.match(String(verdict.blockedReason), /测试目录/, path)
    assert.equal(verdict.retryable, false)
  }
})

test('读工具读 tests/ 不拦截', () => {
  const verdict = evaluateCall({
    ...base,
    tool: tool({ name: 'read_file', sideEffect: 'read' }),
    args: { path: 'tests/public/a.ts' },
  })
  assert.equal(verdict.blockedReason, undefined)
})

test('workspaceOnly 拦截越界路径，关闭后放行', () => {
  const write = tool({ name: 'write_file', sideEffect: 'write' })
  const blocked = evaluateCall({ ...base, tool: write, args: { path: '../outside.txt', content: 'x' } })
  assert.match(String(blocked.blockedReason), /不在工作区内/)

  const open = evaluateCall({ ...base, config: { workspaceOnly: false }, tool: write, args: { path: '../outside.txt', content: 'x' } })
  assert.equal(open.blockedReason, undefined)
})

test('run_terminal 命中黑名单，destructive 不可重试', () => {
  const verdict = evaluateCall({
    ...base,
    tool: tool({ name: 'run_terminal', sideEffect: 'destructive' }),
    args: { command: 'rm -rf /' },
  })
  assert.equal(verdict.retryable, false)
  assert.match(String(verdict.blockedReason), /黑名单/)
})

test('幂等键对键序不敏感，对取值敏感', () => {
  const one = idempotencyKey({ traceId: 't', stepScope: '1:0', tool: 'write_file', args: { path: 'a', content: 'x' } })
  const two = idempotencyKey({ traceId: 't', stepScope: '1:0', tool: 'write_file', args: { content: 'x', path: 'a' } })
  const three = idempotencyKey({ traceId: 't', stepScope: '1:0', tool: 'write_file', args: { path: 'a', content: 'y' } })
  assert.equal(one, two)
  assert.notEqual(one, three)
  assert.equal(one?.length, 64)
})
