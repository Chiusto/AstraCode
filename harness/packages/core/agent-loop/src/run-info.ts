/**
 * Run metadata for structured traces: prompt and toolset hashes plus the
 * harness commit. Git lookup is best-effort and cached; a missing repository
 * degrades to "unknown" instead of failing the turn.
 * @module @astra/agent-loop/run-info
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ToolDefinition } from '../../tools/src/index.ts'

/** Lowercase hex SHA-256 of a UTF-8 string. */
export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Stable hash of the advertised toolset: names, descriptions, policy and schemas. */
export function hashToolset(tools: readonly ToolDefinition[]): string {
  const canonical = tools
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      sideEffect: tool.sideEffect,
      applicableWhen: tool.applicableWhen,
      prohibitedWhen: tool.prohibitedWhen,
    }))
    .sort((left, right) => left.name.localeCompare(right.name))
  return sha256(JSON.stringify(canonical))
}

let cachedCommit: string | undefined

/** Commit of the harness checkout, or "unknown" outside a git worktree. */
export function harnessGitCommit(): string {
  if (cachedCommit !== undefined) return cachedCommit
  const override = process.env.ASTRA_HARNESS_COMMIT
  if (override !== undefined && override !== '') {
    cachedCommit = override
    return cachedCommit
  }

  let directory = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth < 8; depth++) {
    if (existsSync(join(directory, '.git'))) {
      try {
        cachedCommit = execFileSync('git', ['-C', directory, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
        return cachedCommit
      } catch {
        break
      }
    }
    const parent = dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  cachedCommit = 'unknown'
  return cachedCommit
}
