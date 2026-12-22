/** Session scopes over normalized spans. Child projection never reads a native store. */
import { distinctSpans } from './span-identity.js'
import { ATTR, hasRuntimeDriverMeter, indexSessionIdsByTrace } from './attributes.js'
import { buildSpanRunTree } from './run-span-tree.js'
import { isSubagentSpan, SUBAGENT_SPAN_ATTR, SUBAGENT_UNLINKED_ATTR } from './adapters/provenance.js'
import type { OtlpSpan } from './otlp.js'
import type { UnreadSessionFact } from './session-facts.js'

export interface TraceGroup {
  readonly traceId: string
  readonly sessionId: string | null
  readonly spans: OtlpSpan[]
  /** Set on a subagent no call could be linked to: the session it was read with, and why. */
  readonly unlinked?: { readonly sessionId: string | null; readonly reason: string }
}

/** Explain an unavailable session when a window or a composite run still has other scopes to read. */
export function unreadTraceGroup(group: TraceGroup, windowed: boolean): UnreadSessionFact {
  const unread = group.spans.find((span) => typeof span.attributes[ATTR.CORRUPTION_COUNT] === 'number')
  const detail = unread ? `${unread.attributes[ATTR.CORRUPTION_COUNT]} unread record(s)` : 'no record spans'
  return {
    sessionId: group.sessionId, traceId: group.traceId, source: null,
    reason: `no record could be read (${detail})` +
      (windowed ? ', so whether the session holds a record inside the window is unknown' : ''),
  }
}

/** Group original spans once, before selecting node scopes or hashing source evidence. */
export function groupByTrace(spans: readonly OtlpSpan[]): TraceGroup[] {
  const unique = distinctSpans(spans)
  const { sessionByTrace } = indexSessionIdsByTrace(unique)
  const byTrace = new Map<string, OtlpSpan[]>()
  for (const span of unique) {
    const group = byTrace.get(span.trace_id)
    if (group) group.push(span)
    else byTrace.set(span.trace_id, [span])
  }
  return [...byTrace].map(([traceId, traceSpans]) => ({ traceId, sessionId: sessionByTrace.get(traceId) ?? null, spans: traceSpans }))
}

/** Runtime driver meters are exclusive to their node, including when their spans arrive in an export. */
export function factScopes(trace: TraceGroup, includeSubagents?: boolean): TraceGroup[] {
  const split = includeSubagents ?? trace.spans.some(hasRuntimeDriverMeter)
  return separateUnlinked(trace).flatMap((group) => split ? canonicalNodeScopes(group) : [group])
}

/**
 * The trace without its unlinked subagents, then each of those as a scope of
 * its own with whatever hangs under it. Its records count there once and in no
 * other scope: no call says which agent they are a part of.
 */
function separateUnlinked(trace: TraceGroup): TraceGroup[] {
  if (!trace.spans.some((span) => text(span, SUBAGENT_UNLINKED_ATTR))) return [trace]
  const byId = new Map(trace.spans.map((span) => [span.span_id, span]))
  const ownScope = (span: OtlpSpan): string | null =>
    text(span, SUBAGENT_UNLINKED_ATTR) ? text(span, 'traces.span.subagent_session_id') ?? null : null
  const scopeOf = (span: OtlpSpan): string | null => {
    const seen = new Set<OtlpSpan>()
    for (let at: OtlpSpan | undefined = span; at && !seen.has(at); at = byId.get(at.parent_span_id ?? '')) {
      const scope = ownScope(at)
      if (scope) return scope
      seen.add(at)
    }
    return null
  }
  const linked: OtlpSpan[] = []
  const children = new Map<string, { reason: string; spans: OtlpSpan[] }>()
  for (const span of trace.spans) {
    const scope = scopeOf(span)
    if (scope === null) {
      linked.push(span)
      continue
    }
    const child = children.get(scope) ?? { reason: '', spans: [] }
    children.set(scope, child)
    if (ownScope(span) === null) {
      child.spans.push(span)
      continue
    }
    child.reason ||= text(span, SUBAGENT_UNLINKED_ATTR)!
    const attributes: Record<string, unknown> = { ...span.attributes, [ATTR.SESSION_ID]: scope }
    delete attributes[SUBAGENT_SPAN_ATTR]
    const parent = byId.get(span.parent_span_id ?? '')
    child.spans.push({ ...span, attributes, parent_span_id: parent && scopeOf(parent) === scope ? span.parent_span_id : null })
  }
  return [
    { ...trace, spans: linked },
    ...[...children].map(([sessionId, { reason, spans }]) => ({
      traceId: trace.traceId, sessionId, spans, unlinked: { sessionId: trace.sessionId, reason },
    })),
  ]
}

/** A parent's sheet can include folded child records. A source receipt binds the selected
 * original records once, before projecting the same source into several session sheets. */
export function selectSourceSpans(
  trace: TraceGroup, includeSubagents: boolean | undefined, select: (group: TraceGroup) => boolean,
): readonly OtlpSpan[] {
  const scopes = factScopes(trace, includeSubagents)
  const selected = scopes.filter(select)
  if (!selected.length) return []
  if (selected.length === scopes.length) return trace.spans
  const ids = new Set(selected.flatMap(group => group.spans.map(span => span.span_id)))
  return trace.spans.filter(span => ids.has(span.span_id))
}

function text(span: OtlpSpan, key: string): string | undefined {
  const value = span.attributes[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function canonicalNodeScopes(parent: TraceGroup): TraceGroup[] {
  const tree = buildSpanRunTree(parent.spans, 'session-facts')
  if (tree.readError) throw Object.assign(new Error(`cannot attribute facts for trace ${parent.traceId}: ${tree.readError}`), { code: 'no-outcome' })
  if (tree.nodes.length <= 1) return [parent]
  const byId = new Map(parent.spans.map((span) => [span.span_id, span]))
  const nodeSession = new Map(tree.nodes.map((node) => {
    const anchor = byId.get(node.spanId)!
    const legacyChild = isSubagentSpan(anchor.attributes) ? text(anchor, 'traces.claude.source_trace_id') : undefined
    const id = text(anchor, 'traces.span.subagent_session_id')
      ?? (legacyChild !== parent.sessionId ? legacyChild : undefined)
      ?? (node.parentNodeId === null ? parent.sessionId : undefined)
      ?? null
    return [node.spanId, id]
  }))
  return tree.nodes.map((node) => {
    const sessionId = nodeSession.get(node.spanId)!
    const source = node.spanIds.map((id) => byId.get(id)!).filter(Boolean)
    // The normal sheet remains exactly unchanged for a harness parent whose children
    // were already marked as separate records; generic span nodes are exclusive too.
    if (node.parentNodeId === null && parent.spans.some((span) => isSubagentSpan(span.attributes))) return parent
    const ids = new Set(source.map((span) => span.span_id))
    const spans = source.map((span): OtlpSpan => {
      const attributes: Record<string, unknown> = { ...span.attributes, [ATTR.SESSION_ID]: sessionId }
      delete attributes['traces.span.subagent']
      const parentSessionId = node.parentNodeId === null ? undefined : nodeSession.get(node.parentNodeId)
      if (parentSessionId) attributes['traces.parent_session_id'] = parentSessionId
      return { ...span, attributes,
        parent_span_id: span.span_id === node.spanId ? null
          : span.parent_span_id && ids.has(span.parent_span_id) ? span.parent_span_id : node.spanId }
    })
    return { traceId: parent.traceId, sessionId, spans }
  })
}
