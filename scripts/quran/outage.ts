// Developer tool only: Node 24. Pure decisions that keep a source outage out of the shipped data.
// No Node APIs here, so the tests import it directly. See docs/features/quran/quran-catalog.md.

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

// How long the single extra pass waits before it starts.
export const RETRY_PAUSE_MS = 60_000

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

// After the extra pass: any probe that still fails means no file is written.
export const afterRetryPass = (stillFailing: number): 'write' | 'abort' => stillFailing === 0 ? 'write' : 'abort'

export const disappeared = (shipped: readonly string[], live: readonly string[]): string[] => {
  const now = new Set(live)
  return shipped.filter(key => !now.has(key))
}

// True when an implausible share of the shipped recordings is gone. With nothing shipped yet
// (a first run) there is nothing to lose.
export const tooManyDisappeared = (shipped: readonly string[], live: readonly string[]): boolean =>
  shipped.length > 0 && disappeared(shipped, live).length > shipped.length * MAX_DISAPPEARED_SHARE
