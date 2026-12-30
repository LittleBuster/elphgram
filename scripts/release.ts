import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { compareStable, releaseFiles, stable } from '../src/shared/releases.ts'

const manifest = 'SHA256SUMS'

function latestStable(tags: readonly string[]) {
  let latest: string | undefined
  for (const tag of tags) {
    if (!tag.startsWith('v')) continue
    const version = tag.slice(1)
    if (stable.test(version) && (!latest || compareStable(version, latest) > 0)) latest = version
  }
  return latest
}

export function nextVersion(
  packageVersion: string,
  tags: readonly string[],
  headTags: readonly string[] = [],
  containingTags: readonly string[] = []
) {
  // A retry must reproduce this commit's release even if newer tags now exist.
  const existing = latestStable(headTags)
  if (existing) return existing
  const descendant = latestStable(containingTags)
  if (descendant) throw new Error(`HEAD predates released commit v${descendant}. Refusing a new version.`)
  const [floor] = packageVersion.split(/[-+]/, 1)
  if (!stable.test(floor)) throw new Error('Invalid package version: ' + packageVersion)
  const latest = latestStable(tags)
  if (!latest || compareStable(latest, floor) < 0) return floor
  const [major, minor, patch] = latest.split('.')
  return `${major}.${minor}.${BigInt(patch) + 1n}`
}

interface Asset {
  name: string
  regular: boolean
  size: number
}

// Only the installer artifacts and a previous checksum file may be staged.
export function validateAssets(version: string, entries: readonly Asset[]): string[] {
  if (!stable.test(version)) throw new Error('Expected a stable version without a v prefix')
  const expected = new Set(releaseFiles(version))
  if (expected.size !== 6) throw new Error('Expected six distinct installer names')
  for (const { name, regular, size } of entries) {
    if (!regular) throw new Error('Not a regular file: ' + name)
    if (name === manifest) continue
    if (!expected.has(name)) throw new Error('Unexpected artifact: ' + name)
    if (size <= 0) throw new Error('Empty artifact: ' + name)
    expected.delete(name)
  }
  if (expected.size) throw new Error('Missing artifacts: ' + [...expected].join(', '))
  return entries.map(entry => entry.name).filter(name => name !== manifest).sort()
}

async function writeChecksums(version: string, directory: string) {
  const names = await readdir(directory)
  const entries = await Promise.all(names.map(async name => {
    const stat = await lstat(join(directory, name))
    return { name, regular: stat.isFile(), size: stat.size }
  }))
  const files = validateAssets(version, entries)
  const lines: string[] = []
  for (const name of files) {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(join(directory, name))) hash.update(chunk)
    lines.push(hash.digest('hex') + '  ' + name)
  }
  await writeFile(join(directory, manifest), lines.join('\n') + '\n')
}

function gitTags(...args: string[]) {
  return execFileSync('git', ['tag', '--list', ...args], { encoding: 'utf8' }).split(/\r?\n/)
}

if (import.meta.main) {
  const [command, version, directory, ...extra] = process.argv.slice(2)
  if ((command === 'version' || command === 'preview') && version === undefined) {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
    // After a merge, develop can still point at the parent of the latest release.
    // Allow a dry build there, but never publish stale code under a new tag.
    const descendants = command === 'preview' ? [] : gitTags('--contains', 'HEAD')
    console.log(nextVersion(pkg.version, gitTags(), gitTags('--points-at', 'HEAD'), descendants))
  } else if (command === 'assets' && version && directory && extra.length === 0) {
    await writeChecksums(version, directory)
  } else {
    throw new Error('Usage: node scripts/release.ts version | preview | assets <version> <directory>')
  }
}
