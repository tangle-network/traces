import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'
import type { OtlpSpan } from '../otlp.js'
import type { UnlinkedSubagent } from './provenance.js'

export class ClaudeTaskScopeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ClaudeTaskScopeError'
  }
}

export interface WorkflowRunReference {
  runId: string
  transcriptDir: string
}

export interface WorkflowRunBinding extends WorkflowRunReference {
  toolUseId: string
  startedAt: string
}

function validWorkflowRunReference(
  runId: unknown,
  transcriptDir: unknown,
): WorkflowRunReference | undefined {
  if (typeof runId !== 'string' || typeof transcriptDir !== 'string') return undefined
  const cleanRunId = runId.trim()
  const cleanTranscriptDir = transcriptDir.trim()
  const resolvedTranscriptDir = resolve(cleanTranscriptDir)
  if (
    !cleanRunId
    || cleanRunId === '.'
    || cleanRunId === '..'
    || cleanRunId.includes('/')
    || cleanRunId.includes('\\')
    || !isAbsolute(cleanTranscriptDir)
    || basename(resolvedTranscriptDir) !== cleanRunId
    || basename(dirname(resolvedTranscriptDir)) !== 'workflows'
    || basename(dirname(dirname(resolvedTranscriptDir))) !== 'subagents'
  ) {
    return undefined
  }
  return { runId: cleanRunId, transcriptDir: cleanTranscriptDir }
}

export function structuredWorkflowRunReference(
  value: { runId?: unknown; transcriptDir?: unknown } | undefined,
): WorkflowRunReference | undefined {
  if (!value || (value.runId === undefined && value.transcriptDir === undefined)) return undefined
  const reference = validWorkflowRunReference(value.runId, value.transcriptDir)
  if (!reference) {
    throw new ClaudeTaskScopeError(
      'Claude Workflow result has invalid structured run metadata',
    )
  }
  return reference
}

function workflowRunFromText(text: string): WorkflowRunReference | undefined {
  const lines = text.split(/\r?\n/)
  const runIds = lines
    .filter((line) => line.startsWith('Run ID: '))
    .map((line) => line.slice('Run ID: '.length))
  const transcriptDirs = lines
    .filter((line) => line.startsWith('Transcript dir: '))
    .map((line) => line.slice('Transcript dir: '.length))
  if (runIds.length !== 1 || transcriptDirs.length !== 1) return undefined
  return validWorkflowRunReference(runIds[0], transcriptDirs[0])
}

function sameWorkflowRun(left: WorkflowRunReference, right: WorkflowRunReference): boolean {
  return left.runId === right.runId && resolve(left.transcriptDir) === resolve(right.transcriptDir)
}

export function resolveWorkflowRunReference(
  toolUseId: string,
  outputText: string,
  structured?: WorkflowRunReference,
): WorkflowRunReference | undefined {
  const text = workflowRunFromText(outputText)
  if (structured && text && !sameWorkflowRun(structured, text)) {
    throw new ClaudeTaskScopeError(
      `Claude Workflow result ${toolUseId} has conflicting structured and text run metadata`,
    )
  }
  return structured ?? text
}

export interface WorkflowProjectionIndex {
  toolStartedAtByUseId: Map<string, string>
  resultByToolUseId: Map<string, WorkflowRunReference>
}

export function createWorkflowProjectionIndex(): WorkflowProjectionIndex {
  return {
    toolStartedAtByUseId: new Map(),
    resultByToolUseId: new Map(),
  }
}

export function indexWorkflowTools(
  index: WorkflowProjectionIndex,
  timestamp: string,
  tools: readonly { id: string | null; name: string }[],
): void {
  for (const tool of tools) {
    if (!tool.id || tool.name !== 'Workflow') continue
    const previous = index.toolStartedAtByUseId.get(tool.id)
    if (!previous || Date.parse(timestamp) < Date.parse(previous)) {
      index.toolStartedAtByUseId.set(tool.id, timestamp)
    }
  }
}

export function indexWorkflowResults(
  index: WorkflowProjectionIndex,
  results: readonly { toolUseId: string; workflowRun?: WorkflowRunReference }[],
): void {
  for (const result of results) {
    if (!result.workflowRun) continue
    const previous = index.resultByToolUseId.get(result.toolUseId)
    if (previous && !sameWorkflowRun(previous, result.workflowRun)) {
      throw new ClaudeTaskScopeError(
        `Claude Workflow call ${result.toolUseId} returned conflicting run metadata`,
      )
    }
    index.resultByToolUseId.set(result.toolUseId, result.workflowRun)
  }
}

export function bindWorkflowRuns(
  index: WorkflowProjectionIndex,
): Map<string, WorkflowRunBinding[]> {
  const bindings = new Map<string, WorkflowRunBinding[]>()
  for (const [toolUseId, reference] of index.resultByToolUseId) {
    const startedAt = index.toolStartedAtByUseId.get(toolUseId)
    if (!startedAt) continue
    const binding = { ...reference, toolUseId, startedAt }
    const previous = bindings.get(reference.runId) ?? []
    if (!previous.some((item) => item.toolUseId === toolUseId)) {
      previous.push(binding)
      previous.sort((left, right) =>
        Date.parse(left.startedAt) - Date.parse(right.startedAt)
        || left.toolUseId.localeCompare(right.toolUseId))
      bindings.set(reference.runId, previous)
    }
  }
  return bindings
}

export function workflowRunIdForSubagent(subDir: string, file: string): string | undefined {
  const parts = relative(subDir, file).split(/[\\/]/)
  if (parts[0] !== 'workflows') return undefined
  if (
    parts.length !== 3
    || !parts[1]
    || !/^agent-.*\.jsonl$/.test(parts[2] ?? '')
  ) {
    throw new ClaudeTaskScopeError(
      `Claude Workflow subagent has an unsupported path: ${file}`,
    )
  }
  return parts[1]
}

/** Why no Workflow call is a subagent's parent. */
export type UnlinkedWorkflowSubagent = Omit<UnlinkedSubagent, 'agentPath'>

export type WorkflowSubagentLink =
  | { readonly binding: WorkflowRunBinding; readonly confidence: 'correlated' | 'heuristic' }
  | { readonly unlinked: UnlinkedWorkflowSubagent }

/**
 * The Workflow call a subagent transcript belongs to and how it was chosen, or
 * why none is known. A child no call can claim is reported, never guessed at
 * and never a reason to refuse the session around it.
 *
 * `correlated` when an id both sides recorded decides it: the child's own
 * tool-use id, or a run id only one call returned. A resumed Workflow returns
 * the same run id from several calls; a child that names no tool-use id then
 * goes to the latest call that started before it, which is `heuristic`.
 */
export function linkWorkflowSubagent(
  child: {
    readonly file: string
    readonly runId: string
    readonly transcriptDir: string
    /** The parent's recorded path, when the native subtree was copied. */
    readonly sourceTranscriptDir?: string
    /** {@link workflowSubagentStartedAt}; absent when no record says. */
    readonly startedAt: string | undefined
    readonly toolUseId?: string
  },
  bindings: ReadonlyMap<string, readonly WorkflowRunBinding[]>,
): WorkflowSubagentLink {
  const { runId, toolUseId } = child
  const notFound = (detail: string): WorkflowSubagentLink => ({ unlinked: { reason: 'not-found', detail } })
  const returned = bindings.get(runId) ?? []
  if (returned.length === 0) return notFound(`no Workflow call of the session's own agent returned run ${runId}`)
  const recordedDir = resolve(child.sourceTranscriptDir ?? child.transcriptDir)
  const local = resolve(dirname(child.file)) === resolve(child.transcriptDir)
    ? returned.filter((binding) => resolve(binding.transcriptDir) === recordedDir)
    : []
  if (local.length === 0) return notFound(`the Workflow call that returned run ${runId} names another transcript directory`)
  const named = toolUseId ? local.filter((binding) => binding.toolUseId === toolUseId) : local
  if (named.length === 0) return notFound(`it names tool call ${toolUseId}, which did not return run ${runId}`)
  if (child.startedAt === undefined) return notFound('no record of its own says when it started')
  const startedMs = Date.parse(child.startedAt)
  const eligible = named.filter((binding) => Date.parse(binding.startedAt) <= startedMs)
  if (eligible.length === 0) return notFound(`it starts before the Workflow call that returned run ${runId}`)
  const latestMs = Math.max(...eligible.map((binding) => Date.parse(binding.startedAt)))
  const latest = eligible.filter((binding) => Date.parse(binding.startedAt) === latestMs)
  if (latest.length !== 1) {
    return { unlinked: { reason: 'ambiguous', detail: `${latest.length} Workflow calls that returned run ${runId} started at the same time` } }
  }
  return { binding: latest[0]!, confidence: toolUseId || local.length === 1 ? 'correlated' : 'heuristic' }
}

/**
 * How Claude Code opens a Workflow subagent's transcript when it relays what
 * the user asked: a copy of the user's message, at the time the user sent it.
 * The agent starts at the next record, the task its Workflow script computed.
 */
const RELAYED_REQUEST = '[Workflow harness — user request]'

/** `true` on the `user.prompt` span of a relayed user request: its time is the user's, not the agent's. */
export const RELAYED_REQUEST_ATTR = 'traces.claude.relayed_user_request'

export function isRelayedWorkflowRequest(prompt: string): boolean {
  return prompt.startsWith(RELAYED_REQUEST)
}

/** A subagent's spans less the relayed user request, which happened before the agent did. */
export function subagentsOwnSpans(spans: readonly OtlpSpan[]): readonly OtlpSpan[] {
  return spans.filter((span) => span.attributes[RELAYED_REQUEST_ATTR] !== true)
}

/** When a subagent started: the earliest of its own records that states a time. A record with none reads as the epoch. */
export function workflowSubagentStartedAt(spans: readonly OtlpSpan[]): string | undefined {
  let earliest: string | undefined
  for (const { start_time } of subagentsOwnSpans(spans)) {
    const at = Date.parse(start_time)
    if (at > 0 && (earliest === undefined || at < Date.parse(earliest))) earliest = start_time
  }
  return earliest
}
