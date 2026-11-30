import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { allFunctions, functionRanges, functionsInRange, innermostFunctions } from '../ast.ts'

const source = [
    'export function outer(a: number): number {',
    '    const inner = (x: number) => {',
    '        return x + 1',
    '    }',
    '    return inner(a)',
    '}',
    'export const helper = (v: number) => v * 2',
    'export function sibling(): string {',
    '    return "{"',
    '}',
].join('\n')

test('嵌套箭头函数不会截断外层函数', () => {
    const ranges = functionRanges(source.split('\n'))
    const outer = ranges.find((range) => range.name === 'outer')
    assert.deepEqual(outer, { name: 'outer', start: 1, end: 6 })
    const inner = ranges.find((range) => range.name === 'inner')
    assert.deepEqual(inner, { name: 'inner', start: 2, end: 4 })
})

test('字符串里的花括号不参与配平', () => {
    const ranges = functionRanges(source.split('\n'))
    const sibling = ranges.find((range) => range.name === 'sibling')
    assert.deepEqual(sibling, { name: 'sibling', start: 8, end: 10 })
})

test('最内层归属优先于外层', () => {
    const ranges = functionRanges(source.split('\n'))
    assert.deepEqual(innermostFunctions(ranges, [3]), ['inner'])
    assert.deepEqual(innermostFunctions(ranges, [5]), ['outer'])
})

test('区间命中包含所有重叠函数', () => {
    const ranges = functionRanges(source.split('\n'))
    const hit = functionsInRange(ranges, 3, 5)
    assert.deepEqual(hit.sort(), ['inner', 'outer'])
})

test('表达式体箭头函数只占一行', () => {
    const ranges = functionRanges(source.split('\n'))
    assert.deepEqual(
        ranges.find((range) => range.name === 'helper'),
        { name: 'helper', start: 7, end: 7 },
    )
})

test('allFunctions 覆盖真实靶场文件', () => {
    const text = readFileSync('eval/fixtures/shopapi/src/utils/money.ts', 'utf8')
    const names = allFunctions(text.split('\n'))
    for (const expected of ['allocateByFloor', 'taxForAmount', 'applyBps']) {
        assert.equal(names.includes(expected), true, `${expected} 未被识别`)
    }
})
