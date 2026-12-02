import { ATTR as CONTRACT_ATTR, resolveSpanKind } from '@tangle-network/agent-trace-contract'
import type { OtlpSpan } from './otlp.js'
/**
 * Span-attribute keys the upload path stamps. The CLI is the producer; the
 * Tangle Intelligence Platform is the consumer.
 *
 * `SESSION_ID` and `INGEST_SOURCE` are a cross-repo WIRE CONTRACT — the platform
 * keys its cross-source dedup on them (`session.id`/`tangle.sessionId` linkage +
 * `tangle.ingest_source === "cli"`). Do NOT change their string VALUES without a
 * coordinated platform release. The rest are stored-but-not-parsed metadata,
 * free to evolve.
 *
 * `SESSION_ID` stays camelCase because it must match agent-eval's
 * `parseConversationLinkage` key list; the metadata keys are snake_case.
 */
export const ATTR = {
  /** = the trace/session id. Wire contract (dedup linkage). */
  SESSION_ID: 'tangle.sessionId',
  /** "cli" marks a CLI upload so the platform can drop a re-upload of a session
   *  that also streamed live. Wire contract. */
  INGEST_SOURCE: 'tangle.ingest_source',
  HARNESS: 'tangle.harness',
  CWD: 'tangle.cwd',
  /** THE per-session grouping key the spine derives subjects from
   *  (`deriveSubjectKey` reads `tangle.subject.key` first). Resolves to the git
   *  remote (host/owner/repo) when readable, else the cwd path basename. */
  SUBJECT_KEY: 'tangle.subject.key',
  /** Normalized git remote (e.g. `github.com/tangle-network/agent-container`). */
  GIT_REPOSITORY: 'git.repository',
  /** Current branch at conversion time. */
  GIT_BRANCH_NAME: 'git.branch',
  /** HEAD short sha at conversion time. */
  GIT_COMMIT: 'git.commit',
  /** How traces resolved the session cwd: recorded cwd, repaired cwd, or span path. */
  REPO_RESOLUTION_SOURCE: 'traces.repo_resolution_source',
  GIT_BRANCH: 'tangle.git_branch',
  HOST: 'tangle.host',
  /** Basename of the session file. (Renamed from the ambiguous `tangle.source`,
   *  which collided with `tangle.ingest_source`.) */
  SESSION_FILE: 'tangle.session_file',
  UPLOADED_AT: 'tangle.uploaded_at',
  UPLOADER: 'tangle.uploader',
  REDACTION_VERSION: 'redaction.version',
  REDACTION_COUNT: 'redaction.count',
  /** Upload contract: bounded root summary plus location-only receipt child spans.
   *  Receipt hashes are deliberate integrity evidence; raw malformed bytes never upload. */
  SESSION_INTEGRITY: 'traces.session.integrity',
  CORRUPTION_COUNT: 'traces.session.corruption_count',
  CORRUPTION_DIGEST: 'traces.session.corruption_digest',
  CORRUPTION_RECEIPT_VERSION: 'traces.session.corruption.receipt_version',
  CORRUPTION_RECEIPT_KIND: 'traces.session.corruption.kind',
  CORRUPTION_SOURCE_PATH: 'traces.session.corruption.source_path',
  CORRUPTION_LINE_NUMBER: 'traces.session.corruption.line_number',
  CORRUPTION_BYTE_OFFSET: 'traces.session.corruption.byte_offset',
  CORRUPTION_BYTE_LENGTH: 'traces.session.corruption.byte_length',
  CORRUPTION_SHA256: 'traces.session.corruption.sha256',
  RAW_SOURCE_RETENTION: 'traces.session.raw_source_retention',
  /** Container image reference the session executed in (OTel semconv key). */
  CONTAINER_IMAGE: 'container.image.name',
  /** Immutable image digest (`sha256:…`) — the replay-grade environment pin. */
  CONTAINER_IMAGE_DIGEST: 'container.image.digest',
  /** Sandbox/container instance id that executed the session. */
  SANDBOX_ID: 'tangle.sandbox.id',
  /** Recorded execution cwd, verbatim. Unlike `tangle.cwd` it is never
   *  repaired against the host filesystem — replay verification needs the
   *  in-container path even when no such path exists on this host. */
  ENVIRONMENT_CWD: 'tangle.environment.cwd',
} as const

/**
 * The working directory the harness recorded for a session, verbatim, on the
 * adapter's root `session` span. Unlike `tangle.cwd` it is never repaired,
 * decoded from a directory name, or inferred from paths the spans mention: an
 * adapter sets it only from a field the session source itself carries, and
 * leaves it absent when the source names none.
 */
export const SESSION_CWD_ATTR = 'traces.session.cwd'

/** Sticky across re-exports when the reader supplied the missing trace identity. */
export const TRACE_ID_MINTED_ATTR = 'traces.trace_id_minted'

/**
 * A harness's cumulative token counter, copied verbatim by its reader onto the
 * session's root span (Codex's `total_token_usage`). Input is the whole prompt
 * in the shared vocabulary: fresh input plus cache reads plus cache writes.
 * `execution.ts` reads these before any per-call sum.
 */
export const SESSION_TOTAL_TOKENS_ATTR = 'traces.session.total_tokens'
export const SESSION_TOTAL_INPUT_ATTR = 'traces.session.total_input_tokens'
export const SESSION_TOTAL_OUTPUT_ATTR = 'traces.session.total_output_tokens'
export const RUNTIME_INPUT_FLOOR_ATTR = 'traces.runtime.input_tokens_floor'
export const RUNTIME_OUTPUT_FLOOR_ATTR = 'traces.runtime.output_tokens_floor'

export function isRuntimeJournalNode(span: OtlpSpan): boolean {
  return span.name === 'runtime.agent' && typeof span.attributes['traces.runtime.node_id'] === 'string'
}

/** A supervisor node can record its own meter without producing a model or tool span. */
export function hasRuntimeDriverMeter(span: OtlpSpan): boolean {
  return isRuntimeJournalNode(span) &&
    [SESSION_TOTAL_INPUT_ATTR, SESSION_TOTAL_OUTPUT_ATTR, RUNTIME_INPUT_FLOOR_ATTR, RUNTIME_OUTPUT_FLOOR_ATTR]
      .some((key) => typeof span.attributes[key] === 'number')
}

/** Source-backed work, including a metered root. A corruption receipt describes unread bytes. */
export function isRecordSpan(span: OtlpSpan): boolean {
  return (span.parent_span_id !== null || hasRuntimeDriverMeter(span)) && span.attributes[ATTR.CORRUPTION_RECEIPT_VERSION] === undefined
}

export const SESSION_TOTAL_CACHED_INPUT_ATTR = 'traces.session.total_cached_input_tokens'
export const SESSION_TOTAL_CACHE_WRITE_ATTR = 'traces.session.total_cache_write_input_tokens'
export const SESSION_TOTAL_REASONING_ATTR = 'traces.session.total_reasoning_tokens'

/**
 * A turn span whose usage is the sum of its own model-call child spans (cli-bridge writes one LLM span per call
 * and marks the turn). Readers sum the calls and skip the marked turn, or every token counts twice.
 */
export const USAGE_SCOPE_ATTR = 'cli_bridge.usage.scope'
export const USAGE_SCOPE_SUM_OF_CHILDREN = 'sum_of_children'
export function isUsageAggregate(attributes: Record<string, unknown>): boolean {
  return attributes[USAGE_SCOPE_ATTR] === USAGE_SCOPE_SUM_OF_CHILDREN
}

/** `tangle.ingest_source` value for CLI-uploaded traces. Wire contract. */
export const INGEST_SOURCE_CLI = 'cli'

/**
 * Project a `SessionEnvironment` onto span-attribute keys. Only recorded
 * fields are emitted — an absent image stays absent, so "environment not
 * captured" and "environment captured without an image" remain different
 * artifacts downstream.
 */
export function environmentAttributes(
  environment: import('./types.js').SessionEnvironment | undefined,
): Record<string, string> {
  if (!environment) return {}
  const attrs: Record<string, string> = {}
  if (environment.image) attrs[ATTR.CONTAINER_IMAGE] = environment.image
  if (environment.imageDigest) attrs[ATTR.CONTAINER_IMAGE_DIGEST] = environment.imageDigest
  if (environment.sandboxId) attrs[ATTR.SANDBOX_ID] = environment.sandboxId
  if (environment.cwd) attrs[ATTR.ENVIRONMENT_CWD] = environment.cwd
  if (environment.gitCommit) attrs[ATTR.GIT_COMMIT] = environment.gitCommit
  return attrs
}

/**
 * Stamp environment identity onto every span so it survives into the OTLP
 * resource block (see `toOpenInferenceSpan`). Additive — a value an adapter
 * already set deliberately is never clobbered.
 */
export function stampEnvironmentAttrs(
  spans: readonly { attributes: Record<string, unknown> }[],
  environment: import('./types.js').SessionEnvironment | undefined,
): void {
  const attrs = environmentAttributes(environment)
  const keys = Object.keys(attrs)
  if (keys.length === 0) return
  for (const span of spans) {
    for (const key of keys) {
      if (span.attributes[key] === undefined) span.attributes[key] = attrs[key]
    }
  }
}

const AGENT_NAME_KEYS = ['agent.name', 'inference.agent.name', 'inference.agent_name', CONTRACT_ATTR.agentName] as const

/** The agent a span names. A display label can be shared by several agents. */
export function recordedAgentName(attributes: Readonly<Record<string, unknown>>): string | null {
  for (const key of AGENT_NAME_KEYS) {
    const value = attributes[key]
    if (typeof value === 'string' && value.length > 0) return value
  }
  return null
}

/** A producer may give the same agent different display labels in different plays. */
export function recordedNodeLabel(attributes: Readonly<Record<string, unknown>>, agent: string | null): string | null {
  const label = attributes['tangle.node.label']
  return typeof label === 'string' && label.length > 0 ? label : agent
}

const SESSION_ID_ATTRIBUTE_KEYS = [ATTR.SESSION_ID, 'session.id', 'traces.session.id'] as const

/** A supervisor's steer request is published alongside the native session it targets. */
export function isRuntimeSteer(span: Pick<OtlpSpan, 'name' | 'attributes'>): boolean {
  return span.name === 'steer' && resolveSpanKind(span) !== 'TOOL'
    && typeof span.attributes['tangle.steer.source'] === 'string'
}

export function sessionIdFromAttributes(
  attributes: Readonly<Record<string, unknown>>,
): string | undefined {
  return SESSION_ID_ATTRIBUTE_KEYS.map((key) => attributes[key]).find(
    (value): value is string => typeof value === 'string' && value.length > 0,
  )
}

export interface SessionIdentityConflict {
  readonly traceId: string
  readonly sessionIds: readonly string[]
}

export interface SessionIdentityIndex {
  readonly sessionByTrace: Map<string, string>
  readonly conflicts: readonly SessionIdentityConflict[]
}

export function indexSessionIdsByTrace(
  spans: readonly {
    trace_id: string
    attributes: Readonly<Record<string, unknown>>
  }[],
): SessionIdentityIndex {
  const candidatesByTrace = new Map<string, Set<string>>()
  for (const span of spans) {
    const candidates = candidatesByTrace.get(span.trace_id) ?? new Set<string>()
    for (const key of SESSION_ID_ATTRIBUTE_KEYS) {
      const value = span.attributes[key]
      if (typeof value === 'string' && value.length > 0) candidates.add(value)
    }
    if (candidates.size > 0) candidatesByTrace.set(span.trace_id, candidates)
  }

  const sessionByTrace = new Map<string, string>()
  const conflicts: SessionIdentityConflict[] = []
  for (const [traceId, candidates] of candidatesByTrace) {
    const sessionIds = [...candidates].sort()
    if (sessionIds.length === 1) {
      sessionByTrace.set(traceId, sessionIds[0]!)
    } else {
      conflicts.push({ traceId, sessionIds })
    }
  }
  conflicts.sort((a, b) => a.traceId.localeCompare(b.traceId))
  return { sessionByTrace, conflicts }
}

/**
 * Ensure every locally parsed trace has one session identity without hiding
 * source conflicts. Existing stable identities win; otherwise the local
 * session reference is stamped on every span in that trace.
 */
export function stampSessionIdentity(
  spans: {
    trace_id: string
    attributes: Record<string, unknown>
  }[],
  fallbackSessionId: string,
): void {
  const { sessionByTrace, conflicts } = indexSessionIdsByTrace(spans)
  const conflictingTraceIds = new Set(conflicts.map((conflict) => conflict.traceId))
  const traceIds = new Set(spans.map((span) => span.trace_id))
  const singleTraceId = traceIds.size === 1 ? traceIds.values().next().value : undefined
  for (const span of spans) {
    if (conflictingTraceIds.has(span.trace_id)) continue
    const sessionId = sessionByTrace.get(span.trace_id) ?? singleTraceId ?? fallbackSessionId
    if (!sessionIdFromAttributes(span.attributes)) {
      span.attributes[ATTR.SESSION_ID] = sessionId
    }
  }
}

/** A source adapter may explicitly lack a measurement channel, rather than observe zero. */
export const SOURCE_MISSING_CHANNELS_ATTR = 'traces.source.missing_channels'
export function sourceChannelUnavailable(spans: readonly OtlpSpan[], channel: string): boolean {
  return spans.some((span) => {
    const value = span.attributes[SOURCE_MISSING_CHANNELS_ATTR]
    if (typeof value !== 'string') return false
    try { const channels: unknown = JSON.parse(value); return Array.isArray(channels) && channels.includes(channel) }
    catch { return true }
  })
}
