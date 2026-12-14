// U11 is decided on the last release's tree and the candidate's tree. Git pathspecs also
// cover additions and deletions. Disabling rename detection includes both names of a move.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseAllDocuments } from 'yaml'

const { paths, sessionReader } = JSON.parse(readFileSync(new URL('../bench/audit/release-paths.json', import.meta.url), 'utf8'))
const git = (repo, args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })

// pnpm stores its own package manager in a separate YAML document. Read the direct
// dependency of this package, including the integrity of its resolved tarball.
function readerAt(repo, ref, path) {
  if (!git(repo, ['ls-tree', '--name-only', ref, '--', path])) return null
  const source = git(repo, ['show', `${ref}:${path}`])
  const name = sessionReader.package
  if (path === sessionReader.manifest) return JSON.parse(source).dependencies?.[name] ?? null
  const docs = parseAllDocuments(source).map(doc => {
    if (doc.errors.length) throw doc.errors[0]
    return doc.toJS()
  })
  const lock = docs.find(doc => doc?.importers?.['.']?.dependencies?.[name])
  if (!lock) return null
  const version = lock.importers['.'].dependencies[name].version
  const resolution = lock.packages?.[`${name}@${version.split('(')[0]}`]?.resolution
  if (!resolution) throw new Error(`Cannot establish the resolved ${name} artifact at ${ref}.`)
  return JSON.stringify([version, resolution])
}

// The audit fetches the last release tag and checks commits out as worktrees. A gate's checkout
// can hold a read-only .git, so that work runs in a scratch clone of the checkout at its HEAD,
// made once per candidate commit and removed when the process exits. The checkout is only read.
const histories = new Map()
function historyOf(repo) {
  const head = git(repo, ['rev-parse', 'HEAD']).trim()
  const key = `${resolve(repo)}\0${head}`
  if (histories.has(key)) return histories.get(key)
  const scratch = mkdtempSync(join(tmpdir(), 'traces-release-history-'))
  process.once('exit', () => rmSync(scratch, { recursive: true, force: true }))
  const history = join(scratch, 'repo')
  git(repo, ['clone', '--quiet', '--no-checkout', '--no-local', resolve(repo), history])
  // A local origin path is relative to the checkout, not to the scratch clone.
  const origin = git(repo, ['remote', 'get-url', 'origin']).trim()
  git(history, ['remote', 'set-url', 'origin', /^[\w+.-]+:\/\//u.test(origin) || /^[^/]+@[^/]+:/u.test(origin) ? origin : resolve(repo, origin)])
  git(history, ['update-ref', '--no-deref', 'HEAD', head])
  // Beelink can fetch a single candidate SHA. A shallow or tagless clone cannot establish the last release.
  const shallow = git(history, ['rev-parse', '--is-shallow-repository']).trim() === 'true'
  git(history, ['fetch', '--quiet', '--tags', ...(shallow ? ['--unshallow'] : []), 'origin', head])
  histories.set(key, history)
  return history
}

export function releaseAuditScope(repo, version) {
  const history = historyOf(repo)
  const base = git(history, ['describe', '--first-parent', '--tags', '--abbrev=0', '--match', 'v[0-9]*', '--exclude', `v${version}`, 'HEAD']).trim()
  const changes = (specs) => git(history, ['diff', '--name-only', '-z', '--no-renames', base, 'HEAD', '--', ...specs]).split('\0').filter(Boolean)
  const touched = changes([])
  const affected = changes(paths)
  for (const path of [sessionReader.manifest, sessionReader.lockfile]) {
    if (touched.includes(path) && readerAt(history, base, path) !== readerAt(history, 'HEAD', path)) affected.push(path)
  }
  return { base, touched, affected }
}

const runner = fileURLToPath(new URL('../bench/audit/cli.ts', import.meta.url))
const bench = (args, options = {}) => execFileSync(process.execPath, ['--import', import.meta.resolve('tsx'), runner, ...args], { stdio: 'inherit', ...options })

// One build and corpus run per commit, however often a process asks.
const outputsByCommit = new Map()

/**
 * The traces-arm outputs of one commit (bench/audit/equivalence.ts): its tree is checked
 * out and built on its own lockfile, and this checkout's bench runs the corpus over it.
 * `runs` > 1 repeats the corpus and requires identical outputs, so an output that varies
 * between runs of one build can never make two builds look equal or different.
 */
function commitOutputs(repo, ref, runs) {
  const history = historyOf(repo)
  const commit = git(history, ['rev-parse', `${ref}^{commit}`]).trim()
  // Release notes are not built, so a notes-only amendment reuses the outputs.
  const built = git(history, ['ls-tree', '-r', commit]).split('\n').filter(line => !/\tdocs\/release-[^/]*\.md$/u.test(line)).join('\n')
  const key = `${createHash('sha256').update(built).digest('hex')}:${runs}`
  if (outputsByCommit.has(key)) return outputsByCommit.get(key)
  const work = mkdtempSync(join(tmpdir(), 'traces-arm-outputs-'))
  const tree = join(work, 'tree')
  try {
    git(history, ['worktree', 'add', '--quiet', '--detach', tree, commit])
    const quiet = { cwd: tree, stdio: ['ignore', 'ignore', 'inherit'] }
    execFileSync('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], quiet)
    execFileSync('pnpm', ['build'], quiet)
    const results = []
    for (let index = 0; index < runs; index += 1) {
      const json = join(work, `outputs-${index}.json`)
      bench(['outputs', '--traces', join(tree, 'dist', 'cli.js'), '--skills', join(tree, 'skills'), '--work', join(work, `run-${index}`), '--json', json], { stdio: ['ignore', 'ignore', 'inherit'] })
      results.push(JSON.parse(readFileSync(json, 'utf8')))
    }
    const varied = Object.keys(results[0].outputs).filter(name => results.some(result => result.outputs[name] !== results[0].outputs[name]))
    if (varied.length || results.some(result => result.digest !== results[0].digest)) {
      throw new Error(`outputs of ${commit.slice(0, 12)} vary between runs of one build: ${varied.join(', ') || 'the output set'}`)
    }
    outputsByCommit.set(key, results[0])
    return results[0]
  } finally {
    try { git(history, ['worktree', 'remove', '--force', tree]) } catch { /* the tree may never have been added */ }
    rmSync(work, { recursive: true, force: true })
  }
}

/** Base and HEAD traces-arm outputs, and the names that differ; any failure to compute is thrown. */
export function armOutputsAt(repo, base) {
  const before = commitOutputs(repo, base, 1)
  const after = commitOutputs(repo, 'HEAD', 2)
  const names = [...new Set([...Object.keys(before.outputs), ...Object.keys(after.outputs)])].sort()
  return { base: before.digest, head: after.digest, differ: names.filter(name => before.outputs[name] !== after.outputs[name]) }
}

const EQUIVALENT = 'Paired raw-files/traces run not required: every traces-arm output on the bench corpus is identical.'

/** The equivalence line a release's notes carry, or the reason the paired run stays required. */
export function equivalenceLine(repo, version) {
  const { base, affected } = releaseAuditScope(repo, version)
  if (affected.length === 0) throw new Error('No release path is affected; use the not-required line check:release prints.')
  let outputs
  try {
    outputs = armOutputsAt(repo, base)
  } catch (error) {
    throw new Error(`Paired scores required for ${affected.join(', ')}: the traces-arm outputs could not be computed: ${error.message}`)
  }
  if (outputs.differ.length || outputs.base !== outputs.head) {
    throw new Error(`Paired scores required for ${affected.join(', ')}: traces-arm outputs differ from ${base}: ${outputs.differ.join('; ')}`)
  }
  return `${EQUIVALENT} Affected paths since ${base}: ${JSON.stringify(affected)}; outputs ${base} sha256:${outputs.base}, HEAD sha256:${outputs.head}`
}

export function checkAuditNotes(repo, version, canonical) {
  const { base, touched, affected } = releaseAuditScope(repo, version)
  const notes = git(repo, ['show', `HEAD:docs/release-${version}.md`]).split(/\r?\n/u)
  const facts = `Facts ${canonical.correct}/${canonical.attempts} at $0`
  if (!notes.includes(facts)) throw new Error(`Release notes must include the measured line: ${facts}`)

  // Ordinary release prose can also begin with “Traces”. Only score rows start with an arm and a fraction.
  const scoreRows = notes.filter(line => /^(?:Raw-files|Traces) \d+\//u.test(line))
  const exemption = 'Paired raw-files/traces run not required.'
  if (affected.length === 0) {
    const expected = `${exemption} Touched paths since ${base}: ${JSON.stringify(touched)}`
    if (scoreRows.length) throw new Error('A paired score contradicts the not-required line for this release.')
    if (!notes.includes(expected)) throw new Error(`Release notes must include the exemption line:\n${expected}`)
    return `${facts}\n${expected}`
  }

  if (notes.some(line => line.startsWith(exemption))) throw new Error(`Paired scores required for ${affected.join(', ')}`)
  // Output equivalence: recomputed here, never taken from the notes. Any difference or
  // any output that cannot be computed leaves the paired scores required.
  if (notes.some(line => line.startsWith(EQUIVALENT))) {
    if (scoreRows.length) throw new Error('A paired score contradicts the equivalence line for this release.')
    const expected = equivalenceLine(repo, version)
    if (!notes.includes(expected)) throw new Error(`Release notes must include the equivalence line:\n${expected}`)
    return `${facts}\n${expected}`
  }
  function armScore(arm) {
    const rows = scoreRows.filter(line => line.startsWith(`${arm} `))
    const match = rows.length === 1 && /^(?:Raw-files|Traces) (\d+)\/(\d+) at \$(\d+(?:\.\d+)?)$/u.exec(rows[0])
    if (!match || Number(match[2]) !== canonical.attempts || Number(match[1]) > canonical.attempts || !Number.isFinite(Number(match[3]))) {
      throw new Error(`Paired scores required for ${affected.join(', ')}. Include one line "${arm} X/${canonical.attempts} at $Y" from the scored run.`)
    }
    return { correct: Number(match[1]), cost: Number(match[3]), line: rows[0] }
  }
  const raw = armScore('Raw-files')
  const traces = armScore('Traces')
  if (traces.correct < raw.correct || traces.cost >= raw.cost) {
    throw new Error('U11 requires at least as many correct answers from traces at a strictly lower total cost.')
  }
  return [facts, raw.line, traces.line].join('\n')
}

export function checkReleaseAudit(repo, version) {
  const work = mkdtempSync(join(tmpdir(), 'traces-release-facts-'))
  try {
    const answers = join(work, 'answers.json')
    const score = join(work, 'score.json')
    bench(['arm', '--arm', 'facts', '--work', work, '--out', answers])
    bench(['score', answers, '--fixtures', join(work, 'fixtures'), '--json', score, '--out', join(work, 'score.md')])
    return checkAuditNotes(repo, version, JSON.parse(readFileSync(score, 'utf8')).canonical)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

// `node scripts/check-release-audit.mjs --equivalence <version>` prints the line to copy into the notes.
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--equivalence' && process.argv[3]) {
  try {
    console.log(equivalenceLine(process.cwd(), process.argv[3]))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
