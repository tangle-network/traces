import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { checkAuditNotes, checkReleaseAudit } from '../scripts/check-release-audit.mjs'
import committed from '../bench/audit/facts-score.json' with { type: 'json' }

it('admits release notes against the previous tag, including in a tagless depth-one gate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'traces-release-audit-'))
  const origin = join(dir, 'origin')
  const clone = join(dir, 'candidate')
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
  const write = (repo, path, text) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  let parent
  const commit = repo => {
    git(repo, 'add', '-A')
    const tree = git(repo, 'write-tree')
    parent = git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit-tree', '--no-gpg-sign', tree, ...(parent ? ['-p', parent] : []), '-m', 'candidate')
    git(repo, 'update-ref', 'refs/heads/main', parent)
  }
  const tally = committed.canonical
  const count = tally.correct + tally.partial + tally.wrong
  const canonical = { correct: tally.correct, attempts: count }
  const facts = `Facts ${canonical.correct}/${count} at $0`
  const notes = 'docs/release-1.0.1.md'
  const exemption = 'Paired raw-files/traces run not required.'
  const waived = `${exemption} Touched paths since v1.0.0: ${JSON.stringify([notes, 'package.json', 'pnpm-lock.yaml', 'src/analyst-model-call.ts'])}`
  const reader = '@tangle-network/harness-sessions'
  const manifest = (range, runtime) => JSON.stringify({ dependencies: { [reader]: range, '@tangle-network/agent-runtime': runtime } })
  const lockfile = (version, runtime) => `---
importers: {'.': {packageManagerDependencies: {}}}
---
importers:
  .:
    dependencies:
      '${reader}': {specifier: ^1, version: '${version}'}
      '@tangle-network/agent-runtime': {version: '${runtime}'}
packages:
  '${reader}@${version}': {resolution: {integrity: artifact-${version}}}
`
  try {
    git(dir, 'init', '-q', '-b', 'main', origin)
    write(origin, 'package.json', manifest('^1', '10'))
    write(origin, 'pnpm-lock.yaml', lockfile('1.0.17', '10'))
    write(origin, 'src/session-old-reader.ts', 'reader')
    write(origin, 'src/record-lines.ts', 'citations')
    commit(origin)
    git(origin, 'tag', 'v1.0.0')
    write(origin, notes, `${facts}\n${waived}\n`)
    write(origin, 'package.json', manifest('^1', '13'))
    write(origin, 'pnpm-lock.yaml', lockfile('1.0.17', '13'))
    write(origin, 'src/analyst-model-call.ts', 'type')
    commit(origin)
    git(dir, 'clone', '-q', '--no-tags', '--depth=1', pathToFileURL(origin).href, clone)
    expect(checkReleaseAudit(clone, '1.0.1')).toBe(`${facts}\n${waived}`)

    const check = () => checkAuditNotes(clone, '1.0.1', canonical)
    const next = () => { commit(origin); git(clone, 'pull', '-q', '--ff-only') }
    write(origin, notes, `${facts}\n${exemption}\n`)
    next()
    expect(check).toThrow(waived)
    write(origin, notes, `${facts}\n${waived}\nTraces 2/${count} at $1`)
    next()
    expect(check).toThrow('contradicts')
    write(origin, notes, `${facts}\n${waived}`)
    write(origin, 'pnpm-lock.yaml', lockfile('1.0.18', '13'))
    next()
    expect(check).toThrow('Paired scores required for pnpm-lock.yaml')
    write(origin, 'pnpm-lock.yaml', lockfile('1.0.17', '13'))
    write(origin, 'package.json', manifest('^1 || ^2', '13'))
    next()
    expect(check).toThrow('Paired scores required for package.json')
    write(origin, 'package.json', manifest('^1', '13'))
    renameSync(join(origin, 'src/session-old-reader.ts'), join(origin, 'moved.ts'))
    rmSync(join(origin, 'src/record-lines.ts'))
    for (const path of ['src/adapters/new.ts', 'src/commands.ts', 'src/cli.ts', 'docs/facts.md', 'skills/inspect-agent-traces/new.md']) write(origin, path, 'changed')
    next()
    for (const path of ['src/session-old-reader.ts', 'src/record-lines.ts', 'src/adapters/new.ts', 'src/commands.ts', 'src/cli.ts', 'docs/facts.md', 'skills/inspect-agent-traces/new.md']) {
      expect(check).toThrow(path)
    }

    const pair = (correct, cost) => `${facts}\nRaw-files 2/${count} at $2\nTraces ${correct}/${count} at $${cost}`
    for (const result of [pair(1, 1), pair(2, 2)]) {
      write(origin, notes, result)
      next()
      expect(check).toThrow('strictly lower total cost')
    }
    const passing = pair(2, 1)
    write(origin, notes, `Traces supports the new release.\n\n${passing}`)
    next()
    expect(check()).toBe(passing)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 120_000)
