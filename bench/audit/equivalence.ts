/**
 * What the traces arm can read on the bench corpus, as digests (U11 output equivalence).
 *
 * The paired run shows the traces arm still beats raw files. When a release changes
 * release-path files but every output the traces arm can read on this corpus is
 * byte-identical to the last release's, a model run would measure sampling noise only.
 * `scripts/check-release-audit.mjs` builds both trees, runs this over each, and exempts
 * the pair only when the digests match.
 *
 * The outputs, all over the generated fixture tree and a store home over it:
 * - the facts arm's answers on every wording, canonical and held-out;
 * - the skill the traces arm installs, file by file;
 * - `traces --help`, `traces --version` and every command's `--help`;
 * - per session: `facts` as text, json and jsonl, each facts-arm `--match` search,
 *   `analyze`, `behavior` and `convert` as text and json, and `check --contract conformance`;
 * - `list` as text and json, and `diff` between the operator and its child.
 * `ask` and `upload` call services and `watch`, `bundle`, `mcp` and `skills` read
 * the clock, the machine or a socket, so only their help is compared.
 *
 * Each output is its exit code, stdout and stderr, with the build's own version and
 * commit stamp, the machine's hostname and the work directory replaced by placeholders, so two builds of one
 * source on two machines give one digest. A command that does not finish makes the
 * digest unavailable, which keeps the paired run required.
 */

import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join, relative } from 'node:path'
import { FACTS_SEARCHES, run, runArm, storeHome } from './arms.js'
import type { BenchManifest } from './fixtures.js'

export const COMMANDS = ['graphs', 'list', 'facts', 'analyze', 'behavior', 'ask', 'check', 'diff', 'watch', 'bundle', 'bundle verify', 'convert', 'upload', 'skills', 'mcp'] as const

export interface OutputsOptions {
  readonly cli: string
  readonly skills: string
  /** The generated fixture tree (`fixtures` of `cli.ts`). */
  readonly root: string
  readonly manifest: BenchManifest
  /** Scratch space; it is replaced by `<work>` in every output. */
  readonly work: string
  /** When set, each normalized output is also written here, to read a difference. */
  readonly raw?: string
}

export interface ArmOutputs {
  /** sha256 of each output, by name. */
  readonly outputs: Record<string, string>
  /** sha256 of the sorted `outputs` object as JSON. */
  readonly digest: string
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

export function digestOf(outputs: Record<string, string>): string {
  return sha256(JSON.stringify(Object.fromEntries(Object.entries(outputs).sort(([a], [b]) => (a < b ? -1 : 1)))))
}

async function files(dir: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...await files(path))
    else found.push(path)
  }
  return found.sort()
}

const TIMEOUT_MS = 300_000

export async function armOutputs(options: OutputsOptions): Promise<ArmOutputs> {
  await mkdir(join(options.work, 'tmp'), { recursive: true })
  if (options.raw) await mkdir(options.raw, { recursive: true })
  const env = { PATH: process.env.PATH, TMPDIR: join(options.work, 'tmp'), NO_COLOR: '1', TZ: 'UTC', LANG: 'C', ...await storeHome(options.root, join(options.work, 'store')) }
  const stamp = await run(process.execPath, [options.cli, '--version'], { env, timeoutMs: 60_000 })
  const [, version, commit] = /^traces (\S+) \((\S+)\)\n$/u.exec(stamp.stdout) ?? []
  // A dirty or unstamped build is not the commit being compared.
  if (stamp.code !== 0 || !version || !/^[0-9a-f]{12}$/u.test(commit ?? '')) throw new Error(`traces --version names no clean commit build: ${JSON.stringify(stamp.stdout)}`)
  // `generatedAt` is the clock at the run, so two runs of one build differ there and nowhere else (probe 12-04).
  // `facts --format jsonl` rows name the machine (`host`), so two hosts differed there and nowhere else (probe 12-04).
  const normalize = (text: string): string => text.replaceAll(options.work, '<work>').replaceAll(commit!, '<commit>').replaceAll(version, '<version>')
    .replaceAll(hostname(), '<host>')
    .replace(/("generatedAt"\s*:\s*)"[^"]*"/gu, '$1"<now>"')
  // `list` orders sessions by file time, and the fixture writer leaves near-equal times in write order; fixed
  // distinct times, one minute apart in manifest order, make that order the same on every run and machine.
  for (const [index, session] of options.manifest.sessions.entries()) {
    const at = new Date(Date.UTC(2026, 2, 14, 12, index))
    await utimes(join(options.root, session.path), at, at)
  }
  const outputs: Record<string, string> = {}
  const traces = async (argv: readonly string[]): Promise<void> => {
    const started = Date.now()
    const result = await run(process.execPath, [options.cli, ...argv], { env, cwd: options.root, timeoutMs: TIMEOUT_MS })
    if (Date.now() - started >= TIMEOUT_MS || result.code > 128) throw new Error(`traces ${argv.join(' ')} did not finish (exit ${result.code})`)
    const name = `traces ${normalize(argv.join(' '))}`
    const record = JSON.stringify({ code: result.code, stdout: normalize(result.stdout), stderr: normalize(result.stderr) })
    outputs[name] = sha256(record)
    if (options.raw) await writeFile(join(options.raw, `${Object.keys(outputs).length}.json`), `${JSON.stringify({ name, record: JSON.parse(record) }, null, 1)}\n`)
  }

  await traces(['--help'])
  await traces(['--version'])
  for (const command of COMMANDS) await traces([...command.split(' '), '--help'])

  const pathOf = (id: string): string => join(options.root, options.manifest.sessions.find((session) => session.id === id)!.path)
  for (const session of options.manifest.sessions) {
    const path = pathOf(session.id)
    for (const argv of [
      ['facts', path], ['facts', path, '--format', 'json'], ['facts', path, '--format', 'jsonl'],
      ['analyze', path], ['analyze', path, '--format', 'json'],
      ['behavior', path], ['behavior', path, '--format', 'json'],
      ['convert', path], ['check', path, '--contract', 'conformance', '--format', 'json'],
    ]) await traces(argv)
  }
  for (const [session, pattern] of FACTS_SEARCHES) await traces(['facts', pathOf(session), '--match', pattern, '--format', 'json'])
  await traces(['list', '--last', '100'])
  await traces(['list', '--last', '100', '--format', 'json'])
  await traces(['diff', pathOf('codex-operator'), pathOf('codex-child')])
  await traces(['diff', pathOf('codex-operator'), pathOf('codex-child'), '--format', 'json'])

  for (const file of await files(join(options.skills, 'inspect-agent-traces'))) {
    outputs[`skill ${relative(options.skills, file)}`] = sha256(await readFile(file, 'utf8'))
  }

  const facts = await runArm({ arm: 'facts', root: options.root, manifest: options.manifest, cli: options.cli, work: join(options.work, 'facts-arm'), variants: 'all' })
  outputs['facts arm answers, every wording'] = sha256(normalize(JSON.stringify(facts)))

  return { outputs, digest: digestOf(outputs) }
}
