/** Span-source collection shared by CLI handlers; session selection remains in cli.ts. */
import { stat } from 'node:fs/promises'
import type { TraceValidation } from '@tangle-network/agent-trace-contract'
import { indexSessionIdsByTrace } from './attributes.js'
import { type TraceEvidenceFormatOption, exportTraceEvidenceFile } from './file-export.js'
import type { OtlpSpan } from './otlp.js'
import type {
  OtlpInput, OtlpFieldWithheld, OtlpIngestIssue, OtlpInputFile, SkippedInputFile, UnreadableSourceRows,
} from './otlp-input.js'
import { readConsistentOtlpInput } from './otlp-measurement.js'
import type { ReportSource } from './report.js'
import { distinctSpans } from './span-identity.js'
import { selectSpans } from './refs.js'
import type { UnreadSessionFact } from './session-facts.js'
import type { SessionWorkflowSummary } from './session-workflow.js'

export interface CollectedSpans {
  spans: OtlpSpan[]
  harness: string
  sources: ReportSource[]
  sourceGaps?: readonly string[]
  workflow?: SessionWorkflowSummary
  /**
   * Conformance of the SOURCE, present when the spans were read from OTLP.
   * Absent for adapter output, which is graded from the spans themselves.
   */
  conformance?: TraceValidation
  conformanceSubject?: string
  conformanceFiles?: readonly OtlpInputFile[]
  conformanceSkipped?: readonly SkippedInputFile[]
  conformanceIssues?: readonly OtlpIngestIssue[]
  conformanceWithheld?: readonly OtlpFieldWithheld[]
  conformanceUnreadable?: UnreadableSourceRows
  /** Sessions the selection skipped because they could not be read. */
  unread?: readonly UnreadSessionFact[]
}

/** Combine selected refs without counting the same OTLP occurrence twice.
 * File conformance applies only to its source. Coverage gaps survive the join. */
export function mergeCollected(parts: readonly CollectedSpans[]): CollectedSpans {
  const workflows = parts.flatMap((part) => part.workflow ? [part.workflow] : [])
  const unread = parts.flatMap((part) => part.unread ?? [])
  return {
    spans: [...distinctSpans(parts.flatMap((part) => part.spans))],
    harness: [...new Set(parts.flatMap((part) => part.harness.split('+')))].join('+'),
    sources: parts.flatMap((part) => part.sources),
    sourceGaps: [...new Set(parts.flatMap((part) => part.sourceGaps ?? []))],
    ...(workflows.length ? { workflow: {
      complete: workflows.every((workflow) => workflow.complete),
      seedSessionIds: [...new Set(workflows.flatMap((workflow) => workflow.seedSessionIds))],
      issues: workflows.flatMap((workflow) => workflow.issues),
    } } : {}),
    ...(unread.length ? { unread } : {}),
  }
}

/**
 * Read OTLP spans a foreign system emitted, skipping the adapter stage
 * entirely: the analysis engine is already OTLP-native, so conforming spans
 * need no translation to be analysed.
 */
export async function collectOtlpSpans(path: string, selector?: string, retained?: OtlpInput): Promise<CollectedSpans> {
  const { sessionReportSource } = await import('./report.js')
  let input: OtlpInput
  try {
    input = retained ?? await readConsistentOtlpInput(path)
  } catch (error) {
    if (!(await stat(path).catch(() => undefined))?.isDirectory()) throw error
    // A directory that is no run, store root or bundle is read as OTLP: say what else it could have been.
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}. A directory ref is read as OTLP-JSONL unless it is a Runtime run ` +
        '(spawn-journal.jsonl, observer.jsonl or failure.json), a harness store root, a tree of session files, or a bundle (manifest.json)',
    )
  }
  if (input.spans.length === 0) {
    throw new Error(
      `no analyzable spans in ${path} (${input.files.length} file(s), ${input.rows.length} row(s), ` +
        `${input.issues.length} ingestion issue(s)). Run \`traces check ${path} --contract conformance\` for the per-finding reason.`,
    )
  }
  const { rows, inherited, files = 0, inheritedFiles = 0 } = input.unreadable
  const fileByTrace = new Map<string, string>()
  for (const file of input.files) {
    for (const traceId of file.traceIds) if (!fileByTrace.has(traceId)) fileByTrace.set(traceId, file.path)
  }
  const selected = selector ? selectSpans(input.spans, selector, path) : input.spans
  const byTrace = new Map<string, OtlpSpan[]>()
  for (const span of selected) {
    const grouped = byTrace.get(span.trace_id) ?? []
    grouped.push(span)
    byTrace.set(span.trace_id, grouped)
  }
  return {
    spans: [...selected],
    harness: 'otlp',
    sources: [...byTrace].map(([traceId, spans]) => sessionReportSource({
      harness: 'otlp',
      sessionId: traceId,
      path: fileByTrace.get(traceId) ?? path,
      cwd: null,
      mtimeMs: 0,
    }, spans, traceId)),
    sourceGaps: [
      ...(rows > inherited ? [`${rows - inherited} OTLP row(s) excluded at ingestion`] : []),
      ...(inherited ? [`${inherited} unreadable OTLP row(s) were excluded before this export`] : []),
      ...(files > inheritedFiles ? [`${files - inheritedFiles} OTLP file(s) could not be read at ingestion. Their row count is unknown.`] : []),
      ...(inheritedFiles ? [`${inheritedFiles} unreadable OTLP file(s) were excluded before this export. Their row count is unknown.`] : []),
      ...(input.skipped.length ? [`${input.skipped.length} file(s) did not contain readable OTLP`] : []),
    ],
    conformance: input.validation,
    conformanceSubject: path,
    conformanceFiles: input.files,
    conformanceSkipped: input.skipped,
    conformanceIssues: input.issues,
    conformanceWithheld: input.withheld,
    conformanceUnreadable: input.unreadable,
  }
}

export async function collectRuntimeSpans(path: string): Promise<CollectedSpans> {
  const reader = await import('./adapters/runtime-run.js')
  const { findSupervisorRunDirs, isRuntimeSupervisorRunDir } = await import('@tangle-network/agent-eval/supervisor-run')
  const runtimeDir = await isRuntimeSupervisorRunDir(path)
  const runtimeDirs = runtimeDir ? [path] : await findSupervisorRunDirs(path)
  const input = runtimeDir ? await reader.readRuntimeRunSpans(path) : undefined
  if (input?.retained) {
    const otlp = await collectOtlpSpans(path, undefined, input.retained)
    return { ...otlp, sourceGaps: [...input.unknowns, ...(otlp.sourceGaps ?? [])] }
  }
  if (input) return { spans: input.spans, harness: 'agent-runtime', sources: [], sourceGaps: input.unknowns }
  if (runtimeDirs.length > 0) {
    return { spans: await reader.readRuntimeRunDirectory(path), harness: 'agent-runtime', sources: [] }
  }

  // Discovery runs keep their trace rows under otlp/ or evidence/ and share
  // the run record layout, but are not Runtime supervisor directories.
  try {
    return await collectOtlpSpans(path)
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('no analyzable spans in ')) {
      return { spans: [], harness: 'otlp', sources: [] }
    }
    throw error
  }
}

export async function collectImportedSpans(
  path: string,
  format: TraceEvidenceFormatOption,
  selector?: string,
): Promise<CollectedSpans> {
  const { sessionReportSource } = await import('./report.js')
  const result = await exportTraceEvidenceFile(path, { format })
  const spans = selector ? selectSpans(result.spans, selector, path) : result.spans
  const { sessionByTrace } = indexSessionIdsByTrace(spans)
  const sessions = new Map<string, OtlpSpan[]>()
  for (const span of spans) {
    const sessionId = sessionByTrace.get(span.trace_id)
    if (!sessionId) continue
    const grouped = sessions.get(sessionId) ?? []
    grouped.push(span)
    sessions.set(sessionId, grouped)
  }
  return {
    spans,
    harness: result.format,
    sources: [...sessions].map(([sessionId, grouped]) => sessionReportSource({
      harness: result.format,
      sessionId,
      path,
      cwd: null,
      mtimeMs: 0,
    }, grouped, sessionId)),
  }
}

