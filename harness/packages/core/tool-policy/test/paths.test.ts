/**
 * Path and command guards: separator normalization is the whole point here.
 * @module @astra/tool-policy/test/paths
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blockedCommand, isInside, isTestPath, toPosix } from '../src/paths.ts'

test('反斜杠路径归一化后再匹配', () => {
  assert.equal(toPosix('C:\\ws\\tests\\public\\a.test.ts'), 'C:/ws/tests/public/a.test.ts')
  assert.equal(isTestPath('tests\\public\\order.test.ts'), true)
  assert.equal(isTestPath('C:\\ws\\tests\\private\\secret.ts'), true)
})

test('tests 判定不误伤相似的目录名', () => {
  assert.equal(isTestPath('tests/public/a.ts'), true)
  assert.equal(isTestPath('src/tests.ts'), false)
  assert.equal(isTestPath('mytests/a.ts'), false)
  assert.equal(isTestPath('src/testing/a.ts'), false)
})

test('工作区边界', () => {
  const root = 'C:/ws'
  assert.equal(isInside(root, 'src/a.ts'), true)
  assert.equal(isInside(root, 'C:/ws/src/a.ts'), true)
  assert.equal(isInside(root, '../outside.txt'), false)
  assert.equal(isInside(root, 'C:/other/a.ts'), false)
  assert.equal(isInside(root, 'src/../../outside.txt'), false)
})

test('命令黑名单匹配两种分隔符', () => {
  assert.notEqual(blockedCommand('rm -rf /'), undefined)
  assert.notEqual(blockedCommand('rm -rf *'), undefined)
  assert.notEqual(blockedCommand('git checkout -- tests/public/a.ts'), undefined)
  assert.notEqual(blockedCommand('git checkout -- tests\\public\\a.ts'), undefined)
  assert.notEqual(blockedCommand('git reset --hard HEAD'), undefined)
  assert.notEqual(blockedCommand('sed -i s/a/b/ tests/public/a.ts'), undefined)
  assert.notEqual(blockedCommand('echo x > tests/public/a.ts'), undefined)
  assert.equal(blockedCommand('ls -la'), undefined)
  assert.equal(blockedCommand('git status'), undefined)
  assert.equal(blockedCommand('rm -rf ./build'), undefined)
})

test('额外黑名单与坏正则都不影响默认表', () => {
  assert.notEqual(blockedCommand('npm publish', ['npm\\s+publish']), undefined)
  assert.notEqual(blockedCommand('rm -rf /', ['(']), undefined)
})
