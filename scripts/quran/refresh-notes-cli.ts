// Developer tool only: Node 24. Reads the shipped Quran data before and after a refresh and writes the
// CHANGELOG bullet (into CHANGELOG.md) and the pull request body. The comparison is refresh-notes.ts.
//   node --experimental-strip-types scripts/quran/refresh-notes-cli.ts --old <dir> --new <dir> \
//     --changelog CHANGELOG.md --tags <file> --entry-out <file> --body-out <file> [--issue 13]
// <dir> holds catalog-data.ts and reciter-support.ts. <file> for --tags lists one git tag per line.
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { changelogEntry, compare, pullRequestBody, updateChangelog, type Snapshot } from './refresh-notes.ts'

const USAGE = 'Usage: refresh-notes-cli.ts --old <dir> --new <dir> --changelog <file> --tags <file> --entry-out <file> --body-out <file> [--issue <n>]'

function flags(): Record<string, string> {
  const values: Record<string, string> = {}
  const args = process.argv.slice(2)
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i], value = args[i + 1]
    if (!name?.startsWith('--') || !value) throw new Error(USAGE)
    values[name.slice(2)] = value
  }
  for (const required of ['old', 'new', 'changelog', 'tags', 'entry-out', 'body-out']) if (!values[required]) throw new Error(USAGE)
  return values
}

// Only imports the repo's own generated TypeScript files (or their copies from git).
async function load(dir: string): Promise<Snapshot> {
  const catalog = await import(pathToFileURL(resolve(dir, 'catalog-data.ts')).href) as Partial<{ QURAN_RECITERS: Snapshot['reciters']; QURAN_SURAHS: Snapshot['surahs'] }>
  const support = await import(pathToFileURL(resolve(dir, 'reciter-support.ts')).href) as Partial<{ QURAN_SUPPORT: Snapshot['support'] }>
  if (!Array.isArray(catalog.QURAN_RECITERS) || !Array.isArray(catalog.QURAN_SURAHS) || !support.QURAN_SUPPORT) throw new Error(`${dir} does not hold the generated Quran data`)
  return { reciters: catalog.QURAN_RECITERS, surahs: catalog.QURAN_SURAHS, support: support.QURAN_SUPPORT }
}

async function main(): Promise<void> {
  const args = flags()
  const issue = Number(args.issue ?? '13')
  if (!Number.isSafeInteger(issue) || issue < 1) throw new Error('--issue must be a positive number')
  const changes = compare(await load(args.old!), await load(args.new!))
  const entry = changelogEntry(changes)
  let version: string | null = null, opened = false
  if (entry) {
    const tags = (await readFile(resolve(args.tags!), 'utf8')).split('\n').filter(Boolean)
    const updated = updateChangelog(await readFile(resolve(args.changelog!), 'utf8'), entry, tags)
    await writeFile(resolve(args.changelog!), updated.text, 'utf8')
    version = updated.version; opened = updated.opened
  }
  await writeFile(resolve(args['entry-out']!), entry ? entry + '\n' : '', 'utf8')
  await writeFile(resolve(args['body-out']!), pullRequestBody(changes, { issue, entry, version, opened }), 'utf8')
  console.log(entry ? `CHANGELOG ${opened ? 'new section' : 'section'} ${version}: ${entry}` : 'No user-facing change: CHANGELOG.md left as it is.')
}

try { await main() }
catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
