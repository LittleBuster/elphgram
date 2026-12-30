/**
 * @file updates.ts
 * @brief Поиск стабильных выпусков, загрузка и локальная проверка установщиков.
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  type FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  stat,
  unlink
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { compareStable, releaseFiles, stable } from '../shared/releases.ts'
import type { UpdateState } from '../shared/settings.ts'

const repository = 'LittleBuster/elphgram'
const latest = `https://api.github.com/repos/${repository}/releases/latest`
const maxBytes = 512 * 1024 * 1024
const cdn = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com'])
/** @brief HTTP-запрос загрузчика. Тесты подставляют локальную реализацию. */
type Request = (url: string, init: RequestInit) => Promise<Response>

/** @brief Сведения, достаточные для проверки пакета без обращения к сети. */
interface PackageInfo {
  /** Стабильная версия без префикса v. */
  version: string
  /** Ожидаемый размер в байтах. */
  size: number
  /** Значение SHA-256 в шестнадцатеричной записи без префикса. */
  digest: string
}

/** @brief Проверенные метаданные выпуска с локально сформированными именем и URL. */
interface Installer extends PackageInfo {
  /** Имя установщика для текущей системы. */
  name: string
  /** Прямая ссылка на файл релиза проекта. */
  url: string
}

/** @brief Локальный файл и ожидаемые параметры его содержимого. */
interface CachedPackage {
  /** Абсолютный путь к локальному пакету. */
  path: string
  /** Параметры для повторной проверки перед показом. */
  installer: PackageInfo
}

/** @brief Ошибка с пояснением для пользователя, которое можно показать в окне настроек. */
class UpdateError extends Error {}

/**
 * @brief Сравнивает стабильный выпуск с установленной версией, включая предварительные сборки.
 * @param version Номер стабильного выпуска.
 * @param current Установленная версия.
 * @returns Нужно ли предлагать выпуск пользователю.
 */
function newer(version: string, current: string) {
  const [installed] = current.split('+')
  const [base] = installed.split('-')
  if (!stable.test(version) || !stable.test(base)) return false
  const order = compareStable(version, base)
  return order > 0 || (order === 0 && installed !== base)
}

/**
 * @brief Проверяет поля пакета, полученные из сети или с диска.
 * @param info Данные без URL и локального пути.
 * @returns Признак корректного номера, размера и SHA-256.
 */
function validPackage(info: PackageInfo) {
  return (
    typeof info.version === 'string' &&
    info.version.length <= 64 &&
    stable.test(info.version) &&
    Number.isSafeInteger(info.size) &&
    info.size > 0 &&
    info.size <= maxBytes &&
    typeof info.digest === 'string' &&
    /^[a-f0-9]{64}$/.test(info.digest)
  )
}

/**
 * @brief Проверяет обязательные поля до отсеивания черновиков и старых выпусков.
 * @param data Результат разбора ответа GitHub.
 * @returns Поля выпуска, необходимые для выбора установщика.
 * @throws UpdateError Если нарушена структура ответа.
 */
function releaseInfo(data: unknown) {
  const release = data as { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: unknown[] }
  if (
    typeof release?.draft !== 'boolean' ||
    typeof release.prerelease !== 'boolean' ||
    typeof release.tag_name !== 'string' ||
    !release.tag_name ||
    !Array.isArray(release.assets)
  ) {
    throw new UpdateError('Некорректный формат данных выпуска GitHub.')
  }
  return {
    draft: release.draft,
    prerelease: release.prerelease,
    tag_name: release.tag_name,
    assets: release.assets
  }
}

/**
 * @brief Выбирает единственный подходящий установщик из выпуска GitHub.
 * @param data Метаданные выпуска.
 * @param current Установленная версия.
 * @param suffix Суффикс установщика для текущей системы.
 * @returns Описание установщика или null, если выпуск не подходит.
 * @throws UpdateError Если формат ответа или сведения об установщике неверны.
 */
export function selectInstaller(data: unknown, current: string, suffix: string): Installer | null {
  const release = releaseInfo(data)
  if (release.draft || release.prerelease || !release.tag_name.startsWith('v')) return null
  const version = release.tag_name.slice(1)
  if (!newer(version, current)) return null

  // Имя файла и адрес вычисляются локально, даже если сервер предлагает другие.
  const name = `elphgram-${version}-${suffix}`
  const url = `https://github.com/${repository}/releases/download/v${version}/${name}`
  const matches = release.assets.filter(item => (item as { name?: string })?.name === name)
  const asset = matches[0] as { browser_download_url: string; size: number; digest: string; state: string }
  if (
    !releaseFiles(version).includes(name) ||
    matches.length !== 1 ||
    asset.state !== 'uploaded' ||
    asset.browser_download_url !== url ||
    typeof asset.digest !== 'string' ||
    !asset.digest.startsWith('sha256:') ||
    !validPackage({ version, size: asset.size, digest: asset.digest.slice(7) })
  ) {
    throw new UpdateError('В выпуске нет проверенного пакета для этой системы.')
  }
  return { version, name, url, size: asset.size, digest: asset.digest.slice(7) }
}

/**
 * @brief Загружает метаданные последнего стабильного выпуска с ограничением размера ответа.
 * @param request Функция HTTP-запроса.
 * @param signal Сигнал отмены.
 * @returns Данные стабильного выпуска или undefined при его отсутствии.
 */
async function metadata(request: Request, signal: AbortSignal) {
  const response = await request(latest, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Elphgram-Nova' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    redirect: 'error',
    credentials: 'omit'
  })
  if (response.status === 404) return undefined
  if (response.status !== 200 || !response.body)
    throw new UpdateError('Не удалось получить список выпусков с GitHub.')
  const chunks: Uint8Array[] = []
  let length = 0
  for await (const chunk of response.body) {
    length += chunk.byteLength
    if (length > 1024 * 1024) throw new UpdateError('Слишком большой ответ GitHub.')
    chunks.push(chunk)
  }
  try {
    const data = releaseInfo(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    if (data.draft || data.prerelease) return undefined
    if (data.tag_name.startsWith('v') && data.tag_name.length <= 65 && stable.test(data.tag_name.slice(1)))
      return data
  } catch {
    /* Отдельно от ошибки сети сообщаем о неверном ответе. */
  }
  throw new UpdateError('Некорректный формат данных выпуска GitHub.')
}

/**
 * @brief Открывает поток загрузки, разрешая перенаправления только на CDN GitHub.
 * @param request Функция HTTP-запроса.
 * @param installer Описание выбранного пакета.
 * @param signal Сигнал отмены.
 * @returns Поток содержимого пакета.
 */
async function download(request: Request, installer: Installer, signal: AbortSignal) {
  let url = installer.url
  for (let redirects = 0; redirects < 4; redirects++) {
    const response = await request(url, { signal, redirect: 'manual', credentials: 'omit' })
    if (response.status === 200 && response.body) return response.body
    await response.body?.cancel()
    if (![301, 302, 303, 307, 308].includes(response.status)) break
    const location = new URL(response.headers.get('location') ?? '', url)
    if (location.protocol !== 'https:' || !cdn.has(location.host) || location.username || location.password)
      break
    url = location.href
  }
  throw new UpdateError('GitHub не отдал файл обновления.')
}

/**
 * @brief Проверяет тип, размер и SHA-256 локального файла.
 * @param file Путь к файлу.
 * @param installer Ожидаемые данные пакета.
 * @param signal Сигнал отмены.
 * @returns Признак полного совпадения содержимого.
 */
async function verified(file: string, installer: PackageInfo, signal: AbortSignal) {
  const stat = await lstat(file).catch(() => undefined)
  if (!stat?.isFile() || stat.size !== installer.size) return false
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk)
  return hash.digest('hex') === installer.digest
}

/**
 * @brief Исключает ссылки, каталоги и запущенный AppImage, в том числе через другой путь.
 * @param file Файл, который предполагается удалить или заменить.
 * @returns Можно ли менять файл.
 */
async function replaceable(file: string) {
  const active = process.env.APPIMAGE
  if (active && resolve(active) === resolve(file)) return false
  const entry = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!entry) return true
  if (!entry.isFile()) return false
  if (!active) return true
  const running = await stat(active).catch(() => undefined)
  return !running || entry.dev !== running.dev || entry.ino !== running.ino
}

/**
 * @brief Читает записи кеша своей платформы и убирает оставшиеся после прерывания части.
 * @param directory Каталог обновлений. Вызывается только вне записи временных файлов.
 * @param suffix Суффикс установщика.
 * @returns Список записей от новой версии к старой. Пути вычисляются из локального шаблона.
 */
async function cacheEntries(directory: string, suffix: string): Promise<CachedPackage[]> {
  const entries: CachedPackage[] = []
  if (!(await lstat(directory).catch(() => undefined))?.isDirectory()) return entries
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    const version = /^elphgram-(\d+\.\d+\.\d+)-/.exec(entry.name)?.[1]
    if (!version || !stable.test(version)) continue
    const name = `elphgram-${version}-${suffix}`
    if (!releaseFiles(version).includes(name)) continue
    const path = join(directory, name)
    const file = join(directory, entry.name)
    try {
      if (entry.name === `${name}.part` || entry.name === `${name}.json.part`) {
        if (await replaceable(file)) await unlink(file)
      } else if (entry.name === `${name}.json` && (await lstat(file)).size <= 1024) {
        const info = JSON.parse(await readFile(file, 'utf8')) as PackageInfo
        if (info?.version === version && validPackage(info)) entries.push({ path, installer: info })
      }
    } catch {
      /* Повреждённая или занятая запись не мешает остальным. */
    }
  }
  return entries.sort((a, b) => compareStable(b.installer.version, a.installer.version))
}

/**
 * @brief Атомарно сохраняет пакет или его служебную запись через временный файл.
 * @param file Целевой путь.
 * @param mode Права доступа к новому файлу.
 * @param signal Сигнал отмены до переименования.
 * @param write Записывает данные и проверяет результат до закрытия файла.
 * @returns Завершается после переименования закрытого файла.
 */
async function saveAtomic(
  file: string,
  mode: number,
  signal: AbortSignal,
  write: (output: FileHandle) => Promise<void>
) {
  const part = `${file}.part`
  const output = await open(part, 'wx', mode)
  try {
    try {
      await write(output)
    } finally {
      await output.close()
    }
    if (!(await replaceable(file))) throw new UpdateError('Файл обновления сейчас используется.')
    signal.throwIfAborted()
    await rename(part, file)
  } catch (error) {
    await unlink(part).catch(() => {})
    throw error
  }
}

/**
 * @brief Параметры проверки обновлений для одной установки приложения.
 */
interface UpdateOptions {
  /** Версия запущенного клиента, включая метку предварительной сборки. */
  current: string
  /** Суффикс пакета или undefined для неподдерживаемой платформы. */
  suffix?: string
  /** Каталог локальных пакетов и их метаданных. */
  directory: string
  /** @param state Новый снимок доступности пакета и состояния проверки. */
  changed(state: UpdateState): void
  /** Подмена HTTP-запроса для локальных тестов. */
  request?: Request
}

/** @brief Управляет запросами и независимо хранит доступ к проверенному установщику. */
export class Updates {
  /** Последний снимок для окон настроек. */
  state: UpdateState
  /** Параметры проверки, постоянные до перезапуска. */
  private readonly options: UpdateOptions
  /** Контроллер единственной активной сетевой проверки. */
  private pending?: AbortController
  /** Проверенный пакет, доступный независимо от статуса сети. */
  private ready?: CachedPackage
  /** Общая операция начального чтения дискового кеша. */
  private restoration?: Promise<void>

  /**
   * @brief Создаёт обработчик без сетевых обращений.
   * @param options Версия, платформа, каталог и обработчики приложения.
   */
  constructor(options: UpdateOptions) {
    this.options = options
    this.state = { status: options.suffix ? 'idle' : 'unavailable', current: options.current }
  }

  /**
   * @brief Сообщает состояние проверки вместе с доступной локальной версией.
   * @param next Текущее состояние запроса.
   * @returns Ничего.
   */
  private notify(next: Omit<UpdateState, 'current' | 'readyVersion'>) {
    this.state = { current: this.options.current, ...next }
    if (this.ready) this.state.readyVersion = this.ready.installer.version
    this.options.changed(this.state)
  }

  /**
   * @brief Восстанавливает последний проверенный пакет без запуска сетевой проверки.
   * @returns Общая для одновременных вызовов операция чтения кеша.
   */
  async restore() {
    const { suffix } = this.options
    if (!suffix) return
    this.restoration ??= this.readCache(suffix).catch(() => {
      // Отсутствие доступа к кешу не должно блокировать проверку выпуска.
    })
    await this.restoration
  }

  /**
   * @brief Находит самый новый подходящий пакет и сверяет его с записью кеша.
   * @param suffix Суффикс установщика.
   * @returns Завершается после проверки доступных записей.
   */
  private async readCache(suffix: string) {
    const { directory, current } = this.options
    for (const entry of await cacheEntries(directory, suffix)) {
      if (!newer(entry.installer.version, current)) break
      if (!(await verified(entry.path, entry.installer, AbortSignal.timeout(30000)).catch(() => false)))
        continue
      this.ready = entry
      this.notify({ status: this.pending ? 'checking' : 'idle' })
      break
    }
  }

  /**
   * @brief Оставляет новый пакет и исключает из очистки посторонние и изменённые файлы.
   * @param suffix Суффикс установщика.
   * @param version Номер успешно сохранённого выпуска.
   * @param signal Сигнал отмены.
   * @returns Завершается после очистки доступных старых записей.
   */
  private async prune(suffix: string, version: string, signal: AbortSignal) {
    for (const { path, installer } of await cacheEntries(this.options.directory, suffix)) {
      if (signal.aborted || compareStable(installer.version, version) >= 0) continue
      try {
        if (!(await replaceable(path)) || !(await replaceable(`${path}.json`))) continue
        if (await verified(path, installer, signal)) {
          await unlink(path)
          await unlink(`${path}.json`)
        }
      } catch {
        /* Установщик может быть открыт. Повторим при следующей проверке. */
      }
    }
  }

  /**
   * @brief Прерывает текущий запрос, сохраняя проверенный пакет.
   * @returns Ничего.
   */
  cancel() {
    this.pending?.abort()
  }

  /**
   * @brief Повторно проверяет файл перед показом в системном проводнике.
   * @param reveal Функция показа файла.
   * @returns Завершается после проверки и вызова обработчика для подходящего файла.
   */
  async show(reveal: (file: string) => void) {
    const ready = this.ready
    if (!ready) return
    const valid = await verified(ready.path, ready.installer, AbortSignal.timeout(30000)).catch(() => false)
    if (this.ready !== ready) return
    if (valid) return reveal(ready.path)
    this.ready = undefined
    this.notify({ status: 'error', message: 'Файл удалён или изменился. Проверьте обновления ещё раз.' })
  }

  /**
   * @brief Проверяет последний выпуск и загружает подходящий пакет при необходимости.
   * @returns Завершается после проверки, ошибки или отмены.
   */
  async check() {
    const { current, suffix, directory, request = fetch } = this.options
    if (!suffix || this.pending) return
    const controller = new AbortController()
    this.pending = controller
    this.notify({ status: 'checking' })
    try {
      await this.restore()
      controller.signal.throwIfAborted()
      const data = await metadata(request, controller.signal)
      controller.signal.throwIfAborted()
      if (data === undefined) {
        this.notify({ status: 'idle', message: 'Стабильных выпусков пока нет.' })
        return
      }
      const installer = selectInstaller(data, current, suffix)
      if (!installer) {
        this.notify({ status: 'current' })
        return
      }
      const { name, version, size, digest } = installer
      if (this.ready && compareStable(this.ready.installer.version, version) > 0) {
        this.notify({ status: 'idle', message: 'Уже загружена более новая версия.' })
        return
      }
      const file = join(directory, name)
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60 * 1000)])
      await mkdir(directory, { recursive: true, mode: 0o700 })
      if (!(await lstat(directory)).isDirectory()) throw new UpdateError('Недоступен каталог обновлений.')
      if (!(await verified(file, installer, signal))) {
        if (this.ready?.path === file && this.ready.installer.digest === digest) this.ready = undefined
        await saveAtomic(file, name.endsWith('.AppImage') ? 0o700 : 0o600, signal, async output => {
          const progress = (downloaded: number) =>
            this.notify({ status: 'downloading', version, downloaded, total: size })
          progress(0)
          const body = await download(request, installer, signal)
          const hash = createHash('sha256')
          let bytes = 0
          let reported = 0
          async function* chunks() {
            for await (const chunk of body) {
              bytes += chunk.byteLength
              if (bytes > size) throw new UpdateError('Размер загрузки превышает указанный в выпуске.')
              hash.update(chunk)
              if (Date.now() - reported >= 250 || bytes === size) {
                progress(bytes)
                reported = Date.now()
              }
              yield chunk
            }
          }
          await output.writeFile(chunks(), { signal })
          if (bytes !== size || hash.digest('hex') !== digest) {
            throw new UpdateError('Проверка SHA-256 не пройдена. Повторите загрузку.')
          }
        })
      }
      signal.throwIfAborted()
      await saveAtomic(`${file}.json`, 0o600, signal, output =>
        output.writeFile(JSON.stringify({ version, size, digest }))
      )
      this.ready = { path: file, installer }
      await this.prune(suffix, version, signal).catch(() => {})
      this.notify({ status: 'ready', version })
    } catch (error) {
      if (controller.signal.aborted) this.notify({ status: 'idle', message: 'Загрузка отменена.' })
      else
        this.notify({
          status: 'error',
          message:
            error instanceof UpdateError
              ? error.message
              : 'Не удалось получить обновление. Проверьте подключение и свободное место.'
        })
    } finally {
      this.pending = undefined
    }
  }
}
