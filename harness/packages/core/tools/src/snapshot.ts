/**
 * Workspace source snapshot for shell commands.
 *
 * `write_file` / `edit_file` report their own before/after state, but a command
 * can rewrite sources through redirection or a heredoc and leave no structured
 * edit behind. Taking a cheap text snapshot of the tracked source tree before
 * and after one `run_terminal` call turns those writes into the same
 * `FileChange` records, so replay can reconstruct every mutation.
 * @module @astra/tools/snapshot
 */

import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import type { FileChange } from './contracts.ts'
import { unifiedDiff } from './diff.ts'

/** Content identity plus the text needed to build a diff. */
export interface SnapshotEntry {
  sha256: string
  size: number
  text: string
}

export interface WorkspaceSnapshot {
  root: string
  /** Workspace-relative POSIX path to entry. */
  files: Map<string, SnapshotEntry>
}

/** Directories that never hold hand-written source; scanning them is pure cost. */
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.turbo',
  '.cache',
  '.venv',
  '__pycache__',
])

/** Files larger than this are treated as opaque and left out of the snapshot. */
const MAX_FILE_BYTES = 1_000_000

/** Hard cap on tracked files, so a runaway tree cannot stall a tool call. */
const MAX_FILES = 4_000

/** Hard cap on changed files reported by one command. */
const MAX_CHANGES = 64

/** Replay rebuilds the workspace without these, so they stay out of the diff. */
function tracked(rel: string): boolean {
  return !rel.startsWith('tests/') && rel !== 'instruction.md'
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * Snapshot every tracked text file under `root`. Binary and oversized files are
 * skipped: they cannot carry a code edit, and reading them would cost more than
 * the audit is worth.
 */
export function snapshotWorkspace(root: string): WorkspaceSnapshot {
  const files = new Map<string, SnapshotEntry>()
  if (!existsSync(root)) return { root, files }

  const walk = (dir: string): void => {
    if (files.size >= MAX_FILES) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (files.size >= MAX_FILES) return
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path)
        continue
      }
      if (!entry.isFile()) continue
      const rel = relative(root, path).split(sep).join('/')
      if (!tracked(rel)) continue
      let buffer
      try {
        buffer = readFileSync(path)
      } catch {
        continue
      }
      if (buffer.byteLength > MAX_FILE_BYTES || buffer.includes(0)) continue
      const text = buffer.toString('utf8')
      files.set(rel, { sha256: sha256(text), size: buffer.byteLength, text })
    }
  }

  walk(root)
  return { root, files }
}

/** One structured change per file whose content differs between two snapshots. */
export function diffSnapshots(before: WorkspaceSnapshot, after: WorkspaceSnapshot): FileChange[] {
  const paths = new Set([...before.files.keys(), ...after.files.keys()])
  const changes: FileChange[] = []
  for (const rel of [...paths].sort()) {
    if (changes.length >= MAX_CHANGES) break
    const previous = before.files.get(rel)
    const next = after.files.get(rel)
    if (previous?.sha256 === next?.sha256) continue
    const absolute = join(after.root, rel)
    changes.push({
      stateBefore: previous === undefined ? null : { path: absolute, sha256: previous.sha256, size: previous.size },
      stateAfter: next === undefined ? null : { path: absolute, sha256: next.sha256, size: next.size },
      unifiedDiff: unifiedDiff(previous?.text ?? '', next?.text ?? '', rel),
    })
  }
  return changes
}
