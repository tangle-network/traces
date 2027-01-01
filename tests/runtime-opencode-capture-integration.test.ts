/** Runtime's journal and blobs for opencode workers on a retained box → the public facts. All values are invented. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileResultBlobStore, contentAddress, persistHarnessTranscript, type HarnessTranscriptArtifact } from '@tangle-network/agent-runtime/kernel'
import { expect, it, onTestFinished } from 'vitest'
import { SESSION_TOTAL_INPUT_ATTR } from '../src/attributes.js'
import { serializeSpans, span, type OtlpSpan } from '../src/otlp.js'
import { readRefSpans } from '../src/refs.js'
import { computeSessionFacts } from '../src/session-facts.js'
import { runCli } from './run-cli.js'

const ROOT = 'box-run', AT = '2026-12-30T10:00:00.000Z', CLOCK = Date.parse(AT)
const digest = (value: unknown): `sha256:${string}` => contentAddress({ fixture: value }) as `sha256:${string}`
type Source = NonNullable<HarnessTranscriptArtifact['source']>

/** One `opencode export`: a prompt, then one model step per entry of `steps`. A step may run a command or a subagent. */
function exported(id: string, steps: ReadonlyArray<{ id: string; input: number; output: number; child?: string }>, parentID?: string) {
  const message = (messageId: string, at: number, info: object, parts: readonly object[]) => ({
    info: { id: messageId, sessionID: id, time: { created: CLOCK + at, completed: CLOCK + at + 5 }, ...info },
    parts: parts.map((part, index) => ({ id: `${messageId}-${index}`, sessionID: id, messageID: messageId, ...part })),
  })
  return { id, content: JSON.stringify({
    info: { id, ...(parentID ? { parentID } : {}), directory: '/PRIVATE_CWD', time: { created: CLOCK, updated: CLOCK + 100 } },
    messages: [
      message(`${id}-prompt`, 0, { role: 'user' }, [{ type: 'text', text: 'PRIVATE_PROMPT' }]),
      ...steps.map((step, index) => message(step.id, 10 * (index + 1), { role: 'assistant', providerID: 'fixture', modelID: 'fixture-model' }, [
        { type: 'step-start' },
        { type: 'tool', tool: step.child ? 'task' : 'bash', callID: `call-${step.id}`, state: {
          status: 'completed', input: { command: 'PRIVATE_COMMAND' }, output: 'done',
          metadata: step.child ? { sessionId: step.child } : {}, time: { start: CLOCK + 10 * (index + 1), end: CLOCK + 10 * (index + 1) + 2 },
        } },
        { type: 'step-finish', reason: 'stop', cost: 0, tokens: { input: step.input, output: step.output, reasoning: 0, cache: { read: 0, write: 0 } } },
      ])),
    ],
  }) }
}

interface Worker {
  readonly sessions: ReadonlyArray<{ readonly id: string; readonly content: string }>
  readonly source?: (proven: Source) => Source
  readonly coverageComplete?: boolean
  /** The worker also ran in another box first, whose transcript nobody kept. */
  readonly ranElsewhere?: boolean
}

/** The run directory Runtime leaves for these workers: each dispatched once, metered at 5 input tokens, and settled with its capture. */
async function runWith(workers: readonly Worker[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'traces-opencode-capture-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const blobs = new FileResultBlobStore(join(dir, 'blobs'))
  let seq = 0
  const rows: object[] = [{ kind: 'begin', root: ROOT, at: AT }]
  const append = (event: object) => rows.push({ kind: 'event', root: ROOT, event: { ...event, seq: seq++, at: AT } })
  append({ kind: 'spawned', id: ROOT, label: 'root', runtime: 'cli', budget: {} })
  for (const [index, worker] of workers.entries()) {
    const id = `${ROOT}:s${index}`, attemptId = `${id}:attempt`
    const identity = { profileDigest: digest('authored-profile'), taskDigest: digest('task') }
    const receipt = {
      status: 'known', authoredProfileDigest: identity.profileDigest, effectiveProfileDigest: digest('box-profile'),
      materializationPlanDigest: digest('plan'), runtime: 'sandbox', backend: 'fixture-box',
      model: { status: 'unknown', reason: 'fixture-unreported' }, resources: { status: 'unknown', reason: 'fixture-unreported' },
      execution: { kind: 'environment', id }, materializer: 'environment-provider-create',
    }
    append({ kind: 'spawned', id, parent: ROOT, attemptId, identity, label: 'worker', runtime: 'sandbox', budget: {} })
    append({ kind: 'materialized', id, receipt })
    append({ kind: 'execution-bound', id, binding: { status: 'known', attemptId, materializationReceiptDigest: contentAddress(receipt), bindingDigest: digest(attemptId), descriptor: { kind: 'agent-environment' } } })
    const dispatch = (box: string) => {
      const run = { provider: 'fixture-box', environmentId: box, sessionId: `session-${box}`, executionId: `execution-${box}`, runId: `run-${box}`, requestDigest: digest(box) }
      const { provider, environmentId, sessionId, executionId, runId, requestDigest } = run
      const request = { idempotencyKey: `key-${box}`, turnId: runId }
      append({ kind: 'execution-input', id, taskRef: digest('task') })
      append({ kind: 'execution-admitted', id, admission: { phase: 'intent', provider, ...request, sessionId, executionId, runId, requestedProfileDigest: identity.profileDigest, requestDigest } })
      append({ kind: 'execution-admitted', id, admission: { phase: 'environment', provider, environmentId, ...request, sessionId, executionId } })
      append({ kind: 'execution-admitted', id, admission: { phase: 'dispatched', ...request, controlRef: run } })
      append({ kind: 'execution-result', id, outRef: digest(box), spent: { iterations: 1, tokens: { input: 5, output: 1 }, usd: 0, ms: 1 } })
      return run
    }
    if (worker.ranElsewhere) dispatch(`lost-box-${index}`)
    const controlRef = dispatch(`box-${index}`)
    const proven: Source = {
      executionId: id, controlRef, node: { rootId: ROOT, parentId: ROOT, nodeId: id, attemptId, depth: 1, identity },
      environmentId: controlRef.environmentId, profileDigest: digest('box-profile'), providerSessionId: controlRef.sessionId,
      nativeSessionId: worker.sessions[0]!.id, coverageComplete: true,
    }
    const files = [
      { path: `/home/agent/.opencode/sessions/${controlRef.sessionId}.json`, content: JSON.stringify({ id: controlRef.sessionId, providerSessionId: worker.sessions[0]!.id }) },
      ...worker.sessions.map((session) => ({ path: `/home/agent/.local/share/opencode/export/${session.id}.json`, content: session.content })),
    ].map((file) => ({ ...file, bytes: Buffer.byteLength(file.content) }))
    const harnessTranscript = await persistHarnessTranscript({
      status: 'captured', fileCount: files.length, totalBytes: files.reduce((total, file) => total + file.bytes, 0), skippedCount: 0,
      coverageComplete: worker.coverageComplete ?? true,
      artifact: { schemaVersion: 1, harness: 'opencode', source: worker.source?.(proven) ?? proven, files, skipped: [] },
    }, blobs)
    append({ kind: 'metered', id, spend: { tokens: { input: 5, output: 1 }, usd: 0, ms: 1, iterations: 0 } })
    append({ kind: 'settled', id, status: 'done', harnessTranscript, spent: { tokens: { input: 5, output: 1 }, usd: 0, ms: 1, iterations: 1 } })
  }
  await writeFile(join(dir, 'spawn-journal.jsonl'), rows.map((row) => `${JSON.stringify(row)}\n`).join(''))
  return dir
}

const tokensOf = (spans: OtlpSpan[]) => Object.fromEntries(computeSessionFacts(spans, { includeSubagents: true })
  .filter((fact) => fact.sessionId?.startsWith('ses_')).map((fact) => [fact.sessionId, [fact.tokens.input, fact.tokens.output, fact.toolCalls.value]]))
const unknownsOf = (spans: OtlpSpan[]) => (JSON.parse(String(spans[0]!.attributes['traces.source.unknowns'])) as string[]).join('\n')
const journalSpan = (spans: OtlpSpan[], index: number) =>
  spans.find((item) => item.name === 'runtime.agent' && item.attributes['traces.runtime.node_id'] === `${ROOT}:s${index}`)

const family = [
  exported('ses_root', [{ id: 'msg_1', input: 100, output: 20, child: 'ses_child' }, { id: 'msg_2', input: 200, output: 30 }]),
  exported('ses_child', [{ id: 'msg_c', input: 7, output: 3 }], 'ses_root'),
]

it('reads an opencode worker and its subagent from the capture its source proves, and counts no request twice', async () => {
  const dir = await runWith([{ sessions: family }])
  const request = (spanId: string, extra: Record<string, unknown>) => span({
    traceId: 'a'.repeat(32), spanId: spanId.repeat(16), name: 'exported-request', kind: 'LLM', startTime: AT, inputTokens: 999, outputTokens: 999, extra,
  })
  await writeFile(join(dir, 'team.otlp.jsonl'), serializeSpans([
    request('1', { 'cli_bridge.run.id': 'run-box-0' }),
    request('2', { 'tangle.run.id': ROOT, 'tangle.node.id': `${ROOT}:s0` }),
  ]))
  const spans = await readRefSpans(dir)
  expect(tokensOf(spans)).toEqual({ ses_root: [300, 50, 2], ses_child: [7, 3, 1] })
  expect(spans.some((item) => item.name === 'exported-request')).toBe(false)
  expect(journalSpan(spans, 0)).toBeUndefined()
  expect(unknownsOf(spans)).toContain('Bound native captures supersede 2 of 2 retained OTLP spans')
  const native = spans.filter((item) => item.attributes['traces.runtime.capture_bindings'])
  expect(native.every((item) => item.attributes['traces.runtime.node_id'] === `${ROOT}:s0`)).toBe(true)
  // `environment` says what proved it: the box's own record, not a trusted capture port.
  expect(JSON.parse(String(native[0]!.attributes['traces.runtime.capture_bindings']))).toMatchObject([
    { kind: 'environment', environmentId: 'box-0', sessionId: 'session-box-0', nativeSessionId: 'ses_root', runs: [{ runId: 'run-box-0' }], node: { nodeId: `${ROOT}:s0` } },
  ])
  const facts = await runCli(['facts', dir, '--format', 'json', '--no-content'])
  expect(facts.code, facts.stderr).toBe(0)
  expect(facts.stdout).toContain('ses_root')
  expect(facts.stdout).not.toContain('PRIVATE_')
})

it('counts a session once when two workers captured it, as grown by the second', async () => {
  const first = { id: 'msg_1', input: 100, output: 20 }
  const spans = await readRefSpans(await runWith([
    { sessions: [exported('ses_shared', [first])] },
    { sessions: [exported('ses_shared', [first, { id: 'msg_2', input: 200, output: 30 }])] },
  ]))
  expect(tokensOf(spans)).toEqual({ ses_shared: [300, 50, 2] })
  const native = spans.find((item) => item.attributes['traces.runtime.capture_refs'])!
  expect(JSON.parse(String(native.attributes['traces.runtime.capture_refs']))).toHaveLength(2)
  // Neither worker owns the session alone, and no meter adds its tokens again.
  expect(native.attributes['traces.runtime.node_id']).toBeUndefined()
  for (const index of [0, 1]) expect(journalSpan(spans, index)?.attributes[SESSION_TOTAL_INPUT_ATTR]).toBeUndefined()
})

const alone: Worker = { sessions: [exported('ses_root', [{ id: 'msg_1', input: 100, output: 20 }])] }
it.each<[string, readonly Worker[], string]>([
  ['another node', [{ ...alone, source: (source) => ({ ...source, node: { ...source.node!, nodeId: `${ROOT}:s9` } }) }], 'nodeId does not match'],
  ['another attempt', [{ ...alone, source: (source) => ({ ...source, node: { ...source.node!, attemptId: 'another-attempt' } }) }], 'attempt disagrees with journal'],
  ['another execution', [{ ...alone, source: (source) => ({ ...source, controlRef: { ...source.controlRef!, executionId: 'another-execution' } }) }], 'control reference does not match'],
  ['another environment', [{ ...alone, source: (source) => ({ ...source, environmentId: 'another-box' }) }], 'two environments or sessions'],
  ['another profile', [{ ...alone, source: (source) => ({ ...source, profileDigest: digest('another-profile') }) }], 'effective profile disagrees with journal'],
  ['no native session', [{ ...alone, source: (source) => ({ ...source, nativeSessionId: null, coverageComplete: false }), coverageComplete: false }], 'carries no binding'],
  ['an incomplete copy', [{ ...alone, coverageComplete: false }], 'coverage is incomplete'],
  ['a subagent without its session', [{ sessions: [family[0]!] }], 'is not read as native facts'],
  ['an earlier run that nobody captured', [{ ...alone, ranElsewhere: true }], 'also has a run without a readable capture'],
  ['a worker that shares its session with one left out', [{ ...alone, ranElsewhere: true }, alone], 'shares an opencode session with a node'],
  ['two copies that count one request differently', [alone, { sessions: [exported('ses_root', [{ id: 'msg_1', input: 999, output: 20 }])] }], 'contradict each other'],
  ['two copies that contradict each other', [alone, { sessions: [exported('ses_root', [{ id: 'msg_other', input: 1, output: 1 }])] }], 'contradict each other'],
])('leaves a capture of %s out, says why, and keeps the journal’s own count', async (_case, workers, reason) => {
  const spans = await readRefSpans(await runWith(workers))
  expect(tokensOf(spans)).toEqual({})
  expect(unknownsOf(spans)).toContain(reason)
  for (const index of workers.keys()) expect(journalSpan(spans, index)?.attributes[SESSION_TOTAL_INPUT_ATTR]).toBe(5)
})
