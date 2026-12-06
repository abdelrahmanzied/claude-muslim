// Developer tool only: Node 24. Pure decisions that keep a source outage out of the shipped data.
// No Node APIs here, so the tests import it directly. See docs/features/quran/quran-catalog.md.
import type { RecordingSupport } from '../../plugin/src/features/quran/support.ts'

// Only these HTTP statuses mean "the server says this file is gone". Everything else that fails
// (timeouts, resets, 5xx, 429, 403, a missing content-length) says nothing about the file itself.
export const GONE_STATUSES: readonly number[] = [404, 410]

// A full run refuses to write when more than this share of the shipped recordings is missing from
// the live catalog. Real removals are a handful out of ~150; a bigger drop means a broken or
// partial API answer, not a real change. 10% is 15 recordings today.
export const MAX_DISAPPEARED_SHARE = 0.1

// If more probes than this still failed after their own retries, the source is down: stop the
// scan instead of spending hours on timeouts. A normal run defers a few at most.
export const MAX_DEFERRED = 300

// The extra rounds after the scan: each one asks the still-failing probes again after a pause that
// doubles (1, 2, 4, 8 minutes). A round that would start past the deadline (measured from the start
// of the run) is skipped, so a run stays far inside the workflow's timeout.
export const RETRY_PAUSES_MS: readonly number[] = [60_000, 120_000, 240_000, 480_000]
export const RETRY_DEADLINE_MS = 60 * 60_000

// The pause before extra round `round` (0 for the first), or null when no round is left or it would
// start after the deadline.
export function nextPause(round: number, elapsedMs: number): number | null {
  const pause = RETRY_PAUSES_MS[round]
  return pause === undefined || elapsedMs + pause > RETRY_DEADLINE_MS ? null : pause
}

// Probes whose timing data (or duration prefix) still fails after every round, while the file itself
// answered, fall back (see applyFallbacks). More than this is not a hiccup but an API outage.
export const MAX_FALLBACKS = 50

export const isGone = (status: number | null): boolean => status !== null && GONE_STATUSES.includes(status)

// What one probe's failed requests (each one's last HTTP status, null when there was none) mean:
//   ok    no request failed
//   gone  every failure is a definitive 404/410: the result stands (unreachable, or no timing)
//   retry some failure says nothing about the file: ask again at the end of the scan
export function settleProbe(failures: readonly (number | null)[]): 'ok' | 'gone' | 'retry' {
  if (!failures.length) return 'ok'
  return failures.every(isGone) ? 'gone' : 'retry'
}

// After the first pass: 0 deferred probes writes; a few get the extra pass; too many is an outage.
export function afterFirstPass(deferred: number): 'write' | 'retry' | 'abort' {
  if (deferred === 0) return 'write'
  return deferred > MAX_DEFERRED ? 'abort' : 'retry'
}

export type FailureKind = 'head' | 'timings' | 'prefix'

// After the last extra round, `headFailing` probes still cannot say anything about their file (the
// HEAD fails without a 404/410): nothing is written. `otherFailing` probes got their HEAD but not their
// timing data or prefix: they fall back, unless there are too many.
export function afterRetryRounds(headFailing: number, otherFailing: number): 'write' | 'abort-head' | 'abort-many' {
  if (headFailing > 0) return 'abort-head'
  return otherFailing > MAX_FALLBACKS ? 'abort-many' : 'write'
}

export type Fallback = { key: string; surah: number; kept: boolean }

// A surah whose timing data cannot be fetched after every round. The old verdict stands when the
// shipped data had one for it (split or unavailable): a surah that played keeps playing, and one that
// does not stays out. Without one (a new recording or surah, or one that was whole and has grown past
// the limit) there is no reference, so it is left out as `timing-error` rather than guessed.
export function applyFallbacks(key: string, scanned: RecordingSupport, old: RecordingSupport | undefined, surahs: readonly number[]): { support: RecordingSupport; fallbacks: Fallback[] } {
  const split = { ...scanned.split }, unavailable = { ...scanned.unavailable }
  const fallbacks: Fallback[] = []
  for (const surah of surahs) {
    delete split[surah]; delete unavailable[surah]
    const sizeBytes = old?.split[surah], reason = old?.unavailable[surah]
    if (sizeBytes !== undefined) split[surah] = sizeBytes
    else if (reason !== undefined) unavailable[surah] = reason
    else unavailable[surah] = 'timing-error'
    fallbacks.push({ key, surah, kept: sizeBytes !== undefined || reason !== undefined })
  }
  return { support: { ...scanned, split, unavailable }, fallbacks }
}

// The markdown list for the pull request and the run summary. Keys and surah numbers only: nothing
// from the API is printed, so nothing needs escaping.
export function fallbackReport(fallbacks: readonly Fallback[]): string {
  if (!fallbacks.length) return ''
  const line = (f: Fallback) => `- \`${f.key}\` surah ${f.surah}`
  const kept = fallbacks.filter(f => f.kept), left = fallbacks.filter(f => !f.kept)
  const parts = ['### MP3Quran timing data failed during this check', '']
  if (kept.length) parts.push(`Their last known result was kept (${kept.length}):`, '', ...kept.map(line), '')
  if (left.length) parts.push(`No earlier result exists, so they are left out as \`timing-error\` until the next check (${left.length}):`, '', ...left.map(line), '')
  return parts.join('\n')
}

export const disappeared = (shipped: readonly string[], live: readonly string[]): string[] => {
  const now = new Set(live)
  return shipped.filter(key => !now.has(key))
}

// True when an implausible share of the shipped recordings is gone. With nothing shipped yet
// (a first run) there is nothing to lose.
export const tooManyDisappeared = (shipped: readonly string[], live: readonly string[]): boolean =>
  shipped.length > 0 && disappeared(shipped, live).length > shipped.length * MAX_DISAPPEARED_SHARE
