/**
 * Path and command guards. Everything normalizes to POSIX before matching, so
 * `tests\public\x.ts` on Windows cannot slip past a `/`-only pattern.
 * @module @astra/tool-policy/paths
 */

import { isAbsolute, relative, resolve } from 'node:path'

/** POSIX spelling, so one pattern covers both separators. */
export function toPosix(path: string): string {
  return path.replace(/\\/g, '/')
}

/** True when `target` (absolute, or relative to `root`) stays inside `root`. */
export function isInside(root: string, target: string): boolean {
  const resolvedRoot = resolve(root)
  const resolvedTarget = resolve(resolvedRoot, target)
  const rel = relative(resolvedRoot, resolvedTarget)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** True for any path under a `tests/` directory, at any depth. */
export function isTestPath(value: string): boolean {
  return /(^|\/)tests(\/|$)/.test(toPosix(value))
}

/**
 * Command patterns blocked before spawn. This is a guard against accidents and
 * casual tampering, not a sandbox: real isolation still comes from the
 * evaluation environment's filesystem permissions.
 */
export const DEFAULT_BLOCKED_COMMANDS: readonly string[] = [
  String.raw`\brm\s+-[a-z]*[rf][a-z]*\s+(\/|~\/?|\*)\s*$`,
  String.raw`\bgit\s+checkout\s+--\s+\S*tests[\\/]`,
  String.raw`\bgit\s+reset\s+--hard\b`,
  String.raw`\bgit\s+clean\s+-[a-z]*[fd]`,
  String.raw`\bchmod\s+-R\b`,
  String.raw`\bchown\s+-R\b`,
  String.raw`\bsed\s+-i[^\n]*tests[\\/]`,
  String.raw`>>?\s*\S*tests[\\/]`,
  String.raw`\bmv\s+\S+\s+\S*tests[\\/]`,
  String.raw`\btruncate\s+\S*tests[\\/]`,
]

/** First matching pattern source, or undefined when the command is allowed. */
export function blockedCommand(
  command: string,
  extra: readonly string[] = [],
): string | undefined {
  for (const source of [...DEFAULT_BLOCKED_COMMANDS, ...extra]) {
    try {
      if (new RegExp(source, 'i').test(command)) return source
    } catch {
      // A malformed user pattern must not disable the rest of the table.
    }
  }
  return undefined
}
