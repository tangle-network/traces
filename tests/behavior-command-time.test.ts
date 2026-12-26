import { sandboxEventsSession } from '@tangle-network/harness-sessions'
import { expect, it } from 'vitest'
import { projectHarnessSession } from '../src/adapters/harness-sessions.js'
import { behaviorFromSpans } from '../src/behavior.js'
import { computeSessionMeasurements } from '../src/session-measurements.js'
import { isRecordedToolCall } from '../src/adapters/provenance.js'
import { exportTraceEvidenceRows } from '../src/file-export.js'

const start = Date.UTC(2026, 0, 1)
function update(id: string, minute: number, status: 'running' | 'completed') {
  const time = start + minute * 60_000
  return { type: 'message.part.updated', timestamp: new Date(time).toISOString(), data: { part: {
    id, callID: id, sessionID: 'session-test', messageID: 'message-' + id, type: 'tool', tool: 'bash',
    state: { status, input: { command: 'echo fixture' }, time: { start: time, ...(status === 'completed' && { end: time }) },
      ...(status === 'completed' && { output: 'fixture' }) },
  } } }
}

it('distinguishes an observed silence from a call with no recorded end', async () => {
  // There are 35 minutes between the first two calls. The second gets no result before the third starts 475 minutes later.
  const events = [update('first', 0, 'completed'), update('unfinished', 35, 'running'), update('next', 510, 'completed'), update('last', 545, 'completed')]
  const session = sandboxEventsSession({ harness: 'opencode', nativeSessionId: 'session-test', task: '', answer: '', events })
  const native = await projectHarnessSession(session, 'opencode')
  native.root.attributes['tangle.node.id'] = 'fixture-node'
  for (const spans of [native.spans, exportTraceEvidenceRows(events, { format: 'sandbox-events' }).spans]) {
    const report = behaviorFromSpans(spans)
    expect(report.nodes).toHaveLength(1)
    expect(report.stalls.map(stall => stall.minutes)).toEqual([20, 20])
    expect(report.nodes[0]?.idle_min).toBe(40)
    expect(report.nodes[0]?.by_cat.unknown).toBe(475)
    const tools = spans.filter(isRecordedToolCall)
    const facts = computeSessionMeasurements({ spans, records: tools, tools, sessionId: 'session-test', harness: 'opencode' })
    expect(facts.waste.stalls.value?.map(stall => stall.minutes)).toEqual([35, 35])
    expect(facts.waste.stalls.partial).toContain('unknown')
    expect(facts.waste.minutes).toBeNull()
    const unknown = report.windows.filter(window => window.category === 'unknown')
    expect(unknown.length).toBeGreaterThan(0)
    expect(unknown.every(window => !window.calibrated && window.span_ids.length > 0)).toBe(true)
    expect(unknown.every(window => report.drift[window.w]?.active === 0)).toBe(true)
  }
})
