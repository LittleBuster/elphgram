import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { selectInstaller, Updates } from '../src/main/updates.ts'
import { installerSuffix, releaseFiles } from '../src/shared/releases.ts'
import { parseSettings, type UpdateState } from '../src/shared/settings.ts'

const current = '2.0.0-dev.5'
const latest = 'https://api.github.com/repos/LittleBuster/elphgram/releases/latest'
const bytes = 'package'
const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const release = {
  tag_name: 'v2.0.0', draft: false, prerelease: false,
  assets: releaseFiles('2.0.0').map(name => ({
    name, size: bytes.length, state: 'uploaded', digest,
    browser_download_url: 'https://github.com/LittleBuster/elphgram/releases/download/v2.0.0/' + name
  }))
}
const suffix = 'mac-arm64.dmg'
const asset = release.assets.find(item => item.name.endsWith(suffix))!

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
    assert.equal(selectInstaller(release, current, target)?.name, 'elphgram-2.0.0-' + expected)
  }
})

test('ignore installed or older versions, drafts and non-stable tags', () => {
  for (const installed of ['2.0.0', '2.0.0+build', '2.0.1-dev.1', '10.0.0']) {
    assert.equal(selectInstaller(release, installed, suffix), null)
  }
  for (const change of [{ draft: true }, { prerelease: true }, { tag_name: 'v2.1.0-rc.1' }, { tag_name: '2.0.0' }]) {
    assert.equal(selectInstaller({ ...release, ...change }, current, suffix), null)
  }
})

test('require one uploaded asset with the expected URL, size and digest', () => {
  const invalid = [
    { state: 'new' }, { size: 0 }, { size: 1.5 }, { size: 512 * 1024 * 1024 + 1 },
    { digest: 'sha256:abcd' }, { browser_download_url: 'https://example.org/file' }
  ]
  for (const assets of [[], [asset, asset], ...invalid.map(change => [{ ...asset, ...change }])]) {
    assert.throws(() => selectInstaller({ ...release, assets }, current, suffix), /пакета/)
  }
})

async function setup(t: TestContext, respond: (url: string, init: RequestInit) => Response) {
  const directory = await mkdtemp(join(tmpdir(), 'elphgram-updates-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const calls: string[] = []
  const states: UpdateState[] = []
  const updates = new Updates({
    current, suffix, directory, changed: state => states.push(state),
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
    url === cdn ? new Response(bytes) : Response.redirect(cdn))
  const revealed: string[] = []
  const show = () => updates.show(path => revealed.push(path))
  await Promise.all([updates.check(), updates.check()])
  assert.deepEqual(calls, [latest, asset.browser_download_url, cdn])
  assert.ok(states.some(s => s.status === 'downloading' && s.downloaded === bytes.length && s.total === bytes.length))
  assert.deepEqual(updates.state, { status: 'ready', current, version: '2.0.0' })
  assert.deepEqual(await readdir(directory), [asset.name])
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
  await updates.check()
  assert.deepEqual(calls, [latest, latest, asset.browser_download_url, cdn])
  assert.equal(await readFile(file, 'utf8'), bytes)
})

test('refuse foreign or insecure redirects and discard partial or corrupt downloads', async t => {
  for (const [label, response] of Object.entries({
    foreign: Response.redirect('https://example.org/installer'),
    insecure: Response.redirect('http://release-assets.githubusercontent.com/installer'),
    corrupt: new Response('corrupt'), short: new Response(bytes.slice(1)), oversized: new Response(bytes + '!')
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
    current, suffix: installerSuffix('linux', 'arm64'), directory: '', changed: () => assert.fail(),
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
