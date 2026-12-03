// The call that opens a thikr turn inside a pray's countdown window.
// Pure; the pray name and digits come from the shared pray helpers (src/shared/pray).

import type { SalahWindow } from '../../../types'
import { arabicDigits } from '../../shared/pray/line.ts'
import { arabicName } from '../../shared/pray/names.ts'
import { CALL_TO_PRAY } from './phrases.ts'
import { durationOf, type Speed } from './rotation.ts'

const MINUTE_MS = 60_000

// `حَيَّ عَلَى الصَّلَاةِ · العصر بعد ١٠ د`: whole minutes left (rounded up, at least 1).
export const callText = (window: SalahWindow, now: number): string => {
  const minutes = Math.max(1, Math.ceil((window.at - now) / MINUTE_MS))

  return `${CALL_TO_PRAY} · ${arabicName(window.pray, window.at)} بعد ${arabicDigits(String(minutes))} د`
}

// The window a turn starting at `now` opens with: one still ahead, else none.
export const openWindow = (window: SalahWindow | null, now: number): SalahWindow | undefined =>
  window && window.at > now ? window : undefined

// A turn's call: the window it opened in and when it stops, which is its reading
// time or the prayer time, whichever comes first. Fixed when the turn starts.
export type Call = { window: SalahWindow; endsAt: number }

export const callFor = (window: SalahWindow | null, now: number, speed: Speed): Call | undefined => {
  const open = openWindow(window, now)

  return open && { window: open, endsAt: Math.min(now + durationOf(callText(open, now), speed), open.at) }
}
