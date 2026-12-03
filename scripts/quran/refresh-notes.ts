// Developer tool only: Node 24. Pure functions, no Node APIs: they compare the shipped Quran data
// before and after a refresh and write the CHANGELOG bullet and the pull request body.
// The numbers come from the data; the sentences are fixed templates. Names that come from the
// remote API are escaped (markdown, HTML) and @ mentions are neutralised before they are printed.
import type { Reciter, Surah } from '../../plugin/src/features/quran/catalog.ts'
import type { RecordingSupport, UnavailableReason } from '../../plugin/src/features/quran/support.ts'

export type Snapshot = {
  reciters: readonly Reciter[]
  surahs: readonly Surah[]
  support: Readonly<Record<string, RecordingSupport>>
}
export type RecordingSummary = {
  key: string
  label: string
  playable: number
  whole: number
  split: number
  unavailable: number
  reasons: Partial<Record<UnavailableReason, number>>
}
export type Changes = {
  total: number
  before: number
  added: RecordingSummary[]
  removed: { key: string; label: string }[]
  renamed: { key: string; from: string; to: string }[]
  moved: { key: string; label: string; from: string; to: string }[]
  availability: { key: string; label: string; available: number[]; unavailable: number[] }[]
  surahNames: number
  dataOnly: number
}

export const SURAHS = 114
// Longest list of names the CHANGELOG bullet spells out; the rest become "and N more".
export const LIST_CAP = 12
// Longest table (rows) and surah-number list (numbers) in the pull request body.
export const ROWS_CAP = 100
export const NUMBERS_CAP = 20
export const NAME_CAP = 80
const REASONS: readonly UnavailableReason[] = ['no-timing', 'timing-error', 'clip-too-big', 'unreachable']
const ZWSP = '\u200b'

// Text from the remote API, made safe to print in markdown and in GitHub: one line, no HTML or
// markdown syntax, and @name / #123 no longer mention or link anything.
export function escapeText(text: string): string {
  let clean = text.replace(/[\u0000-\u001f\u007f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim()
  const chars = Array.from(clean)
  if (chars.length > NAME_CAP) clean = chars.slice(0, NAME_CAP).join('').trimEnd() + '…'
  return clean.replace(/[\\`*_[\]<>&|~]/g, '\\$&').replace(/[@#]/g, mark => mark + ZWSP).replace(/:\/\//g, ':' + ZWSP + '//')
}

const plural = (n: number, one: string, many = one + 's'): string => `${n} ${n === 1 ? one : many}`
const quoted = (text: string): string => `«${escapeText(text)}»`

function capped(items: readonly string[], cap: number): string {
  if (items.length <= cap) return items.join(', ')
  return `${items.slice(0, cap).join(', ')} and ${items.length - cap} more`
}

function unavailableOf(support: RecordingSupport | undefined): Record<number, UnavailableReason | undefined> {
  return support?.unavailable ?? {}
}

export function summarize(key: string, label: string, support: RecordingSupport | undefined): RecordingSummary {
  const unavailable = unavailableOf(support)
  const reasons: Partial<Record<UnavailableReason, number>> = {}
  let missing = 0
  for (let surah = 1; surah <= SURAHS; surah++) {
    const reason = unavailable[surah]
    if (!reason) continue
    missing++
    reasons[reason] = (reasons[reason] ?? 0) + 1
  }
  const split = Object.keys(support?.split ?? {}).length
  return { key, label, playable: SURAHS - missing, whole: SURAHS - missing - split, split, unavailable: missing, reasons }
}

export function compare(old: Snapshot, next: Snapshot): Changes {
  const before = new Map(old.reciters.map(r => [r.key, r]))
  const now = new Map(next.reciters.map(r => [r.key, r]))
  const changes: Changes = { total: next.reciters.length, before: old.reciters.length, added: [], removed: [], renamed: [], moved: [], availability: [], surahNames: 0, dataOnly: 0 }
  for (const reciter of next.reciters) {
    if (!before.has(reciter.key)) changes.added.push(summarize(reciter.key, reciter.label, next.support[reciter.key]))
  }
  for (const reciter of old.reciters) {
    if (!now.has(reciter.key)) changes.removed.push({ key: reciter.key, label: reciter.label })
  }
  for (const reciter of next.reciters) {
    const was = before.get(reciter.key)
    if (!was) continue
    const renamed = was.label !== reciter.label || was.name !== reciter.name
    if (renamed) changes.renamed.push({ key: reciter.key, from: was.label, to: reciter.label })
    if (was.server !== reciter.server) changes.moved.push({ key: reciter.key, label: reciter.label, from: was.server, to: reciter.server })
    const oldSupport = old.support[reciter.key], newSupport = next.support[reciter.key]
    const oldGone = unavailableOf(oldSupport), newGone = unavailableOf(newSupport)
    const available: number[] = [], unavailable: number[] = []
    for (let surah = 1; surah <= SURAHS; surah++) {
      if (oldGone[surah] && !newGone[surah]) available.push(surah)
      if (!oldGone[surah] && newGone[surah]) unavailable.push(surah)
    }
    if (available.length || unavailable.length) changes.availability.push({ key: reciter.key, label: reciter.label, available, unavailable })
    else if (JSON.stringify(oldSupport) !== JSON.stringify(newSupport) && !renamed && was.server === reciter.server) changes.dataOnly++
  }
  const oldNames = new Map(old.surahs.map(s => [s.id, s.name]))
  changes.surahNames = next.surahs.filter(s => oldNames.get(s.id) !== s.name).length
  return changes
}

// One bullet for every refresh, because every refresh is released: recordings and surahs a user sees
// first; when only file details changed, it says that instead.
export function changelogEntry(changes: Changes): string {
  const parts: string[] = []
  if (changes.added.length) {
    parts.push(`${plural(changes.added.length, 'new recording')} (${changes.total} in all): ${capped(changes.added.map(r => quoted(r.label)), LIST_CAP)}.`)
  }
  if (changes.removed.length) {
    const n = changes.removed.length
    parts.push(`${plural(n, 'recording')} ${n === 1 ? 'was' : 'were'} removed: ${capped(changes.removed.map(r => quoted(r.label)), LIST_CAP)}.`)
  }
  if (changes.renamed.length) {
    const n = changes.renamed.length
    parts.push(`${plural(n, 'recording')} ${n === 1 ? 'was' : 'were'} renamed: ${capped(changes.renamed.map(r => `${quoted(r.from)} is now ${quoted(r.to)}`), LIST_CAP)}.`)
  }
  const became = changes.availability.filter(r => r.available.length), lost = changes.availability.filter(r => r.unavailable.length)
  const gained = became.reduce((sum, r) => sum + r.available.length, 0), dropped = lost.reduce((sum, r) => sum + r.unavailable.length, 0)
  const surahs: string[] = []
  if (gained) surahs.push(`${plural(gained, 'surah')} became available (in ${plural(became.length, 'recording')})`)
  if (dropped) surahs.push(`${plural(dropped, 'surah')} became unavailable (in ${plural(lost.length, 'recording')})`)
  if (surahs.length) parts.push(`Among the existing recordings, ${surahs.join(' and ')}.`)
  if (!parts.length) {
    const details = changes.dataOnly + changes.moved.length
    parts.push(details ? `updated audio file details for ${plural(details, 'recording')}; the list of recordings and surahs is the same.` : 'refreshed the reciter data; the list of recordings is the same.')
  }
  return `Quran: ${parts.join(' ')}`
}

const VERSION = /^## (\d+)\.(\d+)\.(\d+)\s*$/

// Puts the bullet in the top section when its version is not tagged yet. When the version is
// already tagged, opens a new top section for the next fix number (the right-most number + 1).
// `waiting` counts the notes that were already in the section: they are released with the refresh.
export function updateChangelog(text: string, entry: string, tags: readonly string[]): { text: string; version: string; opened: boolean; waiting: number } {
  const lines = text.split('\n')
  const start = lines.findIndex(line => line.startsWith('## '))
  const found = start < 0 ? null : VERSION.exec(lines[start]!)
  if (!found) throw new Error('CHANGELOG.md has no "## x.y.z" section to add the note to')
  const version = `${found[1]}.${found[2]}.${found[3]}`
  const bullet = `- ${entry}`
  if (tags.map(t => t.trim()).includes(`v${version}`)) {
    const next = `${found[1]}.${found[2]}.${Number(found[3]) + 1}`
    lines.splice(start, 0, `## ${next}`, '', bullet, '')
    return { text: lines.join('\n'), version: next, opened: true, waiting: 0 }
  }
  let end = lines.findIndex((line, i) => i > start && line.startsWith('## '))
  if (end < 0) end = lines.length
  const waiting = lines.slice(start, end).filter(line => line.startsWith('- ')).length
  const sub = lines.findIndex((line, i) => i > start && i < end && line.startsWith('### '))
  let at = sub >= 0 ? sub : end
  while (at - 1 > start && lines[at - 1]!.trim() === '') at--
  lines.splice(at, 0, ...(at - 1 === start ? ['', bullet] : [bullet]))
  return { text: lines.join('\n'), version, opened: false, waiting }
}

// Sets the version in plugin.json (`"version": "x"`) or constants.ts (`VERSION = 'x'`) and leaves every
// other byte alone. Anything but exactly one match is an error: a half-set version must not be released.
export function setVersion(text: string, version: string): string {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Not a version: ${version}`)
  const field = /("version": "|\bVERSION = ')\d+\.\d+\.\d+(?=["'])/g
  if (text.match(field)?.length !== 1) throw new Error('Expected exactly one version to set')
  return text.replace(field, (_, before: string) => before + version)
}

const cell = (text: string): string => escapeText(text)
const key = (value: string): string => /^[0-9]+:[0-9]+$/.test(value) ? `\`${value}\`` : escapeText(value)

function numbers(list: readonly number[]): string {
  if (!list.length) return '–'
  return list.length > NUMBERS_CAP ? `${list.slice(0, NUMBERS_CAP).join(', ')} and ${list.length - NUMBERS_CAP} more` : list.join(', ')
}
const reasonText = (reasons: Partial<Record<UnavailableReason, number>>): string =>
  REASONS.filter(r => reasons[r]).map(r => `${r} ${reasons[r]}`).join(', ')

function table(head: string[], rows: string[][]): string[] {
  const shown = rows.slice(0, ROWS_CAP)
  const lines = [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...shown.map(r => `| ${r.join(' | ')} |`)]
  if (rows.length > shown.length) lines.push('', `…and ${plural(rows.length - shown.length, 'more row')}; the diff has all of them.`)
  return lines
}

export type BodyContext = { issue: number; version: string; opened: boolean; waiting: number }

// Follows .github/pull_request_template.md: "Refs #n" instead of "Closes #n", "What changed", the checklist.
export function pullRequestBody(changes: Changes, context: BodyContext): string {
  const out: string[] = [`Refs #${context.issue}`, '', '## What changed', '']
  out.push('The weekly refresh of the Quran reciter data from MP3Quran found changes. `scripts/quran/support.ts` rewrote `plugin/src/features/quran/catalog-data.ts` and `plugin/src/features/quran/reciter-support.ts`.', '')
  out.push(`**Merging this releases ${context.version}**: \`.github/workflows/quran-release.yml\` then tags \`v${context.version}\` and publishes the GitHub release by itself.${context.waiting ? ` That release also ships the ${plural(context.waiting, 'note')} already waiting under ${context.version} in CHANGELOG.md.` : ''}`, '')
  out.push(`Recordings: ${changes.total} now, ${changes.before} before.`, '')
  if (changes.added.length) {
    out.push(`### New recordings (${changes.added.length})`, '')
    out.push(...table(['Recording', 'Key', 'Playable surahs (of 114)', 'Whole', 'Split', 'Unavailable'], changes.added.map(r => [cell(r.label), key(r.key), `${r.playable} / ${SURAHS}`, String(r.whole), String(r.split), r.unavailable ? `${r.unavailable} (${reasonText(r.reasons)})` : '0'])), '')
  }
  if (changes.removed.length) {
    out.push(`### Removed recordings (${changes.removed.length})`, '', ...table(['Recording', 'Key'], changes.removed.map(r => [cell(r.label), key(r.key)])), '')
  }
  if (changes.renamed.length) {
    out.push(`### Renamed recordings (${changes.renamed.length})`, '', ...table(['Key', 'Before', 'Now'], changes.renamed.map(r => [key(r.key), cell(r.from), cell(r.to)])), '')
  }
  if (changes.moved.length) {
    out.push(`### Recordings on a new server (${changes.moved.length})`, '', ...table(['Recording', 'Key', 'Before', 'Now'], changes.moved.map(r => [cell(r.label), key(r.key), cell(r.from), cell(r.to)])), '')
  }
  if (changes.availability.length) {
    out.push(`### Availability changes in recordings that stay (${changes.availability.length})`, '', ...table(['Recording', 'Key', 'Now available (surah numbers)', 'No longer available (surah numbers)'], changes.availability.map(r => [cell(r.label), key(r.key), numbers(r.available), numbers(r.unavailable)])), '')
  }
  const other: string[] = []
  if (changes.dataOnly) other.push(`${plural(changes.dataOnly, 'recording')} changed only in file sizes or timing data, with the same playable surahs.`)
  if (changes.surahNames) other.push(`${plural(changes.surahNames, 'surah name')} changed.`)
  if (!changes.added.length && !changes.removed.length && !changes.renamed.length && !changes.moved.length && !changes.availability.length && !other.length) other.push('No recording or surah changed in a way a user sees; the generated files differ in other details only.')
  if (other.length) out.push('### Other', '', ...other.map(line => `- ${line}`), '')
  out.push('## Review', '', 'Read the new names and the playable counts above. Merge only after `check` passes on this branch (the workflow starts it by hand, because pull requests opened by `GITHUB_TOKEN` do not start `pull_request` runs). Nothing here merges by itself; only the release after the merge is automatic.', '')
  out.push('## Checklist', '')
  out.push('- [ ] `npm run check` passes (CI runs on this branch)')
  out.push(`- [x] A user-facing note in the top version section of CHANGELOG.md (${context.opened ? `a new section ${context.version}, because the previous top version is tagged` : `section ${context.version}`})`)
  out.push('- [x] The feature\'s docs: no change needed, this is data only')
  out.push(`- [x] The version set to ${context.version} in \`plugin.json\` and \`constants.ts\``)
  out.push('- [x] Labels: `enhancement`, `quran`', '')
  return out.join('\n')
}
