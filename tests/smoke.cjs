// Launch the real build in a temporary Electron profile, with an in-memory Nova
// page and a notification sink. No server, account, desktop permission or DBus required.
const { app, BrowserWindow, Menu } = require('electron')
const { Notification } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'elphgram-smoke-'))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
const html = fs.readFileSync(path.join(__dirname, 'fixtures/conversation.html'), 'utf8')
const origin = 'https://example.test'
const pending = []
Notification.isSupported = () => true
Notification.prototype.show = function () { pending.push(this) }
Notification.prototype.close = function () { this.emit('close') }

const errors = []
app.on('session-created', ses => {
  ses.protocol.handle('https', request => {
    const url = new URL(request.url)
    if (url.origin !== origin) return new Response('Blocked', { status: 403 })
    const body = url.pathname === '/web/' ? html : '<!doctype html><body>Sign in</body>'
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
  throw new Error('Timed out: ' + label + ' ' + errors.join(' / '))
}
const windows = () => BrowserWindow.getAllWindows()
const settingsWindow = () => windows().find(w => w.webContents.getURL().startsWith('file:'))
const js = (win, expression) => win.webContents.executeJavaScript(expression)
async function settingsReady() {
  const panel = await waitFor(settingsWindow, 'settings window')
  await waitFor(() => js(panel, 'document.body && !document.body.inert && typeof window.elphgram === "object"'), 'local bridge')
  return panel
}

async function test() {
  await app.whenReady()
  const panel = await settingsReady()
  assert.equal(await js(panel, 'document.querySelector("[role=tab][aria-selected=true]").id'), 'connection-tab')
  assert.equal(await js(panel, 'document.documentElement.dataset.theme'), 'dark')
  await js(panel, 'document.getElementById("tray").click()')
  await js(panel, 'document.getElementById("server").value = "https://example.test/web/"; document.getElementById("connect").requestSubmit()')
  const win = await waitFor(() => windows().find(w => w.webContents.getURL() === origin + '/web/'), 'connection')
  await waitFor(() => js(win, 'document.documentElement?.dataset.macTheme === "dark" && window.checkConversation !== undefined'), 'design')
  assert.equal(await js(win, 'typeof window.elphgram + "/" + typeof window.require + "/" + typeof window.process'), 'undefined/undefined/undefined')
  const stored = JSON.parse(fs.readFileSync(path.join(profile, 'elphgram.json'), 'utf8'))
  assert.equal(stored.server, origin)
  assert.equal(stored.tray, false)
  console.log('OK First run, isolated settings and persisted origin')
  assert.equal(await js(win, 'window.checkConversation()'), 'ok')
  console.log('OK Chat UI, navigation, composer and scrolling')
  assert.equal(await js(win, 'Notification.requestPermission()'), 'granted')
  await js(win, 'window.actions = []; window.notes = ["A","B"].map(name => { const n = new Notification(name, {tag:"MESSAGE",body:"Hidden"}); n.onclick = () => {actions.push(name); n.close()}; return n }); void 0')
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
  await waitFor(async () => await js(win, 'Notification.permission') === 'denied', 'disabled notifications')
  await js(second, 'document.getElementById("alerts").click(); document.querySelector("[name=preview][value=\\"0\\"]").click()')
  await waitFor(() => js(win, 'Notification.permission === "granted"'), 'live notification preference')
  await js(win, 'for (let i=0; i<70; i++) new Notification("Team", { tag:"MESSAGE", body:String(i) })')
  await waitFor(() => pending.length === 72, 'alerts after 64 messages without dismissal')
  assert.equal(pending.at(-1).body, '69')
  await win.loadURL(origin + '/auth/')
  await waitFor(() => js(win, 'document.documentElement.hasAttribute("data-mac-signin")'), 'login design')
  assert.equal(await js(win, 'typeof window.elphgram + "/" + Notification.name'), 'undefined/Notification')
  assert.deepEqual(errors, [])
  console.log('OK Live preferences, disabling alerts and separate sign-in page')
}

function finish(code) {
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 2 }) } catch { /* OS cleans tmp */ }
  app.exit(code)
}
setTimeout(() => { console.error('Electron test timeout', errors); finish(1) }, 45_000)
test().then(() => finish(0), error => { console.error(error, errors); finish(1) })
