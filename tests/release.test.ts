/**
 * @file release.test.ts
 * @brief Проверки расчёта версии, повторной публикации и контрольных сумм на локальных данных.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { assertLatest, nextVersion, validateAssets } from '../scripts/release.ts'
import { releaseFiles } from '../src/shared/releases.ts'

test('first release and package version bumps set a floor, not an extra patch', () => {
  assert.equal(nextVersion('2.0.0-dev.4', []), '2.0.0')
  assert.equal(nextVersion('2.0.0-dev.4', ['v1.99.99', 'v2.0.0-rc.3']), '2.0.0')
  assert.equal(nextVersion('3.1.0', ['v3.0.8']), '3.1.0')
  assert.equal(nextVersion('2.0.0-dev.4', ['v2.0.0']), '2.0.1')
  assert.throws(() => nextVersion('invalid', []), /package version/)
})

test('only canonical stable vX.Y.Z tags participate, ordered numerically', () => {
  const tags = [
    'v10.11.9',
    'v9.99.99',
    'v10.9.87',
    'v10.11.12',
    'v10.11.10',
    'v11.0.0-rc.1',
    'v12.0.0+build',
    '13.0.0',
    'v14.01.0',
    'v15.0',
    'release/v16.0.0'
  ]
  assert.equal(nextVersion('2.0.0-dev.4', tags), '10.11.13')
})

test('rerunning an already tagged commit keeps its own stable version', () => {
  const tags = ['v2.0.4', 'v2.0.12', 'v3.0.0']
  assert.equal(nextVersion('2.0.0-dev.4', tags, ['v2.0.12', 'v2.0.4', 'v4.0.0-dev.1'], tags), '2.0.12')
  assert.equal(nextVersion('2.0.0-dev.4', tags, ['v3.1.0-beta.1']), '3.0.1')
})

test('an untagged ancestor of a stable release cannot become a newer release', () => {
  const tags = ['v2.0.5', 'v2.0.6-rc.2']
  assert.throws(() => nextVersion('2.0.0', tags, [], tags), /predates released commit v2\.0\.5/)
  assert.equal(nextVersion('2.0.0', tags, [], ['v2.0.6-rc.2']), '2.0.6')
})

/**
 * @brief Создаёт изолированную историю Git без удалённого репозитория.
 * @param t Контекст теста для очистки временного каталога.
 * @returns Рабочий каталог и команда для запуска Git в нём.
 */
function temporaryHistory(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'elphgram-history-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.org',
        '-c',
        'commit.gpgSign=false',
        '-c',
        'tag.gpgSign=false',
        ...args
      ],
      { cwd }
    )
  git('init', '--quiet', '--initial-branch=main')
  return { cwd, git }
}

test('version CLI recognizes the existing tag, a stale commit and the next release', t => {
  const { cwd, git } = temporaryHistory(t)
  git('commit', '--allow-empty', '-m', 'develop')
  git('commit', '--allow-empty', '-m', 'release')
  git('tag', 'v99.8.7')
  const script = fileURLToPath(new URL('../scripts/release.ts', import.meta.url))
  const run = () =>
    execFileSync(process.execPath, [script, 'version'], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
  assert.equal(run(), '99.8.7')
  git('commit', '--allow-empty', '-m', 'next merge')
  assert.equal(run(), '99.8.8')
  git('tag', 'v99.8.10')
  git('checkout', '--quiet', '--detach', 'v99.8.7')
  assert.equal(run(), '99.8.7')
  const check = () =>
    execFileSync(process.execPath, [script, 'assert-latest', '99.8.7'], { cwd, stdio: 'pipe' })
  assert.throws(check, /newer stable tag v99\.8\.10/)
  git('tag', '-d', 'v99.8.10')
  assert.doesNotThrow(check)
  git('checkout', '--quiet', '--detach', 'HEAD~1')
  assert.throws(run, /predates released commit v99\.8\.7/)
})

test('the publication guard compares stable versions numerically without affecting the plan', () => {
  const tags = ['v2.0.9', 'v2.0.10', 'v3.0.0-rc.1', 'v4.0.0+build', 'v5.00.0']
  assert.equal(nextVersion('2.0.0', tags, ['v2.0.9']), '2.0.9')
  assert.throws(() => assertLatest('2.0.9', tags), /newer stable tag v2\.0\.10/)
  assert.throws(() => assertLatest('v2.0.11', tags), /Invalid release version/)
  assert.doesNotThrow(() => assertLatest('2.0.10', tags))
  assert.doesNotThrow(() => assertLatest('2.0.11', tags))
  assert.doesNotThrow(() => assertLatest('2.0.0', []))
})

const version = '2.0.7'
const names = releaseFiles(version).sort()
const entries = names.map(name => ({ name, size: 3, regular: true }))

test('publish stops before mutating a missing or draft release behind a newer stable tag', t => {
  if (
    process.platform === 'win32' ||
    spawnSync('bash', ['-c', 'command -v jq && command -v sha256sum']).status !== 0
  ) {
    return t.skip('The publish job uses Bash, jq and sha256sum on Ubuntu')
  }
  const { cwd, git } = temporaryHistory(t)
  git('commit', '--allow-empty', '-m', 'initial release')
  git('tag', `v${version}`)
  git('commit', '--allow-empty', '-m', 'newer release')
  git('tag', 'v2.0.10')
  git('checkout', '--quiet', '--detach', `v${version}`)
  const sha = git('rev-parse', 'HEAD').toString().trim()
  for (const dir of ['scripts', 'src/shared', 'packages']) mkdirSync(join(cwd, dir), { recursive: true })
  for (const file of ['scripts/publish.sh', 'scripts/release.ts', 'src/shared/releases.ts']) {
    copyFileSync(new URL(`../${file}`, import.meta.url), join(cwd, file))
  }
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ type: 'module', version }))
  for (const name of names) writeFileSync(join(cwd, 'packages', name), name)
  execFileSync(process.execPath, ['scripts/release.ts', 'assets', version, 'packages'], { cwd })
  // Все вызовы gh обрабатывает функция дочерней оболочки. Запись запрещена.
  const script = `
    gh() {
      echo "gh $*" >&2
      [[ "$1 $2" == "release view" ]] || return 90
      [[ "$FIXTURE" != missing ]] || return 1
      local draft=true
      if [[ "$FIXTURE" == published ]]; then draft=false; fi
      printf '{"isDraft":%s,"targetCommitish":"%s"}' "$draft" "$GITHUB_SHA"
    }
    source scripts/publish.sh
  `
  for (const fixture of ['missing', 'draft', 'published']) {
    const result = spawnSync('bash', ['-c', script], {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        GITHUB_EVENT_NAME: 'push',
        GITHUB_REF: 'refs/heads/main',
        GITHUB_SHA: sha,
        VERSION: version,
        FIXTURE: fixture
      }
    })
    assert.match(result.stderr, /gh release view v2\.0\.7/)
    assert.doesNotMatch(result.stderr, /gh release (create|upload|edit)/)
    if (fixture === 'published') {
      assert.equal(result.status, 0)
      assert.match(result.stdout, /already been published/)
    } else {
      assert.equal(result.status, 1)
      assert.match(result.stderr, /newer stable tag v2\.0\.10/)
    }
  }
})

test('published filenames match the six electron-builder platform and architecture variants', () => {
  assert.deepEqual(names, [
    'elphgram-2.0.7-linux-amd64.deb',
    'elphgram-2.0.7-linux-x64.pacman',
    'elphgram-2.0.7-linux-x86_64.AppImage',
    'elphgram-2.0.7-mac-arm64.dmg',
    'elphgram-2.0.7-mac-x64.dmg',
    'elphgram-2.0.7-win-x64.exe'
  ])
  assert.deepEqual(validateAssets(version, entries.toReversed()), names)
})

test('staging rejects missing, empty, non-file, stale and unexpected artifacts', () => {
  assert.throws(() => validateAssets(version, entries.slice(1)), /Missing/)
  assert.throws(() => validateAssets(version, [{ ...entries[0], size: 0 }, ...entries.slice(1)]), /Empty/)
  assert.throws(
    () => validateAssets(version, [{ ...entries[0], regular: false }, ...entries.slice(1)]),
    /regular file/
  )
  assert.throws(() => validateAssets('2.0.8', entries), /Unexpected/)
  assert.throws(
    () => validateAssets(version, [...entries, { ...entries[0], name: 'latest.yml' }]),
    /Unexpected/
  )
  assert.throws(
    () => validateAssets(version, [...entries, { name: 'SHA256SUMS', regular: false, size: 1 }]),
    /regular file/
  )
  assert.throws(() => validateAssets('v2.0.7', entries), /stable version/)
})

test('assets CLI hashes binary fixtures and safely regenerates a deterministic SHA256SUMS', t => {
  const directory = mkdtempSync(join(tmpdir(), 'elphgram-release-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const script = fileURLToPath(new URL('../scripts/release.ts', import.meta.url))
  const expected = names
    .map((name, index) => {
      const data = Buffer.alloc(100_000 + index, 0xff - index)
      writeFileSync(join(directory, name), data)
      return `${createHash('sha256').update(data).digest('hex')}  ${name}\n`
    })
    .join('')
  for (let run = 0; run < 2; run++) {
    execFileSync(process.execPath, [script, 'assets', version, directory])
    assert.equal(readFileSync(join(directory, 'SHA256SUMS'), 'utf8'), expected)
  }
})
