// Run with: npm run test:scripts (Node 24). The outage rule is pure, so it is tested without a network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { RecordingSupport } from '../../plugin/src/features/quran/support.ts'
import { MAX_DEFERRED, MAX_DISAPPEARED_SHARE, MAX_FALLBACKS, RETRY_DEADLINE_MS, RETRY_PAUSES_MS, afterFirstPass, afterRetryRounds, applyFallbacks, disappeared, fallbackReport, isGone, nextPause, settleProbe, tooManyDisappeared } from './outage.ts'

const keys = (n: number, from = 1): string[] => Array.from({ length: n }, (_, i) => `${from + i}:${from + i}`)

test('only 404 and 410 say a file is gone', () => {
  assert.equal(isGone(404), true)
  assert.equal(isGone(410), true)
  for (const status of [null, 200, 301, 400, 401, 403, 408, 429, 500, 502, 503, 504]) assert.equal(isGone(status), false, String(status))
})

test('a probe is settled only by 404/410 or by no failure', () => {
  assert.equal(settleProbe([]), 'ok')
  assert.equal(settleProbe([404]), 'gone')
  assert.equal(settleProbe([410, 404]), 'gone')
  assert.equal(settleProbe([503]), 'retry')
  assert.equal(settleProbe([null]), 'retry')
  assert.equal(settleProbe([404, 500]), 'retry')
  assert.equal(settleProbe([null, 404]), 'retry')
})

test('the extra pass: nothing deferred writes, a few retry, an outage aborts', () => {
  assert.equal(afterFirstPass(0), 'write')
  assert.equal(afterFirstPass(1), 'retry')
  assert.equal(afterFirstPass(MAX_DEFERRED), 'retry')
  assert.equal(afterFirstPass(MAX_DEFERRED + 1), 'abort')
})

test('the extra rounds wait twice as long each time and stop at the deadline', () => {
  assert.deepEqual(RETRY_PAUSES_MS, [60_000, 120_000, 240_000, 480_000])
  assert.deepEqual([0, 1, 2, 3].map(round => nextPause(round, 0)), [60_000, 120_000, 240_000, 480_000])
  assert.equal(nextPause(4, 0), null)
  assert.equal(nextPause(0, RETRY_DEADLINE_MS - 60_000), 60_000)
  assert.equal(nextPause(0, RETRY_DEADLINE_MS - 59_999), null)
  assert.equal(nextPause(3, RETRY_DEADLINE_MS - 100_000), null)
})

test('after the rounds: a HEAD that never answers writes nothing; missing timing data falls back', () => {
  assert.equal(afterRetryRounds(0, 0), 'write')
  assert.equal(afterRetryRounds(0, 1), 'write')
  assert.equal(afterRetryRounds(0, MAX_FALLBACKS), 'write')
  assert.equal(afterRetryRounds(0, MAX_FALLBACKS + 1), 'abort-many')
  assert.equal(afterRetryRounds(1, 0), 'abort-head')
  assert.equal(afterRetryRounds(1, 5), 'abort-head')
})

const support = (split: Record<number, number>, unavailable: RecordingSupport['unavailable']): RecordingSupport => ({ name: 'x', server: 'https://s', timingReadId: 7, split, unavailable })

test('a surah that played keeps its earlier result when its timing data fails now', () => {
  const old = support({ 10: 90_000_000 }, { 11: 'clip-too-big' })
  // What the new scan made of those two surahs without timing data.
  const scanned = support({ 2: 80_000_000 }, { 10: 'timing-error', 11: 'timing-error' })
  const { support: result, fallbacks } = applyFallbacks('1:1', scanned, old, [10, 11])
  assert.deepEqual(result.split, { 2: 80_000_000, 10: 90_000_000 })
  assert.deepEqual(result.unavailable, { 11: 'clip-too-big' })
  assert.deepEqual(fallbacks, [{ key: '1:1', surah: 10, kept: true }, { key: '1:1', surah: 11, kept: true }])
  assert.deepEqual(scanned.unavailable, { 10: 'timing-error', 11: 'timing-error' }, 'the input is not changed')
})

test('a surah with no earlier result is left out, never guessed', () => {
  const old = support({}, {})
  const scanned = support({}, {})
  for (const before of [old, undefined]) {
    const { support: result, fallbacks } = applyFallbacks('9:9', scanned, before, [10])
    assert.deepEqual(result.split, {})
    assert.deepEqual(result.unavailable, { 10: 'timing-error' })
    assert.deepEqual(fallbacks, [{ key: '9:9', surah: 10, kept: false }])
  }
})

test('the report names only keys and surah numbers, kept ones apart from left-out ones', () => {
  assert.equal(fallbackReport([]), '')
  const text = fallbackReport([{ key: '1:1', surah: 10, kept: true }, { key: '2:2', surah: 5, kept: false }])
  assert.match(text, /MP3Quran timing data failed/)
  assert.match(text, /kept \(1\):\n\n- `1:1` surah 10/)
  assert.match(text, /left out as `timing-error`[^\n]*\(1\):\n\n- `2:2` surah 5/)
})

test('a few removed recordings are real; an implausible share is not', () => {
  const shipped = keys(155)
  const limit = Math.floor(155 * MAX_DISAPPEARED_SHARE)
  assert.equal(limit, 15)
  assert.equal(tooManyDisappeared(shipped, shipped), false)
  assert.equal(tooManyDisappeared(shipped, shipped.slice(3)), false)
  assert.equal(tooManyDisappeared(shipped, shipped.slice(limit)), false)
  assert.equal(tooManyDisappeared(shipped, shipped.slice(limit + 1)), true)
  assert.equal(tooManyDisappeared(shipped, []), true)
})

test('new recordings never count as lost, and a first run has nothing to lose', () => {
  assert.deepEqual(disappeared(['1:1', '2:2'], ['2:2', '3:3']), ['1:1'])
  assert.equal(tooManyDisappeared(keys(10), [...keys(10), ...keys(50, 100)]), false)
  assert.equal(tooManyDisappeared([], []), false)
  assert.equal(tooManyDisappeared([], keys(5)), false)
})
