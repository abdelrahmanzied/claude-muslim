# Quran recording catalogs

## Problem and scope

Claude Code refuses audio clips larger than 26,214,400 bytes (25 MiB). Playback uses the more conservative `AUDIO_LIMIT_BYTES` of 24 MiB in `segments.ts`: files smaller than that play whole; files at or above it need splitting. Whole-surah MP3s come from [MP3Quran API v3](https://www.mp3quran.net/api/v3). The source catalog is `filterReciters()` applied to `reciters?language=ar`: complete Hafs recordings, keyed by the same `reciter:moshaf` IDs as `reciter.key`.

The shipped numeric `QURAN_QUARTER_BOUNDARIES` map defines hizb-quarter intersections. `timingRead()` matches a recording to one read by exact `folder_url === server`. `timedSegments()` validates ayah timings and plans quarter segments, subdividing oversized quarters at ayah boundaries when necessary. It includes the introduction in the first segment, tolerates missing final ayat and zero-length ayat, and uses `shiftedTimings()` to correct surah 9's one-low numbering when its file duration confirms the shift. No religious text is generated or changed.

Every recording in the earlier 155-recording audit had at least surah 2 above the limit. That audit found 88 recordings splitting correctly, eight with timing defects, and 59 without a timing read. Most defects have since been accommodated by the planner. For v1, large surahs are split into hizb quarters at the MP3Quran ayah timings, mapped to MP3 frame boundaries. Timing drift can put a quarter edge mid-word for some reciters. Measured examples: Minshawi surah 9 is about 9 s late after ayah ~91; Hudhaifi drifts up to +30 s in surah 2 and +8.5 s in surah 9. This is accepted for v1. The next quarter continues from the same source byte boundary, with the small preceding MP3 reservoir context retained, so nothing is lost. Availability metadata does not certify audible boundary alignment.

## Why ship metadata

Without shipped availability metadata, users would discover unsupported surahs only after selecting them and waiting for an error. Checking every recording and surah at runtime would require thousands of remote requests, add delay, and repeat work on each user's machine. Instead, the support tool generates compact metadata for review and distribution with the plugin. Catalog-generation probes never run on users' machines. The hooks module has no Node APIs; the scripts run separately under Node 24.

The plugin imports `catalog-data.ts` for the full player lists and the initial selection, and `reciter-support.ts` to filter unavailable surahs. A fresh install needs no catalog fetch or store seed; the Quran card is filled on its first draw. `quran.reciter` still remembers the selected recording. Old `quran.catalog` values are ignored and left untouched; the plugin never refreshes a catalog on a user's machine. The support tool, run weekly by the [refresh workflow](#automatic-support-refresh) and by hand, and its offline tests are the source of availability metadata. Existing playback checks remain necessary because remote files can change after generation.

## Support tool and format

`scripts/quran/support.ts` fetches recordings, the 114 Arabic surah names (on full runs) and timing reads, then performs HEAD requests for every recording × all 114 surahs. Six workers bound all requests. Each request has a 15-second timeout, an explicit User-Agent, and an initial attempt plus three retries with 0.5/1/2-second backoff. Invalid or missing content-length is retried as a failed HEAD. A full run adds the outage guard described under Automatic support refresh: only a 404 or 410 makes a file `unreachable`, and any other failure is asked again in extra rounds at the end of the scan (see the outage guard).

For a large file with a matching read, it fetches `ayat_timing?surah=S&read=R` and a Range prefix of at most 128 KiB. It rejects an ignored or inconsistent Range before consuming the body and bounds the body length. `cbrStream()` supplies the bitrate and audio start; duration is rounded from `(size - audioStart) * 8000 / bitrate`. A non-CBR prefix or failed prefix leaves duration unknown, matching playback's optional-duration path; the run reports unknown durations and failed requests. This tool never downloads a full MP3 or decodes audio.

`plugin/src/features/quran/support.ts` is pure classification and data types. It delegates timing correction and the conservative size/time estimate to `timedSegments()`, including its existing `CLIP_ERROR`, rather than duplicating playback logic.

The generated `plugin/src/features/quran/reciter-support.ts` exports `QURAN_SUPPORT_VERSION = 1` and `QURAN_SUPPORT: Readonly<Record<string, RecordingSupport>>`. For example, the format is:

```ts
"112:112": {
  name: "<name copied from the API>",
  server: "<exact recording server>",
  timingReadId: 112,
  split: { 2: 50000000 },
  unavailable: { 3: "timing-error" }
}
```

This is a schema illustration, not an audit result. `split` stores the full source size for each playable large surah, not clip offsets. `unavailable` stores one reason per unplayable surah. All other surahs from 1 through 114 are implicitly playable whole. Reasons are:

| Reason | Meaning |
| --- | --- |
| `no-timing` | The file needs splitting but its recording has no unique exact timing read. |
| `timing-error` | Timing metadata is missing, cannot be fetched, or fails the existing planner. |
| `clip-too-big` | The existing planner raises `CLIP_ERROR` because a segment cannot fit its conservative time/size estimate. |
| `unreachable` | HEAD answers 404 or 410: the server says the file is gone. Any other failure never becomes this reason; see the outage guard. |

Output has sorted recording and surah keys, one compact line per recording, and no dates or timestamps. Identical API results generate identical bytes. Whole files are implicit to keep the file small. A complete run writes both generated outputs only after scanning finishes; each uses a sibling `.tmp` file followed by rename. Source-catalog failures, including an incomplete surah list, a HEAD that still fails after the extra rounds, too many missing timing data and an implausible number of missing recordings, abort before either output is replaced. A partial `--only` run merges checked recordings into the support output and leaves `catalog-data.ts` untouched; it does not fetch surah names. It cannot replace the shipped file on a partial first run; use a separate `--out` path. Changes in availability are printed per recording, together with totals, reason counts, audit cross-checks, elapsed time and request-attempt counts. Automatic HTTP redirects are handled by fetch and are not separate entries in that count.

The shipped catalog is populated. Its offline validity test rejects an empty placeholder. No new package or dependency is needed: `scripts/tsconfig.json` uses small Node ambient declarations because this checkout has no `@types/node`; the root tsconfig excludes scripts already.

## Shipped generated files

All runtime data stays under `plugin/src/features/quran/`, inside the installed plugin:

| File | Contents | Regeneration |
| --- | --- | --- |
| `catalog-data.ts` | `QURAN_RECITERS: Reciter[]` (`key`, `name`, `label`, `server`, exactly `filterReciters` output), `QURAN_SURAHS: Surah[]` (114 authored names ordered by ID, from `readSurahs`), and their combined `QURAN_CATALOG` | A full `scripts/quran/support.ts` run, from the same source recordings used for the support audit |
| `reciter-support.ts` | `QURAN_SUPPORT_VERSION` and per-recording availability/size metadata | The same script; `--only` updates selected recordings only |
| `quarter-boundaries.ts` | Fixed version-1 numeric map: 114 surahs, 240 quarters, 313 surah/quarter intersections and 6,236 ayahs | Extracted from the AlQuran Cloud quarter map during research; the support audit consumes this map and does not rewrite it |

The two support-tool outputs carry the generated-file header and regeneration command. The player catalog preserves API order for reciters and copies authored names without synthesizing text. Neither output carries timestamps; identical source results produce identical bytes. The offline catalog tests require 114 ordered surahs, at least one recording, the default server and support metadata for every recording key.

## Local runs

Run from the repository root with Node 24 and network access:

```sh
node --experimental-strip-types scripts/quran/support.ts
node --experimental-strip-types scripts/quran/support.ts --only 112:112 --out /tmp/quran-support.ts
npm run test:scripts
npx tsc -p scripts
npx tsc -p .
claude plugin validate .
claude plugin validate plugin
claude plugin test plugin
```

`--only` accepts comma-separated moshaf keys and still checks all 114 surahs for each selected recording. `--out` accepts an alternate support TypeScript path, with relative type imports adjusted for that location. On a full run it also writes `catalog-data.ts` beside that output, so a scratch audit does not update the installed plugin. `--only` always leaves that sibling catalog untouched, even if all recording keys were explicitly listed; run without `--only` to regenerate both outputs. Review the printed availability changes and source failures before replacing shipped metadata. A full run is required for the first player catalog. If network access is unavailable, do not invent or hand-type a replacement: run the command later with network access before validating or shipping the plugin. No live remote audit belongs in normal CI (the weekly refresh workflow is separate and only opens a pull request); CI checks the shipped file offline (keys, surah bounds, reason union, size bounds, disjoint split/unavailable maps, and nonempty data).

## Automatic support refresh

[Issue #13](https://github.com/abdelrahmanzied/claude-muslim/issues/13). Remote files change while the shipped metadata stays the same, so `.github/workflows/quran-refresh.yml` refreshes both generated files every week and asks the maintainer to review the result. Nothing merges or pushes to `main` by itself.

**When.** Saturdays at 05:23 UTC (`schedule`), and on demand (`workflow_dispatch`: Actions, Quran refresh, Run workflow). It only runs on `main`. One run at a time (`concurrency` group `quran-refresh`, a second run waits). Time limit: 90 minutes; a normal run takes about 8 minutes.

**Steps.**

1. Check out `main` with its tags, set up Node 24, keep a copy of the shipped `catalog-data.ts` and `reciter-support.ts`.
2. Run `scripts/quran/support.ts` (a full run). If it fails, the job fails and nothing else happens; see the outage guard below.
3. If the two files under `plugin/src/features/quran/` are unchanged, stop. The job summary says so in one line. No branch, no pull request.
4. Otherwise `scripts/quran/refresh-notes-cli.ts` compares the kept copy with the new files. It writes one CHANGELOG bullet into `CHANGELOG.md`, sets that section's version in `plugin.json` and `constants.ts`, and writes the pull request text to a file (see Notes and Version below).
5. The workflow commits the two data files, `CHANGELOG.md` and the two version files as `github-actions[bot]` on the branch `chore/quran-refresh`, built from `main` every time. It fails if anything else changed.
6. If the branch on GitHub already holds exactly the same files, it does not push. Otherwise it force-pushes `chore/quran-refresh` only, never `main` or any other branch.
7. It opens a pull request into `main` titled `chore(quran): refresh the reciter data, release x.y.z` with the text from step 4, assigned to `abdelrahmanzied`, labels `enhancement` and `quran`, or, when one is open already, replaces that pull request's title and text. The body says `Refs #13`, never `Closes`.
8. It starts `ci.yml` on `chore/quran-refresh` (`workflow_dispatch`) after a push or a new pull request, so `check` reports on the head commit. A pull request opened with `GITHUB_TOKEN` does not start `pull_request` workflows; the token is allowed to start `workflow_dispatch`. No personal token or new secret is used.

The maintainer reads the pull request, waits for `check` and squash-merges it. Not merging it releases nothing.

**Version and release.** Every refresh is released under a fix version (0.1.1, 0.1.2, …), because users receive an update only when the version changes. The version is the top CHANGELOG section's when it is not tagged yet, else the right-most number plus one. When that section already held notes of other merged work, they ship in the same release; the pull request text says how many. After the merge `.github/workflows/quran-release.yml` runs (only for a merged pull request from `chore/quran-refresh` in this repository): it checks that `plugin.json`, `constants.ts` and the top CHANGELOG section agree and that the tag is free, then creates the tag `vx.y.z` on the merge commit and the GitHub release with that section's notes. If the version was tagged meanwhile, it fails and says so. Run the refresh again before merging a pull request that waited through another release. Every other release stays by hand.

**Required repository settings.** Settings, Actions, General, Workflow permissions: «Allow GitHub Actions to create and approve pull requests» must be on. If it is off, the branch is pushed and the job fails with an error that names this setting; turn it on and run the workflow again. The workflow declares its own `permissions` (`contents: write`, `pull-requests: write`, `actions: write`) because the default token is read-only. Actions are limited to GitHub-owned ones, pinned to the same SHAs as `ci.yml`. Text from the remote API only goes through files, never into a shell command.

**Outage guard.** An outage must not hide good surahs, so a full run never turns a failed request into data by guessing:

- A file is `unreachable` only when its HEAD answer is 404 or 410. A timeout, a reset, a 5xx or 429, or a missing `content-length` is not that.
- A HEAD, timing or prefix request that still fails after its retries, with anything but 404 or 410, is asked again at the end of the scan in up to four rounds, after pauses of 1, 2, 4 and 8 minutes (each pause doubles; a round that would start after the first hour of the run is skipped, so a run ends well inside the workflow's 90-minute timeout, and the repository is public, so the minutes are free). If more than 300 fail in the first pass, the run stops there: the source looks down.
- If a HEAD still fails after the last round, the run exits non-zero and writes neither file: nothing is known about that file.
- If the file answered but its timing data (or prefix) still fails, the surah falls back instead of stopping the run: when the shipped data already has a result for it (split, or unavailable with a reason), that result is **kept** (a surah that played keeps playing; if it really broke, the player's own checks tell the user, who moves on to the next); when it has none (a new recording or surah, or a whole file that has grown past the limit) it is **left out** as `timing-error`, because there is no reference to guess from. More than 50 such surahs in one run is not a hiccup but an outage: the run stops and writes nothing (`MAX_FALLBACKS`).
- Every fallback is printed in the run log (`Fallback kept the earlier result: …`, `Fallback left out as timing-error: …`), written by `--report <file>` as a list of keys and surah numbers, appended to the run summary (also when nothing else changed) and to the pull request text. A surah that shows up there week after week is a sign that MP3Quran's timing data for it is broken; a hint in the player is a later decision.
- The run also refuses to write when more than 10% of the shipped recordings are missing from the live catalog (`MAX_DISAPPEARED_SHARE` in `scripts/quran/outage.ts`; 15 of 155 today). A few removals are real; a big drop is a broken answer. Change the constant, in a pull request, if MP3Quran really removes that many.
- A failed source catalog request, an empty catalog or an incomplete surah list already stop the run before any scan.
- `--only` is for audits and keeps the single pass: a failure there is recorded as before. Review it before shipping an `--only` result.

The rules are pure functions in `scripts/quran/outage.ts` with tests in `scripts/quran/outage.test.ts`.

**Notes.** `scripts/quran/refresh-notes.ts` has pure functions that compare the old and new catalog and support data; the numbers come from the data, the sentences are fixed templates, and nothing is generated text. Names from the API are escaped (markdown, HTML), `@` and `#` are neutralised so nothing is mentioned or linked, and a name is cut at 80 characters.

- *CHANGELOG bullet.* One line that starts «Quran:». It names what users see: new recordings with the total («11 new recordings (166 in all): …»), removed and renamed recordings, and surahs that became available or unavailable in the existing recordings. A part with a count of zero is left out. A list of more than 12 names ends with «and N more». If no recording or surah changed for the user (only file sizes, a new server or a surah name), the bullet says only file details were updated.
- *Where it goes.* In the top section of `CHANGELOG.md` when that version is not a git tag. When it is already tagged, a new top section is opened with the right-most number plus one (for example `0.1.2` tagged, then `0.1.3`).
- *Pull request text.* Follows `.github/pull_request_template.md`: `Refs #13`, what changed, a table per new recording (playable surahs out of 114, whole, split, unavailable with reasons), the removed, renamed and moved recordings, the availability changes in the others (surah numbers), other data changes, then the surahs whose timing data failed during the check (kept or left out, see the outage guard), then the checklist. Tables stop at 100 rows and surah lists at 20 numbers.

**By hand.** From the repository root with Node 24:

```sh
node --experimental-strip-types scripts/quran/support.ts
npm run test:scripts && npm run typecheck:scripts
```

Open a pull request with the result yourself, or run the workflow from the Actions tab. To try the whole flow without touching shipped files, copy the two generated files into a scratch folder, run `support.ts --out <folder>/reciter-support.ts` (it writes `catalog-data.ts` beside it), then run `scripts/quran/refresh-notes-cli.ts --old <folder of copies> --new <folder> --changelog <copy of CHANGELOG.md> --plugin <copy of plugin/> --tags <file with git tag --list 'v*'> --version-out <file> --body-out <file>`.

## Plugin behavior

For the selected recording, unavailable surahs are hidden from the dropdown with one dim unavailable-count note. Whole-surah playback stays whole; supported large surahs use the MP3Quran timing boundaries accepted for v1. Recording selection remains available so a user can choose another reader. Saved unavailable selections are repaired, and navigation and auto-advance skip unavailable surahs without wrapping. Recordings absent from the shipped catalog retain runtime checks and all 114 choices. See [quran spec](quran.md#recording-availability) for the behavior and staleness limits.

## Known source issues and review boundaries

- Read 87, surah 27 returns no timing rows and should classify as `timing-error` when the file needs splitting.
- Read 232, surah 14 contains about 42 minutes of other audio before the surah; its first segment should classify as `clip-too-big`. The tool does not silently discard that introduction.
- The earlier audit found 59 recordings with no matching timing read. Their small surahs remain playable; only large surahs become `no-timing`.
- Minshawi `112:112`, surah 9 should remain playable after the existing numbering correction. Its measured timing drift is accepted for v1 as described above.
- HEAD failures may be transient, and prefix duration inference cannot certify VBR audio or acoustic correctness. Human review must distinguish source outages, changed data, structural timing defects and acoustic timing drift. The generated support file is availability metadata, not proof of audible playback or mid-word-free quarter boundaries.
