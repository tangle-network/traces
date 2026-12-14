import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { checkAuditNotes, checkReleaseAudit } from '../scripts/check-release-audit.mjs'
import committed from '../bench/audit/facts-score.json' with { type: 'json' }

it('admits release notes against the previous tag, including in a tagless depth-one gate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'traces-release-audit-'))
  const origin = join(dir, 'origin')
  const clone = join(dir, 'candidate')
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' })
  const tally = committed.canonical
  const count = tally.correct + tally.partial + tally.wrong
  const canonical = { correct: tally.correct, attempts: count }
  const facts = `Facts ${canonical.correct}/${count} at $0`
  const waived = 'Paired raw-files/traces run not required. Touched paths since v1.0.0: ["docs/release-1.0.1.md","package.json","pnpm-lock.yaml","src/analyst-model-call.ts"]'
  try {
    // Load the fixture commits with their recorded identities, even on runners with no Git user.
    const history = readFileSync(new URL('./fixtures/release-audit.fi', import.meta.url), 'utf8')
      .replaceAll('@FACTS@', () => facts).replaceAll('@N@', String(count))
    git(dir, 'init', '--bare', '-q', '-b', 'exempt', origin)
    execFileSync('git', ['fast-import', '--quiet'], { cwd: origin, input: history, stdio: 'pipe' })
    git(dir, 'clone', '-q', '--no-tags', '--depth=1', pathToFileURL(origin).href, clone)
    // A Beelink gate mounts the checkout's .git read-only: the audit only reads it.
    chmodSync(join(clone, '.git'), 0o555)
    try {
      expect(checkReleaseAudit(clone, '1.0.1')).toBe(`${facts}\n${waived}`)
    } finally {
      chmodSync(join(clone, '.git'), 0o755)
    }
    expect(git(clone, 'rev-parse', '--is-shallow-repository').toString().trim()).toBe('true')

    const check = () => checkAuditNotes(clone, '1.0.1', canonical)
    const select = name => {
      git(clone, 'fetch', '-q', 'origin', name)
      git(clone, 'checkout', '-q', '--detach', 'FETCH_HEAD')
    }
    select('missing-paths')
    expect(check).toThrow(waived)
    select('contradictory')
    expect(check).toThrow('contradicts')
    select('reader-lock')
    expect(check).toThrow('Paired scores required for pnpm-lock.yaml')
    select('reader-range')
    expect(check).toThrow('Paired scores required for package.json')
    select('affected')
    for (const path of ['src/session-old-reader.ts', 'src/record-lines.ts', 'src/adapters/new.ts', 'src/commands.ts', 'src/cli.ts', 'docs/facts.md', 'skills/inspect-agent-traces/new.md']) {
      expect(check).toThrow(path)
    }
    for (const name of ['fewer-answers', 'equal-cost']) {
      select(name)
      expect(check).toThrow('strictly lower total cost')
    }
    select('passing')
    expect(check()).toBe(`${facts}\nRaw-files 2/${count} at $2\nTraces 2/${count} at $1`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 120_000)
