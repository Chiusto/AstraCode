/**
 * Content-addressed workspace snapshots: a manifest per checkpoint plus one
 * blob per distinct file content. Restoring rewrites the manifest and removes
 * anything created after it, so a rollback also clears ghost files.
 *
 * Deliberately schema-less and dependency-free: the sandbox is a few hundred
 * kilobytes of text, so a full walk plus SHA-256 costs milliseconds.
 * @module @astra/checkpoint/store
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { CheckpointMode, CheckpointSaveReason } from './types.ts'

/** Directories never worth snapshotting. */
export const DEFAULT_IGNORE_DIRS: readonly string[] = [
  '.git',
  '.idea',
  '.lm_cache',
  '.venv',
  '__pycache__',
  'build',
  'dist',
  'node_modules',
  'runs',
]

/** Workspace-relative prefixes that must never enter a snapshot. */
export const DEFAULT_IGNORE_PATHS: readonly string[] = ['tests/private']

/** One file's identity inside a manifest. */
export interface FileEntry {
  /** Workspace-relative POSIX path. */
  path: string
  sha256: string
  size: number
}

/** One checkpoint on disk. */
export interface CheckpointManifest {
  id: string
  /** Session seq when the snapshot was taken; ties the file to the trace. */
  seq: number
  createdAt: string
  mode: CheckpointMode
  reason: CheckpointSaveReason
  entries: FileEntry[]
  /** Sum of the snapshot's file sizes, not the blob store's size. */
  bytes: number
  /** Files left out because they exceeded the per-file cap or were unreadable. */
  skipped: string[]
  /** Entries whose blob already existed; useful when auditing snapshot cost. */
  reused?: number
}

export interface WorkspaceStoreOptions {
  root: string
  /** Directory holding `blobs/` and the manifests; usually `<log-dir>/checkpoints`. */
  checkpointDir: string
  ignoreDirs?: readonly string[]
  /** Workspace-relative prefixes, matched on path boundaries. */
  ignorePaths?: readonly string[]
  /** Absolute directories kept out of snapshots (the run's own log directory). */
  excludeRoots?: readonly string[]
  maxFileBytes?: number
  /** Manifests kept on disk; older ones are unlinked (blobs stay). */
  keepManifests?: number
}

interface WalkedFile {
  abs: string
  rel: string
  size: number
}

const DEFAULT_MAX_FILE_BYTES = 8 * 1024 * 1024
const DEFAULT_KEEP_MANIFESTS = 5
const MANIFEST_PATTERN = /^ck-(\d+)\.json$/

/** POSIX spelling of a path, so manifests are portable across platforms. */
function toPosix(path: string): string {
  return path.split(sep).join('/')
}

/** True when `rel` equals `prefix` or sits below it. */
function underPrefix(rel: string, prefix: string): boolean {
  return rel === prefix || rel.startsWith(`${prefix}/`)
}

export class WorkspaceStore {
  readonly root: string
  readonly checkpointDir: string
  private readonly ignoreDirs: ReadonlySet<string>
  private readonly ignorePaths: readonly string[]
  private readonly excludePrefixes: readonly string[]
  private readonly maxFileBytes: number
  private readonly keepManifests: number

  constructor(options: WorkspaceStoreOptions) {
    this.root = resolve(options.root)
    this.checkpointDir = resolve(options.checkpointDir)
    this.ignoreDirs = new Set(options.ignoreDirs ?? DEFAULT_IGNORE_DIRS)
    this.ignorePaths = options.ignorePaths ?? DEFAULT_IGNORE_PATHS
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
    this.keepManifests = options.keepManifests ?? DEFAULT_KEEP_MANIFESTS
    // A run whose log directory sits inside the workspace must not snapshot
    // its own checkpoints: that grows without bound and restores garbage.
    const prefixes: string[] = []
    const candidates = [this.checkpointDir, ...(options.excludeRoots ?? []).map((root) => resolve(root))]
    for (const root of candidates) {
      const rel = toPosix(relative(this.root, root))
      if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !prefixes.includes(rel)) prefixes.push(rel)
    }
    this.excludePrefixes = prefixes
  }

  /** Take a snapshot of the workspace as it stands now. */
  save(input: { seq: number; mode: CheckpointMode; reason: CheckpointSaveReason }): CheckpointManifest {
    const { files, skipped } = this.scan()
    const entries: FileEntry[] = []
    let bytes = 0
    let reused = 0
    for (const file of files) {
      let content: Buffer
      try {
        content = readFileSync(file.abs)
      } catch {
        skipped.push(file.rel)
        continue
      }
      const sha256 = createHash('sha256').update(content).digest('hex')
      const blob = this.blobPath(sha256)
      if (existsSync(blob)) {
        reused += 1
      } else {
        mkdirSync(dirname(blob), { recursive: true })
        writeFileSync(blob, content)
      }
      entries.push({ path: file.rel, sha256, size: content.length })
      bytes += content.length
    }
    entries.sort((left, right) => left.path.localeCompare(right.path))

    const manifest: CheckpointManifest = {
      id: `ck-${String(input.seq).padStart(6, '0')}`,
      seq: input.seq,
      createdAt: new Date().toISOString(),
      mode: input.mode,
      reason: input.reason,
      entries,
      bytes,
      skipped,
      reused,
    }
    mkdirSync(this.checkpointDir, { recursive: true })
    writeFileSync(this.manifestPath(manifest.id), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    this.prune()
    return manifest
  }

  /** Put the workspace back to `manifest`, deleting files created after it. */
  restore(manifest: CheckpointManifest): { restored: number; removed: number } {
    const wanted = new Set(manifest.entries.map((entry) => entry.path))
    const { files } = this.scan()
    let removed = 0
    for (const file of files) {
      if (wanted.has(file.rel)) continue
      try {
        rmSync(file.abs, { force: true })
        removed += 1
      } catch {
        // A file we cannot delete is reported by omission; never abort a restore.
      }
    }

    let restored = 0
    for (const entry of manifest.entries) {
      const source = this.blobPath(entry.sha256)
      if (!existsSync(source)) continue
      const target = join(this.root, entry.path)
      try {
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, readFileSync(source))
        restored += 1
      } catch {
        // Same policy: keep restoring the rest of the manifest.
      }
    }
    return { restored, removed }
  }

  /** Newest manifest by seq, if any exists. */
  latest(): CheckpointManifest | undefined {
    const ids = this.listManifestIds()
    const id = ids[ids.length - 1]
    return id === undefined ? undefined : this.get(id)
  }

  get(id: string): CheckpointManifest | undefined {
    const path = this.manifestPath(id)
    if (!existsSync(path)) return undefined
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as CheckpointManifest
    } catch {
      return undefined
    }
  }

  private blobPath(sha256: string): string {
    return join(this.checkpointDir, 'blobs', sha256.slice(0, 2), sha256)
  }

  private manifestPath(id: string): string {
    return join(this.checkpointDir, `${id}.json`)
  }

  private listManifestIds(): string[] {
    if (!existsSync(this.checkpointDir)) return []
    return readdirSync(this.checkpointDir)
      .filter((name) => MANIFEST_PATTERN.test(name))
      .sort()
      .map((name) => name.replace(/\.json$/, ''))
  }

  private prune(): void {
    const ids = this.listManifestIds()
    if (ids.length <= this.keepManifests) return
    for (const id of ids.slice(0, ids.length - this.keepManifests)) {
      try {
        rmSync(this.manifestPath(id), { force: true })
      } catch {
        // Pruning is housekeeping; never fail a run over it.
      }
    }
  }

  /** Every snapshot-eligible file under the root, honouring all exclusions. */
  private scan(): { files: WalkedFile[]; skipped: string[] } {
    const files: WalkedFile[] = []
    const skipped: string[] = []
    const visit = (directory: string): void => {
      let entries: Dirent[]
      try {
        entries = readdirSync(directory, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const abs = join(directory, entry.name)
        const rel = toPosix(relative(this.root, abs))
        if (rel === '' || rel.startsWith('..')) continue
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) {
          if (this.ignoreDirs.has(entry.name)) continue
          if (this.excludePrefixes.some((prefix) => underPrefix(rel, prefix))) continue
          if (this.ignorePaths.some((prefix) => underPrefix(rel, prefix))) continue
          visit(abs)
          continue
        }
        if (!entry.isFile()) continue
        if (this.excludePrefixes.some((prefix) => underPrefix(rel, prefix))) continue
        if (this.ignorePaths.some((prefix) => underPrefix(rel, prefix))) continue
        let size = 0
        try {
          size = statSync(abs).size
        } catch {
          skipped.push(rel)
          continue
        }
        if (size > this.maxFileBytes) {
          skipped.push(rel)
          continue
        }
        files.push({ abs, rel, size })
      }
    }
    visit(this.root)
    files.sort((left, right) => left.rel.localeCompare(right.rel))
    return { files, skipped }
  }
}
