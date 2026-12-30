/**
 * @file index.ts
 * @brief Управление окнами, жизненным циклом клиента и локальным IPC Elphgram Nova.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  dialog,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  Notification,
  nativeTheme,
  shell,
  type WebPreferences
} from 'electron'
import { version } from '../../package.json'
import { installerSuffix } from '../shared/releases'
import { parseSettings, type SettingsPage, type SettingsState, serverOrigin } from '../shared/settings'
import { chatPage, trusted, unreadBadge } from '../shared/site'
import { connection } from './connection'
import { desktop, icon } from './desktop'
import { profile, restrictNavigation } from './navigation'
import { Notices } from './notices'
import { readSettings, storeSettings } from './storage'
import { Updates } from './updates'

const appName = 'Elphgram Nova'
const settingsFile = join(__dirname, 'settings', 'index.html')
const localURL = pathToFileURL(settingsFile).href
const isolated: WebPreferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
  webviewTag: false,
  spellcheck: false
}

let client: BrowserWindow | undefined
let panel: BrowserWindow | undefined
let navigation: ReturnType<typeof connection> | undefined
let chrome: ReturnType<typeof desktop>
let quitting = false
let switching = false
let retiring: BrowserWindow | undefined
let pendingNotice: string | undefined
let settings = readSettings()
const notices = new Notices(icon, Notification)
let updates: Updates

/** @brief Откладывает сообщение об обновлении, пока пользователь не откроет окно. */
function announceUpdate() {
  const owner = panel?.isVisible() ? panel : client
  if (quitting || !owner?.isVisible() || !pendingNotice || pendingNotice !== updates.state.readyVersion)
    return
  const release = pendingNotice
  pendingNotice = undefined
  void dialog
    .showMessageBox(owner, {
      type: 'info',
      message: `Обновление Elphgram Nova ${release} загружено`,
      detail: 'Контрольная сумма проверена. Откройте папку, чтобы установить обновление.',
      buttons: ['Показать в папке', 'Позже'],
      defaultId: 0,
      cancelId: 1
    })
    .then(async ({ response }) => {
      if (response === 0 && !quitting && release === updates.state.readyVersion) {
        await updates.show(shell.showItemInFolder)
      }
    })
    .catch(() => {
      /* Окно могло закрыться. */
    })
}

/** @returns Менеджер пакетов для текущей платформы и способа установки. */
function initUpdates() {
  let packageType = ''
  if (process.platform === 'linux' && app.isPackaged && !process.env.APPIMAGE) {
    try {
      packageType = readFileSync(join(process.resourcesPath, 'package-type'), 'utf8').trim()
    } catch {
      /* Portable builds use AppImage. */
    }
  }
  return new Updates({
    current: version,
    directory: join(app.getPath('userData'), 'updates'),
    suffix: installerSuffix(process.platform, process.arch, packageType, Boolean(process.env.APPIMAGE)),
    changed: state => {
      if (quitting) return
      if (panel && !panel.webContents.isDestroyed()) panel.webContents.send('settings:update-state', state)
      if (state.status !== 'ready') return
      pendingNotice = state.readyVersion
      announceUpdate()
    }
  })
}

/** @returns Цвет фона окна до первой отрисовки сайта. */
function clientBackground() {
  if (settings.theme === 'mint') return '#0d1719'
  return nativeTheme.shouldUseDarkColors ? '#151619' : '#ffffff'
}

/** @brief Синхронизирует тему и трей, сохраняя доступ к скрытому клиенту. */
function applyAppearance() {
  nativeTheme.themeSource = settings.theme === 'mint' ? 'dark' : settings.theme
  client?.setBackgroundColor(clientBackground())
  const hadTray = chrome.hasTray()
  chrome.toggle(settings.tray && Boolean(client))
  if (client && hadTray && !chrome.hasTray() && !client.isVisible()) client.show()
}

/** @brief Возвращает окно чата, даже если на экране остались только настройки. */
function show() {
  if (!client && settings.server && !switching) return connect()
  const window = client ?? panel
  if (!window) return openSettings('connection')
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

/**
 * @brief Открывает единственное локальное окно настроек и регистрирует его команды.
 * @param page Запрошенная вкладка, до первого подключения доступен только ввод адреса.
 */
function openSettings(page: SettingsPage = 'appearance') {
  const state = (): SettingsState => ({
    page: settings.server ? page : 'connection',
    settings,
    update: updates.state,
    notificationsSupported: Notification.isSupported()
  })
  if (panel) {
    panel.webContents.send('settings:update', state())
    if (panel.isMinimized()) panel.restore()
    panel.show()
    panel.focus()
    return
  }
  const win = new BrowserWindow({
    title: `Настройки ${appName}`,
    icon,
    show: false,
    useContentSize: true,
    width: 560,
    height: 600,
    minWidth: 470,
    minHeight: 500,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#191c21' : '#f6f7fa',
    autoHideMenuBar: true,
    maximizable: false,
    fullscreenable: false,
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
    if (retiring) throw new Error('Server change in progress')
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
    return switchServer(server, win)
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
  win.once('closed', () => {
    panel = undefined
  })
  win.on('show', announceUpdate)
  win.once('ready-to-show', () => win.show())
  void win.loadFile(settingsFile)
}

/**
 * @brief Создаёт изолированное окно. До активации доступны только чтение настроек и загрузка сайта.
 * @param origin Адрес сервера для этой сессии.
 * @returns Скрытое окно с управлением загрузкой и результатом первой навигации.
 */
function createClient(origin: string) {
  const win = new BrowserWindow({
    title: appName,
    icon,
    show: false,
    width: 1260,
    height: 840,
    minWidth: 700,
    minHeight: 520,
    backgroundColor: clientBackground(),
    autoHideMenuBar: true,
    webPreferences: {
      ...isolated,
      session: profile(origin),
      backgroundThrottling: !settings.notifications.enabled,
      preload: join(__dirname, 'nova-preload.cjs'),
      additionalArguments: [`--elphgram-origin=${origin}`]
    }
  })
  const view = win.webContents
  const active = () => client === win
  const initial = Promise.withResolvers<string | undefined>()
  const control = connection(win, origin, {
    active,
    settings: () => openSettings('connection'),
    completed(error) {
      initial.resolve(error)
      if (active() && error) resetChat()
    }
  })
  restrictNavigation(win, origin, active, control.blocked)
  const fromNova = (event: IpcMainEvent | IpcMainInvokeEvent, chatOnly = true, readOnly = false) => {
    const frame = event.senderFrame
    const check = chatOnly ? chatPage : trusted
    return (readOnly || active()) && frame && frame === view.mainFrame && check(frame.url, origin)
  }
  view.ipc.handle('nova:read', event =>
    fromNova(event, false, true) ? { ...settings, server: origin } : null
  )
  view.ipc.handle('nova:notification-options', event =>
    fromNova(event, true, true) ? settings.notifications : null
  )
  view.ipc.handle(
    'nova:notify',
    (event, raw: unknown) =>
      Boolean(fromNova(event)) && notices.show(win, origin, raw, settings.notifications)
  )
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
      type: 'info',
      message: 'Не удалось открыть меню выхода Elph',
      detail: 'Откройте «Мой профиль» и выберите «Выйти».',
      buttons: ['Хорошо']
    })
  })
  win.on('page-title-updated', (event, title) => {
    event.preventDefault()
    if (active()) chrome.badge(inChat() ? unreadBadge(title) : 0)
  })
  const inChat = () => control.valid() && chatPage(view.getURL(), origin)
  view.on('did-navigate', () => {
    if (!active()) return
    resetChat()
    chrome.enableLogout(inChat())
  })
  view.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
    if (!isMainFrame) return
    view.send('nova:route')
    if (!active()) return
    if (!inChat()) resetChat()
    else chrome.enableLogout(true)
  })
  view.on('will-prevent-unload', () => {
    if (active()) quitting = false
  })
  win.on('show', announceUpdate)
  win.on('close', event => {
    if (active() && retiring !== win && !quitting && settings.closeToTray && chrome.hasTray()) {
      event.preventDefault()
      win.hide()
    }
  })
  win.once('closed', () => {
    initial.resolve('Подключение отменено.')
    if (!active()) return
    resetChat()
    chrome.toggle(false)
    navigation = undefined
    client = undefined
  })
  return { win, control, result: initial.promise, inChat }
}

/** @brief Удаляет баннеры и команды предыдущего документа. */
function resetChat() {
  notices.clear()
  chrome.enableLogout(false)
  chrome.badge(0)
}

/** @param next Подготовленное окно, которое становится единственным активным клиентом. */
function activate(next: ReturnType<typeof createClient>) {
  client = next.win
  navigation = next.control
  applyAppearance()
  chrome.enableLogout(next.inChat())
  if (next.inChat()) chrome.badge(unreadBadge(client.webContents.getTitle()))
  client.webContents.setBackgroundThrottling(!settings.notifications.enabled)
  if (client.webContents.getURL()) client.webContents.send('nova:update', settings)
}

/** @brief Открывает сохранённый сервер. При медленной сети меню остаётся доступным. */
function connect() {
  const next = createClient(settings.server)
  activate(next)
  const { win } = next
  const reveal = () => win.show()
  const fallback = setTimeout(reveal, 1500)
  const cancelReveal = () => {
    clearTimeout(fallback)
    win.off('ready-to-show', reveal)
  }
  win.once('ready-to-show', reveal)
  win.once('show', cancelReveal)
  win.once('closed', cancelReveal)
  next.control.home()
}

/**
 * @brief Закрывает документ штатно, сохраняя право Nova отменить уход со страницы.
 * @param previous Окно с возможным несохранённым черновиком.
 * @returns Разрешил ли сайт закрытие.
 */
function closeClient(previous: BrowserWindow) {
  const view = previous.webContents
  return new Promise<boolean>(resolve => {
    const refused = () => {
      previous.off('closed', closed)
      resolve(false)
    }
    const closed = () => {
      view.off('will-prevent-unload', refused)
      resolve(true)
    }
    view.once('will-prevent-unload', refused)
    previous.once('closed', closed)
    previous.close()
  })
}

/**
 * @brief Проверяет новый сервер до смены профиля и восстанавливает адрес при отмене закрытия.
 * @param server Проверенный HTTPS-адрес.
 * @param owner Окно с формой подключения.
 * @returns Сообщение для формы в случае отказа.
 */
async function switchServer(server: string, owner: BrowserWindow) {
  if (switching || quitting) return 'Подключение уже выполняется.'
  if (client && settings.server === server) {
    if (!navigation?.valid()) navigation?.home()
    show()
    setImmediate(() => {
      if (!owner.isDestroyed()) owner.close()
    })
    return
  }
  const next = createClient(server)
  switching = true
  const discard = () => {
    if (!retiring && !next.win.isDestroyed() && next.win !== client) next.win.destroy()
  }
  owner.once('closed', discard)
  try {
    next.control.home()
    const error = await next.result
    if (error) return error
    if (client) {
      const { response } = await dialog.showMessageBox(owner, {
        type: 'question',
        message: 'Сменить сервер?',
        detail: `Откроется ${server}. Несохранённые изменения в текущем чате могут потеряться.`,
        buttons: ['Отмена', 'Сменить сервер'],
        defaultId: 0,
        cancelId: 0
      })
      if (response !== 1) return 'Смена сервера отменена.'
    }
    if (quitting || owner.isDestroyed() || next.win.isDestroyed() || !next.control.valid()) {
      return 'Подключение прервано.'
    }
    const updated = { ...settings, server }
    try {
      storeSettings(updated)
    } catch {
      return 'Не удалось сохранить адрес сервера. Проверьте доступ к каталогу настроек.'
    }
    if (client) {
      retiring = client
      if (!(await closeClient(client))) {
        storeSettings(settings)
        return 'Закрытие отменено. Завершите работу с текущим чатом и повторите попытку.'
      }
    }
    settings = updated
    activate(next)
    show()
    setImmediate(() => {
      if (!owner.isDestroyed()) owner.close()
    })
    return
  } finally {
    retiring = undefined
    switching = false
    owner.off('closed', discard)
    discard()
  }
}

/** @brief Запускает меню, окна и проверку обновлений после готовности Electron. */
function start() {
  app.setAppUserModelId('io.github.littlebuster.elphgram')
  updates = initUpdates()
  chrome = desktop({
    show,
    settings: () => openSettings(),
    connection: () => openSettings('connection'),
    logout: () => {
      if (!client || !navigation?.valid() || !chatPage(client.webContents.getURL(), settings.server)) return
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
  })
  app.on('will-quit', () => updates.cancel())
  app.on('window-all-closed', () => app.quit())
  show()
  if (settings.autoUpdate) void updates.check()
  else void updates.restore()
}

app.setName(appName)
if (app.requestSingleInstanceLock()) {
  void app
    .whenReady()
    .then(start)
    .catch(() => {
      dialog.showErrorBox(appName, 'Не удалось запустить приложение.')
      app.quit()
    })
} else {
  app.quit()
}
