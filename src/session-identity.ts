/**
 * Who acted in a session: the profile, model, harness, skill set and directive
 * variant, read under agent-trace-contract's `ATTR` keys.
 *
 * Four sources, in precedence order, each key taken from the first that has it:
 *
 *   1. `spans`: the root span's `agent.*` attributes, written by any producer on
 *      agent-trace-contract 2.1.0 or later (agent-runtime runs). A supervised run
 *      has one identity per node, so only the root speaks for the session; the
 *      rest stays on the spans.
 *   2. `session-identity`: `<home>/.local/state/session-identity/claude-code/<id>.json`,
 *      written by dotfiles' SessionStart hook for interactive Claude Code until
 *      the hook was removed on 2026-12-24. Its `attributes` already use the
 *      `ATTR` keys.
 *   3. `directives-log`: `<home>/.claude/directives-log.jsonl`, which names only
 *      the directive variant, for Claude Code sessions from before the record.
 *   4. `transcript`: the setup the Claude Code transcript itself records
 *      (`adapters/claude-setup.ts`), folded with the session's model calls. A
 *      session can change its model or its instructions, so this source answers
 *      per turn (`turns`), and for the session only what held for every call.
 *
 * An absent key stays absent; nothing is filled with a placeholder.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ATTR } from '@tangle-network/agent-trace-contract'

/** Who acted, as `traces facts` reports it per session. */
export interface AgentIdentityFact {
  readonly profileDigest?: string
  readonly profileName?: string
  readonly model?: string
  readonly harness?: string
  readonly skillsDigest?: string
  readonly directiveVariant?: string
  /** The first source, in precedence order, that supplied any key. */
  readonly source: AgentIdentitySourceName
  /** Who acted when, in order. Absent when the transcript records no setup. */
  readonly turns?: readonly AgentTurnFact[]
}

export type AgentIdentitySourceName = 'spans' | 'session-identity' | 'directives-log' | 'transcript'

/** A skill the agent opened, with the digest of the text it was given. */
export interface OpenedSkill {
  readonly name: string
  readonly digest: string
}

/** One change of the setup an agent runs with, as its transcript records it. */
export interface AgentSetupChange {
  readonly at: string
  readonly profileDigest?: string
  readonly effort?: string
  readonly skill?: OpenedSkill
}

/**
 * Consecutive model calls made on one typed turn by one model under one setup.
 * A turn whose model or instructions change midway has one entry for each. The
 * entry in force at a time is the last one whose `at` is not after it.
 */
export interface AgentTurnFact {
  /** When the first of these calls was made. */
  readonly at: string
  /** The typed turn they answered; null before the session's first. */
  readonly turnSpanId: string | null
  readonly modelCalls: number
  readonly model?: string
  readonly effort?: string
  readonly profileDigest?: string
  /** Skills opened since the entry before this one. Absent when none was. */
  readonly skills?: readonly OpenedSkill[]
}

type IdentityField = Exclude<keyof AgentIdentityFact, 'source' | 'turns'>

/** Each identity field and the contract attribute that carries it. */
export const AGENT_IDENTITY_KEYS: ReadonlyArray<readonly [IdentityField, string]> = [
  ['profileDigest', ATTR.profileDigest],
  ['profileName', ATTR.profileName],
  ['model', ATTR.agentModel],
  ['harness', ATTR.harness],
  ['skillsDigest', ATTR.skillsDigest],
  ['directiveVariant', ATTR.directiveVariant],
]

/** One source's identity fields, before precedence is applied. */
export interface AgentIdentitySource {
  readonly source: AgentIdentitySourceName
  readonly fields: Readonly<Partial<Record<IdentityField, string>>>
}

/**
 * The sources outside the spans that may say who acted in one session, in
 * precedence order, or the reason none can. The facts sheet calls it once per
 * session; `traces facts` builds one from the home it reads.
 */
export type AgentIdentityLookup = (session: { readonly sessionId: string; readonly harness: string | null }) =>
  { readonly sources: readonly AgentIdentitySource[]; readonly reason: string }

/** The identity fields an attribute map carries under the contract's keys. */
export function identityFieldsOf(attributes: Readonly<Record<string, unknown>>): AgentIdentitySource['fields'] {
  const fields: Partial<Record<IdentityField, string>> = {}
  for (const [field, key] of AGENT_IDENTITY_KEYS) {
    const value = attributes[key]
    if (typeof value === 'string' && value.length > 0) fields[field] = value
  }
  return fields
}

/** Who made each of a session's model calls, from the setup in force when it was made. `calls` and `turns` are in time order. */
export function agentTurnsOf(
  calls: ReadonlyArray<{ readonly at: string; readonly model: string | null }>,
  turns: ReadonlyArray<{ readonly at: string; readonly spanId: string }>,
  changes: readonly AgentSetupChange[],
): AgentTurnFact[] {
  const entries: Array<{ at: string; who: Partial<AgentTurnFact> & { turnSpanId: string | null }; modelCalls: number; skills: OpenedSkill[] }> = []
  let setup: Pick<AgentSetupChange, 'profileDigest' | 'effort'> = {}
  let turnSpanId: string | null = null
  let turn = 0
  let change = 0
  for (const { at, model } of calls) {
    const by = (record: { readonly at: string } | undefined): boolean => record !== undefined && Date.parse(record.at) <= Date.parse(at)
    const skills: OpenedSkill[] = []
    for (; by(changes[change]); change += 1) {
      const { at: _at, skill, ...changed } = changes[change]!
      setup = { ...setup, ...changed }
      if (skill) skills.push(skill)
    }
    for (; by(turns[turn]); turn += 1) turnSpanId = turns[turn]!.spanId
    const who = { turnSpanId, ...(model === null ? {} : { model }), ...setup }
    const last = entries.at(-1)
    if (last && (['turnSpanId', 'model', 'effort', 'profileDigest'] as const).every((key) => last.who[key] === who[key])) {
      last.modelCalls += 1
      last.skills.push(...skills)
    } else entries.push({ at, who, modelCalls: 1, skills })
  }
  return entries.map(({ at, who, modelCalls, skills }) => ({ at, ...who, modelCalls, ...(skills.length > 0 ? { skills } : {}) }))
}

/** What held for every one of a session's model calls, and the names of the fields that changed. */
export function sessionIdentityOf(turns: readonly AgentTurnFact[]): { readonly source: AgentIdentitySource; readonly changed: readonly string[] } {
  const fields: Partial<Record<IdentityField, string>> = { harness: 'claude-code' }
  const changed: string[] = []
  for (const key of ['model', 'profileDigest'] as const) {
    const values = new Set(turns.map((entry) => entry[key]))
    const [only] = values
    if (values.size > 1) changed.push(key)
    else if (only !== undefined) fields[key] = only
  }
  return { source: { source: 'transcript', fields }, changed }
}

/** Each key from the first source that has it; null when no source has any. */
export function mergeAgentIdentity(sources: readonly AgentIdentitySource[]): AgentIdentityFact | null {
  const merged: Partial<Record<IdentityField, string>> = {}
  let source: AgentIdentitySourceName | null = null
  for (const entry of sources) {
    for (const [field] of AGENT_IDENTITY_KEYS) {
      const value = entry.fields[field]
      if (value === undefined || merged[field] !== undefined) continue
      merged[field] = value
      source ??= entry.source
    }
  }
  return source === null ? null : { ...merged, source }
}

/** A session id that is one plain path segment, as the hook requires before writing. */
const PLAIN_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/u

const RECORD_DIR = join('.local', 'state', 'session-identity', 'claude-code')
const DIRECTIVES_LOG = join('.claude', 'directives-log.jsonl')

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown
  } catch {
    return undefined
  }
}

/**
 * The Claude Code identity sources under `home` (HOME, or a store root such as
 * a trace archive's `<host>/home`). The directives log is read once, on the
 * first session that needs it; the first variant logged for a session wins,
 * because the hook pins it for the session's life.
 */
export function sessionIdentityLookup(home: string): AgentIdentityLookup {
  let variants: Map<string, string> | undefined
  const variantOf = (sessionId: string): string | undefined => {
    if (variants === undefined) {
      variants = new Map()
      let text = ''
      try {
        text = readFileSync(join(home, DIRECTIVES_LOG), 'utf8')
      } catch {
        // No log: no session has a logged variant.
      }
      for (const line of text.split('\n')) {
        if (!line.includes('"variant"')) continue
        try {
          const row = JSON.parse(line) as { session?: unknown; variant?: unknown }
          if (typeof row.session === 'string' && typeof row.variant === 'string' && row.variant.length > 0 && !variants.has(row.session)) {
            variants.set(row.session, row.variant)
          }
        } catch {
          // A torn line names nothing.
        }
      }
    }
    return variants.get(sessionId)
  }
  return ({ sessionId, harness }) => {
    if (harness !== 'claude-code') {
      return { sources: [], reason: `no hook records who acted in ${harness ?? 'this harness\'s'} sessions, so only spans could say` }
    }
    const recordPath = join(home, RECORD_DIR, `${sessionId}.json`)
    const sources: AgentIdentitySource[] = []
    if (PLAIN_ID.test(sessionId)) {
      const record = readJson(recordPath)
      const attributes = record !== null && typeof record === 'object'
        ? (record as { attributes?: unknown }).attributes
        : undefined
      if (attributes !== null && typeof attributes === 'object') {
        const fields = identityFieldsOf(attributes as Record<string, unknown>)
        if (Object.keys(fields).length > 0) sources.push({ source: 'session-identity', fields })
      }
    }
    const variant = variantOf(sessionId)
    if (variant !== undefined) sources.push({ source: 'directives-log', fields: { directiveVariant: variant } })
    return {
      sources,
      reason:
        `no session identity record at ${recordPath} and no entry in ${join(home, DIRECTIVES_LOG)}: ` +
        'the session predates the SessionStart hook that writes the record, or the hook is not installed',
    }
  }
}
