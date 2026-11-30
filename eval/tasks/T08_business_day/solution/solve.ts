#!/usr/bin/env node
/**
 * Apply this task's reference patch to the current workspace.
 * Used by `eval/runner.ts --exec "node <task>/solution/solve.ts"`.
 * @module @astra/eval/tasks/solve
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyPatch } from '../../../oracle/patch.ts'

const here = dirname(fileURLToPath(import.meta.url))
const patch = readFileSync(join(here, 'reference.patch'), 'utf8')
const workspace = process.env.WORKSPACE ?? process.cwd()
const result = applyPatch(workspace, patch)
process.stdout.write(`已应用补丁：${result.files.join(', ')}\n`)
