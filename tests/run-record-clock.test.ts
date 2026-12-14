/**
 * efx-chores-n5-m11-seeded-20261214c: an answer play whose root submitted once, at 19:04:35Z, inside its last 15 minutes, while
 * the Lab's 30-minute clock had tagged rc1 to rc4. The readout counted those four tags as the root's submissions, which read as
 * re-entries the run never had (2026-12-14). The fixture is that run's lifecycle, check, settle and Runtime result records, cut
 * to the fields traces reads.
 */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readRunRecord, renderRunRecordLines } from '../src/run-record.js'

const RUN = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'discovery-run-clock', 'efx-chores-n5-m11-seeded-20261214c')

describe('a run whose release candidates the Lab tagged', () => {
  it("reads them as release candidates, not the root's submissions, and reads the root's turns from Runtime's result", async () => {
    const record = await readRunRecord(RUN)
    expect(record).not.toBeNull()
    expect(record!.submissions.map((candidate) => [candidate.entity, candidate.pusher])).toEqual([['rc1', 'lab'], ['rc2', 'lab'], ['rc3', 'lab'], ['rc4', 'lab']])
    expect(record!.runtime?.turns).toEqual({ attempts: 1, reprompts: 0, continuations: 0, barrenReentries: 0, closedBy: 'result-accepted' })
    expect(record!.declined).toEqual([])
    const text = renderRunRecordLines(record!).join('\n')
    expect(text).toContain('progress at stop: 5 check(s), 4 release candidate(s) (all tagged by the Lab); last 2026-12-14 19:06Z settle: no stage score on 6330cc0; failed: gave UNKNOWN, expected SETTLED')
    expect(text).toContain('root: 1 attempt, 0 reprompts, 0 continuations; 0 submission(s) declined; closed by result-accepted')
    expect(text).toContain('  release candidates: rc1 17:20Z (6e3fe8b), rc2 17:53Z (7ffa01a), rc3 ')
    expect(text).not.toContain('submission(s); last')
  })
})
