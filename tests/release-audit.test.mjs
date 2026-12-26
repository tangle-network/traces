/**
 * The release rule (U11) through `checkReleaseAudit`, on real builds of a history made on the
 * newest release tag of this repository. The release branch takes in a merged pull request by
 * merging main, and has a commit of its own that no pull request merged. Each rewords one command's
 * job line, which only that command's `--help` prints, so every other output is identical.
 *
 *   beelink-gate auto <traces> <sha> -- bash -c 'pnpm build && pnpm exec vitest run tests/release-audit.test.mjs'
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'
import committed from '../bench/audit/facts-score.json' with { type: 'json' }
import { QUESTIONS } from '../bench/audit/questions.ts'
import { checkNotes, checkReleaseAudit } from '../scripts/check-release-audit.mjs'

const UPSTREAM = 'https://github.com/tangle-network/traces.git'
const VERSION = '99.0.0-rc.2'
const SCORE = 'bench/audit/facts-score.json'
const correct = committed.canonical.correct
const facts = `Facts ${correct}/${QUESTIONS.length} at $0`
const unanswered = QUESTIONS.find(({ id }) => !committed.correct.includes(id)).id

let dir
let origin
let newest
const run = (cwd, ...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=release-test', '-c', 'user.email=release-test@invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const git = (...args) => run(origin, ...args)

/** Tags a release that recorded `edit(score)` as its facts score, or no score file at all. */
function previousRelease(tag, edit) {
  git('checkout', '-q', '--detach', newest)
  const score = edit(JSON.parse(readFileSync(join(origin, SCORE), 'utf8')))
  if (score) writeFileSync(join(origin, SCORE), JSON.stringify(score))
  else git('rm', '-q', SCORE)
  git('commit', '-q', '-a', '-m', tag)
  git('tag', tag)
}

function releaseBranch(name, base, ...notes) {
  git('checkout', '-q', '-b', name, base)
  writeFileSync(join(origin, `docs/release-${VERSION}.md`), notes.join('\n'))
  git('add', '-A')
  git('commit', '-q', '-m', `Release ${VERSION}`)
}

function reword(from, to, message) {
  const path = join(origin, 'src/commands.ts')
  const source = readFileSync(path, 'utf8')
  if (!source.includes(from)) throw new Error(`"${from}" is not in ${newest}'s src/commands.ts; pick another output edit`)
  writeFileSync(path, source.replace(from, to))
  git('commit', '-q', '-a', '-m', message)
}

/** What the check says of a branch, from a gate's checkout: one commit deep, no tags, a read-only .git. */
function verdict(branch) {
  const clone = join(dir, branch)
  run(dir, 'clone', '-q', '--no-tags', '--depth=1', '--branch', branch, pathToFileURL(origin).href, clone)
  chmodSync(join(clone, '.git'), 0o555)
  try {
    return `admitted: ${checkReleaseAudit(clone, VERSION)}`
  } catch (error) {
    return error.message
  } finally {
    chmodSync(join(clone, '.git'), 0o755)
  }
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'traces-release-audit-'))
  origin = join(dir, 'origin')
  run(dir, 'clone', '-q', '--no-checkout', UPSTREAM, origin)
  newest = git('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', '--exclude', '*-*', 'origin/main')
}, 120_000)
afterAll(() => rmSync(dir, { recursive: true, force: true }))

it('refuses a facts score below the last release, whatever the checkout\'s facts-score.json says', () => {
  // One question lost while others were added: the count alone would rise.
  previousRelease('v95.0.0', score => ({ ...score, canonical: { ...score.canonical, correct: 1 }, correct: [unanswered] }))
  releaseBranch('lost-question', 'v95.0.0', facts)
  expect(verdict('lost-question')).toBe(`Facts answers were lost since v95.0.0 (${correct} correct now, 1 then): ${unanswered}`)

  previousRelease('v96.0.0', score => ({ ...score, canonical: { ...score.canonical, correct: correct + 1 } }))
  releaseBranch('lower-count', 'v96.0.0', facts)
  expect(verdict('lower-count')).toBe(`Facts answers were lost since v96.0.0 (${correct} correct now, ${correct + 1} then): one that its ${SCORE} does not list`)

  previousRelease('v97.0.0', () => null)
  releaseBranch('no-score', 'v97.0.0', facts)
  expect(verdict('no-score')).toBe(`v97.0.0 has no ${SCORE}, so nothing shows whether the facts score fell.`)
}, 600_000)

it('compares with the last vX.Y.Z tag and takes only pull requests merged to main as causes', () => {
  // The last release also answered a question that is no longer asked.
  previousRelease('v98.0.0', score => ({ ...score, canonical: { ...score.canonical, correct: correct + 1 }, correct: [...score.correct, 'op.retired'] }))
  git('checkout', '-q', '-B', 'main')
  // The notes name an issue, which a commit inside the pull request ends in, another repository's #7,
  // and the number that the release branch's own commit ends in.
  releaseBranch('release', 'v98.0.0', facts, '- #303, example/other#7: `traces facts --help`', '- #304: `traces list --help`')

  git('checkout', '-q', '-b', 'reword', 'main')
  reword('What happened, exactly, for $0:', 'What happened, precisely, for $0:', 'Reword the facts help (#303)')
  git('checkout', '-q', 'main')
  git('merge', '-q', '--no-ff', '-m', 'Merge pull request #7 from example/reword', 'reword')
  git('checkout', '-q', 'release')
  git('merge', '-q', '--no-ff', '-m', "Merge branch 'main' into release", 'main')
  reword('Find a session: one row per session', 'Find a session: one line per session', 'Reword the list help (#304)')
  // Either tag on the candidate would leave nothing to compare.
  for (const tag of ['v99.0.0-rc.1', 'v98.0.0test']) git('tag', tag)

  expect(verdict('release')).toBe([
    'These outputs differ from v98.0.0. Release notes must list each on a line with the merged pull request that caused it (merged since v98.0.0: #7):',
    '- `traces facts --help`',
    '- `traces list --help`',
    '- `facts question op.retired, no longer asked`',
  ].join('\n'))
}, 1_800_000)

it('admits notes that give the facts score and a merged pull request for every difference', () => {
  const changes = { base: 'v1.0.0', compared: 53, differ: ['traces facts --help', 'traces list --help'], merged: ['7', '12'] }
  const check = (...lines) => () => checkNotes(lines.join('\n'), facts, changes)
  const listed = '- `traces facts --help`\n- `traces list --help`'
  expect(check(facts, '- #7: `traces facts --help`', '- `traces list --help` (#12)')()).toBe(`${facts}\n2 of 53 outputs differ from v1.0.0, each listed in the notes:\n${listed}`)
  expect(checkNotes(facts, facts, { ...changes, differ: [] })).toBe(`${facts}\n0 of 53 outputs differ from v1.0.0`)
  expect(check(facts)).toThrow(`(merged since v1.0.0: #7, #12):\n${listed}`)
  expect(check(facts, '- #7: `traces facts --help`')).toThrow(/:\n- `traces list --help`$/u)
  expect(check('- #7: `traces facts --help`, `traces list --help`')).toThrow(`must include the measured line: ${facts}`)
  for (const cause of ['', '#8', '#70', '#1', 'example/other#7', 'pull/7']) expect(check(facts, `- ${cause}: \`traces facts --help\`, \`traces list --help\``), cause).toThrow(listed)
})
