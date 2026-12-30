import {
  app, BrowserWindow, dialog, nativeTheme, Notification, shell,
  type IpcMainEvent, type IpcMainInvokeEvent, type WebPreferences
} from 'electron'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { version } from '../../package.json'
import { parseSettings, serverOrigin, type Settings, type SettingsPage, type SettingsState } from '../shared/settings'
import { chatPage, trusted, unreadCount } from '../shared/site'
import { connection } from './connection'
import { desktop, icon } from './desktop'
import { profile, restrictNavigation } from './navigation'
import { Notices } from './notices'
import { readSettings, storeSettings } from './storage'
import { installerSuffix } from '../shared/releases'
import { Updates } from './updates'

const appName = 'Elphgram Nova'
const settingsFile = join(__dirname, 'settings', 'index.html')
const localURL = pathToFileURL(settingsFile).href
const isolated: WebPreferences = {
  sandbox: true, contextIsolation: true, nodeIntegration: false,
  webSecurity: true, webviewTag: false, spellcheck: false
}

let client: BrowserWindow | undefined
let panel: BrowserWindow | undefined
let navigation: ReturnType<typeof connection> | undefined
let chrome: ReturnType<typeof desktop>
let quitting = false
let settings = readSettings()
const notices = new Notices(icon)
let updates: Updates

function initUpdates() {
  let packageType = ''
  if (process.platform === 'linux' && app.isPackaged && !process.env.APPIMAGE) {
    try {
      packageType = readFileSync(join(process.resourcesPath, 'package-type'), 'utf8').trim()
    } catch { /* Portable builds use AppImage. */ }
  }
  return new Updates({
    current: version,
    directory: join(app.getPath('userData'), 'updates'),
    suffix: installerSuffix(process.platform, process.arch, packageType, Boolean(process.env.APPIMAGE)),
    changed: state => {
      if (quitting) return
      if (panel && !panel.webContents.isDestroyed()) panel.webContents.send('settings:update-state', state)
      if (state.status !== 'ready') return
      const owner = panel ?? client
      if (!owner || !owner.isVisible()) return
      void dialog.showMessageBox(owner, {
        type: 'info', message: 'Обновление Elphgram Nova ' + state.version + ' загружено',
        detail: 'Контрольная сумма проверена. Откройте папку, чтобы установить обновление.',
        buttons: ['Показать в папке', 'Позже'], defaultId: 0, cancelId: 1
      }).then(({ response }) => {
        if (response === 0 && !quitting) return updates.show(shell.showItemInFolder)
      }).catch(() => { /* The owning window may have closed. */ })
    }
  })
}

function clientBackground() {
  if (settings.theme === 'mint') return '#0d1719'
  return nativeTheme.shouldUseDarkColors ? '#151619' : '#ffffff'
}

function applyAppearance() {
  nativeTheme.themeSource = settings.theme === 'mint' ? 'dark' : settings.theme
  client?.setBackgroundColor(clientBackground())
  const hadTray = chrome.hasTray()
  chrome.toggle(settings.tray && Boolean(client))
  if (client && hadTray && !chrome.hasTray() && !client.isVisible()) client.show()
}

function show() {
  const window = client ?? panel
  if (!window) return settings.server ? connect() : openSettings('connection')
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function openSettings(page: SettingsPage = 'appearance') {
  const state = (): SettingsState => ({
    page: settings.server ? page : 'connection',
    settings, update: updates.state, notificationsSupported: Notification.isSupported()
  })
  if (panel) {
    panel.webContents.send('settings:update', state())
    if (panel.isMinimized()) panel.restore()
    panel.show()
    panel.focus()
    return
  }
  const win = new BrowserWindow({
    title: 'Настройки ' + appName, icon, show: false, useContentSize: true,
    width: 560, height: 600, minWidth: 470, minHeight: 500,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#191c21' : '#f6f7fa',
    autoHideMenuBar: true, maximizable: false, fullscreenable: false,
    webPreferences: { ...isolated, preload: join(__dirname, 'settings-preload.cjs') }
  })
  panel = win
  const view = win.webContents
  view.setWindowOpenHandler(() => ({ action: 'deny' }))
  view.on('will-navigate', event => event.preventDefault())
  view.on('will-redirect', event => event.preventDefault())
  function local(event: IpcMainEvent | IpcMainInvokeEvent) {
    const frame = event.senderFrame
    if (win !== panel || !frame || frame !== view.mainFrame || frame.url !== localURL) {
      throw new Error('Settings window required')
    }
  }
  view.ipc.handle('settings:read', event => {
    local(event)
    return state()
  })
  view.ipc.handle('settings:save', (event, raw: unknown) => {
    local(event)
    const next = { ...parseSettings(raw), server: settings.server }
    storeSettings(next)
    const old = settings
    settings = next
    applyAppearance()
    if (old.autoUpdate && !next.autoUpdate) updates.cancel()
    if (client) {
      notices.update(client, old.notifications, next.notifications)
      client.webContents.setBackgroundThrottling(!next.notifications.enabled)
      client.webContents.send('nova:update', settings)
    }
    return settings
  })
  view.ipc.handle('settings:connect', (event, value: unknown) => {
    local(event)
    const server = serverOrigin(value)
    if (!server) throw new Error('Expected an HTTPS server')
    const next = { ...settings, server }
    storeSettings(next)
    settings = next
    connect()
    setImmediate(() => { if (!win.isDestroyed()) win.close() })
  })
  view.ipc.handle('settings:test', event => {
    local(event)
    return notices.check(settings.notifications)
  })
  view.ipc.handle('settings:check-update', event => {
    local(event)
    void updates.check()
  })
  view.ipc.handle('settings:show-update', event => {
    local(event)
    return updates.show(shell.showItemInFolder)
  })
  view.ipc.on('settings:close', event => {
    if (event.senderFrame === view.mainFrame && event.senderFrame?.url === localURL) win.close()
  })
  win.once('closed', () => { panel = undefined })
  win.once('ready-to-show', () => win.show())
  void win.loadFile(settingsFile)
}

function connect() {
  const origin = settings.server
  if (!origin) return openSettings('connection')
  const win = new BrowserWindow({
    title: appName, icon, show: false, width: 1260, height: 840, minWidth: 700, minHeight: 520,
    backgroundColor: clientBackground(),
    autoHideMenuBar: true,
    webPreferences: {
      ...isolated, session: profile(origin), backgroundThrottling: !settings.notifications.enabled,
      preload: join(__dirname, 'nova-preload.cjs'), additionalArguments: ['--elphgram-origin=' + origin]
    }
  })
  // Create the replacement before disposing of the previous window (last-window policy).
  client?.destroy()
  client = win
  applyAppearance()
  const view = win.webContents
  // An unreachable server can delay the first paint. Keep the menu and
  // connection dialog accessible even then, without reopening a hidden window.
  const reveal = () => win.show()
  const fallback = setTimeout(reveal, 1500)
  const cancelReveal = () => {
    clearTimeout(fallback)
    win.off('ready-to-show', reveal)
  }
  win.once('ready-to-show', reveal)
  win.once('show', cancelReveal)
  win.once('closed', cancelReveal)
  restrictNavigation(win, origin)
  navigation = connection(win, origin, () => openSettings('connection'))
  const fromNova = (event: IpcMainEvent | IpcMainInvokeEvent, chatOnly = true) => {
    const frame = event.senderFrame
    const check = chatOnly ? chatPage : trusted
    return win === client && frame && frame === view.mainFrame && check(frame.url, origin)
  }
  view.ipc.handle('nova:read', event => fromNova(event, false) ? settings : null)
  view.ipc.handle('nova:notification-options', event => fromNova(event) ? settings.notifications : null)
  view.ipc.handle('nova:notify', (event, raw: unknown) =>
    Boolean(fromNova(event)) && notices.show(win, origin, raw, settings.notifications))
  view.ipc.on('nova:close', (event, id: unknown) => {
    if (fromNova(event) && typeof id === 'string') notices.close(id)
  })
  view.ipc.on('nova:open-settings', event => {
    if (fromNova(event)) openSettings()
  })
  view.ipc.on('nova:connection', event => {
    if (fromNova(event, false)) openSettings('connection')
  })
  view.ipc.on('nova:logout-unavailable', event => {
    if (!fromNova(event)) return
    void dialog.showMessageBox(win, {
      type: 'info', message: 'Не удалось открыть меню выхода Elph',
      detail: 'Откройте «Мой профиль» и выберите «Выйти».', buttons: ['Хорошо']
    })
  })
  win.on('page-title-updated', (event, title) => {
    event.preventDefault()
    if (client === win) chrome.badge(chatPage(view.getURL(), origin) ? unreadCount(title) : 0)
  })
  view.on('did-navigate', () => {
    notices.clear()
    chrome.badge(0)
    if (client === win) chrome.enableLogout(chatPage(view.getURL(), origin))
  })
  view.on('render-process-gone', () => notices.clear())
  win.on('close', event => {
    if (!quitting && settings.closeToTray && chrome.hasTray()) {
      event.preventDefault()
      win.hide()
    }
  })
  win.once('closed', () => {
    if (client !== win) return
    notices.clear()
    chrome.enableLogout(false)
    chrome.badge(0)
    chrome.toggle(false)
    navigation = undefined
    client = undefined
  })
  navigation.home()
}

function start() {
  app.setAppUserModelId('io.github.littlebuster.elphgram')
  updates = initUpdates()
  chrome = desktop({
    show, settings: () => openSettings(), connection: () => openSettings('connection'),
    logout: () => {
      if (!client || !chatPage(client.webContents.getURL(), settings.server)) return
      show()
      client.webContents.send('nova:logout')
    },
    home: () => navigation?.home(),
    reload: () => navigation?.reload(),
    back: () => {
      const history = client?.webContents.navigationHistory
      if (history?.canGoBack()) history.goBack()
    },
    forward: () => {
      const history = client?.webContents.navigationHistory
      if (history?.canGoForward()) history.goForward()
    }
  })
  applyAppearance()
  nativeTheme.on('updated', () => client?.setBackgroundColor(clientBackground()))
  app.on('activate', show)
  app.on('second-instance', show)
  app.on('before-quit', () => {
    quitting = true
    updates.cancel()
  })
  app.on('window-all-closed', () => app.quit())
  show()
  if (settings.autoUpdate) void updates.check()
}

app.setName(appName)
if (app.requestSingleInstanceLock()) {
  void app.whenReady().then(start).catch(() => {
    dialog.showErrorBox(appName, 'Не удалось запустить приложение.')
    app.quit()
  })
} else {
  app.quit()
}
