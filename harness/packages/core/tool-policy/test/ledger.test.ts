/**
 * Ledger durability: reload from disk, first-write-wins, size cap.
 * @module @astra/tool-policy/test/ledger
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { MAX_LEDGER_CONTENT_CHARS, IdempotencyLedger } from '../src/ledger.ts'

function record(key: string, content = 'ok') {
  return { key, tool: 'write_file', step: '1:0', at: '2026-01-01T00:00:00.000Z', isError: false, content, summary: 'done' }
}

test('写入后可重载，每个键只保留第一次结果', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'astra-ledger-')), 'idempotency.jsonl')
  const ledger = new IdempotencyLedger(path)
  ledger.record(record('k1'))
  ledger.record(record('k1', 'second'))
  assert.equal(ledger.size, 1)
  assert.equal(ledger.get('k1')?.content, 'ok')

  const reloaded = new IdempotencyLedger(path)
  assert.equal(reloaded.size, 1)
  assert.equal(reloaded.get('k1')?.summary, 'done')
  assert.equal(readFileSync(path, 'utf8').trim().split('\n').length, 1)
})

test('未命中的查询不计入重放次数', () => {
  const ledger = new IdempotencyLedger()
  ledger.record(record('k1'))
  ledger.get('missing')
  ledger.get('k1')
  ledger.get('k1')
  assert.deepEqual(ledger.stats(), { recorded: 1, replayed: 2 })
})

test('超长内容截断并标记', () => {
  const ledger = new IdempotencyLedger()
  const long = 'x'.repeat(MAX_LEDGER_CONTENT_CHARS + 100)
  ledger.record(record('k1', long))
  const stored = ledger.get('k1')
  assert.equal(stored?.truncated, true)
  assert.equal(stored.content.length < long.length, true)
})

test('目录不存在时自动创建', () => {
  const root = mkdtempSync(join(tmpdir(), 'astra-ledger-'))
  const path = join(root, 'nested', 'idempotency.jsonl')
  const ledger = new IdempotencyLedger(path)
  ledger.record(record('k1'))
  assert.equal(new IdempotencyLedger(path).size, 1)
})
