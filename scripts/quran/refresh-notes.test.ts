// Run with: npm run test:scripts (Node 24). Pure functions, no network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Reciter } from '../../plugin/src/features/quran/catalog.ts'
import type { RecordingSupport, UnavailableReason } from '../../plugin/src/features/quran/support.ts'
import { LIST_CAP, ROWS_CAP, changelogEntry, compare, escapeText, pullRequestBody, setVersion, updateChangelog, type Snapshot } from './refresh-notes.ts'

const reciter = (id: number, name = `Reader ${id}`, suffix = 'Murattal', server = `https://cdn.example.net/r${id}/`): Reciter =>
  ({ key: `${id}:${id}`, name, label: `${name} — ${suffix}`, server })
const support = (r: Reciter, unavailable: Record<number, UnavailableReason> = {}, split: Record<number, number> = {}): RecordingSupport =>
  ({ name: r.name, server: r.server, timingReadId: null, split, unavailable })
const snapshot = (reciters: Reciter[], gone: Record<string, Record<number, UnavailableReason>> = {}): Snapshot => ({
  reciters,
  surahs: [{ id: 1, name: 'الفاتحة' }, { id: 2, name: 'البقرة' }],
  support: Object.fromEntries(reciters.map(r => [r.key, support(r, gone[r.key] ?? {})])),
})
const ten = Array.from({ length: 10 }, (_, i) => reciter(i + 1))
const context = { issue: 13, version: '0.1.2', opened: false, waiting: 1 }

test('no recording or surah changed: an honest note and body', () => {
  const same = compare(snapshot(ten), snapshot(ten))
  assert.equal(changelogEntry(same), 'Quran: refreshed the reciter data; the list of recordings is the same.')
  assert.deepEqual([same.added, same.removed, same.renamed, same.availability], [[], [], [], []])
  const body = pullRequestBody(same, context)
  assert.match(body, /No recording or surah changed/)
  assert.doesNotMatch(body, /undefined|NaN/)
})

test('new recordings: counts, total, labels, singular and plural', () => {
  const more = [...ten, reciter(11, 'Ali', 'Hafs')]
  assert.equal(changelogEntry(compare(snapshot(ten), snapshot(more))), 'Quran: 1 new recording (11 in all): «Ali — Hafs».')
  const two = [...more, reciter(12, 'Omar', 'Warsh')]
  assert.equal(changelogEntry(compare(snapshot(ten), snapshot(two))), 'Quran: 2 new recordings (12 in all): «Ali — Hafs», «Omar — Warsh».')
})

test('a long list is capped with a count of the rest', () => {
  const many = [...ten, ...Array.from({ length: 20 }, (_, i) => reciter(100 + i))]
  const entry = changelogEntry(compare(snapshot(ten), snapshot(many)))!
  assert.match(entry, /^Quran: 20 new recordings \(30 in all\): /)
  assert.match(entry, new RegExp(` and ${20 - LIST_CAP} more\\.$`))
  assert.equal(entry.split('«').length - 1, LIST_CAP)
})

test('removed and renamed recordings, one and many', () => {
  const removed = compare(snapshot(ten), snapshot(ten.slice(1)))
  assert.equal(changelogEntry(removed), 'Quran: 1 recording was removed: «Reader 1 — Murattal».')
  assert.match(changelogEntry(compare(snapshot(ten), snapshot(ten.slice(2))))!, /^Quran: 2 recordings were removed: /)
  const renamed = compare(snapshot(ten), snapshot([reciter(1, 'Reader One'), ...ten.slice(1)]))
  assert.equal(renamed.renamed.length, 1)
  assert.equal(changelogEntry(renamed), 'Quran: 1 recording was renamed: «Reader 1 — Murattal» is now «Reader One — Murattal».')
})

test('new, removed and renamed together; each part has its own sentence', () => {
  const next = [reciter(1, 'Reader One'), ...ten.slice(2), reciter(11), reciter(12)]
  const entry = changelogEntry(compare(snapshot(ten), snapshot(next)))!
  assert.match(entry, /^Quran: 2 new recordings \(11 in all\): .+\. 1 recording was removed: .+\. 1 recording was renamed: .+\.$/)
})

test('surahs that became available or unavailable, only when nonzero', () => {
  const before = snapshot(ten, { '1:1': { 5: 'no-timing', 6: 'unreachable' }, '2:2': { 9: 'timing-error' } })
  const better = compare(before, snapshot(ten, { '1:1': { 6: 'unreachable' } }))
  assert.deepEqual(better.availability, [
    { key: '1:1', label: 'Reader 1 — Murattal', available: [5], unavailable: [] },
    { key: '2:2', label: 'Reader 2 — Murattal', available: [9], unavailable: [] },
  ])
  assert.equal(changelogEntry(better), 'Quran: Among the existing recordings, 2 surahs became available (in 2 recordings).')
  const worse = compare(snapshot(ten), snapshot(ten, { '3:3': { 7: 'clip-too-big' } }))
  assert.equal(changelogEntry(worse), 'Quran: Among the existing recordings, 1 surah became unavailable (in 1 recording).')
  const both = compare(before, snapshot(ten, { '1:1': { 5: 'no-timing', 6: 'unreachable', 8: 'timing-error' }, '2:2': {} }))
  assert.equal(changelogEntry(both), 'Quran: Among the existing recordings, 1 surah became available (in 1 recording) and 1 surah became unavailable (in 1 recording).')
})

test('availability of a new recording is not a change of the others', () => {
  const next = snapshot([...ten, reciter(11)], { '11:11': { 3: 'no-timing', 4: 'no-timing' } })
  const changes = compare(snapshot(ten), next)
  assert.deepEqual(changes.availability, [])
  assert.deepEqual(changes.added.map(r => [r.key, r.playable, r.whole, r.split, r.unavailable, r.reasons]), [['11:11', 112, 112, 0, 2, { 'no-timing': 2 }]])
})

test('a change nobody sees (sizes, a new server, surah names) still gets a note, as it is released too', () => {
  const base = snapshot(ten)
  const sized = { ...base, support: { ...base.support, '4:4': { ...base.support['4:4']!, split: { 2: 99 } } } }
  const quiet = compare(snapshot(ten), sized)
  assert.equal(quiet.dataOnly, 1)
  assert.equal(changelogEntry(quiet), 'Quran: updated audio file details for 1 recording; the list of recordings and surahs is the same.')
  const moved = compare(snapshot(ten), snapshot([reciter(1, 'Reader 1', 'Murattal', 'https://cdn.example.net/new/'), ...ten.slice(1)]))
  assert.equal(moved.moved.length, 1)
  assert.match(changelogEntry(moved), /^Quran: updated audio file details for 1 recording;/)
  const named = snapshot(ten); named.surahs = [{ id: 1, name: 'الفاتحة' }, { id: 2, name: 'سورة البقرة' }]
  assert.equal(compare(snapshot(ten), named).surahNames, 1)
})

const log = ['# Changelog', '', '## 0.1.2', '', '- First.', '- Second.', '', '## 0.1.1', '', '- Old.', ''].join('\n')

test('the top section is untagged: the bullet goes at its end', () => {
  const result = updateChangelog(log, 'Quran: note.', ['v0.1.0', 'v0.1.1'])
  assert.equal(result.version, '0.1.2')
  assert.equal(result.opened, false)
  assert.equal(result.waiting, 2)
  assert.equal(result.text, ['# Changelog', '', '## 0.1.2', '', '- First.', '- Second.', '- Quran: note.', '', '## 0.1.1', '', '- Old.', ''].join('\n'))
})

test('the top section is tagged: a new section with the right-most number plus one', () => {
  const result = updateChangelog(log, 'Quran: note.', ['v0.1.0', 'v0.1.1', 'v0.1.2'])
  assert.equal(result.version, '0.1.3')
  assert.equal(result.opened, true)
  assert.equal(result.waiting, 0)
  assert.equal(result.text, ['# Changelog', '', '## 0.1.3', '', '- Quran: note.', '', '## 0.1.2', '', '- First.', '- Second.', '', '## 0.1.1', '', '- Old.', ''].join('\n'))
  assert.equal(updateChangelog('# C\n\n## 0.9.9\n\n- a\n', 'n', ['v0.9.9']).version, '0.9.10')
})

test('the bullet goes above a sub-heading, into an empty section, and a missing section is an error', () => {
  const sub = ['# C', '', '## 0.2.0', '', 'Intro.', '', '### Thikr', '', '- a', ''].join('\n')
  assert.equal(updateChangelog(sub, 'n', []).text, ['# C', '', '## 0.2.0', '', 'Intro.', '- n', '', '### Thikr', '', '- a', ''].join('\n'))
  assert.equal(updateChangelog('# C\n\n## 0.2.0\n\n## 0.1.0\n\n- a\n', 'n', []).text, '# C\n\n## 0.2.0\n\n- n\n\n## 0.1.0\n\n- a\n')
  assert.throws(() => updateChangelog('# C\n\nnothing\n', 'n', []), /no "## x.y.z" section/)
})

test('remote names are escaped and mentions are neutralised', () => {
  const hostile = '@maintainer <img src=x onerror=alert(1)> [link](http://evil.example) `code` *bold* _it_ | #13\nnext line'
  const safe = escapeText(hostile)
  assert.ok(!safe.includes('\n'))
  assert.doesNotMatch(safe, /@(?!​)/)
  assert.doesNotMatch(safe, /#(?!​)/)
  assert.doesNotMatch(safe, /(?<!\\)[<>[\]`*_|]/)
  assert.ok(!safe.includes('://'))
  assert.equal(escapeText('  a\u0000‮b  '), 'a b')
  assert.equal(Array.from(escapeText('x'.repeat(500))).length, 81)
  const changes = compare(snapshot(ten), snapshot([...ten, reciter(11, '@octocat <b>', 'a|b')]))
  const entry = changelogEntry(changes)!
  const body = pullRequestBody(changes, context)
  for (const text of [entry, body]) {
    assert.doesNotMatch(text, /@(?!​)/)
    assert.ok(!text.includes('<b>'))
  }
  assert.ok(body.includes('a\\|b'))
})

test('the pull request body follows the template and has the per-recording table', () => {
  const next = [reciter(1, 'Reader One'), ...ten.slice(2), reciter(11, 'Ali', 'Hafs')]
  const gone = { '11:11': { 3: 'no-timing', 4: 'no-timing', 5: 'unreachable' } as Record<number, UnavailableReason> }
  const changes = compare(snapshot(ten), snapshot(next, gone))
  const body = pullRequestBody(changes, { issue: 13, version: '0.1.3', opened: true, waiting: 0 })
  assert.match(body, /^Refs #13\n/)
  assert.doesNotMatch(body, /Closes/)
  assert.match(body, /## What changed/)
  assert.match(body, /Recordings: 10 now, 10 before\./)
  assert.match(body, /### New recordings \(1\)/)
  assert.match(body, /\| Ali — Hafs \| `11:11` \| 111 \/ 114 \| 111 \| 0 \| 3 \(no-timing 2, unreachable 1\) \|/)
  assert.match(body, /### Removed recordings \(1\)/)
  assert.match(body, /### Renamed recordings \(1\)/)
  assert.match(body, /a new section 0\.1\.3, because the previous top version is tagged/)
  assert.match(body, /- \[x\] The version set to 0\.1\.3/)
  assert.match(body, /Merging this releases 0\.1\.3/)
  assert.doesNotMatch(body, /already waiting/)
  assert.match(pullRequestBody(changes, { ...context, waiting: 2 }), /also ships the 2 notes already waiting under 0\.1\.2/)
  assert.doesNotMatch(body, /undefined|NaN|\b0 new/)
})

test('the version is set in plugin.json and constants.ts and nothing else moves', () => {
  assert.equal(setVersion('{\n  "name": "muslim",\n  "version": "0.1.1",\n  "x": "0.1.1"\n}\n', '0.1.2'), '{\n  "name": "muslim",\n  "version": "0.1.2",\n  "x": "0.1.1"\n}\n')
  assert.equal(setVersion("export const PLUGIN = 'muslim'\nexport const VERSION = '0.1.9'\n", '0.1.10'), "export const PLUGIN = 'muslim'\nexport const VERSION = '0.1.10'\n")
  assert.throws(() => setVersion('{}', '0.1.2'), /exactly one/)
  assert.throws(() => setVersion('"version": "0.1.1" "version": "0.1.1"', '0.1.2'), /exactly one/)
  assert.throws(() => setVersion('"version": "0.1.1"', '0.1'), /Not a version/)
})

test('very long tables stop at the row cap', () => {
  const many = Array.from({ length: ROWS_CAP + 30 }, (_, i) => reciter(1000 + i))
  const body = pullRequestBody(compare(snapshot(ten), snapshot([...ten, ...many])), context)
  assert.match(body, /…and 30 more rows; the diff has all of them\./)
  assert.equal(body.split('\n').filter(line => line.startsWith('| Reader ')).length, ROWS_CAP)
})
