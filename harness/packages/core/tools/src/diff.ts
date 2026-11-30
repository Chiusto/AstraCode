/**
 * Text helpers for structured file-change records: content hashes and a
 * bounded unified diff. No external dependency; oversized inputs degrade to a
 * whole-file replacement hunk instead of failing.
 * @module @astra/tools/diff
 */

import { createHash } from 'node:crypto'

/** Content identity of one side of a file change. */
export interface FileState {
  path: string
  sha256: string
  size: number
}

/** SHA-256 and byte size of `text`, tagged with the file path. */
export function fileState(path: string, text: string): FileState {
  return {
    path,
    sha256: createHash('sha256').update(text, 'utf8').digest('hex'),
    size: Buffer.byteLength(text, 'utf8'),
  }
}

const MAX_DIFF_CELLS = 4_000_000
const MAX_DIFF_BYTES = 2_000_000

function linesOf(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n')
  if (normalized === '') return []
  const lines = normalized.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

function header(path: string): string {
  const name = path.replace(/\\/g, '/')
  return `--- a/${name}\n+++ b/${name}\n`
}

function wholeFile(a: readonly string[], b: readonly string[]): string {
  const body = a.map((line) => `-${line}\n`).join('') + b.map((line) => `+${line}\n`).join('')
  return `@@ -${a.length === 0 ? '0,0' : `1,${a.length}`} +${b.length === 0 ? '0,0' : `1,${b.length}`} @@\n${body}`
}

/** Unified diff of two texts, one hunk covering the changed file. */
export function unifiedDiff(before: string, after: string, path: string): string {
  const a = linesOf(before)
  const b = linesOf(after)
  if (a.length === 0 && b.length === 0) return ''
  if (before.length + after.length > MAX_DIFF_BYTES) {
    return `${header(path)}@@ -1,${a.length} +1,${b.length} @@\n（文件过大，diff 已省略；以 stateBefore/stateAfter 的 sha256 为准）\n`
  }
  if (a.length * b.length > MAX_DIFF_CELLS) {
    return header(path) + wholeFile(a, b)
  }

  const width = b.length + 1
  const table = new Uint32Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] =
        a[i] === b[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
    }
  }

  const body: string[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      body.push(` ${a[i]}\n`)
      i++
      j++
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      body.push(`-${a[i]}\n`)
      i++
    } else {
      body.push(`+${b[j]}\n`)
      j++
    }
  }
  while (i < a.length) body.push(`-${a[i++]}\n`)
  while (j < b.length) body.push(`+${b[j++]}\n`)

  return header(path) + wholeFileHeader(a.length, b.length) + body.join('')
}

function wholeFileHeader(aCount: number, bCount: number): string {
  return `@@ -${aCount === 0 ? '0,0' : `1,${aCount}`} +${bCount === 0 ? '0,0' : `1,${bCount}`} @@\n`
}
