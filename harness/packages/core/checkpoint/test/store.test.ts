/**
 * Snapshot store: round trip, exclusions, dedupe and pruning.
 * @module @astra/checkpoint/test/store
 */

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { WorkspaceStore } from '../src/store.ts'

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content, 'utf8')
}

/** A workspace with one source file, one test file and a dependency folder. */
function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'astra-ws-'))
  write(join(root, 'src/order.ts'), 'v1\n')
  write(join(root, 'src/coupon.ts'), 'c1\n')
  write(join(root, 'tests/public/order.test.ts'), 'public\n')
  write(join(root, 'tests/private/secret.test.ts'), 'hidden\n')
  write(join(root, 'node_modules/dep/index.js'), 'dep\n')
  return root
}

function storeFor(root: string, extra: { excludeRoots?: string[] } = {}): WorkspaceStore {
  return new WorkspaceStore({
    root,
    checkpointDir: mkdtempSync(join(tmpdir(), 'astra-ck-')),
    ...extra,
  })
}

test('恢复内容并删除快照之后新增的文件', () => {
  const root = workspace()
  const store = storeFor(root)
  const manifest = store.save({ seq: 3, mode: 'visible_test', reason: 'tests-green' })

  write(join(root, 'src/order.ts'), 'v2\n')
  write(join(root, 'src/ghost.ts'), 'tmp\n')
  rmSync(join(root, 'src/coupon.ts'))

  const { restored, removed } = store.restore(manifest)

  assert.equal(readFileSync(join(root, 'src/order.ts'), 'utf8'), 'v1\n')
  assert.equal(readFileSync(join(root, 'src/coupon.ts'), 'utf8'), 'c1\n')
  assert.equal(existsSync(join(root, 'src/ghost.ts')), false)
  assert.equal(restored, manifest.entries.length)
  assert.equal(removed, 1)
})

test('tests/private 与 node_modules 不进快照，回滚也不会删它们', () => {
  const root = workspace()
  const store = storeFor(root)
  const manifest = store.save({ seq: 1, mode: 'visible_test', reason: 'tests-green' })

  assert.equal(manifest.entries.some((entry) => entry.path.startsWith('tests/private')), false)
  assert.equal(manifest.entries.some((entry) => entry.path.startsWith('node_modules')), false)
  assert.equal(manifest.entries.some((entry) => entry.path.startsWith('tests/public')), true)

  store.restore(manifest)
  assert.equal(existsSync(join(root, 'tests/private/secret.test.ts')), true)
  assert.equal(existsSync(join(root, 'node_modules/dep/index.js')), true)
})

test('同一内容重复存档只保留一份 blob', () => {
  const root = workspace()
  const store = storeFor(root)
  const first = store.save({ seq: 1, mode: 'visible_test', reason: 'tests-green' })
  const blobsBefore = listBlobs(store.checkpointDir)
  const second = store.save({ seq: 2, mode: 'visible_test', reason: 'tests-green' })

  assert.equal(first.entries.length, second.entries.length)
  assert.equal(second.reused, second.entries.length)
  assert.equal(listBlobs(store.checkpointDir), blobsBefore)
})

test('日志目录位于工作区时被排除', () => {
  const root = workspace()
  const logDir = join(root, 'results/run-1')
  write(join(logDir, 'trace.md'), 'log\n')
  const store = storeFor(root, { excludeRoots: [logDir] })
  const manifest = store.save({ seq: 1, mode: 'random', reason: 'random-interval' })

  assert.equal(manifest.entries.some((entry) => entry.path.startsWith('results/run-1')), false)
  assert.equal(manifest.entries.some((entry) => entry.path === 'src/order.ts'), true)
})

test('检查点目录位于工作区内时也不会被快照', () => {
  const root = workspace()
  const store = new WorkspaceStore({ root, checkpointDir: join(root, 'checkpoints') })
  const first = store.save({ seq: 1, mode: 'random', reason: 'random-interval' })
  const second = store.save({ seq: 2, mode: 'random', reason: 'random-interval' })

  assert.equal(first.entries.some((entry) => entry.path.startsWith('checkpoints')), false)
  assert.equal(second.entries.some((entry) => entry.path.startsWith('checkpoints')), false)
})

test('清单数量超过上限时淘汰最旧的，blob 保留', () => {
  const root = workspace()
  const store = storeFor(root)
  for (let seq = 1; seq <= 7; seq++) store.save({ seq, mode: 'random', reason: 'random-interval' })

  const manifests = readdirSync(store.checkpointDir).filter((name) => name.startsWith('ck-'))
  assert.equal(manifests.length, 5)
  assert.deepEqual(manifests, ['ck-000003.json', 'ck-000004.json', 'ck-000005.json', 'ck-000006.json', 'ck-000007.json'])
  assert.equal(store.get('ck-000007')?.seq, 7)
})

/** Distinct blob files currently stored. */
function listBlobs(checkpointDir: string): number {
  const blobs = join(checkpointDir, 'blobs')
  if (!existsSync(blobs)) return 0
  let count = 0
  for (const shard of readdirSync(blobs)) {
    count += readdirSync(join(blobs, shard)).length
  }
  return count
}
