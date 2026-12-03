// U11 is decided on the last release's tree and the candidate's tree. Git pathspecs also
// cover additions and deletions. Disabling rename detection includes both names of a move.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

export function releaseAuditScope(repo, version) {
  // Beelink can fetch a single candidate SHA. A shallow or tagless clone cannot establish the last release.
  const shallow = git(repo, ['rev-parse', '--is-shallow-repository']).trim() === 'true'
  git(repo, ['fetch', '--tags', ...(shallow ? ['--unshallow'] : []), 'origin', git(repo, ['rev-parse', 'HEAD']).trim()])
  const base = git(repo, ['describe', '--first-parent', '--tags', '--abbrev=0', '--match', 'v[0-9]*', '--exclude', `v${version}`, 'HEAD']).trim()
  const changes = (specs) => git(repo, ['diff', '--name-only', '-z', '--no-renames', base, 'HEAD', '--', ...specs]).split('\0').filter(Boolean)
  const touched = changes([])
  const affected = changes(paths)
  for (const path of [sessionReader.manifest, sessionReader.lockfile]) {
    if (touched.includes(path) && readerAt(repo, base, path) !== readerAt(repo, 'HEAD', path)) affected.push(path)
  }
  return { base, touched, affected }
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
    const runner = fileURLToPath(new URL('../bench/audit/cli.ts', import.meta.url))
    const bench = (...args) => execFileSync(process.execPath, ['--import', import.meta.resolve('tsx'), runner, ...args], { stdio: 'inherit' })
    bench('arm', '--arm', 'facts', '--work', work, '--out', answers)
    bench('score', answers, '--fixtures', join(work, 'fixtures'), '--json', score, '--out', join(work, 'score.md'))
    return checkAuditNotes(repo, version, JSON.parse(readFileSync(score, 'utf8')).canonical)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
