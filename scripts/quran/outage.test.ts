// Run with: npm run test:scripts (Node 24). The outage rule is pure, so it is tested without a network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_DEFERRED, MAX_DISAPPEARED_SHARE, afterFirstPass, afterRetryPass, disappeared, isGone, settleProbe, tooManyDisappeared } from './outage.ts'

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

test('one probe that still fails after the extra pass writes nothing', () => {
  assert.equal(afterRetryPass(0), 'write')
  assert.equal(afterRetryPass(1), 'abort')
  assert.equal(afterRetryPass(40), 'abort')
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
