/** A root's progress can include commands inside a single model-issued call.
 * Measure the recorded pairs separately, without adding spans, classifying
 * time or keeping the arguments and results in the report. */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { RootStreamRecord } from '@tangle-network/agent-runtime/durable'
import { canonicalJson } from './adapters/tool-io.js'
import { isShellTool } from './behavior.js'
import { readJsonl } from './jsonl.js'
import type { RunRecord } from './run-record.js'

type Status = 'ok' | 'error' | 'unknown'
interface Group {
  firstSeq: number
  lastSeq: number
  calls: number
  shell: boolean
  status: Status
  exitCode: number | null
}

interface Call {
  seq: number
  input?: string
  output?: string
  shell: boolean
  status: Status
  exitCode: number | null
}

const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex')
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const named = (x: unknown): x is string => typeof x === 'string' && x.length > 0

/** Older Sandbox failures have a terminal envelope in result, but no separate status. */
function outcome(event: { status?: string; error?: unknown; result?: unknown }, exitCode: number | null): Status {
  if (event.status === 'error' || event.error != null || (exitCode !== null && exitCode !== 0)) return 'error'
  if (event.status === 'ok') return 'ok'
  const { result } = event
  if (object(result) && named(result.error) && named(result.status)
    && /^(error|errored|failed|failure|cancelled|canceled|timeout|timed_out)$/iu.test(result.status)) return 'error'
  return exitCode === 0 ? 'ok' : 'unknown'
}

/** Only the behavior command scans progress. A record read by facts or a live view stays a tail read. */
export async function rootToolPairs(dir: string, record: RunRecord) {
  if (!record.read.includes('root-stream.jsonl')) return null
  const reopens = record.reopens.map(r => Date.parse(r.at))
  const calls = new Map<string, Call | null>()
  let generation = 0, attempt = 0, segment = 0, invalid = 0, unkeyed = 0, orphanResults = 0
  const endSeq = record.generations.at(-1)?.rootStream?.lastSeq
  if (endSeq == null) return { unavailable: 'Runtime root stream has no committed sequence.' }
  let lastSeq = 0
  try {
    for await (const row of readJsonl<RootStreamRecord>(join(dir, 'root-stream.jsonl'), { mode: 'recover', onCorruption: () => { invalid++ } })) {
      if (row == null || typeof row !== 'object' || !Number.isSafeInteger(row.seq) || row.seq <= lastSeq ||
        !Number.isSafeInteger(row.attempt) || row.attempt < 1 || !Number.isFinite(Date.parse(row.at))) {
        invalid++
        continue
      }
      if (row.seq > endSeq) break // appends after the recorded tail belong to the next read
      lastSeq = row.seq
      // Attempts can restart at one after a reopen. A transition is a hard boundary even on a reset.
      while (generation < reopens.length && Date.parse(row.at) >= reopens[generation]!) generation++
      if (row.attempt !== attempt) { attempt = row.attempt; segment++ }
      if (!('event' in row) || !object(row.event)) { invalid++; continue }
      const event = row.event
      if (event.kind !== 'tool_call' && event.kind !== 'tool_result') continue
      if (!named(event.toolName) || !named(event.toolCallId)) {
        if (event.kind === 'tool_call') unkeyed++
        else orphanResults++
        continue
      }
      const session = [generation, segment, 'sessionId' in row ? row.sessionId : null, 'sessionId' in event ? event.sessionId : null, event.toolName]
      const id = digest([...session, event.toolCallId])
      if (event.kind === 'tool_call') {
        // A reused ID cannot identify exactly one input and output. Never join by tool name alone.
        const { args } = event
        const captured = args != null && (!object(args) || Object.keys(args).length > 0)
        calls.set(id, calls.has(id) ? null : {
          seq: row.seq, shell: isShellTool(event.toolName), status: 'unknown', exitCode: null,
          input: captured ? digest([...session, args]) : undefined,
        })
        continue
      }
      const call = calls.get(id)
      if (call === undefined) { orphanResults++; continue }
      if (call === null || call.output !== undefined) { calls.set(id, null); continue }
      const code = 'exitCode' in event ? event.exitCode : undefined
      call.exitCode = typeof code === 'number' && Number.isSafeInteger(code) ? code : null
      call.status = outcome(event, call.exitCode)
      call.output = event.result == null ? '' : digest([event.status, event.error, call.exitCode, event.result])
    }
  } catch {
    return { unavailable: 'Could not read Runtime root tool pairs.' }
  }

  if (lastSeq !== endSeq) return { unavailable: 'Runtime root stream changed or its tail is unreadable.' }
  const groups = new Map<string, Group>()
  let ambiguous = 0, matched = 0, comparable = 0, failed = 0, unknownStatus = 0, shell = 0
  for (const call of calls.values()) {
    if (!call) { ambiguous++; continue }
    if (call.shell) shell++
    if (call.output === undefined) continue
    matched++
    if (call.status === 'error') failed++
    if (call.status === 'unknown') unknownStatus++
    if (!call.input || !call.output) continue
    comparable++
    const key = call.input + call.output
    const group = groups.get(key)
    if (group) { group.calls++; group.lastSeq = call.seq }
    else groups.set(key, { firstSeq: call.seq, lastSeq: call.seq, calls: 1, shell: call.shell, status: call.status, exitCode: call.exitCode })
  }
  const largest: Group[] = []
  let repeated = 0, repeatedFailures = 0
  for (const group of groups.values()) {
    if (group.calls < 2) continue
    repeated++
    if (group.status === 'error') repeatedFailures += group.calls - 1
    if (largest.length < 5 || group.calls > largest[4]!.calls) {
      largest.push(group)
      largest.sort((a, b) => b.calls - a.calls || a.firstSeq - b.firstSeq)
      if (largest.length > 5) largest.pop()
    }
  }
  return {
    calls: calls.size - ambiguous, shell, matched, comparable, failed, unknownStatus,
    repeats: comparable ? comparable - groups.size : null,
    repeatedFailures: comparable ? repeatedFailures : null,
    groups: comparable ? repeated : null, largest,
    ambiguous, unkeyed, orphanResults, invalid,
  }
}

export function renderRootPairs(pairs: Awaited<ReturnType<typeof rootToolPairs>>): string[] {
  if (!pairs) return []
  if (pairs.calls === undefined) return [pairs.unavailable]
  const gaps = pairs.ambiguous + pairs.unkeyed + pairs.invalid + pairs.orphanResults
  const found = pairs.repeats === null ? 'no comparable pairs' : `${pairs.repeats} repeats after the first (${pairs.repeatedFailures} failures) among ${pairs.comparable} comparable pairs`
  return [
    `Runtime root progress · ${pairs.calls} identified calls (${pairs.shell} shell), ${pairs.matched} matched results, ${pairs.failed} recorded failures, ${pairs.unknownStatus} status unknown · ${found}`,
    ...(gaps ? [`  excluded · ${pairs.ambiguous} ambiguous IDs, ${pairs.unkeyed} unkeyed calls, ${pairs.orphanResults} unmatched results, ${pairs.invalid} unreadable rows`] : []),
    ...pairs.largest.map(g => `  ${g.calls}× same ${g.shell ? 'shell' : 'tool'} input and result · ${g.status === 'unknown' ? 'status unknown' : g.status}${g.exitCode === null ? '' : ' exit ' + g.exitCode} · seq ${g.firstSeq}–${g.lastSeq}`),
  ]
}
