/**
 * Runtime configuration: environment loading, defaults, flag resolution.
 * @module @astra/cli/config
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_CHECKPOINT_INTERVAL,
  DEFAULT_MAX_ROLLBACKS,
  DEFAULT_TEST_FAILURE_THRESHOLD,
} from '../../packages/core/checkpoint/src/types.ts'
import type { CheckpointMode } from '../../packages/core/checkpoint/src/types.ts'

export type { CheckpointMode }

/** CLI version reported by `--version` and the banner. */
export const VERSION = '0.1.0'

/** Headless ceiling on model requests per task; the config may only lower it. */
export const HEADLESS_MAX_STEPS = 18
/** Headless wall-clock budget for one task, counted from the first model request. */
export const DEFAULT_TIMEOUT_MS = 180_000
/** Consecutive failed tool calls that trip the breaker. */
export const DEFAULT_MAX_TOOL_FAILURES = 3

/** Snapshot policy names accepted by `--checkpoint-mode`; A2 owns the behaviour. */
const CHECKPOINT_MODES: ReadonlySet<string> = new Set<CheckpointMode>(['none', 'visible_test', 'random'])

/** Optional `eval.config.json` read before flags and environment variables. */
export interface EvalConfig {
  model?: string
  base_url?: string
  max_steps?: number
  timeout_ms?: number
  max_tool_failures?: number
  checkpoint_mode?: string
  auto_approve?: boolean
  test_command?: string
  max_rollbacks?: number
  test_failure_threshold?: number
  random_checkpoint_interval?: number
  workspace_only?: boolean
  blocked_commands?: string[]
}

/** Absolute path of `harness/cli`. */
export const CLI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
/** Absolute path of the `AstraCode` checkout that contains `.env`. */
export const REPO_ROOT = resolve(CLI_ROOT, '..', '..')

/** Everything one process needs to talk to the model and to the local machine. */
export interface CliConfig {
  apiKey: string
  baseUrl: string
  model: string
  /** Alias of the active entry in `modelsPath`; empty until resolved. */
  alias: string
  /** Where `model` came from, so the registry default is not overridden blindly. */
  modelSource: 'flag' | 'env' | 'config' | 'default'
  /** Location of the editable model/key registry. */
  modelsPath: string
  maxTokens: number
  temperature?: number
  /** Default working directory for tools, changeable with `/cd`. */
  cwd: string
  sessionDir: string
  /** Explicit headless mode: no readline, structured result, exit codes. */
  headless: boolean
  /** Instruction file used as the single user message. */
  taskFile?: string
  /** Directory receiving `sessions/`, `traces/`, `result.json`, `trace.md`, `tool-output/`. */
  logDir?: string
  /** Where the eval config was read from, when one was supplied. */
  configPath?: string
  /** Wall-clock budget for one headless task. */
  timeoutMs: number
  /** Consecutive tool failures that trip the breaker; 0 disables it. */
  maxToolFailures: number
  /** Snapshot policy for this run. */
  checkpointMode: CheckpointMode
  /** Command running the public test suite; enables the `run_tests` tool. */
  testCommand?: string
  /** Restores allowed per task. */
  maxRollbacks: number
  /** Consecutive failing test runs that trigger a restore. */
  testFailureThreshold: number
  /** Editing steps between snapshots in `random` mode. */
  checkpointInterval: number
  /** Reject tool paths outside `cwd`; on for sandboxed (headless) runs. */
  workspaceOnly: boolean
  /** Extra shell patterns blocked before spawn. */
  blockedCommands?: readonly string[]
  /** Run mutating tools without asking. */
  autoApprove: boolean
  color: boolean
  /** Extra instructions appended to the built-in system prompt. */
  systemExtra?: string
  maxSteps: number
  /** Model context capacity used for compaction pressure. */
  contextWindow: number
  /** Compact automatically when the next request reaches the threshold. */
  autoCompact: boolean
  /** Fraction of the context window at which compaction starts. */
  compactThresholdRatio: number
  /** Fraction of the message budget kept verbatim as the recent tail. */
  compactRetainRatio: number
  /** Extra room kept free below the context window, in tokens. */
  compactHeadroomTokens: number
  /** Upper bound for one summary request. */
  compactMaxTokens: number
  /** Append a durable clock reading before each eligible step. */
  timeContext: boolean
}

/** Flags accepted on the command line. */
export interface CliFlags {
  prompt?: string
  model?: string
  cwd?: string
  session?: string
  system?: string
  maxTokens?: number
  maxSteps?: number
  yes: boolean
  ask: boolean
  color?: boolean
  /** Force the interactive UI even when stdin is not a TTY. */
  repl: boolean
  /** Structured, zero-interaction run with `result.json` and `trace.md`. */
  headless: boolean
  /** Instruction file read as the single user message. */
  taskFile?: string
  /** Alias of `--cwd`; wins when both are present. */
  workspace?: string
  /** Directory receiving the run's audit artefacts. */
  logDir?: string
  /** `eval.config.json` with defaults below env and flags. */
  configPath?: string
  /** Snapshot policy recorded in the run; A2 owns the behaviour. */
  checkpointMode?: string
  help: boolean
  version: boolean
}

const DEFAULT_BASE_URL = 'https://api.deepseek.com'
const DEFAULT_MODEL = 'deepseek-chat'

/** Parse `KEY = value`, `KEY=value`, `export KEY=value`, quotes and comments. */
export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    let key = line.slice(0, eq).trim()
    if (key.startsWith('export ')) key = key.slice(7).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let value = line.slice(eq + 1).trim()
    if (value.length >= 2) {
      const quote = value[0]
      if ((quote === '"' || quote === "'") && value.endsWith(quote)) value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

/** Read the first `.env` that exists, later files override earlier ones. */
function loadEnvFiles(paths: readonly string[]): Record<string, string> {
  const merged: Record<string, string> = {}
  for (const path of paths) {
    if (!existsSync(path)) continue
    try {
      Object.assign(merged, parseDotEnv(readFileSync(path, 'utf8')))
    } catch {
      // An unreadable .env is not fatal: the process environment may still work.
    }
  }
  return merged
}

let cachedFileEnv: Record<string, string> | undefined

/** Values from `.env` files, loaded once. */
function fileEnv(): Record<string, string> {
  cachedFileEnv ??= loadEnvFiles([
    join(REPO_ROOT, '.env'),
    join(CLI_ROOT, '.env'),
    join(process.cwd(), '.env'),
  ])
  return cachedFileEnv
}

/** Look a variable up in the process environment first, then in `.env` files. */
export function envValue(name: string): string | undefined {
  const fromProcess = process.env[name]
  if (fromProcess !== undefined && fromProcess !== '') return fromProcess
  const fromFile = fileEnv()[name]
  return fromFile !== undefined && fromFile !== '' ? fromFile : undefined
}

/** Resolve a relative path against the CLI cwd, expanding `~`. */
export function resolvePath(input: string, cwd: string): string {
  let p = input.trim()
  if (p === '~') p = process.env.USERPROFILE ?? process.env.HOME ?? p
  else if (p.startsWith('~/') || p.startsWith('~\\')) {
    p = join(process.env.USERPROFILE ?? process.env.HOME ?? '', p.slice(2))
  }
  return isAbsolute(p) ? p : resolve(cwd, p)
}

/** Read an optional eval config; a malformed file is a configuration error. */
export function loadEvalConfig(path: string | undefined): EvalConfig {
  if (path === undefined) return {}
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    throw new Error(`无法读取配置文件 ${path}：${error instanceof Error ? error.message : String(error)}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(`配置文件不是合法 JSON：${path}（${error instanceof Error ? error.message : String(error)}）`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`配置文件必须是 JSON 对象：${path}`)
  }
  return parsed as EvalConfig
}

/** Build the effective configuration: defaults ← file ← environment ← flags. */
export function resolveConfig(flags: CliFlags): CliConfig {
  const pick = (...names: string[]): string | undefined => {
    for (const name of names) {
      const value = envValue(name)
      if (value !== undefined) return value
    }
    return undefined
  }

  const configPath = flags.configPath === undefined ? undefined : resolvePath(flags.configPath, process.cwd())
  const file = loadEvalConfig(configPath)
  const headless = flags.headless

  /** Environment first, then the config file, then the hard-coded default. */
  const numeric = (envNames: readonly string[], fileValue: unknown, fallback: number, allowZero = false): number => {
    const valid = (value: number): boolean => Number.isFinite(value) && (allowZero ? value >= 0 : value > 0)
    for (const name of envNames) {
      const raw = envValue(name)
      if (raw === undefined) continue
      const value = Number(raw)
      if (valid(value)) return value
    }
    if (typeof fileValue === 'number' && valid(fileValue)) return fileValue
    return fallback
  }

  // `--workspace` is the headless spelling of `--cwd` and wins when both appear.
  const cwd = resolvePath(flags.workspace ?? flags.cwd ?? pick('ASTRA_CWD') ?? process.cwd(), process.cwd())

  const envModel = pick('ASTRA_AGENT_MODEL', 'ASTRA_MODEL')
  const fileModel = typeof file.model === 'string' && file.model !== '' ? file.model : undefined
  const maxTokensRaw = flags.maxTokens ?? Number(pick('ASTRA_MAX_TOKENS') ?? '')

  const positive = (name: string, fallback: number): number => {
    const raw = pick(name)
    const value = raw === undefined ? Number.NaN : Number(raw)
    return Number.isFinite(value) && value > 0 ? value : fallback
  }
  const ratio = (name: string, fallback: number): number => {
    const value = positive(name, fallback)
    return value > 0 && value <= 1 ? value : fallback
  }

  const logDirRaw = flags.logDir ?? pick('ASTRA_LOG_DIR')
  const logDir = logDirRaw === undefined ? undefined : resolvePath(logDirRaw, process.cwd())

  // Explicit step budget from flag → env → file; absent means "use the mode default".
  const configuredSteps = ((): number | undefined => {
    if (flags.maxSteps !== undefined && Number.isFinite(flags.maxSteps) && flags.maxSteps > 0) return flags.maxSteps
    const raw = pick('ASTRA_MAX_STEPS')
    if (raw !== undefined) {
      const value = Number(raw)
      if (Number.isFinite(value) && value > 0) return value
    }
    if (typeof file.max_steps === 'number' && Number.isFinite(file.max_steps) && file.max_steps > 0) return file.max_steps
    return undefined
  })()

  const checkpointRaw =
    flags.checkpointMode ??
    pick('ASTRA_CHECKPOINT_MODE') ??
    (typeof file.checkpoint_mode === 'string' ? file.checkpoint_mode : undefined) ??
    'none'
  if (!CHECKPOINT_MODES.has(checkpointRaw)) {
    throw new Error(`未知的 checkpoint 模式：${checkpointRaw}（可选 none、visible_test、random）`)
  }

  return {
    apiKey: pick('DEEPSEEK_API_KEY', 'ASTRA_API_KEY') ?? '',
    baseUrl: (pick('DEEPSEEK_BASE_URL', 'ASTRA_BASE_URL') ?? file.base_url ?? DEFAULT_BASE_URL).replace(/\/+$/, ''),
    model: flags.model ?? envModel ?? fileModel ?? DEFAULT_MODEL,
    modelSource:
      flags.model !== undefined
        ? 'flag'
        : envModel !== undefined
          ? 'env'
          : fileModel !== undefined
            ? 'config'
            : 'default',
    alias: '',
    modelsPath: resolvePath(pick('ASTRA_MODELS_FILE') ?? join(CLI_ROOT, 'models.json'), process.cwd()),
    maxTokens: Number.isFinite(maxTokensRaw) && maxTokensRaw > 0 ? maxTokensRaw : 8192,
    temperature: pick('ASTRA_TEMPERATURE') ? Number(pick('ASTRA_TEMPERATURE')) : undefined,
    cwd,
    sessionDir:
      logDir === undefined
        ? resolvePath(pick('ASTRA_SESSION_DIR') ?? join(CLI_ROOT, 'sessions'), process.cwd())
        : join(logDir, 'sessions'),
    headless,
    taskFile: flags.taskFile === undefined ? undefined : resolvePath(flags.taskFile, cwd),
    logDir,
    configPath,
    timeoutMs: numeric(['ASTRA_TIMEOUT_MS'], file.timeout_ms, DEFAULT_TIMEOUT_MS),
    maxToolFailures: numeric(['ASTRA_MAX_TOOL_FAILURES'], file.max_tool_failures, DEFAULT_MAX_TOOL_FAILURES, true),
    checkpointMode: checkpointRaw as CheckpointMode,
    testCommand: (() => {
      const fromEnv = pick('ASTRA_TEST_COMMAND')
      if (fromEnv !== undefined) return fromEnv
      const fromFile = typeof file.test_command === 'string' ? file.test_command.trim() : ''
      return fromFile === '' ? undefined : fromFile
    })(),
    maxRollbacks: numeric(['ASTRA_MAX_ROLLBACKS'], file.max_rollbacks, DEFAULT_MAX_ROLLBACKS, true),
    testFailureThreshold: numeric(
      ['ASTRA_TEST_FAILURE_THRESHOLD'],
      file.test_failure_threshold,
      DEFAULT_TEST_FAILURE_THRESHOLD,
    ),
    checkpointInterval: numeric(
      ['ASTRA_CHECKPOINT_INTERVAL'],
      file.random_checkpoint_interval,
      DEFAULT_CHECKPOINT_INTERVAL,
    ),
    // A sandboxed run cannot be allowed to write outside its workspace; an
    // interactive shell still may, so the default follows the mode.
    workspaceOnly: (() => {
      const raw = pick('ASTRA_WORKSPACE_ONLY')
      if (raw !== undefined) return raw !== '0' && raw.toLowerCase() !== 'false'
      if (typeof file.workspace_only === 'boolean') return file.workspace_only
      return headless || logDir !== undefined
    })(),
    ...Array.isArray(file.blocked_commands)
      ? { blockedCommands: file.blocked_commands.filter((item): item is string => typeof item === 'string') }
      : {},
    autoApprove: headless ? true : flags.ask ? false : (flags.yes || file.auto_approve === true || !process.stdin.isTTY),
    color: flags.color ?? (process.stdout.isTTY === true && !process.env.NO_COLOR),
    systemExtra: flags.system ?? pick('ASTRA_SYSTEM_EXTRA'),
    // Headless runs are capped, never raised: a config may only lower the 18-step ceiling.
    maxSteps: headless
      ? Math.min(configuredSteps ?? HEADLESS_MAX_STEPS, HEADLESS_MAX_STEPS)
      : configuredSteps ?? 24,
    contextWindow: positive('ASTRA_CONTEXT_WINDOW', 131_072),
    autoCompact: pick('ASTRA_AUTO_COMPACT') !== '0',
    compactThresholdRatio: ratio('ASTRA_COMPACT_THRESHOLD', 0.8),
    compactRetainRatio: ratio('ASTRA_COMPACT_RETAIN', 0.16),
    compactHeadroomTokens: positive('ASTRA_COMPACT_HEADROOM', 65_536),
    compactMaxTokens: positive('ASTRA_COMPACT_MAX_TOKENS', Number.isFinite(maxTokensRaw) && maxTokensRaw > 0 ? maxTokensRaw : 8192),
    timeContext: pick('ASTRA_TIME_CONTEXT') !== '0',
  }
}

/** Parse argv into flags. Unknown options are rejected by the caller via help. */
export function parseArgs(argv: readonly string[]): CliFlags {
  const flags: CliFlags = { yes: false, ask: false, repl: false, headless: false, help: false, version: false }
  const take = (i: number, name: string): string => {
    const value = argv[i + 1]
    if (value === undefined) throw new Error(`${name} 缺少取值`)
    return value
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    switch (arg) {
      case '-p':
      case '--print':
        flags.prompt = take(i, arg)
        i++
        break
      case '-m':
      case '--model':
        flags.model = take(i, arg)
        i++
        break
      case '-C':
      case '--cwd':
        flags.cwd = take(i, arg)
        i++
        break
      case '--session':
        flags.session = take(i, arg)
        i++
        break
      case '--system':
        flags.system = take(i, arg)
        i++
        break
      case '--max-tokens':
        flags.maxTokens = Number(take(i, arg))
        i++
        break
      case '--max-steps':
        flags.maxSteps = Number(take(i, arg))
        i++
        break
      case '-y':
      case '--yes':
        flags.yes = true
        break
      case '--ask':
        flags.ask = true
        break
      case '--no-color':
        flags.color = false
        break
      case '--color':
        flags.color = true
        break
      case '--repl':
        flags.repl = true
        break
      case '--headless':
        flags.headless = true
        break
      case '--task-file':
        flags.taskFile = take(i, arg)
        i++
        break
      case '--workspace':
        flags.workspace = take(i, arg)
        i++
        break
      case '--log-dir':
        flags.logDir = take(i, arg)
        i++
        break
      case '--config':
        flags.configPath = take(i, arg)
        i++
        break
      case '--checkpoint-mode':
        flags.checkpointMode = take(i, arg)
        i++
        break
      case '-h':
      case '--help':
        flags.help = true
        break
      case '-v':
      case '--version':
        flags.version = true
        break
      default:
        if (arg.startsWith('-')) throw new Error(`未知选项：${arg}`)
        // A bare argument is treated as the one-shot prompt.
        flags.prompt = flags.prompt === undefined ? arg : `${flags.prompt} ${arg}`
    }
  }
  // Zero-interaction and per-tool confirmation cannot both hold.
  if (flags.headless && flags.ask) throw new Error('--headless 与 --ask 不能同时使用')
  if (flags.checkpointMode !== undefined && !CHECKPOINT_MODES.has(flags.checkpointMode)) {
    throw new Error(`未知的 checkpoint 模式：${flags.checkpointMode}（可选 none、visible_test、random）`)
  }
  return flags
}
