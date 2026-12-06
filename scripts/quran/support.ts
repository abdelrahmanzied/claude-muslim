// Developer tool only: Node 24. Never imported by plugin/hooks/register.tsx.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { audioUrl, filterReciters, readSurahs, type Reciter, type Surah } from '../../plugin/src/features/quran/catalog.ts'
import { cbrStream } from '../../plugin/src/features/quran/segment-mp3.ts'
import { AUDIO_LIMIT_BYTES, fileSize } from '../../plugin/src/features/quran/segments.ts'
import { classifyRecording, timingRead, type RecordingSupport, type SurahProbe, type UnavailableReason } from '../../plugin/src/features/quran/support.ts'
import { MAX_DEFERRED, MAX_DISAPPEARED_SHARE, MAX_FALLBACKS, afterFirstPass, afterRetryRounds, applyFallbacks, disappeared, fallbackReport, nextPause, settleProbe, tooManyDisappeared, type Fallback, type FailureKind } from './outage.ts'

const API = 'https://www.mp3quran.net/api/v3'
const DEFAULT_OUT = resolve('plugin/src/features/quran/reciter-support.ts')
const CONCURRENCY = 6
const PREFIX_BYTES = 128 * 1024
const TIMEOUT_MS = 15000
const USER_AGENT = 'muslim-quran-support/1.0 (developer catalog audit; HEAD and 128-KiB ranges only)'
const started = Date.now()
const requests = { catalog: 0, head: 0, timings: 0, prefix: 0, retries: 0 }
type RequestKind = 'catalog' | 'head' | 'timings' | 'prefix'
const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms))
// A failed request keeps the last HTTP status it saw (null for a timeout, a reset or a bad body),
// because only 404/410 say a file is gone (see outage.ts).
class RequestError extends Error {
  status: number | null
  constructor(text: string, status: number | null) { super(text); this.status = status }
}
const statusOf = (error: unknown): number | null => error instanceof RequestError ? error.status : null
const message = (error: unknown) => error instanceof Error ? `${error.message}${error.cause instanceof Error ? `: ${error.cause.message}` : ''}` : String(error)

async function request<T>(kind: RequestKind, url: string, init: RequestInit, consume: (response: Response) => Promise<T>): Promise<T> {
  let failure: unknown, status: number | null = null
  // Initial attempt plus three retries. A worker keeps its slot during backoff.
  for (let attempt = 0; attempt <= 3; attempt++) {
    if (attempt) { requests.retries++; await pause(500 * 2 ** (attempt - 1)) }
    requests[kind]++
    let response: Response | undefined
    status = null
    try {
      response = await fetch(url, { ...init, headers: { 'User-Agent': USER_AGENT, 'Accept-Encoding': 'identity', ...init.headers }, signal: AbortSignal.timeout(TIMEOUT_MS) })
      if (!response.ok) { status = response.status; throw new Error(`HTTP ${response.status}`) }
      return await consume(response)
    } catch (error) { failure = error }
    finally { if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => undefined) }
  }
  throw new RequestError(`${kind} ${url}: ${message(failure)}`, status)
}

const json = (kind: 'catalog' | 'timings', url: string) => request(kind, url, {}, response => response.json() as Promise<unknown>)
const head = (url: string) => request('head', url, { method: 'HEAD' }, async response => {
  const size = fileSize({ 'content-length': response.headers.get('content-length') ?? '' })
  if (size === null) throw new Error('Missing or invalid content-length')
  return size
})
async function duration(url: string, size: number): Promise<number | null> {
  const bytes = await request('prefix', url, { headers: { Range: `bytes=0-${PREFIX_BYTES - 1}` } }, async response => {
    // Reject a server that ignores Range BEFORE consuming its body.
    if (response.status !== 206 || response.headers.get('content-range') !== `bytes 0-${PREFIX_BYTES - 1}/${size}`) throw new Error('Ignored or inconsistent Range')
    const length = response.headers.get('content-length')
    if (length !== null && Number(length) !== PREFIX_BYTES) throw new Error('Invalid prefix content-length')
    const reader = response.body?.getReader()
    if (!reader) throw new Error('Missing prefix body')
    const prefix = new Uint8Array(PREFIX_BYTES)
    let count = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (count + value.length > PREFIX_BYTES) throw new Error('Prefix exceeded 128 KiB')
        prefix.set(value, count); count += value.length
      }
    } finally { await reader.cancel().catch(() => undefined) }
    if (count !== PREFIX_BYTES) throw new Error('Truncated prefix')
    return prefix
  })
  const stream = cbrStream(bytes)
  return stream && size > stream.audioStart ? Math.round((size - stream.audioStart) * 8000 / stream.bitrate) : null
}

function flags(): { only: Set<string> | null; out: string; report: string | null } {
  let only: Set<string> | null = null, out = DEFAULT_OUT, report: string | null = null
  const args = process.argv.slice(2)
  for (let i = 0; i < args.length; i++) {
    const flag = args[i], value = args[++i]
    if (!value || value.startsWith('--')) throw new Error(`Expected a value for ${flag}`)
    if (flag === '--only') {
      const keys = value.split(',')
      if (!keys.every(key => /^[1-9]\d*:[1-9]\d*$/.test(key))) throw new Error('--only expects comma-separated reciter:moshaf keys')
      only = new Set(keys)
    } else if (flag === '--out') out = resolve(value)
    else if (flag === '--report') report = resolve(value)
    else throw new Error(`Unknown flag: ${flag}. Usage: node --experimental-strip-types scripts/quran/support.ts [--only key,...] [--out path] [--report path]`)
  }
  if (out === resolve(dirname(out), 'catalog-data.ts')) throw new Error('--out must name the support output, not catalog-data.ts')
  return { only, out, report }
}

async function previous(out: string): Promise<{ text: string; catalog: Readonly<Record<string, RecordingSupport>> } | null> {
  let text: string
  try { text = await readFile(out, 'utf8') }
  catch (error) { if ((error as { code?: string }).code === 'ENOENT') return null; throw error }
  // Only import the developer's own existing generated TypeScript file.
  const module = await import(pathToFileURL(out).href) as { QURAN_SUPPORT_VERSION: unknown; QURAN_SUPPORT: Readonly<Record<string, RecordingSupport>> }
  if (module.QURAN_SUPPORT_VERSION !== 1 || !module.QURAN_SUPPORT || typeof module.QURAN_SUPPORT !== 'object') throw new Error('Existing output is not a version-1 support catalog')
  return { text, catalog: module.QURAN_SUPPORT }
}

function generated(catalog: Readonly<Record<string, RecordingSupport>>, out: string, partial: boolean): string {
  let source = relative(dirname(out), resolve('plugin/src/features/quran/support.ts')).replaceAll('\\', '/')
  if (!source.startsWith('.')) source = './' + source
  const lines = Object.keys(catalog).sort().map(key => `  ${JSON.stringify(key)}: ${JSON.stringify(catalog[key])},`)
  return `// Generated by scripts/quran/support.ts. Do not edit.\n// Regenerate from the repo root: node --experimental-strip-types scripts/quran/support.ts\n${partial ? '// Partial catalog from --only; do not ship as the complete catalog.\n' : ''}import type { RecordingSupport } from ${JSON.stringify(source)}\n\nexport const QURAN_SUPPORT_VERSION = 1\nexport const QURAN_SUPPORT: Readonly<Record<string, RecordingSupport>> = {\n${lines.join('\n')}\n}\n`
}

function generatedCatalog(reciters: Reciter[], surahs: Surah[], out: string): string {
  let source = relative(dirname(out), resolve('plugin/src/features/quran/catalog.ts')).replaceAll('\\', '/')
  if (!source.startsWith('.')) source = './' + source
  return `// Generated by scripts/quran/support.ts. Do not edit.\n// Regenerate from the repo root: node --experimental-strip-types scripts/quran/support.ts\nimport type { Catalog, Reciter, Surah } from ${JSON.stringify(source)}\n\nexport const QURAN_RECITERS: Reciter[] = [\n${reciters.map(r => `  ${JSON.stringify(r)},`).join('\n')}\n]\n\nexport const QURAN_SURAHS: Surah[] = [\n${surahs.map(s => `  ${JSON.stringify(s)},`).join('\n')}\n]\n\nexport const QURAN_CATALOG: Catalog = { reciters: QURAN_RECITERS, surahs: QURAN_SURAHS }\n`
}

async function writeGenerated(out: string, text: string): Promise<void> {
  try {
    if (await readFile(out, 'utf8') === text) { console.log(`Unchanged: ${out}`); return }
  } catch (error) { if ((error as { code?: string }).code !== 'ENOENT') throw error }
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out + '.tmp', text, 'utf8')
  await rename(out + '.tmp', out)
  console.log(`Wrote: ${out}`)
}

function summary(catalog: Readonly<Record<string, RecordingSupport>>, old: Readonly<Record<string, RecordingSupport>> | undefined): void {
  const reasons: Record<UnavailableReason, number> = { 'no-timing': 0, 'timing-error': 0, 'clip-too-big': 0, unreachable: 0 }
  let whole = 0, split = 0, noRead = 0
  for (const [key, recording] of Object.entries(catalog).sort(([a], [b]) => a.localeCompare(b))) {
    const splitCount = Object.keys(recording.split).length, unavailableCount = Object.keys(recording.unavailable).length
    split += splitCount; whole += 114 - splitCount - unavailableCount
    if (recording.timingReadId === null) noRead++
    for (const reason of Object.values(recording.unavailable)) if (reason) reasons[reason]++
    const before = old?.[key]
    if (!before) { console.log(`New recording ${key}: ${114 - unavailableCount} available, ${unavailableCount} unavailable`); continue }
    const available: number[] = [], unavailable: number[] = []
    for (let surah = 1; surah <= 114; surah++) {
      if (before.unavailable[surah] && !recording.unavailable[surah]) available.push(surah)
      if (!before.unavailable[surah] && recording.unavailable[surah]) unavailable.push(surah)
    }
    if (available.length || unavailable.length) console.log(`Changes ${key}: newly available [${available}], newly unavailable [${unavailable}]`)
  }
  console.log(`Recordings scanned: ${Object.keys(catalog).length}; no timing read: ${noRead}`)
  console.log(`Playable whole: ${whole}; split: ${split}; unavailable: ${Object.values(reasons).reduce((a, b) => a + b, 0)}`)
  console.log(`Unavailable by reason: ${JSON.stringify(reasons)}`)
  for (const [read, surah] of [[87, 27], [232, 14]] as const) {
    const matches = Object.entries(catalog).filter(([, r]) => r.timingReadId === read)
    console.log(`Cross-check read ${read} s${surah}: ${matches.length ? matches.map(([key, r]) => `${key}=${r.unavailable[surah] ?? (r.split[surah] ? 'split' : 'whole')}`).join(', ') : 'not scanned'}`)
  }
  const minshawi = catalog['112:112']
  console.log(`Cross-check Minshawi 112:112 s9: ${minshawi ? minshawi.unavailable[9] ?? (minshawi.split[9] ? 'split' : 'whole') : 'not scanned'}`)
}

async function main(): Promise<void> {
  const { only, out, report } = flags()
  const old = await previous(out)
  const reciters = filterReciters(await json('catalog', `${API}/reciters?language=ar`))
  if (!reciters.length) throw new Error('Empty reciter catalog; refusing to replace the shipped file')
  // A partial availability audit must not replace the full player catalog.
  const surahs = only ? null : readSurahs(await json('catalog', `${API}/suwar?language=ar`))
  if (surahs && surahs.length !== 114) throw new Error('Incomplete surah catalog; refusing to replace the shipped files')
  const reads = await json('catalog', `${API}/ayat_timing/reads`)
  const rows = Array.isArray(reads) ? reads : (reads as { reads?: unknown } | null)?.reads
  if (!Array.isArray(rows) || !rows.length) throw new Error('Empty or invalid timing-read catalog; refusing to generate no-timing results')
  if (only) for (const key of only) if (!reciters.some(r => r.key === key)) throw new Error(`Unknown recording: ${key}`)
  // An implausible share of the shipped recordings missing means a broken answer, not real removals.
  if (!only && old) {
    const shipped = Object.keys(old.catalog), live = reciters.map(r => r.key)
    if (tooManyDisappeared(shipped, live)) throw new Error(`${disappeared(shipped, live).length} of ${shipped.length} shipped recordings are missing from the live catalog (limit ${MAX_DISAPPEARED_SHARE * 100}%). Refusing to write.`)
  }
  const selected = reciters.filter(r => !only || only.has(r.key))
  if (only && out === DEFAULT_OUT && reciters.some(r => !only.has(r.key) && !old?.catalog[r.key])) throw new Error('A partial first run cannot replace the shipped catalog. Use --out /tmp/quran-support.ts, or run without --only.')
  const probes = new Map(selected.map(r => [r.key, {} as Record<number, SurahProbe>]))
  const readIds = new Map(selected.map(r => [r.key, timingRead(reads, r.server)]))
  const jobs = selected.flatMap(reciter => Array.from({ length: 114 }, (_, i) => ({ reciter, surah: i + 1 })))
  type Job = (typeof jobs)[number]
  let done = 0, headFailures = 0, timingFailures = 0, prefixFailures = 0, unknownDurations = 0
  // Every request of one probe that failed after its own retries: which one, and its last HTTP status.
  type Failure = { kind: FailureKind; status: number | null }
  async function probeSurah({ reciter, surah }: Job): Promise<{ probe: SurahProbe; failures: Failure[] }> {
    const url = audioUrl(reciter, surah), probe: SurahProbe = { sizeBytes: null }, failures: Failure[] = []
    try { probe.sizeBytes = await head(url) }
    catch (error) { headFailures++; failures.push({ kind: 'head', status: statusOf(error) }); console.warn(message(error)) }
    const readId = readIds.get(reciter.key)!
    if (probe.sizeBytes !== null && probe.sizeBytes >= AUDIO_LIMIT_BYTES && readId !== null) {
      try { probe.timings = await json('timings', `${API}/ayat_timing?surah=${surah}&read=${readId}`) }
      catch (error) { timingFailures++; failures.push({ kind: 'timings', status: statusOf(error) }); console.warn(message(error)) }
      try { probe.durationMs = await duration(url, probe.sizeBytes) }
      catch (error) { prefixFailures++; failures.push({ kind: 'prefix', status: statusOf(error) }); probe.durationMs = null; console.warn(message(error)) }
      if (probe.durationMs === null) unknownDurations++
    }
    return { probe, failures }
  }
  async function pool(items: Job[], work: (job: Job) => Promise<void>, halt: () => boolean = () => false): Promise<void> {
    let cursor = 0
    await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
      for (;;) {
        const job = items[cursor++]
        if (!job || halt()) return
        await work(job)
      }
    }))
  }
  // A full run never lets a failure that is not a 404/410 become `unreachable`: the probe waits for
  // extra rounds after the scan. A partial --only audit keeps the single pass and reports as before.
  const deferred = new Map<Job, Failure[]>()
  console.log(`Checking ${selected.length} recordings × 114 surahs (${jobs.length} HEAD probes); concurrency ${CONCURRENCY}.`)
  const progress = setInterval(() => console.log(`Progress ${done}/${jobs.length}; HEAD failures ${headFailures}; requests ${requests.catalog + requests.head + requests.timings + requests.prefix}`), 20000)
  try {
    await pool(jobs, async job => {
      const { probe, failures } = await probeSurah(job)
      probes.get(job.reciter.key)![job.surah] = probe
      if (!only && settleProbe(failures.map(f => f.status)) === 'retry') deferred.set(job, failures)
      done++
    }, () => deferred.size > MAX_DEFERRED)
    const first = afterFirstPass(deferred.size)
    if (first === 'abort') throw new Error(`More than ${MAX_DEFERRED} probes failed for reasons other than 404/410: the source looks down. Nothing was written.`)
    // Each round asks the probes that still fail again, after a pause that doubles.
    for (let round = 0; deferred.size; round++) {
      const wait = nextPause(round, Date.now() - started)
      if (wait === null) { console.log(`No more rounds (round ${round + 1} is past the limit or the deadline); ${deferred.size} probes still fail.`); break }
      console.log(`${deferred.size} probes failed without a 404/410; round ${round + 1}: asking them again in ${wait / 1000}s.`)
      await pause(wait)
      await pool([...deferred.keys()], async job => {
        const { probe, failures } = await probeSurah(job)
        probes.get(job.reciter.key)![job.surah] = probe
        if (settleProbe(failures.map(f => f.status)) === 'retry') deferred.set(job, failures)
        else deferred.delete(job)
      })
    }
    console.log(deferred.size ? `${deferred.size} probes still fail after the extra rounds.` : 'The extra rounds settled every probe.')
  } finally { clearInterval(progress) }
  // What still fails: a HEAD that never answered says nothing about the file, so nothing is written. When the
  // file answered but its timing data (or prefix) did not, the surah falls back (applyFallbacks).
  const stuck = [...deferred.entries()]
  const headFailing = stuck.filter(([, failures]) => failures.some(f => f.kind === 'head'))
  const fallbackJobs = stuck.filter(([, failures]) => !failures.some(f => f.kind === 'head')).map(([job]) => job)
  const verdict = afterRetryRounds(headFailing.length, fallbackJobs.length)
  if (verdict === 'abort-head') throw new Error(`${headFailing.length} probes still fail their HEAD request after the extra rounds (${headFailing.slice(0, 10).map(([job]) => `${job.reciter.key} surah ${job.surah}`).join(', ')}${headFailing.length > 10 ? ', …' : ''}). This is not a 404/410, so it is not recorded as unreachable. Nothing was written.`)
  if (verdict === 'abort-many') throw new Error(`${fallbackJobs.length} probes (more than ${MAX_FALLBACKS}) still fail to get their timing data after the extra rounds: the source looks down. Nothing was written.`)
  const scanned: Record<string, RecordingSupport> = Object.fromEntries(selected.map(r => [r.key, classifyRecording(r, readIds.get(r.key)!, probes.get(r.key)!)]))
  const fallbacks: Fallback[] = []
  for (const key of new Set(fallbackJobs.map(job => job.reciter.key))) {
    const result = applyFallbacks(key, scanned[key]!, old?.catalog[key], fallbackJobs.filter(job => job.reciter.key === key).map(job => job.surah))
    scanned[key] = result.support
    fallbacks.push(...result.fallbacks)
  }
  for (const f of fallbacks) console.log(`Fallback ${f.kept ? 'kept the earlier result' : 'left out as timing-error'}: ${f.key} surah ${f.surah}`)
  if (report) await writeFile(report, fallbackReport(fallbacks), 'utf8')
  summary(scanned, old?.catalog)
  console.log(`Failed timing requests: ${timingFailures}; failed prefixes: ${prefixFailures}; unknown CBR durations: ${unknownDurations}`)
  if (!only && old) for (const key of Object.keys(old.catalog).sort()) if (!scanned[key]) console.log(`Removed recording: ${key}`)
  const catalog = only ? { ...old?.catalog, ...scanned } : scanned
  const partial = reciters.some(r => !catalog[r.key])
  const text = generated(catalog, out, partial)
  await writeGenerated(out, text)
  if (surahs) {
    const catalogOut = resolve(dirname(out), 'catalog-data.ts')
    await writeGenerated(catalogOut, generatedCatalog(reciters, surahs, catalogOut))
    console.log(`Player catalog: ${reciters.length} recordings; ${surahs.length} surahs.`)
  } else console.log('Partial --only run: catalog-data.ts left untouched.')
}

try { await main() }
catch (error) { console.error(message(error)); process.exitCode = 1 }
finally {
  console.log(`Elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s; request attempts: ${requests.catalog + requests.head + requests.timings + requests.prefix}; ${JSON.stringify(requests)} (fetch follows redirects).`)
}
