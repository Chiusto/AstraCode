import { resolveConfig } from '../../harness/cli/src/config.ts'
import { createSystemPrompt } from '../../harness/cli/src/prompt.ts'
import { hashToolset, harnessGitCommit, sha256 } from '../../harness/packages/core/agent-loop/src/run-info.ts'
import { createTools } from '../../harness/packages/core/tools/src/index.ts'
import { PUBLIC_TEST_COMMAND } from './invoke.ts'
import type { VersionTuple } from './types.ts'

/**
 * Version quadruple of one run, computed the same way the headless CLI does it:
 * the prompt hash covers the workspace path, so the sandbox path must be stable
 * for a given (job, task, run index) or the cache never hits.
 */
export function resolveVersionTuple(workspace: string, model: string): VersionTuple {
    const config = resolveConfig({
        model,
        // Mirror the headless invocation: `--workspace` is what the CLI receives,
        // so the prompt hash covers the same path a real run would see.
        workspace,
        yes: true,
        ask: false,
        repl: false,
        headless: true,
        help: false,
        version: false,
    })
    const tools = createTools({ testCommand: PUBLIC_TEST_COMMAND })
    return {
        model: config.model,
        promptHash: sha256(createSystemPrompt(config, tools)()),
        toolsetHash: hashToolset(tools),
        harnessGitCommit: harnessGitCommit(),
    }
}
