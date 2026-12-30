/**
 * @file desktop.ts
 * @brief Системное меню, область уведомлений и индикатор непрочитанных сообщений.
 */

import { join } from 'node:path'
import { app, Menu, type MenuItemConstructorOptions, nativeImage, Tray } from 'electron'

const mac = process.platform === 'darwin'
const assets = join(__dirname, 'assets')
/** @brief Файл значка для окон и системных уведомлений на текущей платформе. */
export const icon = join(assets, process.platform === 'win32' ? 'icon.ico' : 'icon.png')

/** @brief Команды окна, используемые главным меню и треем. */
interface DesktopActions {
  /** Выводит клиент на передний план или восстанавливает его окно. */
  show(): void
  /** Открывает локальные параметры оформления. */
  settings(): void
  /** Показывает вкладку смены сервера. */
  connection(): void
  /** Инициирует штатное подтверждение выхода из учётной записи. */
  logout(): void
  /** Загружает стартовую страницу текущего сервера. */
  home(): void
  /** Обновляет документ или повторяет неудавшееся подключение. */
  reload(): void
  /** Переходит к предыдущей записи истории навигации. */
  back(): void
  /** Возвращается к следующей записи истории навигации. */
  forward(): void
}

/**
 * @param actions Команды клиента.
 * @returns Методы синхронизации видимости трея, метки и доступности выхода из аккаунта.
 */
export function desktop(actions: DesktopActions) {
  const name = 'Elphgram Nova'
  const settings = { label: 'Настройки…', accelerator: 'CmdOrCtrl+,', click: actions.settings }
  const connection = { label: 'Сменить сервер…', accelerator: 'CmdOrCtrl+Shift+S', click: actions.connection }
  const logout = { id: 'logout', label: 'Выйти из аккаунта…', enabled: false, click: actions.logout }
  const quit = { label: `Завершить ${name}`, accelerator: 'CmdOrCtrl+Q', click: () => app.quit() }
  const show = { label: `Показать ${name}`, click: actions.show }
  const menu: MenuItemConstructorOptions[] = [
    {
      label: mac ? name : 'Файл',
      submenu: [
        { role: 'about', label: 'О программе' },
        settings,
        connection,
        logout,
        { type: 'separator' },
        show,
        { role: 'close', label: 'Закрыть окно' },
        { type: 'separator' },
        quit
      ]
    },
    {
      label: 'Правка',
      submenu: [
        { role: 'undo', label: 'Отменить' },
        { role: 'redo', label: 'Повторить' },
        { type: 'separator' },
        { role: 'cut', label: 'Вырезать' },
        { role: 'copy', label: 'Копировать' },
        { role: 'paste', label: 'Вставить' },
        { role: 'selectAll', label: 'Выделить всё' }
      ]
    },
    {
      label: 'Вид',
      submenu: [
        { role: 'zoomIn', label: 'Увеличить' },
        { role: 'zoomOut', label: 'Уменьшить' },
        { role: 'resetZoom', label: 'Обычный размер' },
        { role: 'togglefullscreen', label: 'Полный экран' }
      ]
    },
    {
      label: 'Переход',
      submenu: [
        { label: 'Назад', accelerator: mac ? 'Cmd+[' : 'Alt+Left', click: actions.back },
        { label: 'Вперёд', accelerator: mac ? 'Cmd+]' : 'Alt+Right', click: actions.forward },
        { label: 'Обновить', accelerator: 'CmdOrCtrl+R', click: actions.reload },
        { label: 'На главную', accelerator: 'CmdOrCtrl+Shift+H', click: actions.home }
      ]
    }
  ]
  if (mac) menu.push({ role: 'windowMenu', label: 'Окно' })
  const applicationMenu = Menu.buildFromTemplate(menu)
  Menu.setApplicationMenu(applicationMenu)
  function enableLogout(enabled: boolean) {
    const item = applicationMenu.getMenuItemById('logout')
    if (item) item.enabled = enabled
  }
  let tray: Tray | undefined
  let count: number | '•' = 0
  function badge(value: number | '•') {
    count = value
    const label = count === '•' ? count : count > 99 ? '99+' : String(count)
    if (mac) app.dock?.setBadge(count ? label : '')
    else if (process.platform === 'linux') app.setBadgeCount(count === '•' ? 0 : count)
    tray?.setToolTip(count ? `${name} · ${label}` : name)
  }
  function toggle(enabled: boolean) {
    if (!enabled) {
      tray?.destroy()
      tray = undefined
    } else if (!tray) {
      const image = nativeImage.createFromPath(join(assets, mac ? 'trayTemplate.png' : 'tray.png'))
      if (mac) image.setTemplateImage(true)
      try {
        tray = new Tray(image)
        tray.setContextMenu(Menu.buildFromTemplate([show, settings, connection, { type: 'separator' }, quit]))
        tray.on('click', actions.show)
        tray.on('double-click', actions.show)
        badge(count)
      } catch {
        tray?.destroy()
        tray = undefined
      }
    }
  }
  return { toggle, badge, enableLogout, hasTray: () => Boolean(tray) }
}
