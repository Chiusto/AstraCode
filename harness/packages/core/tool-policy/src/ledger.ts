/**
 * Append-only idempotency ledger. Loaded into a Map at construction so a hit is
 * a lookup, and written synchronously so a crash cannot lose an executed effect.
 * @module @astra/tool-policy/ledger
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { LedgerRecord } from './types.ts'

/** Model-facing content kept per record; anything longer is marked truncated. */
export const MAX_LEDGER_CONTENT_CHARS = 32 * 1024

export class IdempotencyLedger {
  private readonly path?: string
  private readonly records = new Map<string, LedgerRecord>()
  private recordedCount = 0
  private replayedCount = 0

  /** @param path JSONL file; omitted keeps the ledger in memory only. */
  constructor(path?: string) {
    this.path = path
    if (path === undefined || !existsSync(path)) return
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      if (line.trim() === '') continue
      try {
        const record = JSON.parse(line) as LedgerRecord
        if (typeof record.key === 'string') this.records.set(record.key, record)
      } catch {
        // A torn tail line after a crash must not invalidate the rest.
      }
    }
  }

  get size(): number {
    return this.records.size
  }

  stats(): { recorded: number; replayed: number } {
    return { recorded: this.recordedCount, replayed: this.replayedCount }
  }

  /** Recorded outcome for `key`, or undefined; counts as a replay when found. */
  get(key: string): LedgerRecord | undefined {
    const record = this.records.get(key)
    if (record !== undefined) this.replayedCount += 1
    return record
  }

  /** Store one outcome; the first record for a key wins. */
  record(record: LedgerRecord): void {
    if (this.records.has(record.key)) return
    const stored = record.content.length > MAX_LEDGER_CONTENT_CHARS
      ? {
          ...record,
          content: `${record.content.slice(0, MAX_LEDGER_CONTENT_CHARS)}\n…（已截断，完整输出见 tool-output）`,
          truncated: true,
        }
      : record
    this.records.set(record.key, stored)
    this.recordedCount += 1
    if (this.path === undefined) return
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      appendFileSync(this.path, `${JSON.stringify(stored)}\n`, 'utf8')
    } catch {
      // Losing the ledger is bad but must not fail the turn.
    }
  }
}
