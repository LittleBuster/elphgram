/**
 * @file connections.cjs
 * @brief Проверки навигации и смены профиля Electron без доступа к сети и устройствам.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { app, Menu, dialog } = require('electron')

const other = 'https://other.test'
const broken = 'https://broken.test'
const redirect = 'https://redirect.test'
const permissions = new WeakMap()
let formRequests = 0

/** @brief Сохраняет обработчики для проверки их жизненного цикла без настоящего доступа к камере. */
function watchSession(ses) {
  const handlers = {}
  permissions.set(ses, handlers)
  for (const name of ['setPermissionCheckHandler', 'setPermissionRequestHandler']) {
    const original = ses[name].bind(ses)
    ses[name] = callback => {
      handlers[name] = callback
      original(callback)
    }
  }
}

function responseFor(url, signin) {
  if (url.pathname === '/submitted') formRequests++
  if (url.pathname === '/error' || url.origin === broken) return new Response('', { status: 502 })
  if (url.origin === redirect) return Response.redirect('https://outside.test/')
  if (url.origin === other) {
    if (url.pathname === '/web/') return Response.redirect(`${other}/auth/`)
    return new Response(signin, { headers: { 'content-type': 'text/html;charset=utf-8' } })
  }
}

async function checkConnections({ win, picker, origin, profile, js, settingsReady, windows, waitFor }) {
  const file = path.join(profile, 'elphgram.json')
  const persisted = () => JSON.parse(fs.readFileSync(file, 'utf8')).server
  const application = Menu.getApplicationMenu()
  const logout = application.getMenuItemById('logout')
  const command = label => application.items[0].submenu.items.find(entry => entry.label === label).click()
  const open = () => {
    command('Сменить сервер…')
    return settingsReady()
  }
  const submit = (panel, address) =>
    js(
      panel,
      'document.getElementById("server").value = ' +
        JSON.stringify(address) +
        ';document.getElementById("connect").requestSubmit()'
    )
  async function reject(panel, address, error) {
    await submit(panel, address)
    await waitFor(() => js(panel, '!document.querySelector("#connect button").disabled'), address)
    assert.match(await js(panel, 'document.getElementById("server-error").textContent'), error)
    assert.equal(persisted(), origin)
    assert.equal(await js(win, 'document.querySelector("textarea").value'), 'draft')
    assert.equal(windows().length, 2)
  }
  async function accept(panel, address) {
    await submit(panel, address)
    await waitFor(() => panel.isDestroyed(), `commit ${address}`)
    assert.equal(persisted(), address)
    assert.equal(windows().length, 1)
    return windows()[0]
  }
  const oldDialog = dialog.showMessageBox
  let consent = 0
  let media = 0
  let blocked = 0
  let recovery = 0
  dialog.showMessageBox = async (owner, options) => {
    if (options.message === 'Сменить сервер?') return { response: consent }
    if (options.message.startsWith('Разрешить доступ')) {
      media++
      return { response: 0 }
    }
    if (options.message.startsWith('Отправка формы')) {
      blocked++
      return { response: 0 }
    }
    if (options.message.startsWith('Не удалось открыть Elph')) {
      assert.match(options.detail, /502/)
      recovery++
      return { response: 0 }
    }
    return oldDialog(owner, options)
  }

  async function checkPermissions(client) {
    const view = client.webContents
    const hooks = permissions.get(view.session)
    assert.equal(hooks.setPermissionCheckHandler(view, 'fullscreen', origin), true)
    assert.equal(hooks.setPermissionCheckHandler(view, 'fullscreen', other), false)
    const before = media
    const allowed = await new Promise(resolve =>
      hooks.setPermissionRequestHandler(view, 'media', resolve, {
        isMainFrame: true,
        requestingUrl: view.getURL(),
        mediaTypes: ['audio']
      })
    )
    assert.equal(allowed, false)
    assert.equal(media, before + 1)
  }

  await win.loadURL(`${origin}/error`).catch(error => assert.equal(error.errno, -3))
  await waitFor(() => recovery === 1 && logout.enabled && !win.webContents.isLoading(), 'HTTP error retry')
  await waitFor(() => js(win, 'Notification.permission === "granted"'), 'chat adapter')
  for (let i = 0; i < 2; i++) {
    await js(win, 'history.pushState(null, "", "/auth/")')
    await waitFor(
      () =>
        js(
          win,
          'Notification.name === "Notification" && document.documentElement.hasAttribute("data-mac-signin")'
        ),
      'SPA sign-in'
    )
    assert.equal(logout.enabled, false)
    await js(win, 'history.pushState(null, "", "/web/")')
    await waitFor(
      () =>
        js(
          win,
          'Notification.permission === "granted" && !document.documentElement.hasAttribute("data-mac-signin")'
        ),
      'SPA chat'
    )
    assert.equal(logout.enabled, true)
  }
  await js(
    win,
    'document.body.insertAdjacentHTML("beforeend", \'<form method="post" target="_blank" action="/submitted"><input name="field" value="sample"></form>\');document.forms[0].requestSubmit()'
  )
  await waitFor(() => blocked === 1, 'POST blocked')
  assert.equal(formRequests, 0)
  assert.equal(win.webContents.getURL(), `${origin}/web/`)
  const view = win.webContents
  const download = view.downloadURL
  let downloaded
  view.downloadURL = url => {
    downloaded = url
  }
  try {
    await js(win, 'void window.open(URL.createObjectURL(new Blob(["attachment"])), "_blank")')
    await waitFor(() => downloaded, 'attachment')
    assert.ok(downloaded.startsWith(`blob:${origin}/`))
    assert.equal(view.getURL(), `${origin}/web/`)
  } finally {
    view.downloadURL = download
  }
  await js(win, 'void window.open("/web/?link=ok", "_blank")')
  await waitFor(() => view.getURL() === `${origin}/web/?link=ok` && !view.isLoading(), 'normal link')
  assert.equal(windows().length, 2)
  console.log('OK HTTP recovery, SPA route cleanup, attachments, links and no POST-to-GET conversion')

  await checkPermissions(win)
  assert.equal(await accept(picker, origin), win)
  await checkPermissions(win)
  const second = await open()
  await js(win, 'document.body.insertAdjacentHTML("beforeend", "<textarea>draft</textarea>")')
  await reject(second, broken, /502/)
  await reject(second, redirect, /перенаправил/)
  await reject(second, other, /отменена/)
  consent = 1
  fs.mkdirSync(`${file}.tmp`)
  try {
    await reject(second, other, /Не удалось/)
  } finally {
    fs.rmdirSync(`${file}.tmp`)
  }
  await win.webContents.executeJavaScript('window.onbeforeunload = () => false; void 0', true)
  await reject(second, other, /Закрытие отменено/)
  await js(win, 'window.onbeforeunload = null')
  await checkPermissions(win)
  const next = await accept(second, other)
  assert.equal(next.webContents.getURL(), `${other}/auth/`)
  assert.equal(logout.enabled, false)
  const again = await accept(await open(), origin)
  await checkPermissions(again)
  assert.equal(formRequests, 0)
  console.log('OK Session ownership, failed writes, redirects, refusal, beforeunload and A → B → A')

  const panel = await open()
  await again.webContents.executeJavaScript('window.onbeforeunload = () => false; void 0', true)
  // Отказ в закрытии после before-quit не должен глушить последующие события обновлений.
  app.emit('before-quit')
  const veto = new Promise(resolve => again.webContents.once('will-prevent-unload', resolve))
  again.close()
  await veto
  await js(again, 'window.onbeforeunload = null')
  await js(
    panel,
    'window.received = []; window.elphgram.subscribeUpdate(s => received.push(s.status));window.elphgram.checkUpdate()'
  )
  await waitFor(
    () => js(panel, 'received.includes("checking") && received.includes("idle")'),
    'quit cancelled'
  )
  console.log('OK Client receives updates after cancellation of quit')
  again.close()
  await waitFor(() => again.isDestroyed(), 'close client only')
  command('Показать Elphgram Nova')
  await waitFor(() => windows().length === 2 && logout.enabled, 'restore chat alongside settings')
  const restored = windows().find(w => w !== panel)
  await checkPermissions(restored)
  assert.equal(restored.webContents.getURL(), `${origin}/web/`)
  app.emit('second-instance')
  assert.equal(windows().length, 2)
  dialog.showMessageBox = oldDialog
  console.log('OK Show command, second instance and chat recovery with settings still open')
}

module.exports = { checkConnections, responseFor, watchSession }
