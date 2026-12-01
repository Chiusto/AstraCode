import { applyEdit, cloneWorkspace, hashWorkspace, loadWorkspace, parseHunks, sha256 } from './files.ts'
import type { Hunk, Workspace } from './files.ts'
import { readTrace } from './trace.ts'
import type { TraceEdit, TraceSummary } from './trace.ts'

export interface ReplayedStep {
    /** 0-based ordinal among the replayable edits. */
    index: number
    edit: TraceEdit
    hunks: Hunk[]
    /** File text before the edit, null when the file did not exist yet. */
    before: string | null
    after: string
    /** Full workspace right after this edit, so any step can be graded offline. */
    workspace: Workspace
}

export interface ReplayDrift {
    seq: number
    step: number
    tool: string
    path: string
    expected: string
    actual: string
}

export interface ReplayOutcome {
    trace: TraceSummary
    fixtureDir: string
    steps: ReplayedStep[]
    /** Last successfully reconstructed state (the full final state when complete). */
    workspace: Workspace
    drift: ReplayDrift | null
    complete: boolean
    workspaceHash: string
}

/**
 * Replay one run from the pristine fixture by applying recorded diffs in order.
 *
 * The harness only persists `{path, sha256, size}` per edit, so the payload is the
 * unified diff. Every applied step is checked against the recorded hash: a single
 * mismatch means something wrote outside the structured tools (typically a shell
 * command), and everything after it is untrustworthy — the run is marked
 * `replay_incomplete` and only the verified prefix is kept.
 */
export function replayTrace(runDir: string, fixtureDir: string): ReplayOutcome {
    const trace = readTrace(runDir)
    let workspace = loadWorkspace(fixtureDir)
    const steps: ReplayedStep[] = []
    let drift: ReplayDrift | null = null

    for (const edit of trace.edits) {
        if (drift !== null) break
        const before = workspace.files.get(edit.path) ?? null
        // Apply to a copy: a step that fails its hash check must not leak into the
        // reconstructed workspace, otherwise the "verified prefix" is a lie.
        const candidate = cloneWorkspace(workspace)
        const result = applyEdit(candidate, edit)
        const after = candidate.files.get(edit.path) ?? ''
        if (!result.ok) {
            drift = {
                seq: edit.seq,
                step: edit.step,
                tool: edit.tool,
                path: edit.path,
                expected: edit.afterSha,
                actual: `应用失败：${result.reason ?? '未知原因'}`,
            }
            break
        }
        const actual = sha256(after)
        // Scripts that rewrite files in text mode (e.g. `python - <<'PY'` on Windows)
        // leave CRLF on disk while the diff itself is stored with LF line endings.
        const crlf = after.includes('\n') && !after.includes('\r\n') ? after.replace(/\n/g, '\r\n') : null
        if (edit.afterSha !== '' && actual !== edit.afterSha && (crlf === null || sha256(crlf) !== edit.afterSha)) {
            drift = {
                seq: edit.seq,
                step: edit.step,
                tool: edit.tool,
                path: edit.path,
                expected: edit.afterSha,
                actual,
            }
            break
        }
        workspace = candidate
        steps.push({
            index: steps.length,
            edit,
            hunks: parseHunks(edit.diff),
            before,
            after,
            workspace: cloneWorkspace(workspace),
        })
    }

    return {
        trace,
        fixtureDir,
        steps,
        workspace,
        drift,
        complete: drift === null,
        workspaceHash: hashWorkspace(workspace),
    }
}
