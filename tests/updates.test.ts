/**
 * @file updates.test.ts
 * @brief Автономные проверки обновлений на подставных HTTP-ответах и временных файлах.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { link, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { selectInstaller, Updates } from '../src/main/updates.ts'
import { installerSuffix, releaseFiles } from '../src/shared/releases.ts'
import { parseSettings, type UpdateState } from '../src/shared/settings.ts'

const current = '2.0.0-dev.5'
const latest = 'https://api.github.com/repos/LittleBuster/elphgram/releases/latest'
const bytes = 'package'
const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`

/**
 * @brief Создаёт ответ о стабильном выпуске с установщиками для всех платформ.
 * @param version Номер выпуска без префикса v.
 * @returns Метаданные тестового выпуска.
 */
function published(version: string) {
  return {
    tag_name: `v${version}`,
    draft: false,
    prerelease: false,
    assets: releaseFiles(version).map(name => ({
      name,
      size: bytes.length,
      state: 'uploaded',
      digest,
      browser_download_url: `https://github.com/LittleBuster/elphgram/releases/download/v${version}/${name}`
    }))
  }
}
const release = published('2.0.0')
const suffix = 'mac-arm64.dmg'
const asset = release.assets.find(item => item.name.endsWith(suffix)) ?? assert.fail('Missing test installer')

test('the first stable release replaces a development build with the matching installer', () => {
  const targets = [
    ['darwin', 'arm64', '', false, 'mac-arm64.dmg'],
    ['darwin', 'x64', '', false, 'mac-x64.dmg'],
    ['win32', 'x64', '', false, 'win-x64.exe'],
    ['linux', 'x64', 'deb', false, 'linux-amd64.deb'],
    ['linux', 'x64', 'pacman', false, 'linux-x64.pacman'],
    ['linux', 'x64', 'deb', true, 'linux-x86_64.AppImage'],
    ['linux', 'x64', '', false, 'linux-x86_64.AppImage']
  ] as const
  for (const [platform, arch, packageType, appImage, expected] of targets) {
    const target = installerSuffix(platform, arch, packageType, appImage)
    assert.equal(target, expected)
    assert.equal(selectInstaller(release, current, target)?.name, `elphgram-2.0.0-${expected}`)
  }
})

test('ignore installed or older versions, drafts and non-stable tags', () => {
  for (const installed of ['2.0.0', '2.0.0+build', '2.0.1-dev.1', '10.0.0']) {
    assert.equal(selectInstaller(release, installed, suffix), null)
  }
  for (const change of [
    { draft: true },
    { prerelease: true },
    { tag_name: 'v2.1.0-rc.1' },
    { tag_name: '2.0.0' }
  ]) {
    assert.equal(selectInstaller({ ...release, ...change }, current, suffix), null)
  }
})

test('require one uploaded asset with the expected URL, size and digest', () => {
  const invalid = [
    { state: 'new' },
    { size: 0 },
    { size: 1.5 },
    { size: 512 * 1024 * 1024 + 1 },
    { digest: 'sha256:abcd' },
    { browser_download_url: 'https://example.org/file' }
  ]
  for (const assets of [[], [asset, asset], ...invalid.map(change => [{ ...asset, ...change }])]) {
    assert.throws(() => selectInstaller({ ...release, assets }, current, suffix), /пакета/)
  }
})

/**
 * @brief Создаёт изолированный кеш и регистрирует его удаление по окончании теста.
 * @param t Контекст теста.
 * @returns Путь к каталогу.
 */
async function temporaryDirectory(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'elphgram-updates-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

/**
 * @brief Подготавливает клиент с фиксированным выпуском и журналом сетевых вызовов.
 * @param t Контекст теста.
 * @param respond Обработчик запросов пакета и перенаправлений.
 * @returns Клиент, пути и журналы запросов и состояний.
 */
async function setup(t: TestContext, respond: (url: string, init: RequestInit) => Response) {
  const directory = await temporaryDirectory(t)
  const calls: string[] = []
  const states: UpdateState[] = []
  const updates = new Updates({
    current,
    suffix,
    directory,
    changed: state => states.push(state),
    request: async (url, init) => {
      calls.push(url)
      return url === latest ? Response.json(release) : respond(url, init)
    }
  })
  return { updates, directory, file: join(directory, asset.name), calls, states }
}

test('concurrent checks download once, recheck cached bytes and reveal only verified files', async t => {
  const cdn = 'https://release-assets.githubusercontent.com/installer'
  const { updates, directory, file, calls, states } = await setup(t, url =>
    url === cdn ? new Response(bytes) : Response.redirect(cdn)
  )
  const revealed: string[] = []
  const show = () => updates.show(path => revealed.push(path))
  await Promise.all([updates.check(), updates.check()])
  assert.deepEqual(calls, [latest, asset.browser_download_url, cdn])
  assert.ok(
    states.some(s => s.status === 'downloading' && s.downloaded === bytes.length && s.total === bytes.length)
  )
  assert.deepEqual(updates.state, { status: 'ready', current, version: '2.0.0', readyVersion: '2.0.0' })
  assert.deepEqual((await readdir(directory)).sort(), [asset.name, `${asset.name}.json`])
  assert.equal(await readFile(file, 'utf8'), bytes)
  await show()
  assert.deepEqual(revealed, [file])

  calls.length = 0
  await updates.check()
  assert.deepEqual(calls, [latest])
  await writeFile(file, 'corrupt') // Same length, different digest.
  await show()
  assert.deepEqual(revealed, [file])
  assert.equal(updates.state.status, 'error')
  assert.equal(updates.state.readyVersion, undefined)
  await updates.check()
  assert.deepEqual(calls, [latest, latest, asset.browser_download_url, cdn])
  assert.equal(await readFile(file, 'utf8'), bytes)
})

test('refuse foreign or insecure redirects and discard partial or corrupt downloads', async t => {
  for (const [label, response] of Object.entries({
    foreign: Response.redirect('https://example.org/installer'),
    insecure: Response.redirect('http://release-assets.githubusercontent.com/installer'),
    corrupt: new Response('corrupt'),
    short: new Response(bytes.slice(1)),
    oversized: new Response(`${bytes}!`)
  })) {
    const { updates, directory, calls, states } = await setup(t, () => response)
    await updates.check()
    assert.deepEqual(calls, [latest, asset.browser_download_url])
    assert.equal(updates.state.status, 'error')
    assert.ok(!states.some(s => s.status === 'ready'))
    assert.deepEqual(await readdir(directory), [], label)
    await updates.show(() => assert.fail('Unverified file revealed'))
  }
})

test('auto-update can be disabled and unsupported platforms make no request', async () => {
  assert.equal(parseSettings({}).autoUpdate, true)
  assert.equal(parseSettings({ autoUpdate: false }).autoUpdate, false)
  const updates = new Updates({
    current,
    suffix: installerSuffix('linux', 'arm64'),
    directory: '',
    changed: () => assert.fail(),
    request: async () => assert.fail('Unexpected request')
  })
  await updates.check()
  assert.equal(updates.state.status, 'unavailable')
})

test('cancellation aborts the download, cleans up and allows a retry', async t => {
  let cancel = true
  let aborted = false
  const { updates, directory, states } = await setup(t, (_, init) => {
    if (cancel) {
      updates.cancel()
      aborted = !!init.signal?.aborted
      init.signal?.throwIfAborted()
    }
    return new Response(bytes)
  })
  await updates.check()
  assert.equal(aborted, true)
  assert.equal(updates.state.status, 'idle')
  assert.ok(states.some(s => s.status === 'downloading'))
  assert.deepEqual(await readdir(directory), [])
  cancel = false
  await updates.check()
  assert.equal(updates.state.status, 'ready')
})

test('404, an older release and invalid metadata have distinct outcomes', async t => {
  const directory = await temporaryDirectory(t)
  let response = new Response(null, { status: 404 })
  const calls: string[] = []
  const updates = new Updates({
    current,
    suffix,
    directory,
    changed: () => {},
    request: async url => {
      calls.push(url)
      return response
    }
  })
  await updates.check()
  assert.equal(updates.state.status, 'idle')
  assert.equal(updates.state.message, 'Стабильных выпусков пока нет.')
  response = Response.json(published('1.9.9'))
  await updates.check()
  assert.equal(updates.state.status, 'current')
  for (const data of [
    null,
    { message: 'unexpected data' },
    { draft: true },
    { prerelease: true },
    { ...release, tag_name: 'invalid' },
    { ...release, assets: null },
    { ...release, draft: 'false' },
    { ...release, prerelease: undefined },
    { ...release, assets: [{ ...asset, digest: 'broken' }] }
  ]) {
    response = Response.json(data)
    await updates.check()
    assert.equal(updates.state.status, 'error')
  }
  response = new Response('not json')
  await updates.check()
  assert.equal(updates.state.status, 'error')
  assert.match(updates.state.message ?? '', /формат/)
  assert.ok(calls.every(url => url === latest))
})

test('restart restores verified bytes with checks disabled or offline, and rechecks on reveal', async t => {
  const { updates, directory, file } = await setup(t, () => new Response(bytes))
  await updates.check()
  const calls: string[] = []
  const offline = (installed = current) =>
    new Updates({
      current: installed,
      suffix,
      directory,
      changed: () => {},
      request: async url => {
        calls.push(url)
        throw new Error('offline')
      }
    })
  const disabled = offline()
  await Promise.all([disabled.restore(), disabled.restore()])
  assert.equal(disabled.state.status, 'idle')
  assert.equal(disabled.state.readyVersion, '2.0.0')
  const revealed: string[] = []
  await disabled.show(path => revealed.push(path))
  const installed = offline('2.0.0')
  await installed.restore()
  assert.equal(installed.state.readyVersion, undefined)
  assert.deepEqual(calls, [])

  const startup = offline()
  await startup.check()
  assert.deepEqual(calls, [latest])
  assert.equal(startup.state.status, 'error')
  assert.equal(startup.state.readyVersion, '2.0.0')
  await startup.show(path => revealed.push(path))
  assert.deepEqual(revealed, [file, file])
  await writeFile(file, 'changed')
  await startup.show(() => assert.fail('Changed package revealed'))
  assert.equal(startup.state.readyVersion, undefined)
  const changed = offline()
  await changed.restore()
  assert.equal(changed.state.readyVersion, undefined)
})

test('restore rejects malformed cache records, other platforms and missing packages', async t => {
  const { updates, directory, file } = await setup(t, () => new Response(bytes))
  await updates.check()
  const info = JSON.parse(await readFile(`${file}.json`, 'utf8'))
  const restored = async (target = suffix) => {
    const cache = new Updates({ current, suffix: target, directory, changed: () => {} })
    await cache.restore()
    return cache.state.readyVersion
  }
  assert.equal(await restored('win-x64.exe'), undefined)
  for (const damaged of [
    '{}',
    '{',
    JSON.stringify({ ...info, version: '2.0.1' }),
    JSON.stringify({ ...info, size: 2 }),
    JSON.stringify({ ...info, digest: '0'.repeat(64) })
  ]) {
    await writeFile(`${file}.json`, damaged)
    assert.equal(await restored(), undefined)
  }
  await writeFile(`${file}.json`, JSON.stringify(info))
  await rm(file)
  assert.equal(await restored(), undefined)
})

test('a failed or cancelled newer download keeps the last verified installer accessible', async t => {
  const directory = await temporaryDirectory(t)
  let version = '2.0.1'
  let cancel = false
  const states: UpdateState[] = []
  const updates = new Updates({
    current,
    suffix,
    directory,
    changed: state => states.push(state),
    request: async url => {
      if (url === latest) return Response.json(published(version))
      if (cancel) updates.cancel()
      return new Response(version === '2.0.2' ? 'corrupt' : bytes)
    }
  })
  await updates.check()
  states.length = 0
  version = '2.0.2'
  await updates.check()
  assert.equal(updates.state.status, 'error')
  assert.ok(states.some(s => s.status === 'downloading'))
  assert.ok(states.every(s => s.readyVersion === '2.0.1'))
  cancel = true
  version = '2.0.3'
  await updates.check()
  assert.equal(updates.state.status, 'idle')
  assert.equal(updates.state.readyVersion, '2.0.1')
  const paths: string[] = []
  await updates.show(path => paths.push(path))
  assert.deepEqual(paths, [join(directory, `elphgram-2.0.1-${suffix}`)])
  cancel = false
  await updates.check()
  assert.equal(updates.state.readyVersion, version)
})

test('successive versions prune owned packages and abandoned partials, retaining unrelated files', async t => {
  const directory = await temporaryDirectory(t)
  const unrelated = [
    'notes.txt',
    'other.part',
    'elphgram-2.0.0-win-x64.exe.part',
    `elphgram-1.0.0-${suffix}`,
    `elphgram-1.0.0-${suffix}.json`,
    `elphgram-1.1.0-${suffix}`
  ]
  for (const name of unrelated) await writeFile(join(directory, name), 'keep')
  await writeFile(join(directory, `${asset.name}.part`), 'partial download')
  await writeFile(join(directory, `${asset.name}.json.part`), 'partial record')
  for (const version of ['2.0.1', '2.0.2', '2.0.3']) {
    const updates = new Updates({
      current,
      suffix,
      directory,
      changed: () => {},
      request: async url => (url === latest ? Response.json(published(version)) : new Response(bytes))
    })
    await updates.check()
    assert.equal(updates.state.readyVersion, version)
    const name = `elphgram-${version}-${suffix}`
    assert.deepEqual((await readdir(directory)).sort(), [...unrelated, name, `${name}.json`].sort())
  }
  for (const name of unrelated) assert.equal(await readFile(join(directory, name), 'utf8'), 'keep')
})

test('cleanup skips a running AppImage even when launched via another hard link', async t => {
  const directory = await temporaryDirectory(t)
  const suffix = 'linux-x86_64.AppImage'
  const running = join(directory, `elphgram-2.0.1-${suffix}`)
  const previous = process.env.APPIMAGE
  t.after(() => {
    if (previous === undefined) delete process.env.APPIMAGE
    else process.env.APPIMAGE = previous
  })
  let version = '2.0.1'
  const updates = new Updates({
    current,
    suffix,
    directory,
    changed: () => {},
    request: async url => (url === latest ? Response.json(published(version)) : new Response(bytes))
  })
  await updates.check()
  const launcher = join(directory, 'launcher.AppImage')
  await link(running, launcher)
  process.env.APPIMAGE = launcher
  version = '2.0.2'
  await updates.check()
  assert.equal(updates.state.readyVersion, version)
  assert.equal(await readFile(running, 'utf8'), bytes)
  delete process.env.APPIMAGE
  await updates.check()
  assert.equal((await readdir(directory)).includes(`elphgram-2.0.1-${suffix}`), false)
  assert.equal(await readFile(launcher, 'utf8'), bytes)
})
