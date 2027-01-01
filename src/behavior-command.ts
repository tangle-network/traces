/**
 * `traces behavior`: what each agent did per window, read a session at a time; exit 2 when no span is a tool call.
 * A run directory adds its own records (`src/run-record.ts`): who stopped it and why, its checks,
 * and each agent's quiet before the stop. Those records answer even when no span is a tool call. A node
 * still open in an ended run ends when the run did, not now; in a reopened run, an agent's quiet is read
 * from its acts before the reopen.
 */
import { stat } from 'node:fs/promises'
import { BEHAVIOR_POLICY, behaviorReader, renderBehaviorText } from './behavior.js'
import type { CollectedSpans } from './cli-span-input.js'
import type { CliArgs } from './cli-selection-types.js'
import { rootToolPairs, renderRootPairs } from './root-tool-pairs.js'
import { workflowIssueText } from './session-workflow.js'
import { CliError } from './commands.js'
import type { OtlpSpan } from './otlp.js'
import { quietBeforeStop, readRunRecord, renderRunRecordLines, reopenSeconds, runEndSeconds, stoppedBetweenGenerations, type RunRecord } from './run-record.js'

/** A run keeps these whether or not Runtime's journal is there. Any directory of spans can hold a `result.json`. */
const OWN_RECORDS = ['lifecycle.jsonl', 'procedure-record.json']

/** The records of the one run directory the selection names, when it names nothing else: a Runtime run, or a directory of spans that keeps its run's records beside them. */
export async function selectedRun(args: CliArgs): Promise<{ readonly dir: string; readonly record: RunRecord } | null> {
  const [source, ...others] = args.selection?.spans ?? []
  if (!source || others.length > 0 || (args.selection?.sessions.length ?? 0) > 0) return null
  if (source.kind === 'spans' && !(await stat(source.path)).isDirectory()) return null
  const record = await readRunRecord(source.path)
  if (record === null || (source.kind === 'spans' && !OWN_RECORDS.some((name) => record.read.includes(name)))) return null
  return { dir: source.path, record }
}

export async function cmdBehavior(args: CliArgs, forEachBatch: (onBatch: (spans: readonly OtlpSpan[]) => Promise<void>) => Promise<Pick<CollectedSpans, 'sourceGaps' | 'unread' | 'workflow'> & { spanCount: number }>): Promise<void> {
  const run = await selectedRun(args)
  const record = run?.record ?? null
  const now = record === null ? undefined : runEndSeconds(record)
  const actsBefore = record === null ? undefined : reopenSeconds(record)
  // A reopened run was stopped between its generations: that time is neither idle nor active.
  const between = record === null ? undefined : stoppedBetweenGenerations(record)
  const reader = behaviorReader({
    ...(args.window === undefined ? {} : { windowMs: args.window }), ...(now === undefined ? {} : { now }), ...(actsBefore === undefined ? {} : { actsBefore }),
    ...(between === undefined ? {} : { stopped: between.stopped }),
  })
  const [selection, pairs] = await Promise.all([
    forEachBatch(async (spans) => reader.add(spans)),
    run ? rootToolPairs(run.dir, run.record) : null,
  ])
  const progress = pairs ? { rootToolPairs: pairs } : {}
  const gaps = [
    ...(selection.sourceGaps ?? []),
    ...(selection.unread?.length ? [`${selection.unread.length} selected session(s) were unreadable`] : []),
    ...(selection.workflow?.issues.map(workflowIssueText) ?? []),
    ...(between?.unknowns ?? []),
  ]
  let result: ReturnType<typeof reader.result> | undefined
  let unavailable: string | null = null
  if (selection.spanCount === 0) {
    if (record === null) throw new Error('no spans found for the given selection')
    unavailable = 'no spans found for the given selection'
  } else {
    try {
      result = reader.result(gaps)
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'no-outcome') throw error
      const message = error instanceof Error ? error.message : String(error)
      if (record === null) throw new CliError(message, 'no-outcome')
      unavailable = message
    }
  }
  if (result === undefined) {
    // The run's own records still say why it stopped and how far it got; the categories need acts.
    const runRecord = { ...record!, ...progress, quiet: [] }
    const doc = { policy: { ...BEHAVIOR_POLICY, window_s: (args.window ?? 300_000) / 1000 }, run_record: runRecord, categories: null, reason: unavailable,
      coverage: { input_spans: selection.spanCount, tool_calls: 0, unknowns: [...new Set(gaps)].sort() } }
    process.stdout.write(args.format === 'json'
      ? `${JSON.stringify(doc)}\n`
      : `${[...renderRunRecordLines(record!), ...renderRootPairs(pairs), `behavior: categories unavailable: ${unavailable}`, ...doc.coverage.unknowns.map((gap) => `  incomplete: ${gap}`)].join('\n')}\n`)
    return
  }
  if (record === null) {
    process.stdout.write(args.format === 'json' ? `${JSON.stringify(result)}\n` : `${renderBehaviorText(result)}\n`)
    return
  }
  const quiet = quietBeforeStop(record, result.nodes.map((node) => ({ id: node.id, label: node.label, state: node.state, lastActivity: (actsBefore === undefined ? node.last_act : node.last_act_before) ?? null })))
  process.stdout.write(args.format === 'json'
    ? `${JSON.stringify({ ...result, run_record: { ...record, ...progress, quiet } })}\n`
    : `${[...renderRunRecordLines(record, quiet), ...renderRootPairs(pairs), renderBehaviorText(result)].join('\n')}\n`)
}
