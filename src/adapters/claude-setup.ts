/**
 * What a Claude Code transcript records about the setup its agent ran with, and
 * when it changed: the instruction files the harness loaded, the effort of each
 * reply, and the text of each skill it opened. The texts are hashed here; only
 * digests and names leave this file.
 */
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import type { AgentSetupChange, OpenedSkill } from '../session-identity.js'
import { readJsonl } from '../jsonl.js'
import type { OtlpSpan } from '../otlp.js'
import { SETUP_CHANGES_ATTR } from './provenance.js'

/** One load of the instruction files. A resumed session writes only what differs from the load before it, with `changed` set. */
interface InstructionsLoad {
  files?: unknown
  changed?: unknown
  /** Paths of the files no longer loaded. */
  removed?: unknown
}

interface SetupRow {
  type?: string
  timestamp?: unknown
  isMeta?: unknown
  effort?: unknown
  /** On the record that carries a skill's text: the Skill call that opened it. */
  sourceToolUseID?: unknown
  attachment?: InstructionsLoad & { type?: unknown }
  message?: { content?: unknown }
}

/** A row with none of these is not parsed. Bare strings, so a row's spacing does not matter. */
const WANTED = ['"instructions"', '"assistant"', '"isMeta"'].map((needle) => Buffer.from(needle))
const SKILL_DIRECTORY = /^Base directory for this skill: ([^\n]*)\n/u
/** The record before the text of a skill the harness opened on its own, with no Skill call and often no directory line. */
const SKILL_ANNOUNCED = /<command-name>\/?([^<\s]+)<\/command-name>\s*<skill-format>true/u

/**
 * A digest that names its recipe, so digests of two recipes never compare equal.
 * A bare `sha256:` instruction digest is the retired SessionStart hook's: it left
 * out every imported file outside CLAUDE.md's own directory.
 */
function digest(recipe: 'instructions-v2' | 'skill-text-v1', text: string): string {
  return `${recipe}:sha256:${createHash('sha256').update(text).digest('hex')}`
}

const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((entry): entry is Record<string, unknown> => entry !== null && typeof entry === 'object') : []

/**
 * The person's own instruction files after a load, imports included, by path.
 * Project files and memory are left out: the commit versions the first, and the
 * second changes with nearly every session. Undefined when a load names only
 * what changed and nothing was loaded before it: the rest is unknown.
 */
function filesAfter(load: InstructionsLoad, before: ReadonlyMap<string, string> | undefined): ReadonlyMap<string, string> | undefined {
  if (load.changed === true && !before) return undefined
  const files = new Map(load.changed === true ? before : undefined)
  if (Array.isArray(load.removed)) for (const path of load.removed) files.delete(path)
  for (const { type, path, content } of records(load.files)) {
    if (type === 'User' && typeof path === 'string' && typeof content === 'string') files.set(path, content)
  }
  return files
}

/**
 * One version of the files has one digest on every machine: paths are cut to
 * file names, and the files are sorted, because a load that names only what
 * changed does not say where an added file stands.
 */
function profileDigest(files: ReadonlyMap<string, string>): string {
  return digest('instructions-v2', [...files].map(([path, content]) => `== ${basename(path)}\n${content.trim()}\n`).sort().join(''))
}

/** The skill a record's text is, less the directory line, which names this machine, and the arguments of the call. */
function openedSkill(text: string, named: string | undefined): OpenedSkill | undefined {
  const directory = SKILL_DIRECTORY.exec(text)
  const name = named ?? (directory ? basename(directory[1]!.trim()) : '')
  if (!name) return undefined
  const body = text.slice(directory?.[0].length ?? 0).split('\n\nARGUMENTS: ', 1)[0]!.trim()
  return { name, digest: digest('skill-text-v1', body) }
}

async function readSetupChanges(path: string, signal?: AbortSignal): Promise<AgentSetupChange[]> {
  const changes: AgentSetupChange[] = []
  const skillByCall = new Map<unknown, string>()
  let files: ReadonlyMap<string, string> | undefined
  let profile: string | undefined
  let effort: string | undefined
  let announced: string | undefined
  // The session's own read of this file reports its unreadable rows.
  const rows = readJsonl<SetupRow>(path, {
    mode: 'recover', onCorruption: () => {}, signal, only: (row) => WANTED.some((needle) => row.includes(needle)),
  })
  for await (const row of rows) {
    const at = row.timestamp
    if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) continue
    const blocks = records(row.message?.content)
    if (row.type === 'attachment' && row.attachment?.type === 'instructions') {
      files = filesAfter(row.attachment, files)
      const loaded = files?.size ? profileDigest(files) : undefined
      if (loaded && loaded !== profile) changes.push({ at, profileDigest: profile = loaded })
    } else if (row.type === 'assistant') {
      if (typeof row.effort === 'string' && row.effort !== effort) changes.push({ at, effort: effort = row.effort })
      for (const { name, id, input } of blocks) {
        const skill = name === 'Skill' ? (input as { skill?: unknown } | null)?.skill : undefined
        if (typeof skill === 'string') skillByCall.set(id, skill.replace(/^\//u, ''))
      }
    } else if (row.type === 'user' && row.isMeta === true) {
      const text = blocks.find((block) => typeof block.text === 'string')?.text ?? row.message?.content
      if (typeof text !== 'string') continue
      const skill = openedSkill(text, skillByCall.get(row.sourceToolUseID) ?? announced)
      announced = SKILL_ANNOUNCED.exec(text)?.[1]
      if (skill && !announced) changes.push({ at, skill })
    }
  }
  return changes
}

/**
 * Stamp {@link SETUP_CHANGES_ATTR} on the root of the session at `path`; a transcript that records no setup gets none.
 * A read of the latest turn alone starts its root there. The setup loaded before that is still in force,
 * but a skill opened before it belongs to a turn this read leaves out.
 */
export async function stampSetupChanges(path: string, spans: readonly OtlpSpan[], signal?: AbortSignal): Promise<void> {
  const root = spans.find((span) => span.parent_span_id === null)
  if (!root) return
  const start = Date.parse(root.start_time)
  const changes = (await readSetupChanges(path, signal)).filter((change) => !change.skill || Date.parse(change.at) >= start)
  if (changes.length > 0) root.attributes[SETUP_CHANGES_ATTR] = JSON.stringify(changes)
}
