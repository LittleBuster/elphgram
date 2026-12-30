/**
 * @file release.ts
 * @brief Расчёт версии, проверка права на Latest и подготовка контрольных сумм установщиков.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { compareStable, releaseFiles, stable } from '../src/shared/releases.ts'

const manifest = 'SHA256SUMS'

/**
 * @brief Находит максимальную стабильную версию среди тегов Git.
 * @param tags Имена тегов из репозитория.
 * @returns Версия без префикса v или undefined при отсутствии стабильных тегов.
 */
function latestStable(tags: readonly string[]) {
  let latest: string | undefined
  for (const tag of tags) {
    if (!tag.startsWith('v')) continue
    const version = tag.slice(1)
    if (stable.test(version) && (!latest || compareStable(version, latest) > 0)) latest = version
  }
  return latest
}

/**
 * @brief Планирует новую версию или восстанавливает номер существующего тега HEAD.
 * @param packageVersion Нижняя граница версии из package.json.
 * @param tags Все теги репозитория.
 * @param headTags Теги текущего коммита.
 * @param containingTags Теги, в историю которых входит текущий коммит.
 * @returns Версия выпуска без префикса v.
 * @throws Error Если версия некорректна или коммит предшествует уже выпущенной версии.
 */
export function nextVersion(
  packageVersion: string,
  tags: readonly string[],
  headTags: readonly string[] = [],
  containingTags: readonly string[] = []
) {
  // При повторной сборке сохраняем номер даже при наличии более свежих тегов.
  const existing = latestStable(headTags)
  if (existing) return existing
  const descendant = latestStable(containingTags)
  if (descendant) throw new Error(`HEAD predates released commit v${descendant}. Refusing a new version.`)
  const [floor] = packageVersion.split(/[-+]/, 1)
  if (!stable.test(floor)) throw new Error(`Invalid package version: ${packageVersion}`)
  const latest = latestStable(tags)
  if (!latest || compareStable(latest, floor) < 0) return floor
  const [major, minor, patch] = latest.split('.')
  return `${major}.${minor}.${BigInt(patch) + 1n}`
}

/**
 * @brief Не позволяет при повторной публикации назначить старому тегу статус Latest.
 * @param version Версия, запланированная для публикации.
 * @param tags Все теги из полной истории репозитория на этапе публикации.
 * @returns Ничего при успешной проверке.
 * @throws Error Если номер некорректен или существует более свежий стабильный тег.
 */
export function assertLatest(version: string, tags: readonly string[]) {
  if (!stable.test(version)) throw new Error(`Invalid release version: ${version}`)
  const latest = latestStable(tags)
  if (latest && compareStable(version, latest) < 0) {
    throw new Error(`Cannot publish v${version} as Latest: newer stable tag v${latest} exists.`)
  }
}

/** @brief Данные файла из временного каталога публикации. */
interface Asset {
  /** Имя файла без пути. */
  name: string
  /** Результат проверки типа файла без перехода по ссылке. */
  regular: boolean
  /** Фактический размер файла в байтах. */
  size: number
}

/**
 * @brief Сверяет полный набор пакетов выпуска и допускает предыдущий файл контрольных сумм.
 * @param version Версия без префикса v.
 * @param entries Файлы временного каталога.
 * @returns Отсортированные имена шести установщиков.
 * @throws Error При пропуске, дублировании или некорректном типе файла.
 */
export function validateAssets(version: string, entries: readonly Asset[]): string[] {
  if (!stable.test(version)) throw new Error('Expected a stable version without a v prefix')
  const expected = new Set(releaseFiles(version))
  if (expected.size !== 6) throw new Error('Expected six distinct installer names')
  for (const { name, regular, size } of entries) {
    if (!regular) throw new Error(`Not a regular file: ${name}`)
    if (name === manifest) continue
    if (!expected.has(name)) throw new Error(`Unexpected artifact: ${name}`)
    if (size <= 0) throw new Error(`Empty artifact: ${name}`)
    expected.delete(name)
  }
  if (expected.size) throw new Error(`Missing artifacts: ${[...expected].join(', ')}`)
  return entries
    .map(entry => entry.name)
    .filter(name => name !== manifest)
    .sort()
}

/**
 * @brief Формирует воспроизводимый SHA256SUMS после проверки набора файлов.
 * @param version Версия, для которой собраны пакеты.
 * @param directory Каталог с установщиками.
 * @returns Завершается после записи SHA256SUMS.
 */
async function writeChecksums(version: string, directory: string) {
  const names = await readdir(directory)
  const entries = await Promise.all(
    names.map(async name => {
      const stat = await lstat(join(directory, name))
      return { name, regular: stat.isFile(), size: stat.size }
    })
  )
  const files = validateAssets(version, entries)
  const lines: string[] = []
  for (const name of files) {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(join(directory, name))) hash.update(chunk)
    lines.push(`${hash.digest('hex')}  ${name}`)
  }
  await writeFile(join(directory, manifest), `${lines.join('\n')}\n`)
}

/**
 * @brief Получает локальные теги Git с необязательным фильтром.
 * @param args Дополнительные параметры git tag --list.
 * @returns Список имён тегов.
 */
function gitTags(...args: string[]) {
  return execFileSync('git', ['tag', '--list', ...args], { encoding: 'utf8' }).split(/\r?\n/)
}

if (import.meta.main) {
  const [command, version, directory, ...extra] = process.argv.slice(2)
  if (command === 'version' && version === undefined) {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
    console.log(
      nextVersion(pkg.version, gitTags(), gitTags('--points-at', 'HEAD'), gitTags('--contains', 'HEAD'))
    )
  } else if (command === 'assert-latest' && version && directory === undefined) {
    assertLatest(version, gitTags())
  } else if (command === 'assets' && version && directory && extra.length === 0) {
    await writeChecksums(version, directory)
  } else {
    throw new Error(
      'Usage: node scripts/release.ts version | assert-latest <version> | assets <version> <directory>'
    )
  }
}
