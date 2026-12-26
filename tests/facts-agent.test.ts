/**
 * `traces facts` says who acted in each session: the profile, model, harness,
 * skill set and directive variant, from the root span's `agent.*` attributes,
 * else the Claude Code session identity record, else the directives log, else
 * the setup the transcript records, turn by turn, else null with the reason.
 * Spawned against the built CLI on a synthetic home.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { CONVERSATION, IDENTITY, makeConversationHome, type ConversationHome } from './fixtures/conversation.js'
import { runCli } from './run-cli.js'

let fx: ConversationHome
beforeAll(async () => {
  fx = await makeConversationHome()
})

interface AgentFact {
  value: Record<string, unknown> | null
  spanIds: string[]
  unavailable: string | null
  partial?: string
}

async function agentOf(ref: string, ...flags: string[]): Promise<AgentFact> {
  const run = await runCli(['facts', ref, '--format', 'json', ...flags], { env: fx.env })
  expect(run.stderr).toBe('')
  expect(run.code).toBe(0)
  return (JSON.parse(run.stdout) as { sessions: Array<{ agent: AgentFact }> }).sessions[0]!.agent
}

describe('facts: who acted', () => {
  it('reads the session identity record the SessionStart hook wrote', async () => {
    expect(await agentOf(fx.paths.claude)).toEqual({
      value: {
        profileDigest: IDENTITY['agent.profile.digest'],
        profileName: 'dotfiles',
        model: 'claude-opus-5-5[1m]',
        harness: 'claude-code',
        skillsDigest: IDENTITY['agent.skills.digest'],
        directiveVariant: 'evidence-lead-v1',
        source: 'session-identity',
      },
      spanIds: [],
      unavailable: null,
    })
  })

  it('falls back to the first variant the directives log pinned for a session with no record', async () => {
    const agent = await agentOf(fx.paths.logged)
    expect(agent.value).toEqual({ directiveVariant: 'evidence-lead-rhythm-v1', source: 'directives-log' })
  })

  it('is null with the reason when no source names anyone', async () => {
    const agent = await agentOf(fx.paths.unknown)
    expect(agent.value).toBeNull()
    expect(agent.unavailable).toContain('agent.profile.digest')
    expect(agent.unavailable).toContain(join('.local', 'state', 'session-identity', 'claude-code', `${CONVERSATION.unknown}.json`))
    const codex = await agentOf(fx.paths.fork)
    expect(codex.value).toBeNull()
    expect(codex.unavailable).toContain('no hook records who acted in codex sessions')
  })

  it("prefers the root span's agent attributes, citing the root span", async () => {
    const spansFile = join(fx.root, 'with-identity.otlp.jsonl')
    const convert = await runCli(['convert', fx.paths.unknown, '--out', spansFile], { env: fx.env })
    expect(convert.code).toBe(0)
    const lines = (await readFile(spansFile, 'utf8')).trimEnd().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
    // The OpenInference line writes a root's parent as ''.
    const root = lines.find((line) => !line.parent_span_id)!
    root.attributes = { ...(root.attributes as object), 'agent.profile.name': 'coder', 'agent.model': 'gpt-6', 'agent.harness': 'codex' }
    await writeFile(spansFile, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
    const agent = await agentOf(spansFile)
    expect(agent.value).toEqual({ profileName: 'coder', model: 'gpt-6', harness: 'codex', source: 'spans' })
    expect(agent.spanIds).toEqual([root.span_id])
  })

  it('prints who acted on the text sheet', async () => {
    const run = await runCli(['facts', fx.paths.claude, '--format', 'text'], { env: fx.env })
    expect(run.code).toBe(0)
    expect(run.stdout).toContain('\nwho dotfiles sha256:5843…ca56 · claude-opus-5-5[1m] · evidence-lead-v1 (from session-identity)\n')
  })
})

const PRIVATE = 'INSTRUCTION_SENTINEL_77aa'
const ARGUMENT = 'ARGUMENT_SENTINEL_77bb'
const at = (second: number): string => new Date(Date.parse('2026-12-25T10:00:00.000Z') + second * 1000).toISOString()

interface Machine {
  readonly id: string
  /** The person's home on the machine that recorded the session. */
  readonly home: string
  readonly memory: string
  /** Write each row with spaces between its JSON tokens. */
  readonly spaced?: boolean
}

/**
 * A session no hook recorded. The person's private file changes in the middle of
 * the second turn, which a second model answers:
 *
 *   t+00  human  "Check the parser."
 *   t+01  loads  CLAUDE.md, AGENTS.md, AGENTS.private.md (v1), OLD.md, the project's file, memory
 *   t+03  loads  a damaged record, whose time cannot be read
 *   t+05  opus   opens the skill `verify`, whose text arrives at t+07 with the call's arguments
 *   t+08  opus   "Checked."
 *   t+10  human  "Now fix it."
 *   t+11  loads  the skill `authoring`, which the harness opens on its own
 *   t+12  fable  "On it."
 *   t+14  loads  only what changed, as a resumed session does: AGENTS.private.md v2, and OLD.md gone
 *   t+16  fable  "Fixed."
 */
async function recordedSetup({ id, home, memory, spaced }: Machine): Promise<string> {
  let n = 0
  const row = (second: number, type: string, extra: object) => ({
    sessionId: id, cwd: fx.cwd, version: '2.1.357', isSidechain: false, uuid: `${id.slice(0, 8)}-s${n += 1}`, timestamp: at(second), type, ...extra,
  })
  const user = (second: number, content: unknown, extra: object = {}) => row(second, 'user', { message: { role: 'user', content }, ...extra })
  const reply = (second: number, model: string, content: object[]) => row(second, 'assistant', {
    effort: 'high', message: { id: `msg-${second}`, role: 'assistant', model, content, usage: { input_tokens: 10, output_tokens: 4 } },
  })
  const privateFile = (version: string) => ({ path: `${home}/.claude/AGENTS.private.md`, type: 'User', content: `${PRIVATE} ${version}` })
  const loads = (second: number, version: string) => row(second, 'attachment', {
    attachment: {
      type: 'instructions',
      files: [
        { path: `${home}/.claude/CLAUDE.md`, type: 'User', content: '# Claude' },
        { path: `${home}/dotfiles/AGENTS.md`, type: 'User', content: '# Shared' },
        privateFile(version),
        { path: `${home}/dotfiles/OLD.md`, type: 'User', content: '# Old' },
        { path: `${fx.cwd}/CLAUDE.md`, type: 'Project', content: '# App' },
        { path: `${home}/.claude/projects/app/memory/MEMORY.md`, type: 'AutoMem', content: memory },
      ],
    },
  })
  const rows = [
    user(0, 'Check the parser.', { origin: { kind: 'human' } }),
    loads(1, 'v1'),
    { ...loads(3, 'unread'), timestamp: 'not a time' },
    reply(5, 'claude-opus-5-6', [{ type: 'tool_use', id: 'toolu-skill', name: 'Skill', input: { skill: 'verify', args: ARGUMENT } }]),
    user(6, [{ type: 'tool_result', tool_use_id: 'toolu-skill', content: 'Launching skill: verify' }]),
    user(7, [{ type: 'text', text: `Base directory for this skill: ${home}/.claude/skills/verify\n\n# Verify\n\nRun it.\n\n\nARGUMENTS: ${ARGUMENT}` }], { isMeta: true, sourceToolUseID: 'toolu-skill' }),
    reply(8, 'claude-opus-5-6', [{ type: 'text', text: 'Checked.' }]),
    user(10, 'Now fix it.', { origin: { kind: 'human' } }),
    user(11, '<command-message>authoring</command-message>\n<command-name>authoring</command-name>\n<skill-format>true</skill-format>', { isMeta: true }),
    user(11, [{ type: 'text', text: '# Authoring' }], { isMeta: true }),
    reply(12, 'claude-fable-5-2', [{ type: 'text', text: 'On it.' }]),
    row(14, 'attachment', {
      attachment: { type: 'instructions', changed: true, reason: 'session_start', files: [privateFile('v2')], removed: [`${home}/dotfiles/OLD.md`] },
    }),
    reply(16, 'claude-fable-5-2', [{ type: 'text', text: 'Fixed.' }]),
  ]
  const path = join(fx.home, '.claude', 'projects', 'recorded-setup', `${id}.jsonl`)
  await mkdir(dirname(path), { recursive: true })
  const line = (entry: object): string => spaced ? JSON.stringify(entry, null, 1).replaceAll(/\n */gu, ' ') : JSON.stringify(entry)
  await writeFile(path, `${rows.map(line).join('\n')}\n`)
  return path
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')
/** The digest of every file then loaded: v2's load names only the private file, and removes OLD.md. */
const instructions = (version: 'v1' | 'v2'): string =>
  `instructions-v2:sha256:${sha256(`== AGENTS.md\n# Shared\n== AGENTS.private.md\n${PRIVATE} ${version}\n== CLAUDE.md\n# Claude\n${version === 'v1' ? '== OLD.md\n# Old\n' : ''}`)}`
const VERIFY = { name: 'verify', digest: `skill-text-v1:sha256:${sha256('# Verify\n\nRun it.')}` }
/** An answer's entries without their turn ids, which differ between sessions and between readers. */
const setups = (agent: AgentFact): object[] =>
  (agent.value!.turns as Array<Record<string, unknown>>).map(({ turnSpanId: _turn, ...entry }) => entry)
const AUTHORING = { name: 'authoring', digest: `skill-text-v1:sha256:${sha256('# Authoring')}` }

describe('facts: who acted, from the transcript when no hook recorded it', () => {
  const mac: Machine = { id: 'c0a7e2a4-4444-4444-8444-444444444444', home: '/Users/one', memory: 'first note' }
  let path: string
  beforeAll(async () => {
    path = await recordedSetup(mac)
  })

  it('names the model and the instruction version of every turn, split where one changes midway', async () => {
    const agent = await agentOf(path)
    const { turns, ...session } = agent.value as { turns: Array<{ turnSpanId: string }> }
    const [first, second] = [...new Set(turns.map((entry) => entry.turnSpanId))]
    expect(turns).toEqual([
      { at: at(5), turnSpanId: first, model: 'claude-opus-5-6', effort: 'high', profileDigest: instructions('v1'), modelCalls: 2, skills: [VERIFY] },
      { at: at(12), turnSpanId: second, model: 'claude-fable-5-2', effort: 'high', profileDigest: instructions('v1'), modelCalls: 1, skills: [AUTHORING] },
      { at: at(16), turnSpanId: second, model: 'claude-fable-5-2', effort: 'high', profileDigest: instructions('v2'), modelCalls: 1 },
    ])
    // What changed is not credited to the session as a whole.
    expect(session).toEqual({ harness: 'claude-code', source: 'transcript' })
    expect(agent.partial).toBe('model and profileDigest changed during the session; turns says who acted when')
    expect(agent.unavailable).toBeNull()
  })

  it('gives one version one digest on every machine, whatever the home, project memory or row spacing', async () => {
    const other = await agentOf(await recordedSetup({ id: 'c0a7e2a5-5555-4555-8555-555555555555', home: '/home/two', memory: 'another note', spaced: true }))
    expect(setups(other)).toEqual(setups(await agentOf(path)))
  })

  it("keeps a hook's record as the session's identity and never gives the two recipes one form", async () => {
    const id = 'c0a7e2a6-6666-4666-8666-666666666666'
    const stamped = await recordedSetup({ ...mac, id })
    await writeFile(join(fx.home, '.local', 'state', 'session-identity', 'claude-code', `${id}.json`), JSON.stringify({ session_id: id, attributes: IDENTITY }))
    const { turns, ...session } = (await agentOf(stamped)).value as { turns: Array<{ profileDigest: string }> }
    expect(session).toMatchObject({ source: 'session-identity', model: 'claude-opus-5-5[1m]', profileDigest: IDENTITY['agent.profile.digest'] })
    expect(IDENTITY['agent.profile.digest']).toMatch(/^sha256:/u)
    expect(turns.map((entry) => entry.profileDigest)).toEqual([instructions('v1'), instructions('v1'), instructions('v2')])
  })

  it('reads the same turns from an export and from the latest-turn reader', async () => {
    const whole = await agentOf(path)
    const exported = join(fx.root, 'recorded-setup.otlp.jsonl')
    expect((await runCli(['convert', path, '--no-content', '--out', exported], { env: fx.env })).code).toBe(0)
    expect((await agentOf(exported)).value!.turns).toEqual(whole.value!.turns)
    expect(setups(await agentOf(path, '--latest-turn'))).toEqual(setups(whole).slice(1))
  })

  it('prints digests and names, never the instruction text, and stays shareable', async () => {
    for (const argv of [['facts', path, '--format', 'json'], ['facts', path], ['convert', path], ['analyze', path]]) {
      const run = await runCli(argv, { env: fx.env })
      expect(run.code, argv.join(' ')).toBe(0)
      expect(run.stdout, argv.join(' ')).not.toContain(PRIVATE)
    }
    const bare = await runCli(['facts', path, '--format', 'json', '--no-content'], { env: fx.env })
    expect(bare.stdout).toContain(VERIFY.digest)
    expect(bare.stdout).not.toContain(ARGUMENT)
    expect((await runCli(['check', path, '--share-safe'], { env: fx.env })).code).toBe((await runCli(['check', fx.paths.unknown, '--share-safe'], { env: fx.env })).code)
  })

  it('says on the text sheet what changed', async () => {
    const run = await runCli(['facts', path, '--format', 'text'], { env: fx.env })
    expect(run.stdout).toContain('\nwho 2 instruction versions · claude-opus-5-6, claude-fable-5-2 (from transcript)\n')
  })
})
