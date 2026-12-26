/**
 * The release rule (U11) on real builds: the newest release tag of this repository against
 * one commit on it that rewords the `facts` command's job line, which only
 * `traces facts --help` prints. Exactly that output differs, so every other output is
 * identical between the two builds, and the notes pass only when they list each difference
 * with the pull request that merged the change.
 *
 *   beelink-gate auto <traces> <sha> -- bash -c 'pnpm build && pnpm exec vitest run tests/release-audit.test.mjs'
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { checkNotes, releaseChanges } from '../scripts/check-release-audit.mjs'

const UPSTREAM = 'https://github.com/tangle-network/traces.git'

it('names the outputs a release changes and requires the merged pull request behind each', () => {
  const dir = mkdtempSync(join(tmpdir(), 'traces-release-audit-'))
  const origin = join(dir, 'origin')
  const clone = join(dir, 'candidate')
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    git(dir, 'clone', '-q', '--no-checkout', UPSTREAM, origin)
    const base = git(origin, 'describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', 'origin/main').trim()
    git(origin, 'checkout', '-q', '-b', 'candidate', base)
    const path = join(origin, 'src/commands.ts')
    const source = readFileSync(path, 'utf8')
    const edited = source.replace("job: 'What happened, exactly, for $0:", "job: 'What happened, precisely, for $0:")
    if (edited === source) throw new Error(`the facts job line is not in ${base}'s src/commands.ts; pick another output edit`)
    writeFileSync(path, edited)
    git(origin, '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=release-test', '-c', 'user.email=release-test@invalid', 'commit', '-q', '-a', '-m', 'Reword the facts help (#7)')

    // A gate's checkout is one commit deep with no tags, and its .git can be read-only.
    git(dir, 'clone', '-q', '--no-tags', '--depth=1', '--branch', 'candidate', pathToFileURL(origin).href, clone)
    chmodSync(join(clone, '.git'), 0o555)
    let changes
    try {
      changes = releaseChanges(clone, '99.0.0')
    } finally {
      chmodSync(join(clone, '.git'), 0o755)
    }
    expect(git(clone, 'rev-parse', '--is-shallow-repository').trim()).toBe('true')
    expect(changes).toMatchObject({ base, differ: ['traces facts --help'], merged: ['7'] })
    expect(changes.compared).toBeGreaterThan(40)

    const facts = 'Facts 1/2 at $0'
    const check = (differ, ...lines) => () => checkNotes(lines.join('\n'), facts, { ...changes, differ })
    const one = changes.differ
    const two = [...one, 'traces list --help']
    expect(check(one, facts)).toThrow(/:\n- `traces facts --help`$/u)
    expect(check(one, facts, '- `traces facts --help`')).toThrow(`(merged since ${base}: #7)`)
    expect(check(one, facts, '- `traces facts --help`: #8')).toThrow(`(merged since ${base}: #7)`)
    expect(check(two, facts, '- `traces facts --help`: #7')).toThrow(/:\n- `traces list --help`$/u)
    expect(check(one, '- `traces facts --help`: #7')).toThrow(facts)
    expect(check(two, facts, '- #7: `traces facts --help`, `traces list --help`')())
      .toBe(`${facts}\n2 of ${changes.compared} outputs differ from ${base}, each listed in the notes:\n- \`traces facts --help\`\n- \`traces list --help\``)
    expect(check([], facts)()).toBe(`${facts}\n0 of ${changes.compared} outputs differ from ${base}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 1_800_000)
