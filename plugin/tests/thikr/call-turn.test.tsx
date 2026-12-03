import type { On } from 'claude-code'
import { expect, mock, test, type Engine } from 'claude-code/testing'

import type { SalahWindow } from '../../types'
import { callText } from '../../src/features/thikr/call.ts'
import { durationOf } from '../../src/features/thikr/rotation.ts'
import { SALAWAT, STARTING, THINKING } from '../../src/features/thikr/phrases.ts'
import { stripTashkeel } from '../../src/shared/arabic/visual.ts'
import { NO_ADJUST, timesOn } from '../../src/features/salah/times.ts'
import { ATHKAR_QUIET } from '../fixtures/config.ts'

const SURFACES = ['terminal', 'desktop'] as const
type Surface = (typeof SURFACES)[number]
type Mode = 'requesting' | 'thinking'

const MINUTE = 60_000
const NOW = Date.parse('2026-10-10T12:00:00Z')
const ASR: SalahWindow = { pray: 'asr', at: NOW + 10 * MINUTE }
const CALL = callText(ASR, NOW)
const CALL_MS = durationOf(CALL, 'auto')

const spinner = (surface: Surface, mode: Mode) => ({
  surface, component: 'Spinner' as const, requestId: 'main',
  props: { word: 'Sauteing', message: null, suffix: '…', mode },
})
// The terminal always strips tashkeel; the desktop shows the phrase as authored.
const shown = (surface: Surface, text: string) => (surface === 'terminal' ? stripTashkeel(text) : text)

// The engine's own turn start, the words the spinner draws, and the redraws asked for.
// `window` seeds what salah would publish; `undefined` leaves it to salah itself.
const setup = async ($: Engine, on: On, window: SalahWindow | null | undefined, now = NOW) => {
  mock.store(on, { salahSetupLater: true, arabicTerminals: { unknown: 'plain' } })
  mock.env(on, {})
  const clock = mock.clock(on, { now })
  on('turn.start', async (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', async (_$, e) => ({ text: e.answer }))
  const words: string[] = []
  on('ui.render', { component: 'Spinner' }, async ($, e) => {
    words.push(e.props.word)
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.word}</Text>
  })
  const invalidations = { count: 0 }
  on('ui.invalidate', async () => { invalidations.count++; return { value: undefined } })
  const seeded = { window }
  on('state.get', { plugin: 'muslim', key: 'salahWindow' }, async (_$, e, next) => {
    const actual = await next(e)

    return seeded.window === undefined ? actual : { value: { value: seeded.window, version: actual.value?.version ?? 0 } }
  })
  const setWindow = (to: SalahWindow | null) => { seeded.window = to }
  const draw = async (surface: Surface, mode: Mode = 'requesting') => {
    await $.ui.render(spinner(surface, mode))

    return words[words.length - 1]
  }
  const start = (id: string, agentId?: string) => $.turn.start({ text: 'hi', turnId: id, ...(agentId ? { agentId } : {}) })

  return { clock, draw, start, words, invalidations, setWindow }
}

for (const surface of SURFACES) {
  test(`${surface}: a turn ten minutes before Asr opens with the call, then the usual starting phrases from their beginning`, async ($, on) => {
    const { clock, draw, start } = await setup($, on, ASR)
    await start('t')
    expect(await draw(surface)).toBe(shown(surface, 'حَيَّ عَلَى الصَّلَاةِ · العصر بعد ١٠ د'))
    await clock.advance(CALL_MS - 1)
    expect(await draw(surface)).toBe(shown(surface, 'حَيَّ عَلَى الصَّلَاةِ · العصر بعد ١٠ د'))

    // The call used none of the starting phrase's time: it plays whole, then the next follows.
    await clock.advance(1)
    const first = await draw(surface)
    const index = STARTING.findIndex(text => shown(surface, text) === first)
    expect(index).toBeGreaterThanOrEqual(0)
    const stays = durationOf(STARTING[index]!, 'auto')
    await clock.advance(stays - 1)
    expect(await draw(surface)).toBe(first)
    await clock.advance(1)
    expect(await draw(surface)).toBe(shown(surface, STARTING[(index + 1) % STARTING.length]!))
  })

  test(`${surface}: with no window, a past deadline or a stale window the usual phrases play`, async ($, on) => {
    const { draw, start, words, setWindow } = await setup($, on, null)
    await start('none')
    expect(STARTING.map(text => shown(surface, text))).toContain(await draw(surface))
    setWindow({ pray: 'asr', at: NOW - 1000 })
    await start('past')
    expect(STARTING.map(text => shown(surface, text))).toContain(await draw(surface))
    setWindow({ pray: 'asr', at: NOW })
    await start('at')
    expect(STARTING.map(text => shown(surface, text))).toContain(await draw(surface))
    expect(words.some(word => word.includes(stripTashkeel('حَيَّ')))).toBe(false)
  })

  test(`${surface}: moving on from starting ends the call for the turn`, async ($, on) => {
    const { clock, draw, start } = await setup($, on, ASR)
    await start('t')
    expect(await draw(surface)).toBe(shown(surface, CALL))
    await clock.advance(1000)
    expect(await draw(surface, 'thinking')).toBe(shown(surface, THINKING[0]!))
    // Back to requesting inside the call's time: the call does not return.
    expect(await draw(surface, 'requesting')).toBe(shown(surface, THINKING[0]!))
  })

  test(`${surface}: the prayer time arriving stops the call`, async ($, on) => {
    const { clock, draw, start } = await setup($, on, { pray: 'asr', at: NOW + 2000 })
    await start('t')
    expect(await draw(surface)).toBe(shown(surface, callText({ pray: 'asr', at: NOW + 2000 }, NOW)))
    await clock.advance(2000)
    expect(STARTING.map(text => shown(surface, text))).toContain(await draw(surface))
  })
}

test('the minutes are worked out when drawn', { options: { thikrSpeed: '60' } }, async ($, on) => {
  const window = { pray: 'maghrib' as const, at: NOW + 150_000 }
  const { clock, draw, start } = await setup($, on, window)
  await start('t')
  expect(await draw('desktop')).toBe('حَيَّ عَلَى الصَّلَاةِ · المغرب بعد ٣ د')
  await clock.advance(40_000)
  expect(await draw('desktop')).toBe('حَيَّ عَلَى الصَّلَاةِ · المغرب بعد ٢ د')
})

test('a fixed speed gives the call its seconds', { options: { thikrSpeed: '3' } }, async ($, on) => {
  const { clock, draw, start } = await setup($, on, ASR)
  await start('t')
  await clock.advance(2999)
  expect(await draw('terminal')).toBe(stripTashkeel(CALL))
  await clock.advance(1)
  expect(STARTING.map(text => stripTashkeel(text))).toContain(await draw('terminal'))
})

test('a subagent turn neither brings the call nor resets it', async ($, on) => {
  const { clock, draw, start, setWindow } = await setup($, on, null)
  await start('main')
  setWindow(ASR)
  await start('child', 'agent')
  expect(STARTING.map(text => stripTashkeel(text))).toContain(await draw('terminal'))
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer', turnId: 'child', agentId: 'agent' } as never)
  expect(STARTING.map(text => stripTashkeel(text))).toContain(await draw('terminal'))

  // A main turn with the call: a child's start in the middle leaves it as it was.
  await start('main2')
  await clock.advance(1000)
  await draw('terminal')
  await start('child2', 'agent')
  setWindow(null)
  expect(await draw('terminal')).toBe(stripTashkeel(callText(ASR, NOW + 1000)))
  await clock.advance(CALL_MS - 1000)
  expect(STARTING.map(text => stripTashkeel(text))).toContain(await draw('terminal'))
})

for (const [name, options, still] of [
  ['salawat mode', { thikrMode: 'salawat' }, stripTashkeel(SALAWAT[0]!)],
  ['istighfar mode', { thikrMode: 'istighfar' }, stripTashkeel('أَسْتَغْفِرُ اللَّهَ')],
] as const) {
  test(`${name}: the call opens the turn, then the still phrase holds, with one redraw when it ends`, { options }, async ($, on) => {
    const { clock, draw, start, invalidations } = await setup($, on, ASR)
    await start('t')
    expect(await draw('terminal')).toBe(stripTashkeel(CALL))
    await clock.advance(CALL_MS - 1)
    expect(invalidations.count).toBe(0)
    expect(await draw('terminal')).toBe(stripTashkeel(CALL))
    await clock.advance(1)
    expect(invalidations.count).toBe(1)
    expect(await draw('terminal')).toBe(still)
    await clock.advance(60_000)
    expect(invalidations.count).toBe(1)
    expect(await draw('terminal')).toBe(still)
  })

  test(`${name}: the redraw is cancelled when the turn completes and at the next turn start`, { options }, async ($, on) => {
    const { clock, start, invalidations, setWindow } = await setup($, on, ASR)
    await start('t')
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer', turnId: 't' } as never)
    await clock.advance(CALL_MS + 1000)
    expect(invalidations.count).toBe(0)

    await start('t2')
    setWindow(null)
    await start('t3')
    await clock.advance(CALL_MS + 1000)
    expect(invalidations.count).toBe(0)
  })
}

test('Friday: the call names the Dhuhr slot al-Jumu\'ah', async ($, on) => {
  const friday = Date.parse('2026-10-09T10:00:00Z')
  const window: SalahWindow = { pray: 'dhuhr', at: friday + 10 * MINUTE }
  const { draw, start } = await setup($, on, window, friday)
  await start('t')
  expect(await draw('terminal')).toBe(stripTashkeel('حَيَّ عَلَى الصَّلَاةِ · الجمعة بعد ١٠ د'))
})

test('salah\'s real window opens the turn, from a saved place', { options: { salahPlace: 'Munich, Germany; 48.1372, 11.5755; Europe/Berlin; DE', salahAthan: false, ...ATHKAR_QUIET } }, async ($, on) => {
  const times = timesOn({ latitude: 48.1372, longitude: 11.5755, timeZone: 'Europe/Berlin' }, 'mwl', NO_ADJUST, NOW)
  const { clock, draw, start } = await setup($, on, undefined, times.asr - 10 * MINUTE)
  on('ui.render', { component: 'AbovePrompt' }, async ($, e) => { const { Box } = $.ui.resolve(e); return <Box /> })
  const band = await $.ui.mount({ plugin: 'muslim', surface: 'terminal', component: 'AbovePrompt', requestId: 'band', props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 100, scroll: { offset: 0, bodyRows: 20 }, view: {} } })
  await clock.advance(0)
  await start('t')
  expect(await draw('terminal')).toBe(stripTashkeel('حَيَّ عَلَى الصَّلَاةِ · العصر بعد ١٠ د'))
  await band.unmount()
})
