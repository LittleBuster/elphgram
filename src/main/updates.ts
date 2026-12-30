import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { compareStable, stable } from '../shared/releases.ts'
import type { UpdateState } from '../shared/settings.ts'

const repository = 'LittleBuster/elphgram'
const latest = 'https://api.github.com/repos/' + repository + '/releases/latest'
const maxBytes = 512 * 1024 * 1024
const cdn = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com'])
type Request = (url: string, init: RequestInit) => Promise<Response>

interface Installer {
  version: string
  name: string
  url: string
  size: number
  digest: string
}

class UpdateError extends Error {}

export function selectInstaller(data: unknown, current: string, suffix: string): Installer | null {
  const release = data as { tag_name?: string, draft?: boolean, prerelease?: boolean, assets?: unknown[] }
  if (release?.draft !== false || release.prerelease !== false ||
      typeof release.tag_name !== 'string' || !release.tag_name.startsWith('v')) return null
  const version = release.tag_name.slice(1)
  const [installed] = current.split('+')
  const [base] = installed.split('-')
  if (!stable.test(version) || !stable.test(base)) return null
  const order = compareStable(version, base)
  if (order < 0 || (order === 0 && installed === base)) return null

  // Never use a server-supplied filename or URL as a local path or arbitrary request.
  const name = 'elphgram-' + version + '-' + suffix
  const url = 'https://github.com/' + repository + '/releases/download/v' + version + '/' + name
  const matches = Array.isArray(release.assets)
    ? release.assets.filter(item => (item as { name?: string })?.name === name) : []
  const asset = matches[0] as { browser_download_url: string, size: number, digest: string, state: string }
  if (matches.length !== 1 || asset.state !== 'uploaded' || asset.browser_download_url !== url ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > maxBytes ||
      typeof asset.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) {
    throw new UpdateError('В выпуске нет проверенного пакета для этой системы.')
  }
  return { version, name, url, size: asset.size, digest: asset.digest.slice(7) }
}

async function metadata(request: Request, signal: AbortSignal) {
  const response = await request(latest, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Elphgram-Nova' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), redirect: 'error', credentials: 'omit'
  })
  if (response.status === 404) return null // No stable release yet.
  if (!response.ok || !response.body) throw new UpdateError('Не удалось получить список выпусков с GitHub.')
  const chunks: Uint8Array[] = []
  let length = 0
  for await (const chunk of response.body) {
    length += chunk.byteLength
    if (length > 1024 * 1024) throw new UpdateError('Слишком большой ответ GitHub.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

async function download(request: Request, installer: Installer, signal: AbortSignal) {
  let url = installer.url
  for (let redirects = 0; redirects < 4; redirects++) {
    const response = await request(url, { signal, redirect: 'manual', credentials: 'omit' })
    if (response.status === 200 && response.body) return response.body
    await response.body?.cancel()
    if (![301, 302, 303, 307, 308].includes(response.status)) break
    const location = new URL(response.headers.get('location') ?? '', url)
    if (location.protocol !== 'https:' || !cdn.has(location.host) || location.username || location.password) break
    url = location.href
  }
  throw new UpdateError('GitHub не отдал файл обновления.')
}

async function verified(file: string, installer: Installer, signal: AbortSignal) {
  const stat = await lstat(file).catch(() => undefined)
  if (!stat?.isFile() || stat.size !== installer.size) return false
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk)
  return hash.digest('hex') === installer.digest
}

interface UpdateOptions {
  current: string
  suffix?: string
  directory: string
  changed(state: UpdateState): void
  request?: Request
}

export class Updates {
  state: UpdateState
  private readonly options: UpdateOptions
  private pending?: AbortController
  private ready?: { path: string, installer: Installer }

  constructor(options: UpdateOptions) {
    this.options = options
    this.state = { status: options.suffix ? 'idle' : 'unavailable', current: options.current }
  }

  private notify(next: Omit<UpdateState, 'current'>) {
    this.state = { current: this.options.current, ...next }
    this.options.changed(this.state)
  }

  cancel() {
    this.pending?.abort()
  }

  async show(reveal: (file: string) => void) {
    const ready = this.ready
    if (!ready) return
    const valid = await verified(ready.path, ready.installer, AbortSignal.timeout(30000)).catch(() => false)
    if (this.ready !== ready) return
    if (valid) return reveal(ready.path)
    this.ready = undefined
    this.notify({ status: 'error', message: 'Файл удалён или изменился. Проверьте обновления ещё раз.' })
  }

  async check() {
    const { current, suffix, directory, request = fetch } = this.options
    if (!suffix || this.pending) return
    const controller = new AbortController()
    this.pending = controller
    this.ready = undefined
    this.notify({ status: 'checking' })
    try {
      const data = await metadata(request, controller.signal)
      const installer = selectInstaller(data, current, suffix)
      if (!installer) {
        this.notify(data === null ? { status: 'idle', message: 'Стабильных выпусков пока нет.' } : { status: 'current' })
        return
      }
      const { name, version, size } = installer
      const file = join(directory, name)
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60 * 1000)])
      await mkdir(directory, { recursive: true, mode: 0o700 })
      if (!await verified(file, installer, signal)) {
        const part = file + '.part'
        await rm(part, { force: true })
        try {
          const progress = (downloaded: number) => this.notify({ status: 'downloading', version, downloaded, total: size })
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
          // Close before cleanup or rename, even when the first chunk fails validation.
          const output = await open(part, 'wx', name.endsWith('.AppImage') ? 0o700 : 0o600)
          try {
            await output.writeFile(chunks(), { signal })
          } finally {
            await output.close()
          }
          if (bytes !== size || hash.digest('hex') !== installer.digest) {
            throw new UpdateError('Проверка SHA-256 не пройдена. Повторите загрузку.')
          }
          signal.throwIfAborted()
          await rename(part, file)
        } finally {
          await rm(part, { force: true })
        }
      }
      signal.throwIfAborted()
      this.ready = { path: file, installer }
      this.notify({ status: 'ready', version })
    } catch (error) {
      if (controller.signal.aborted) this.notify({ status: 'idle', message: 'Загрузка отменена.' })
      else this.notify({ status: 'error', message: error instanceof UpdateError
        ? error.message : 'Не удалось получить обновление. Проверьте подключение и свободное место.' })
    } finally {
      this.pending = undefined
    }
  }
}
