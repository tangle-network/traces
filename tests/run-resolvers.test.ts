/**
 * A producer's own run id, read through the resolver `TRACES_RESOLVERS` names: the resolver prints the
 * files that hold the run, and traces reads each where it is, as if it were named on the command line.
 *
 * The fixture is a Fleet braid lane's layout. Its run id names no Runtime run directory and no session.
 * The lane's Codex runner wrote its rollout in a CODEX_HOME private to the run, outside every home a
 * session lookup searches; a second session of the run is a Claude Code transcript in HOME's own store.
 * Only the resolver joins the run id to either file.
 */
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { codexRollout, IDS, makeFixtureHome, type FixtureHome } from './fixtures/home.js'
import { runCli } from './run-cli.js'

const RUN = 'run_0123456789abcdef0123456789abcdef'
/** A Codex session that exists only in the run's private CODEX_HOME. */
const PRIVATE = '0199fa00-aaaa-7aaa-8aaa-aaaaaaaa0001'

interface SessionJson {
  sessionId: string | null
  toolCalls: { value: number | null }
}

interface ErrorJson {
  error: string
  code: string
}

let fx: FixtureHome
let env: Record<string, string>
let resolver: string
beforeAll(async () => {
  fx = await makeFixtureHome()
  const home = join(fx.root, 'fleet', 'bridge', RUN, 'data', 'codex', '97bf1f3c')
  const rollout = join(home, 'sessions', '2026', '10', '14', `rollout-2026-10-14T10-30-00-${PRIVATE}.jsonl`)
  await mkdir(dirname(rollout), { recursive: true })
  await writeFile(rollout, codexRollout(PRIVATE, fx.repo, 30, 'Work the lane goal.'), 'utf8')
  resolver = join(fx.root, 'bin', 'fleet-ref')
  await mkdir(dirname(resolver), { recursive: true })
  await writeFile(resolver, [
    '#!/bin/sh',
    'case "$1" in',
    `  ${RUN}) printf '%s\\n' '${rollout}' '${fx.paths.claude}' ;;`,
    "  run_broken) echo 'lane store unreadable' >&2; exit 3 ;;",
    'esac',
    '',
  ].join('\n'), 'utf8')
  await chmod(resolver, 0o755)
  env = { ...fx.env, TRACES_RESOLVERS: resolver }
})

const lastLine = (text: string): string => text.trim().split('\n').at(-1)!

describe('a run id a resolver knows', () => {
  it('reads each file the resolver names, in place, for facts and behavior; without the resolver the id names nothing', async () => {
    const facts = await runCli(['facts', RUN, '--format', 'json'], { env })
    expect(facts.code, facts.stderr).toBe(0)
    const sessions = (JSON.parse(facts.stdout) as { sessions: SessionJson[] }).sessions
    expect(sessions.map((session) => session.sessionId).sort()).toEqual([PRIVATE, IDS.claude].sort())
    expect(sessions.find((session) => session.sessionId === PRIVATE)?.toolCalls.value).toBe(1)

    const behavior = await runCli(['behavior', RUN, '--format', 'json'], { env })
    expect(behavior.code, behavior.stderr).toBe(0)

    const unconfigured = await runCli(['facts', RUN, '--format', 'json'], { env: fx.env })
    expect(unconfigured.code).toBe(2)
    expect(JSON.parse(lastLine(unconfigured.stderr)) as ErrorJson).toMatchObject({ code: 'unreadable' })
  })

  it('leaves a ref no resolver knows to the session lookup, and names a resolver that fails', async () => {
    const session = await runCli(['facts', IDS.codex, '--format', 'json'], { env })
    expect(session.code, session.stderr).toBe(0)
    expect((JSON.parse(session.stdout) as { sessions: SessionJson[] }).sessions[0]?.sessionId).toBe(IDS.codex)

    const unknown = await runCli(['facts', 'run_ffffffffffffffffffffffffffffffff', '--format', 'json'], { env })
    expect(unknown.code).toBe(2)
    const missing = JSON.parse(lastLine(unknown.stderr)) as ErrorJson
    expect(missing.code).toBe('unreadable')
    // The session lookup's own words stay last, so a configured remote is still asked.
    expect(missing.error).toContain(`no resolver (${resolver}) knows it`)
    expect(missing.error).toContain('starts with or ends with "run_ffffffffffffffffffffffffffffffff"')

    const broken = await runCli(['facts', 'run_broken', '--format', 'json'], { env })
    expect(broken.code).toBe(2)
    expect((JSON.parse(lastLine(broken.stderr)) as ErrorJson).error).toBe(
      `resolver ${resolver} could not resolve "run_broken" (exit 3): lane store unreadable`,
    )
  })
})
