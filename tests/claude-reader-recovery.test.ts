import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ATTR } from '@tangle-network/agent-trace-contract'
import { ClaudeAdapter } from '../src/adapters/claude.js'
import type { OtlpSpan } from '../src/otlp.js'
import { runCli } from './run-cli.js'

/**
 * Session shapes the Claude reader refused whole, rebuilt from real
 * transcripts with their text redacted and their record structure kept. Each
 * session also holds a Workflow run with a journal, as the real ones do, which
 * is what sends a session through traces' own Claude reader.
 *
 * - A resumed subagent writes an earlier assistant event again: the same uuid,
 *   message and time, a new `parentUuid`, and every usage count zeroed. It is
 *   one event, and the first copy's billing stands.
 * - A Workflow run's transcripts sit under the session, but no Workflow call in
 *   the session returned its run id: the one Workflow call before it was
 *   refused by a hook. Its child cannot be placed under a call, so it hangs off
 *   the session root with unknown parentage, like any child whose parent call
 *   is missing, and the rest of the session still reads.
 * - A Workflow subagent's transcript opens with the relayed user request, a copy
 *   of the user's message at the time the user sent it, before the Workflow call.
 *   The agent starts at its next record, so it links to that call. A child whose
 *   own first record precedes every call is unlinked: a facts row of its own.
 */

const home = mkdtempSync(join(tmpdir(), 'traces-claude-recovery-'))
const project = join(home, '.claude', 'projects', '-work')
afterAll(() => rmSync(home, { recursive: true, force: true }))

const USAGE_SESSION = '0a1d4e55-0000-4000-8000-0000000000a1'
const WORKFLOW_SESSION = '0a1d4e55-0000-4000-8000-0000000000b2'
const RELAY_SESSION = '0a1d4e55-0000-4000-8000-0000000000c3'

type Row = Record<string, unknown>

function writeJsonl(path: string, rows: readonly Row[]): void {
  writeFileSync(path, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
}

function assistant(session: string, uuid: string, at: string, content: unknown[], extra: Row = {}): Row {
  return {
    type: 'assistant', uuid, sessionId: session, timestamp: at, ...extra,
    message: { id: `msg-${uuid}`, role: 'assistant', model: 'claude-opus-4-8', content },
  }
}

function toolResult(session: string, uuid: string, at: string, toolUseId: string, content: string, extra: Row = {}, isError = false): Row {
  return {
    type: 'user', uuid, sessionId: session, timestamp: at, ...extra,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content, ...(isError ? { is_error: true } : {}) }] },
  }
}

/** A Workflow call that returned its run, the run's journal and one child that read a file. */
function boundWorkflow(session: string, runId: string, minute: string): Row[] {
  const transcriptDir = join(project, session, 'subagents', 'workflows', runId)
  writeWorkflowChild(session, transcriptDir, `${runId}-child`, minute)
  writeJsonl(join(transcriptDir, 'journal.jsonl'), [
    { type: 'started', key: 'worker', agentId: `${runId}-child`, phase: 'run', timestamp: `2026-01-02T00:${minute}:03Z` },
    { type: 'result', key: 'worker', agentId: `${runId}-child`, phase: 'run', timestamp: `2026-01-02T00:${minute}:06Z` },
  ])
  return [
    assistant(session, `call-${runId}`, `2026-01-02T00:${minute}:01Z`, [
      { type: 'tool_use', id: `use-${runId}`, name: 'Workflow', input: { script: 'REDACTED' } },
    ]),
    toolResult(session, `result-${runId}`, `2026-01-02T00:${minute}:02Z`, `use-${runId}`,
      `Workflow launched\nTranscript dir: ${transcriptDir}\nRun ID: ${runId}`,
      { toolUseResult: { runId, transcriptDir } }),
  ]
}

function writeWorkflowChild(session: string, transcriptDir: string, agentId: string, minute: string): void {
  mkdirSync(transcriptDir, { recursive: true })
  const child = { isSidechain: true, agentId, sessionId: session }
  writeJsonl(join(transcriptDir, `agent-${agentId}.jsonl`), [
    { type: 'user', uuid: `${agentId}-task`, timestamp: `2026-01-02T00:${minute}:03Z`, ...child, message: { role: 'user', content: 'REDACTED WORKFLOW TASK' } },
    { ...assistant(session, `${agentId}-read`, `2026-01-02T00:${minute}:04Z`, [
      { type: 'tool_use', id: `${agentId}-use-read`, name: 'Read', input: { file_path: '/redacted' } },
    ]), ...child },
    { ...toolResult(session, `${agentId}-read-result`, `2026-01-02T00:${minute}:05Z`, `${agentId}-use-read`, 'REDACTED'), ...child },
    { ...assistant(session, `${agentId}-answer`, `2026-01-02T00:${minute}:06Z`, [{ type: 'text', text: 'REDACTED ANSWER' }]), ...child },
  ])
  writeFileSync(join(transcriptDir, `agent-${agentId}.meta.json`), JSON.stringify({ agentType: 'workflow-subagent', spawnDepth: 1 }))
}

function writeUsageSession(): string {
  const path = join(project, `${USAGE_SESSION}.jsonl`)
  mkdirSync(project, { recursive: true })
  writeJsonl(path, [
    { type: 'user', uuid: 'prompt', sessionId: USAGE_SESSION, timestamp: '2026-01-02T00:00:00Z', message: { role: 'user', content: 'REDACTED TASK' } },
    assistant(USAGE_SESSION, 'spawn', '2026-01-02T00:00:01Z', [
      { type: 'tool_use', id: 'use-agent', name: 'Agent', input: { description: 'REDACTED', prompt: 'REDACTED', subagent_type: 'general-purpose' } },
    ]),
    toolResult(USAGE_SESSION, 'spawn-result', '2026-01-02T00:05:00Z', 'use-agent', 'REDACTED RESULT'),
    ...boundWorkflow(USAGE_SESSION, 'wf-journalled', '06'),
  ])
  const subagents = join(project, USAGE_SESSION, 'subagents')
  mkdirSync(subagents, { recursive: true })
  const worker = { isSidechain: true, agentId: 'worker', sessionId: USAGE_SESSION }
  const answer = [{ type: 'text', text: 'REDACTED WORKER ANSWER' }]
  const billed = { input_tokens: 2, output_tokens: 3, cache_read_input_tokens: 964714, cache_creation_input_tokens: 431 }
  const zeroed = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const first = assistant(USAGE_SESSION, 'worker-answer', '2026-01-02T00:00:03Z', answer, { ...worker, parentUuid: 'worker-task' })
  writeJsonl(join(subagents, 'agent-worker.jsonl'), [
    { type: 'user', uuid: 'worker-task', parentUuid: null, timestamp: '2026-01-02T00:00:02Z', ...worker, message: { role: 'user', content: 'REDACTED WORKER TASK' } },
    { ...first, message: { ...(first.message as Row), usage: billed } },
    { type: 'user', uuid: 'worker-followup', parentUuid: 'worker-answer', timestamp: '2026-01-02T00:01:00Z', ...worker, message: { role: 'user', content: 'REDACTED FOLLOW-UP' } },
    { ...first, parentUuid: 'worker-followup', message: { ...(first.message as Row), usage: zeroed } },
  ])
  writeFileSync(join(subagents, 'agent-worker.meta.json'), JSON.stringify({ agentType: 'general-purpose', toolUseId: 'use-agent' }))
  return path
}

function writeWorkflowSession(): string {
  const path = join(project, `${WORKFLOW_SESSION}.jsonl`)
  mkdirSync(project, { recursive: true })
  writeJsonl(path, [
    { type: 'user', uuid: 'prompt', sessionId: WORKFLOW_SESSION, timestamp: '2026-01-02T00:00:00Z', message: { role: 'user', content: 'REDACTED TASK' } },
    assistant(WORKFLOW_SESSION, 'refused-call', '2026-01-02T00:00:01Z', [
      { type: 'tool_use', id: 'use-refused', name: 'Workflow', input: { script: 'REDACTED' } },
    ]),
    toolResult(WORKFLOW_SESSION, 'refused-result', '2026-01-02T00:00:02Z', 'use-refused', 'PreToolUse:Workflow hook error: REDACTED',
      { toolUseResult: 'Error: REDACTED' }, true),
    assistant(WORKFLOW_SESSION, 'bash-call', '2026-01-02T00:00:10Z', [
      { type: 'tool_use', id: 'use-bash', name: 'Bash', input: { command: 'REDACTED' } },
    ]),
    toolResult(WORKFLOW_SESSION, 'bash-result', '2026-01-02T00:00:20Z', 'use-bash', 'REDACTED'),
    ...boundWorkflow(WORKFLOW_SESSION, 'wf-journalled', '30'),
  ])
  // The orphan run: transcripts on disk, no call in the session returned `wf-orphan`.
  writeWorkflowChild(WORKFLOW_SESSION, join(project, WORKFLOW_SESSION, 'subagents', 'workflows', 'wf-orphan'), 'orphan', '10')
  return path
}

type Usage = { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }

const usageOf = (n: number): Usage =>
  ({ input_tokens: n, output_tokens: 2 * n, cache_read_input_tokens: 3 * n, cache_creation_input_tokens: 4 * n })

/** One Workflow child that billed `usage`: its opening records, then one answer. */
function writeBilledChild(runId: string, agentId: string, opening: ReadonlyArray<readonly [at: string, text: string]>, answeredAt: string, usage: Usage): void {
  const transcriptDir = join(project, RELAY_SESSION, 'subagents', 'workflows', runId)
  mkdirSync(transcriptDir, { recursive: true })
  const child = { isSidechain: true, agentId, sessionId: RELAY_SESSION, userType: 'external' }
  const answer = assistant(RELAY_SESSION, `${agentId}-answer`, answeredAt, [{ type: 'text', text: 'REDACTED ANSWER' }], child)
  writeJsonl(join(transcriptDir, `agent-${agentId}.jsonl`), [
    ...opening.map(([timestamp, content], index) => ({ type: 'user', uuid: `${agentId}-open-${index}`, timestamp, ...child, message: { role: 'user', content } })),
    { ...answer, message: { ...(answer.message as Row), usage } },
  ])
  writeFileSync(join(transcriptDir, `agent-${agentId}.meta.json`), JSON.stringify({ agentType: 'workflow-subagent', spawnDepth: 1 }))
}

const RELAYED = '[Workflow harness — user request] REDACTED'
const COMPUTED = '[Workflow harness — computed task] REDACTED'

/** The user asks at 10:00; `wf-relay` is called at 10:05 and again, resumed, at 10:40. */
function writeRelaySession(): string {
  const path = join(project, `${RELAY_SESSION}.jsonl`)
  mkdirSync(project, { recursive: true })
  const transcriptDir = join(project, RELAY_SESSION, 'subagents', 'workflows', 'wf-relay')
  const call = (id: string, at: string): Row[] => [
    assistant(RELAY_SESSION, `call-${id}`, at, [{ type: 'tool_use', id: `use-${id}`, name: 'Workflow', input: { script: 'REDACTED' } }]),
    toolResult(RELAY_SESSION, `result-${id}`, at, `use-${id}`, 'REDACTED', { toolUseResult: { runId: 'wf-relay', transcriptDir } }),
  ]
  const own = assistant(RELAY_SESSION, 'own', '2026-01-02T10:04:00Z', [{ type: 'text', text: 'REDACTED' }])
  writeJsonl(path, [
    { type: 'user', uuid: 'prompt', sessionId: RELAY_SESSION, timestamp: '2026-01-02T10:00:00Z', message: { role: 'user', content: 'REDACTED TASK' } },
    { ...own, message: { ...(own.message as Row), usage: usageOf(1) } },
    ...call('first', '2026-01-02T10:05:00Z'),
    ...call('resumed', '2026-01-02T10:40:00Z'),
  ])
  writeBilledChild('wf-relay', 'relayed', [['2026-01-02T10:00:00Z', RELAYED], ['2026-01-02T10:30:00Z', COMPUTED]], '2026-01-02T10:31:00Z', usageOf(10))
  // The user wrote again at 10:20; the resumed call relayed that message.
  writeBilledChild('wf-relay', 'resumed', [['2026-01-02T10:20:00Z', RELAYED], ['2026-01-02T10:50:00Z', COMPUTED]], '2026-01-02T10:51:00Z', usageOf(100))
  writeBilledChild('wf-relay', 'early', [['2026-01-02T10:01:00Z', COMPUTED]], '2026-01-02T10:02:00Z', usageOf(1000))
  // Launched, and killed before it wrote a record of its own.
  writeFileSync(join(transcriptDir, 'agent-silent.jsonl'), '')
  writeJsonl(join(transcriptDir, 'journal.jsonl'), ['relayed', 'resumed', 'early'].map((agentId) =>
    ({ type: 'started', key: agentId, agentId, phase: 'run', timestamp: '2026-01-02T10:05:00Z' })))
  return path
}

interface Facts {
  sessions: Array<{
    sessionId: string
    parentSessionId: string | null
    unlinked?: { sessionId: string; reason: string }
    toolCalls: { value: number }
    tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }
    toolCallsByName: { value: Record<string, number> }
    subagentTools: { value: Array<{ name: string; calls: number }> }
  }>
}

async function facts(path: string): Promise<Facts> {
  const run = await runCli(['facts', path, '--format', 'json', '--no-content'], { env: { HOME: home } })
  expect(run.code, run.stderr).toBe(0)
  return JSON.parse(run.stdout) as Facts
}

function parse(path: string, sessionId: string): Promise<OtlpSpan[]> {
  return new ClaudeAdapter().parse({ harness: 'claude-code', sessionId, path, cwd: null, mtimeMs: 0 })
}

describe('Claude sessions the reader used to refuse whole', () => {
  const usage = writeUsageSession()
  const workflow = writeWorkflowSession()
  const relay = writeRelaySession()

  it('counts a subagent event that a resumed transcript re-emits with its usage zeroed once, with its first billing', async () => {
    await facts(usage)
    const spans = await parse(usage, USAGE_SESSION)
    const turns = spans.filter((item) => item.name === 'llm.turn'
      && String(item.attributes['traces.claude.source_span_id']).includes('worker-answer'))
    expect(turns).toHaveLength(1)
    expect(turns[0]!.attributes['llm.token_count.prompt']).toBe(2)
    expect(turns[0]!.attributes['llm.token_count.completion']).toBe(3)
    expect(turns[0]!.attributes['llm.token_count.prompt_cache_hit']).toBe(964714)
  })

  it('reads a Workflow run no call in the session returned, its child under the root with unknown parentage', async () => {
    const sheet = await facts(workflow)
    // The parent's own calls stay its own; the bound run's read is its child's, and the orphan's is on the orphan's row.
    expect(sheet.sessions).toHaveLength(2)
    expect(sheet.sessions[0]!.toolCallsByName.value).toEqual({ Bash: 1, Workflow: 2 })
    expect(sheet.sessions[0]!.subagentTools.value).toEqual([{ name: 'Read', calls: 1, failed: 0 }])
    expect(sheet.sessions[1]!.toolCallsByName.value).toEqual({ Read: 1 })
    expect(sheet.sessions[1]!.unlinked).toEqual({
      sessionId: WORKFLOW_SESSION, reason: "no Workflow call of the session's own agent returned run wf-orphan",
    })

    const spans = await parse(workflow, WORKFLOW_SESSION)
    const orphan = spans.filter((item) => String(item.attributes['traces.claude.source_span_id']).startsWith('workflows:wf-orphan:'))
    expect(orphan.length).toBeGreaterThan(0)
    expect(orphan.every((item) => item.attributes['traces.claude.workflow_run_unlinked'] === 'wf-orphan')).toBe(true)
    const ids = new Set(orphan.map((item) => item.span_id))
    const top = orphan.filter((item) => !ids.has(item.parent_span_id ?? ''))
    expect(top.length).toBeGreaterThan(0)
    expect(top.every((item) => item.attributes[ATTR.parentConfidence] === 'unknown')).toBe(true)
    expect(top.every((item) => item.attributes['traces.claude.source_parent_span_id'] === `root:${WORKFLOW_SESSION}`)).toBe(true)

    // The run a call did return still hangs under that call, through its lifecycle span; the orphan hangs under no call.
    const bound = spans.filter((item) => String(item.attributes['traces.claude.source_span_id']).startsWith('workflows:wf-journalled:'))
    const calls = spans.filter((item) => item.attributes['tool.name'] === 'Workflow')
    expect(calls.map((item) => item.status.code).sort()).toEqual(['ERROR', 'OK'])
    const call = calls.find((item) => item.status.code === 'OK')!
    const byId = new Map(spans.map((item) => [item.span_id, item]))
    const under = (item: OtlpSpan, ancestor: string): boolean => {
      for (let at: OtlpSpan | undefined = item, hops = 0; at && hops < 4; at = byId.get(at.parent_span_id ?? ''), hops++) {
        if (at.parent_span_id === ancestor) return true
      }
      return false
    }
    expect(bound.some((item) => under(item, call.span_id))).toBe(true)
    expect(orphan.some((item) => calls.some((workflow) => under(item, workflow.span_id)))).toBe(false)
    expect(bound.every((item) => item.attributes['traces.claude.workflow_run_unlinked'] === undefined)).toBe(true)
  })

  it('links a Workflow subagent by its own first record, not the relayed user request before it', async () => {
    const spans = await parse(relay, RELAY_SESSION)
    const byCall = new Map(spans.filter((item) => item.attributes['tool.name'] === 'Workflow').map((item) => [item.span_id, item.start_time]))
    const lifecycle = (agentId: string): OtlpSpan =>
      spans.find((item) => item.name === 'subagent.lifecycle' && item.attributes['traces.claude.subagent_agent_id'] === agentId)!
    expect(byCall.get(lifecycle('relayed').parent_span_id!)).toBe('2026-01-02T10:05:00Z')
    expect(lifecycle('relayed').start_time).toBe('2026-01-02T10:30:00Z')
    // Its relayed request came between the two calls; it started after the second.
    expect(byCall.get(lifecycle('resumed').parent_span_id!)).toBe('2026-01-02T10:40:00Z')
    expect(byCall.has(lifecycle('early').parent_span_id!)).toBe(false)
  })

  it('reports a child that cannot be linked as its own row, its tokens in no other', async () => {
    const run = await runCli(['facts', relay, '--format', 'json'], { env: { HOME: home } })
    expect(run.code, run.stderr).toBe(0)
    expect(run.stderr).toContain(`unjoined child workflows/wf-relay/agent-early.jsonl spawned by ${RELAY_SESSION}: not-found`)
    expect(run.stderr).toContain('unjoined child workflows/wf-relay/agent-silent.jsonl')
    const { sessions } = JSON.parse(run.stdout) as Facts
    const tokens = (n: number) => ({ input: 8 * n, output: 2 * n, cacheRead: 3 * n, cacheWrite: 4 * n })
    expect(sessions.map((row) => row.tokens)).toMatchObject([tokens(1 + 10 + 100), tokens(1000)])
    expect(sessions[0]!.unlinked).toBeUndefined()
    expect(sessions[1]).toMatchObject({
      sessionId: `${RELAY_SESSION}/subagents/workflows:wf-relay:agent-early`,
      parentSessionId: null,
      unlinked: { sessionId: RELAY_SESSION, reason: 'it starts before the Workflow call that returned run wf-relay' },
    })

    const text = await runCli(['facts', relay], { env: { HOME: home } })
    expect(text.stdout).toContain(`workflows:wf-relay:agent-early claude-code`)
    expect(text.stdout).toContain(`unlinked subagent in ${RELAY_SESSION.slice(0, 8)}, counted in no other row`)
  })

  it('leaves an unlinked child out of a turn none of its run\'s calls belong to', async () => {
    const next = join(project, '0a1d4e55-0000-4000-8000-0000000000d4.jsonl')
    writeFileSync(next, `${readFileSync(relay, 'utf8').replaceAll('"prompt"', '"prompt-1"')}${JSON.stringify(
      { type: 'user', uuid: 'prompt-2', sessionId: RELAY_SESSION, timestamp: '2026-01-02T12:00:00Z', message: { role: 'user', content: 'REDACTED NEXT TASK' } })}\n`)
    const scoped = (taskScope: 'all' | 'latest') => new ClaudeAdapter().parse(
      { harness: 'claude-code', sessionId: RELAY_SESSION, path: next, cwd: null, mtimeMs: 0 }, { taskScope })
    const early = (spans: readonly OtlpSpan[]) => spans.some((item) => item.attributes['traces.claude.subagent_agent_id'] === 'early')
    expect(early(await scoped('all'))).toBe(true)
    expect(early(await scoped('latest'))).toBe(false)
  })
})
