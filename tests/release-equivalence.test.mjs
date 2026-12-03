/**
 * U11 exempts a release from the paired model run when every traces-arm output on the
 * bench corpus is byte-identical to the last release's (lead ruling 637, 2026-12-03).
 *
 * Through the real check on real builds: the newest release tag of this repository is the
 * base, and each candidate is one commit on it.
 * 1. A release-path edit that cannot change an output (a comment in src/version.ts) with
 *    the equivalence line in its notes passes, and the notes carry both digests.
 * 2. A release-path edit that changes an output (the `facts` command's job line, which
 *    `traces --help` and `traces facts --help` print) still requires the paired scores.
 * Before this rule, case 1 was refused for lack of paired scores.
 *
 *   beelink-gate auto <traces> <sha> -- bash -c 'pnpm install --frozen-lockfile && pnpm build && pnpm exec vitest run tests/release-equivalence.test.mjs'
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { checkAuditNotes } from '../scripts/check-release-audit.mjs'
import committed from '../bench/audit/facts-score.json' with { type: 'json' }

const UPSTREAM = 'https://github.com/tangle-network/traces.git'
const EQUIVALENT = 'Paired raw-files/traces run not required: every traces-arm output on the bench corpus is identical.'
const VERSION = '99.0.0'

it('exempts a release whose traces-arm outputs are identical, and only that release', () => {
  const dir = mkdtempSync(join(tmpdir(), 'traces-release-equivalence-'))
  const clone = join(dir, 'candidate')
  const git = (...args) => execFileSync('git', args, { cwd: clone, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const tally = committed.canonical
  const canonical = { correct: tally.correct, attempts: tally.correct + tally.partial + tally.wrong }
  const facts = `Facts ${canonical.correct}/${canonical.attempts} at $0`
  try {
    execFileSync('git', ['clone', '-q', '--no-checkout', UPSTREAM, clone], { stdio: 'pipe' })
    const base = git('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', 'origin/main').trim()
    // The check fetches the candidate from origin; the candidates exist only in this clone.
    git('remote', 'set-url', 'origin', clone)
    const candidate = (name, edit) => {
      git('checkout', '-q', '-B', name, base)
      edit()
      const pkg = JSON.parse(readFileSync(join(clone, 'package.json'), 'utf8'))
      writeFileSync(join(clone, 'package.json'), `${JSON.stringify({ ...pkg, version: VERSION }, null, 2)}\n`)
      writeFileSync(join(clone, `docs/release-${VERSION}.md`), `# Traces ${VERSION}\n\n${facts}\n${EQUIVALENT}\n`)
      git('add', '-A')
      git('-c', 'core.hooksPath=/dev/null', '-c', 'user.name=release-test', '-c', 'user.email=release-test@invalid', 'commit', '-q', '-m', name)
    }
    const check = () => checkAuditNotes(clone, VERSION, canonical)

    // 1. A comment in a release path: the check names the line, the notes carry it, and the release passes.
    candidate('comment-only', () => {
      const path = join(clone, 'src/version.ts')
      writeFileSync(path, `${readFileSync(path, 'utf8')}\n// A comment changes no output.\n`)
    })
    let wanted
    try {
      check()
    } catch (error) {
      wanted = /Release notes must include the equivalence line:\n(.+)$/u.exec(error.message)?.[1]
      if (!wanted) throw error
    }
    expect(wanted).toMatch(new RegExp(`^${EQUIVALENT.replaceAll('.', '\\.')} Affected paths since ${base}: \\[.*"src/version\\.ts".*\\]; outputs ${base} sha256:([0-9a-f]{64}), HEAD sha256:\\1$`, 'u'))
    writeFileSync(join(clone, `docs/release-${VERSION}.md`), `# Traces ${VERSION}\n\n${facts}\n${wanted}\n`)
    git('-c', 'core.hooksPath=/dev/null', '-c', 'user.name=release-test', '-c', 'user.email=release-test@invalid', 'commit', '-q', '-a', '--amend', '--no-edit')
    expect(check()).toBe(`${facts}\n${wanted}`)
    console.log(JSON.stringify({ kind: 'u11-equivalence-proof', case: 'comment-only', line: wanted }))

    // 2. The facts command's help line changes: the outputs differ and the paired scores stay required.
    candidate('facts-help', () => {
      const path = join(clone, 'src/commands.ts')
      const source = readFileSync(path, 'utf8')
      const edited = source.replace("job: 'What happened, exactly, for $0:", "job: 'What happened, precisely, for $0:")
      if (edited === source) throw new Error(`the facts job line is not in ${base}'s src/commands.ts; pick another output edit`)
      writeFileSync(path, edited)
    })
    let refusal = ''
    try {
      check()
    } catch (error) {
      refusal = error.message
    }
    console.log(JSON.stringify({ kind: 'u11-equivalence-proof', case: 'facts-help', refusal }))
    expect(refusal).toMatch(/^Paired scores required for .*src\/commands\.ts.*: traces-arm outputs differ from v[0-9.]+: .*traces facts --help/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 1_800_000)
