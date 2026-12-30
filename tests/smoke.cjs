// Launch the real build in a temporary Electron profile, with an in-memory Nova
// page and a notification sink. No server, account, desktop permission or DBus required.
const { app, BrowserWindow, Menu, dialog, Notification } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { version } = require('../package.json')
const { checkConnections, responseFor, watchSession } = require('./connections.cjs')

// Keep both the startup check and the manual check offline.
let updateChecks = 0
globalThis.fetch = async url => {
  assert.equal(url, 'https://api.github.com/repos/LittleBuster/elphgram/releases/latest')
  updateChecks++
  return new Response(null, { status: 404 })
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'elphgram-smoke-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
// Hidden Chromium windows on Windows and Linux can run at 1 fps, longer than
// the 250 ms scroll gesture. Only show windows on an explicitly selected test display.
const virtualDisplay =
  (process.platform === 'linux' || process.platform === 'win32') &&
  process.env.ELPHGRAM_TEST_DISPLAY === 'virtual'
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
let createdWindows = 0
app.on('browser-window-created', (_event, win) => {
  createdWindows++
  if (!virtualDisplay) win.show = win.showInactive = win.focus = () => {}
  win.webContents.setBackgroundThrottling(false)
})
const html = fs.readFileSync(path.join(__dirname, 'fixtures/conversation.html'), 'utf8')
const signin = fs.readFileSync(path.join(__dirname, 'fixtures/signin.html'), 'utf8')
const splash = fs.readFileSync(path.join(__dirname, 'fixtures/splash.html'), 'utf8')
const origin = 'https://example.test'
const pending = []
Notification.isSupported = () => true
Notification.prototype.show = function () {
  pending.push(this)
}
Notification.prototype.close = function () {
  this.emit('close')
}

const errors = []
dialog.showMessageBox = async (_window, options) => {
  errors.push(`Unexpected native dialog: ${options.message}`)
  return { response: options.cancelId ?? 0 }
}
app.on('session-created', ses => {
  watchSession(ses)
  ses.protocol.handle('https', request => {
    const url = new URL(request.url)
    const response = responseFor(url, signin)
    if (response) return response
    if (url.origin !== origin) return new Response('Blocked', { status: 403 })
    const body = url.pathname === '/web/' ? splash : url.pathname === '/web/chats' ? html : signin
    return new Response(body, { headers: { 'content-type': 'text/html;charset=utf-8' } })
  })
})
app.on('web-contents-created', (_e, contents) => {
  contents.on('preload-error', (_event, _path, error) => errors.push(error.message))
  contents.on('console-message', event => {
    if (event.level === 'error') errors.push(event.message)
  })
})
require('../dist/main.cjs')

async function waitFor(fn, label) {
  for (let i = 0; i < 160; i++) {
    const value = await fn()
    if (value) return value
    await delay(50)
  }
  throw new Error(`Timed out: ${label} ${errors.join(' / ')}`)
}
const windows = () => BrowserWindow.getAllWindows()
const settingsWindow = () => windows().find(w => w.webContents.getURL().startsWith('file:'))
const js = (win, expression) => win.webContents.executeJavaScript(expression)
async function settingsReady() {
  const panel = await waitFor(settingsWindow, 'settings window')
  await waitFor(
    () => js(panel, 'document.body && !document.body.inert && typeof window.elphgram === "object"'),
    'local bridge'
  )
  return panel
}

async function test() {
  await app.whenReady()
  const panel = await settingsReady()
  const logout = Menu.getApplicationMenu().getMenuItemById('logout')
  assert.equal(logout.enabled, false)
  assert.equal(
    await js(panel, 'document.body.classList.contains("welcome") && document.querySelector("header").hidden'),
    true
  )
  assert.equal(
    await js(panel, 'document.querySelector("[role=tab][aria-selected=true]").id'),
    'connection-tab'
  )
  assert.equal(await js(panel, 'document.documentElement.dataset.theme'), 'dark')
  assert.equal(updateChecks, 1)
  assert.equal(await js(panel, 'document.getElementById("update-settings").hidden'), true)
  await js(panel, 'document.getElementById("tray").click()')
  await js(
    panel,
    'document.getElementById("server").value = "https://example.test/web/"; document.getElementById("connect").requestSubmit()'
  )
  const win = await waitFor(
    () => windows().find(w => w.webContents.getURL() === `${origin}/web/`),
    'connection'
  )
  await waitFor(() => js(win, 'window.firstPaint'), 'splash')
  await waitFor(() => !settingsWindow(), 'connection accepted')
  assert.deepEqual(await js(win, 'window.firstPaint'), ['true', 'rgb(21, 22, 25)', 'none'])
  assert.equal(
    await js(
      win,
      'document.querySelector(".app-splash").classList.add("app-splash_failed"); document.querySelector(".app-splash__restart").checkVisibility()'
    ),
    true
  )
  console.log('OK Dark splash before site scripts, error recovery available')
  await win.loadURL(`${origin}/web/chats`)
  await waitFor(
    () =>
      js(
        win,
        'document.documentElement?.dataset.macTheme === "dark" && window.checkConversation !== undefined'
      ),
    'design'
  )
  assert.equal(
    await js(win, 'typeof window.elphgram + "/" + typeof window.require + "/" + typeof window.process'),
    'undefined/undefined/undefined'
  )
  const stored = JSON.parse(fs.readFileSync(path.join(profile, 'elphgram.json'), 'utf8'))
  assert.equal(stored.server, origin)
  assert.equal(stored.tray, false)
  console.log('OK First run, isolated settings and persisted origin')
  assert.equal(await js(win, 'window.checkConversation()'), 'ok')
  console.log('OK Chat UI, navigation, composer and scrolling')
  assert.equal(await js(win, 'Notification.requestPermission()'), 'granted')
  await js(
    win,
    'window.actions = []; window.notes = ["A","B"].map(name => { const n = new Notification(name, {tag:"MESSAGE",body:"Hidden"}); n.onclick = () => {actions.push(name); n.close()}; return n }); void 0'
  )
  await waitFor(() => pending.length === 2, 'two alerts')
  assert.equal(pending[0].body, 'Новое сообщение')
  pending[1].emit('click')
  await waitFor(() => js(win, 'actions.join("") === "B"'), 'click on the correct alert')
  console.log('OK Redaction and independent click handlers')

  const item = Menu.getApplicationMenu().items[0].submenu.items.find(entry => entry.label === 'Настройки…')
  item.click()
  const second = await settingsReady()
  await js(second, 'document.querySelector("[name=theme][value=mint]").click()')
  await waitFor(() => js(win, 'document.documentElement.dataset.macTheme === "mint"'), 'live theme switch')
  await js(second, 'document.getElementById("alerts").click()')
  await waitFor(async () => (await js(win, 'Notification.permission')) === 'denied', 'disabled notifications')
  await js(
    second,
    'document.getElementById("alerts").click(); document.querySelector("[name=preview][value=\\"0\\"]").click()'
  )
  await waitFor(() => js(win, 'Notification.permission === "granted"'), 'live notification preference')
  await js(win, 'for (let i=0; i<70; i++) new Notification("Team", { tag:"MESSAGE", body:String(i) })')
  await waitFor(() => pending.length === 72, 'alerts after 64 messages without dismissal')
  assert.equal(pending.at(-1).body, '69')
  assert.equal(logout.enabled, true)
  // The host may request sign-out, but it must never accept Nova's dialog.
  logout.click()
  await waitFor(() => js(win, 'document.getElementById("logout-dialog").open'), 'logout confirmation')
  assert.equal(await js(win, 'document.activeElement.id'), 'cancel-logout')
  assert.equal(await js(win, 'window.checkLogoutKeys()'), 'ok')
  await js(win, 'document.getElementById("cancel-logout").click()')
  assert.equal(win.webContents.getURL(), `${origin}/web/chats`)
  assert.equal(await js(second, 'document.body.classList.contains("welcome")'), false)
  second.close()
  await waitFor(() => second.isDestroyed() && !settingsWindow(), 'settings closed before logout')
  const beforeLogout = createdWindows
  logout.click()
  await waitFor(() => js(win, 'document.getElementById("logout-dialog").open'), 'second logout confirmation')
  await js(win, 'document.getElementById("accept-logout").click()')
  await waitFor(() => win.webContents.getURL() === `${origin}/auth/`, 'server sign-out')
  await waitFor(
    () =>
      js(
        win,
        'document.readyState === "complete" && document.documentElement.hasAttribute("data-mac-signin")'
      ),
    'login design'
  )
  assert.equal(logout.enabled, false)
  assert.equal(await js(win, 'typeof window.elphgram + "/" + Notification.name'), 'undefined/Notification')
  await waitFor(
    () => js(win, 'document.querySelector(".elphgram-server")?.checkVisibility()'),
    'server picker'
  )
  assert.equal(await js(win, 'document.querySelector(".elphgram-server span").textContent'), origin)
  assert.equal(await js(win, 'document.querySelector(".elphgram-server").form === null'), true)
  assert.equal(await js(win, 'document.querySelector(".login-block__auth button").checkVisibility()'), true)
  await js(win, 'window.checkSignin()')
  assert.equal(win.getBackgroundColor().toLowerCase(), '#0d1719')
  assert.deepEqual(
    windows().map(w => w.id),
    [win.id]
  )
  assert.equal(createdWindows, beforeLogout, 'logout must not create even a temporary server picker')
  console.log('OK Logout cancellation, confirmation and single-window sign-in')
  Menu.getApplicationMenu()
    .items[0].submenu.items.find(entry => entry.label === 'Сменить сервер…')
    .click()
  const picker = await settingsReady()
  await waitFor(
    () =>
      js(
        picker,
        '!document.querySelector("header").hidden && document.getElementById("connection-tab").ariaSelected === "true"'
      ),
    'change server'
  )
  assert.equal(createdWindows, beforeLogout + 1, 'one server picker on explicit request')
  assert.equal(windows().length, 2)
  assert.equal(await js(picker, 'document.getElementById("server").value'), origin)
  assert.equal(await js(picker, 'document.getElementById("server").selectionStart'), 0)
  assert.equal(await js(picker, 'document.getElementById("server").selectionEnd'), origin.length)
  assert.equal(await js(picker, 'document.getElementById("update-version").textContent'), `Версия ${version}`)
  assert.equal(await js(picker, 'document.getElementById("autoUpdate").checked'), true)
  // Сбой повторной проверки не должен убирать уже загруженный пакет или блокировать проверку.
  for (const status of ['ready', 'checking', 'error']) {
    picker.webContents.send('settings:update-state', {
      status,
      current: version,
      version: '2.1.0',
      readyVersion: '2.1.0',
      message: 'Нет сети'
    })
    await waitFor(
      () =>
        js(
          picker,
          `(() => {
      const reveal = document.getElementById('show-update')
      const check = document.getElementById('update-action')
      const status = document.getElementById('update-status')
      return reveal.checkVisibility() && !reveal.disabled && check.checkVisibility() &&
        check.disabled === ${status === 'checking'} && status.classList.contains('failed') === ${status === 'error'} &&
        reveal.getBoundingClientRect().right <= check.getBoundingClientRect().left
    })()`
        ),
      `installer button in state ${status}`
    )
  }
  await js(picker, 'document.getElementById("autoUpdate").click()')
  await waitFor(
    () => js(picker, 'window.elphgram.read().then(state => !state.settings.autoUpdate)'),
    'update switch'
  )
  assert.equal(JSON.parse(fs.readFileSync(path.join(profile, 'elphgram.json'), 'utf8')).autoUpdate, false)
  await js(picker, 'document.getElementById("update-action").click()')
  await waitFor(() => updateChecks === 2, 'manual update check')
  await waitFor(
    () =>
      js(
        picker,
        'document.getElementById("update-status").textContent === "Стабильных выпусков пока нет." && !document.getElementById("update-action").disabled'
      ),
    'no release yet'
  )
  assert.equal(await js(picker, 'document.getElementById("server").value'), origin)
  assert.equal(await js(picker, 'document.getElementById("show-update").hidden'), true)
  console.log('OK Startup and manual updates, cached installer offline, opt-out and no published versions')
  await js(picker, 'document.querySelector("[name=theme][value=light]").click()')
  await waitFor(() => js(win, 'document.documentElement.dataset.macTheme === "light"'), 'light theme')
  await win.loadURL(`${origin}/web/`)
  assert.deepEqual(await js(win, 'window.firstPaint'), ['false', 'rgb(255, 255, 255)', 'block'])
  assert.equal(win.getBackgroundColor().toLowerCase(), '#ffffff')
  if (!virtualDisplay) assert.ok(windows().every(w => !w.isVisible()))
  assert.deepEqual(errors, [])
  console.log('OK Live preferences, disabling alerts and separate sign-in page')
  await checkConnections({ win, picker, origin, profile, js, settingsReady, windows, waitFor })
  assert.deepEqual(errors, [])
}

function finish(code) {
  try {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 2 })
  } catch {
    /* OS cleans tmp */
  }
  app.exit(code)
}
setTimeout(() => {
  console.error('Electron test timeout', errors)
  finish(1)
}, 90_000)
test().then(
  () => finish(0),
  error => {
    console.error(error, errors)
    finish(1)
  }
)
