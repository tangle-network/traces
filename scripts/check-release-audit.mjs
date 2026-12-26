// U11 (bench/audit/README.md): a release candidate's notes carry the facts arm's score and name
// the pull request behind every compared output that changed since the last release. No model runs.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const git = (repo, args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
const runner = fileURLToPath(new URL('../bench/audit/cli.ts', import.meta.url))
const bench = (args, options = {}) => execFileSync(process.execPath, ['--import', import.meta.resolve('tsx'), runner, ...args], { stdio: 'inherit', ...options })
const differing = (before, after) => [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().filter(name => before[name] !== after[name])

// The audit fetches the last release tag and checks commits out as worktrees. A gate's checkout
// can hold a read-only .git, so that work runs in a scratch clone of the checkout at its HEAD.
// The checkout is only read.
function cloneHistory(repo, history) {
  const head = git(repo, ['rev-parse', 'HEAD']).trim()
  git(repo, ['clone', '--quiet', '--no-checkout', '--no-local', resolve(repo), history])
  // A local origin path is relative to the checkout, not to the scratch clone.
  const origin = git(repo, ['remote', 'get-url', 'origin']).trim()
  git(history, ['remote', 'set-url', 'origin', /^[\w+.-]+:\/\//u.test(origin) || /^[^/]+@[^/]+:/u.test(origin) ? origin : resolve(repo, origin)])
  git(history, ['update-ref', '--no-deref', 'HEAD', head])
  // Beelink can fetch a single candidate SHA. A shallow or tagless clone cannot establish the last release.
  const shallow = git(history, ['rev-parse', '--is-shallow-repository']).trim() === 'true'
  git(history, ['fetch', '--quiet', '--tags', ...(shallow ? ['--unshallow'] : []), 'origin', head])
}

/**
 * The compared outputs of one commit (bench/audit/outputs.ts), by name: its tree is checked
 * out and built on its own lockfile, and this checkout's bench runs the corpus over it.
 * `runs` > 1 repeats the corpus and requires identical outputs, so an output that varies
 * between runs of one build can never make two builds look different.
 */
function commitOutputs(history, work, ref, runs) {
  const tree = join(work, 'tree')
  git(history, ['worktree', 'add', '--quiet', '--detach', tree, ref])
  const quiet = { cwd: tree, stdio: ['ignore', 'ignore', 'inherit'] }
  execFileSync('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], quiet)
  execFileSync('pnpm', ['build'], quiet)
  const results = []
  for (let index = 0; index < runs; index += 1) {
    const json = join(work, `outputs-${index}.json`)
    bench(['outputs', '--traces', join(tree, 'dist', 'cli.js'), '--skills', join(tree, 'skills'), '--work', join(work, `run-${index}`), '--json', json], { stdio: ['ignore', 'ignore', 'inherit'] })
    results.push(JSON.parse(readFileSync(json, 'utf8')))
  }
  const varied = results.flatMap(result => differing(results[0], result))
  if (varied.length) throw new Error(`Outputs of ${ref} vary between runs of one build: ${varied.join('; ')}`)
  return results[0]
}

/**
 * What a release changes: the last release tag, how many outputs were compared, the names of
 * those that differ, and the pull requests merged since. Any failure to compute is thrown.
 */
export function releaseChanges(repo, version) {
  const scratch = mkdtempSync(join(tmpdir(), 'traces-release-outputs-'))
  try {
    const history = join(scratch, 'repo')
    cloneHistory(repo, history)
    const base = git(history, ['describe', '--first-parent', '--tags', '--abbrev=0', '--match', 'v[0-9]*', '--exclude', `v${version}`, 'HEAD']).trim()
    const subjects = git(history, ['log', '--format=%s', `${base}..HEAD`]).split('\n')
    const merged = subjects.flatMap(subject => /^Merge pull request #(\d+) /u.exec(subject)?.[1] ?? /\(#(\d+)\)$/u.exec(subject)?.[1] ?? [])
    const before = commitOutputs(history, join(scratch, 'base'), base, 1)
    const after = commitOutputs(history, join(scratch, 'head'), 'HEAD', 2)
    return { base, compared: Object.keys(after).length, differ: differing(before, after), merged }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** What check:release prints when the notes carry the facts line and explain every difference; otherwise it throws what is missing. */
export function checkNotes(notes, facts, { base, compared, differ, merged }) {
  const lines = notes.split(/\r?\n/u)
  const list = names => names.map(name => `- \`${name}\``).join('\n')
  const explained = name => lines.some(line => line.includes(`\`${name}\``) && [...line.matchAll(/#(\d+)/gu)].some(([, pull]) => merged.includes(pull)))
  const missing = differ.filter(name => !explained(name))
  const problems = []
  if (!lines.includes(facts)) problems.push(`Release notes must include the measured line: ${facts}`)
  if (missing.length) {
    problems.push(`These outputs differ from ${base}. Release notes must list each on a line with the merged pull request that caused it (merged since ${base}: ${merged.map(pull => `#${pull}`).join(', ') || 'none'}):\n${list(missing)}`)
  }
  if (problems.length) throw new Error(problems.join('\n'))
  return `${facts}\n${differ.length} of ${compared} outputs differ from ${base}${differ.length ? `, each listed in the notes:\n${list(differ)}` : ''}`
}

export function checkReleaseAudit(repo, version) {
  const notes = git(repo, ['show', `HEAD:docs/release-${version}.md`])
  const work = mkdtempSync(join(tmpdir(), 'traces-release-facts-'))
  try {
    const answers = join(work, 'answers.json')
    const score = join(work, 'score.json')
    bench(['arm', '--arm', 'facts', '--work', work, '--out', answers])
    bench(['score', answers, '--fixtures', join(work, 'fixtures'), '--json', score, '--out', join(work, 'score.md')])
    const { correct, attempts } = JSON.parse(readFileSync(score, 'utf8')).canonical
    return checkNotes(notes, `Facts ${correct}/${attempts} at $0`, releaseChanges(repo, version))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
