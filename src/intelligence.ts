/**
 * `intelligence:<trace-id>`: one trace Tangle Intelligence holds, read as a span file.
 *
 * The spans come from the same address, key and tenant `traces upload` sends to, and only a ref that
 * says `intelligence:` uses them. They are kept in a private file under
 * `$XDG_STATE_HOME/traces/intelligence`, so every command reads them as it reads any span file and a
 * cited line can be opened later. Each read fetches the trace again, because a running trace grows.
 * The name of a copy carries the digest of its content, so no read, of a later state or for another
 * tenant, ever changes a copy in use; one nobody fetched for a week is removed.
 */
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { hostedTenantFromEnv } from '@tangle-network/agent-eval/hosted'
import { errorText, RefError } from './refs.js'
import { stateHome } from './upload-state.js'

/** The whole trace must arrive within this. */
const FETCH_TIMEOUT_MS = 5 * 60_000
const KEEP_MS = 7 * 24 * 60 * 60_000
/** What a trace id is made of; anything else could name another path of the API. */
const TRACE_ID = /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,255}$/u

/** `fetch` says only "fetch failed"; its cause says why. */
const fetchError = (error: unknown): string =>
  error instanceof Error && error.cause !== undefined ? `${error.message}: ${errorText(error.cause)}` : errorText(error)

/** The file that now holds the spans of `traceId`. */
export async function fetchIntelligenceTrace(traceId: string): Promise<string> {
  if (!TRACE_ID.test(traceId)) throw new RefError(`"${traceId}" is not a trace id: pass intelligence:<trace-id>`, 'usage')
  const tenant = hostedTenantFromEnv()
  if (!tenant) {
    throw new RefError(
      `intelligence:${traceId} needs TANGLE_INGEST_URL, TANGLE_INGEST_API_KEY (or TANGLE_API_KEY) and TANGLE_TENANT_ID, as \`traces upload\` does`,
      'usage',
    )
  }
  const base = tenant.endpoint.replace(/\/v1$/u, '')
  const unreadable = (why: string): RefError => new RefError(`could not read trace ${traceId} from Intelligence at ${base}: ${why}`, 'unreadable')
  const response = await fetch(`${base}/v1/traces/${encodeURIComponent(traceId)}/spans.ndjson`, {
    headers: { authorization: `Bearer ${tenant.apiKey}`, 'x-tangle-tenant-id': tenant.tenantId },
    // A redirect would carry the tenant's request to an address nobody configured.
    redirect: 'error',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  }).catch((error: unknown) => { throw unreadable(fetchError(error)) })
  if (!response.ok) {
    const said = (await response.text().catch(() => '')).trim().slice(0, 200)
    const check = response.status === 401 || response.status === 403 ? '; check the key' : ''
    throw unreadable(`it answered ${response.status}${said ? ` ${said}` : ''}${check}`)
  }

  const dir = join(stateHome(), 'traces', 'intelligence')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await removeOldCopies(dir)
  const name = encodeURIComponent(traceId)
  const partial = join(dir, `${name}.${randomUUID()}.tmp`)
  const digest = createHash('sha256')
  try {
    // A stream cut off midway rejects here, so a part of a trace is never read as the whole.
    await pipeline(response.body ?? [], async function* (chunks: AsyncIterable<Uint8Array>) {
      for await (const chunk of chunks) { digest.update(chunk); yield chunk }
    }, createWriteStream(partial, { mode: 0o600 }))
    if ((await stat(partial)).size === 0) {
      // The service reads the tenant from the key, whatever TANGLE_TENANT_ID says.
      throw new RefError(
        `Intelligence at ${base} holds no span of trace ${traceId} for the tenant of this key: nothing was sent under that id, or another tenant holds it`,
        'unreadable',
      )
    }
    const path = join(dir, `${name}.${digest.digest('hex').slice(0, 16)}.ndjson`)
    await rename(partial, path)
    return path
  } catch (error) {
    await rm(partial, { force: true })
    throw error instanceof RefError ? error : unreadable(fetchError(error))
  }
}

async function removeOldCopies(dir: string): Promise<void> {
  const before = Date.now() - KEEP_MS
  for (const name of await readdir(dir)) {
    const path = join(dir, name)
    const info = await stat(path).catch(() => null)
    if (info?.isFile() && info.mtimeMs < before) await rm(path, { force: true })
  }
}
