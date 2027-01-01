/**
 * `intelligence:<trace-id>` through the built CLI, against an HTTP server that answers as
 * Tangle Intelligence's span export does. The rows are the real ones the other OTLP tests read
 * from a file, so the ref must give what the file gives.
 */
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { runCli } from './run-cli.js'

const SERVED = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'otlp-json', 'intelligence-spans.ndjson')
const TRACE = 'ptid_0151a91b-b949-494d-b74a-066cddf14344'
/** The service reads the tenant from the key and ignores the tenant header. */
const KEY = 'test-intelligence-key'
const OTHER_TENANT_KEY = 'test-intelligence-key-of-another-tenant'

let root: string
let server: Server
let base: string
let rows: string
let requests: Array<{ url: string; headers: IncomingHttpHeaders }> = []

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'traces-intelligence-'))
  rows = await readFile(SERVED, 'utf8')
  server = createServer((request, response) => {
    const url = request.url!
    requests.push({ url, headers: request.headers })
    const key = request.headers.authorization?.replace('Bearer ', '')
    if (key !== KEY && key !== OTHER_TENANT_KEY) return void response.writeHead(403).end('{"error":"forbidden"}')
    if (url.includes('moved')) return void response.writeHead(307, { location: '/elsewhere' }).end()
    response.writeHead(200, { 'content-type': 'application/x-ndjson' })
    if (url.includes('cut')) return void response.write(rows.slice(0, rows.indexOf('\n') + 1), () => response.destroy())
    const held = key === OTHER_TENANT_KEY ? rows.replaceAll('synthetic check', 'other tenant') : rows
    response.end(url === `/v1/traces/${TRACE}/spans.ndjson` ? held : '')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(() => { requests = [] })
afterAll(async () => {
  server?.close()
  await rm(root, { recursive: true, force: true })
})

async function home(settings: Record<string, string> = {}): Promise<{ env: Record<string, string>; kept: string }> {
  const dir = await mkdtemp(join(root, 'home-'))
  const env = { HOME: dir, XDG_STATE_HOME: join(dir, 'state'), TANGLE_INGEST_URL: base, TANGLE_INGEST_API_KEY: KEY, TANGLE_TENANT_ID: 'tenant-a', ...settings }
  return { env, kept: join(dir, 'state', 'traces', 'intelligence') }
}

describe('a trace Tangle Intelligence holds', () => {
  it('reads as the same spans in a file do, and keeps them in a private file', async () => {
    const { env, kept } = await home()
    const fetched = await runCli(['facts', `intelligence:${TRACE}`, '--no-content', '--format', 'json'], { env })
    expect(fetched.code, fetched.stderr).toBe(0)
    expect(requests).toHaveLength(1)
    expect(requests[0]!.headers['x-tangle-tenant-id']).toBe('tenant-a')

    const file = await runCli(['facts', SERVED, '--no-content', '--format', 'json'], { env })
    const sessions = (stdout: string) => (JSON.parse(stdout) as { sessions: unknown[] }).sessions
    expect(sessions(fetched.stdout).length).toBeGreaterThan(0)
    expect(sessions(fetched.stdout)).toEqual(sessions(file.stdout))

    const copies = await readdir(kept)
    expect(copies).toHaveLength(1)
    expect(await readFile(join(kept, copies[0]!), 'utf8')).toBe(rows)
    expect((await stat(join(kept, copies[0]!))).mode & 0o077).toBe(0)
  })

  it('picks one run with a selector, and is fetched again on the next read', async () => {
    const { env } = await home()
    const traceId = (JSON.parse(rows.split('\n')[0]!) as { traceId: string }).traceId
    for (const [selector, code] of [[traceId, 0], ['0'.repeat(32), 2]] as const) {
      const run = await runCli(['convert', `intelligence:${TRACE}#${selector}`, '--out', join(root, `${selector}.otlp.jsonl`)], { env })
      expect(run.code, run.stderr).toBe(code)
    }
    expect(requests).toHaveLength(2)
  })

  it('never changes a copy for another tenant that reads the same id', async () => {
    const { env, kept } = await home()
    for (const key of [KEY, OTHER_TENANT_KEY, KEY]) {
      const run = await runCli(['facts', `intelligence:${TRACE}`], { env: { ...env, TANGLE_INGEST_API_KEY: key } })
      expect(run.code, run.stderr).toBe(0)
    }
    const copies = await Promise.all((await readdir(kept)).map((name) => readFile(join(kept, name), 'utf8')))
    expect(copies.sort()).toEqual([rows, rows.replaceAll('synthetic check', 'other tenant')].sort())
  })

  it('says that the tenant of the key holds no span under an id, rather than reading it as an empty run', async () => {
    const { env, kept } = await home({ TANGLE_TENANT_ID: 'not-the-tenant-of-the-key' })
    const run = await runCli(['facts', 'intelligence:ptid_never-sent', '--format', 'json'], { env })
    expect(run.code).toBe(2)
    expect(run.stdout).toBe('')
    expect(JSON.parse(run.stderr)).toMatchObject({ code: 'unreadable', error: expect.stringContaining('holds no span of trace ptid_never-sent for the tenant of this key') })
    expect(run.stderr).not.toContain('not-the-tenant-of-the-key')
    expect(await readdir(kept)).toEqual([])
  })

  it('is not watched: the copy does not grow', async () => {
    const { env } = await home()
    for (const flags of [[], ['--once'], ['--once', '--format', 'jsonl']]) {
      const run = await runCli(['watch', `intelligence:${TRACE}`, ...flags], { env })
      expect(run.code).toBe(2)
      expect(run.stdout).toBe('')
      expect(run.stderr).toContain('watch follows records on this machine')
    }
  })

  it('never reads a part of a trace as the whole', async () => {
    const { env, kept } = await home()
    const run = await runCli(['facts', 'intelligence:cut-off'], { env })
    expect(run.code).toBe(2)
    expect(run.stdout).toBe('')
    expect(run.stderr).toContain('could not read trace cut-off from Intelligence')
    expect(await readdir(kept)).toEqual([])
  })

  it('needs its settings, a real id and the configured address, and never prints the key', async () => {
    const unset = await home({ TANGLE_INGEST_URL: '' })
    const noSettings = await runCli(['facts', `intelligence:${TRACE}`], { env: unset.env })
    expect(noSettings.code).toBe(2)
    expect(noSettings.stderr).toContain('TANGLE_INGEST_URL, TANGLE_INGEST_API_KEY (or TANGLE_API_KEY) and TANGLE_TENANT_ID')

    const { env } = await home()
    for (const id of ['', '..', 'a/b', '../../v1/keys']) {
      const run = await runCli(['facts', `intelligence:${id}`], { env })
      expect(run.code).toBe(2)
      expect(run.stderr).toContain('is not a trace id')
    }
    expect(requests).toEqual([])

    const moved = await runCli(['facts', 'intelligence:moved'], { env })
    expect(moved.code).toBe(2)
    expect(requests.map((request) => request.url)).toEqual(['/v1/traces/moved/spans.ndjson'])

    const wrong = await home({ TANGLE_INGEST_API_KEY: 'another-key' })
    const refused = await runCli(['facts', `intelligence:${TRACE}`], { env: wrong.env })
    expect(refused.code).toBe(2)
    expect(refused.stderr).toContain('it answered 403')
    expect(refused.stderr).not.toContain('another-key')
    expect(existsSync(wrong.kept)).toBe(false)
  })
})
