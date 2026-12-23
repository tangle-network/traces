/**
 * A ref that resolves to a run whose files hold nothing `facts` can read must
 * never exit 0 with no output. The run directory marker alone makes the run id
 * resolve under the run root; there is no span and no turn to print.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { makeConversationHome } from './fixtures/conversation.js'
import { runCli } from './run-cli.js'

const RUN = 'calibration-paper-20261215a'

let root: string
let home: string
let runDir: string
let env: Record<string, string>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'traces-facts-empty-'))
  home = join(root, 'home')
  runDir = join(root, 'discovery-runs', RUN)
  await mkdir(join(home), { recursive: true })
  // Runtime's durable marker: the bare id resolves to this run directory.
  await mkdir(runDir, { recursive: true })
  await writeFile(join(runDir, 'spawn-journal.jsonl'), '')
  env = { HOME: home, XDG_STATE_HOME: join(root, 'state'), TRACES_RUN_ROOTS: join(root, 'discovery-runs') }
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('facts on a run whose files hold nothing to read', () => {
  it('exits non-zero and names the id and the run root, rather than printing nothing', async () => {
    const jsonl = await runCli(['facts', RUN, '--format', 'jsonl'], { env })
    expect(jsonl.code).not.toBe(0)
    expect(jsonl.stdout).toBe('')
    expect(jsonl.stderr).toContain('no records could be read')
    expect(jsonl.stderr).toContain(RUN)
    expect(jsonl.stderr).toContain(runDir)
  })

  it('does the same when the run directory is named by path', async () => {
    const jsonl = await runCli(['facts', runDir, '--format', 'jsonl'], { env })
    expect(jsonl.code).not.toBe(0)
    expect(jsonl.stderr).toContain('no records could be read')
    expect(jsonl.stderr).toContain(runDir)
  })
})

describe('facts on a named ref that was read but printed no row', () => {
  it('says what it read on stderr, keeping exit 0 and an empty stdout', async () => {
    const fx = await makeConversationHome()
    // A Codex session the reader parses, but with no typed turn to export.
    const empty = await runCli(['facts', fx.paths.exec, '--format', 'jsonl'], { env: fx.env })
    expect(empty.code).toBe(0)
    expect(empty.stdout).toBe('')
    expect(empty.stderr).toBe(`0 typed turns in 1 session read from ${fx.paths.exec}\n`)
    // The same for a --match that finds nothing: the filter is named.
    const filtered = await runCli(['facts', fx.paths.claude, '--match', 'zzz-nomatch', '--format', 'jsonl'], { env: fx.env })
    expect(filtered.code).toBe(0)
    expect(filtered.stdout).toBe('')
    expect(filtered.stderr).toBe(`0 matches for /zzz-nomatch/ in 1 session read from ${fx.paths.claude}\n`)
  })
})
