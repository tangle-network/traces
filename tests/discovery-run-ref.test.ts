import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resolveRefs } from '../src/refs.js'

const previousRoots = process.env.TRACES_RUN_ROOTS
afterEach(() => {
  if (previousRoots === undefined) delete process.env.TRACES_RUN_ROOTS
  else process.env.TRACES_RUN_ROOTS = previousRoots
})

it('resolves a Discovery run id below a configured run root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'traces-run-root-'))
  const run = join(root, 'discovery-20261231a')
  await mkdir(join(run, 'otlp'), { recursive: true })
  await writeFile(join(run, 'lifecycle.jsonl'), '')
  await writeFile(join(run, 'procedure-record.json'), '{}')
  process.env.TRACES_RUN_ROOTS = root

  await expect(resolveRefs(['discovery-20261231a'])).resolves.toEqual([
    { kind: 'run-dir', ref: 'discovery-20261231a', path: run },
  ])
})
