// Developer tool only: Node 24. Reads the shipped Quran data before and after a refresh and writes the
// CHANGELOG bullet (into CHANGELOG.md), the version it belongs to (into plugin.json and constants.ts) and
// the pull request body. The comparison is refresh-notes.ts.
//   node --experimental-strip-types scripts/quran/refresh-notes-cli.ts --old <dir> --new <dir> \
//     --changelog CHANGELOG.md --plugin <plugin folder> --tags <file> --version-out <file> --body-out <file> [--issue 13]
// <dir> holds catalog-data.ts and reciter-support.ts. <file> for --tags lists one git tag per line.
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { changelogEntry, compare, pullRequestBody, setVersion, updateChangelog, type Snapshot } from './refresh-notes.ts'

const USAGE = 'Usage: refresh-notes-cli.ts --old <dir> --new <dir> --changelog <file> --plugin <dir> --tags <file> --version-out <file> --body-out <file> [--issue <n>]'

function flags(): Record<string, string> {
  const values: Record<string, string> = {}
  const args = process.argv.slice(2)
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i], value = args[i + 1]
    if (!name?.startsWith('--') || !value) throw new Error(USAGE)
    values[name.slice(2)] = value
  }
  for (const required of ['old', 'new', 'changelog', 'plugin', 'tags', 'version-out', 'body-out']) if (!values[required]) throw new Error(USAGE)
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
  const tags = (await readFile(resolve(args.tags!), 'utf8')).split('\n').filter(Boolean)
  const { text, version, opened, waiting } = updateChangelog(await readFile(resolve(args.changelog!), 'utf8'), entry, tags)
  const versioned = await Promise.all(['.claude-plugin/plugin.json', 'src/constants.ts'].map(async name => {
    const path = resolve(args.plugin!, name)
    return { path, text: setVersion(await readFile(path, 'utf8'), version) }
  }))
  // Everything is computed before the first write, so an error leaves the files as they were.
  for (const file of versioned) await writeFile(file.path, file.text, 'utf8')
  await writeFile(resolve(args.changelog!), text, 'utf8')
  await writeFile(resolve(args['version-out']!), version + '\n', 'utf8')
  await writeFile(resolve(args['body-out']!), pullRequestBody(changes, { issue, version, opened, waiting }), 'utf8')
  console.log(`CHANGELOG ${opened ? 'new section' : 'section'} ${version}: ${entry}`)
}

try { await main() }
catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
