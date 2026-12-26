import { sandboxEventsSession } from '@tangle-network/harness-sessions'
import { expect, it } from 'vitest'
import { projectHarnessSession } from '../src/adapters/harness-sessions.js'
import { behaviorFromSpans } from '../src/behavior.js'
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
  const events = [update('first', 0, 'completed'), update('unfinished', 35, 'running'), update('next', 510, 'completed')]
  const session = sandboxEventsSession({ harness: 'opencode', nativeSessionId: 'session-test', task: '', answer: '', events })
  const native = await projectHarnessSession(session, 'opencode')
  native.root.attributes['tangle.node.id'] = 'fixture-node'
  for (const spans of [native.spans, exportTraceEvidenceRows(events, { format: 'sandbox-events' }).spans]) {
    const report = behaviorFromSpans(spans)
    expect(report.nodes).toHaveLength(1)
    expect(report.stalls.map(stall => stall.minutes)).toEqual([20, 460])
  }
})
