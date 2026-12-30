/**
 * @file connection.ts
 * @brief Контроль загрузки основного документа и восстановление соединения.
 */
import { type BrowserWindow, dialog } from 'electron'
import { trusted } from '../shared/site'

/** @brief Обработчики для открытого клиента и скрытого окна смены сервера. */
interface Hooks {
  /** @returns Выбрано ли окно активным клиентом. */
  active(): boolean
  /** Открывает форму изменения адреса. */
  settings(): void
  /** @param error Причина отказа, при успешной загрузке отсутствует. */
  completed(error?: string): void
}

/**
 * @brief Повторяет только первый GET при сетевой ошибке. Переходы формы и перенаправления не повторяются.
 * @param win Окно клиента.
 * @param origin Проверенный адрес сервера.
 * @param hooks Обработка успешной загрузки и отказа до показа окна.
 * @returns Команды навигации и признак пригодности текущего документа.
 */
export function connection(win: BrowserWindow, origin: string, hooks: Hooks) {
  const view = win.webContents
  let timer: NodeJS.Timeout | undefined
  let attempts = 0
  let reporting = false
  let valid = false
  let waiting = false

  function cancel() {
    clearTimeout(timer)
    attempts = 0
    waiting = false
  }

  async function failed(message: string) {
    cancel()
    valid = false
    if (reporting || win.isDestroyed()) return
    hooks.completed(message)
    if (!hooks.active()) return
    reporting = true
    try {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message: 'Не удалось открыть Elph Nova',
        detail: `${message}\nПроверьте адрес сервера и подключение к сети организации.`,
        buttons: ['Повторить', 'Сменить сервер', 'Закрыть'],
        defaultId: 0,
        cancelId: 2
      })
      if (win.isDestroyed() || !hooks.active() || valid) return
      if (response === 0) home()
      if (response === 1) hooks.settings()
    } finally {
      reporting = false
    }
  }

  function load() {
    clearTimeout(timer)
    waiting = true
    attempts += 1
    timer = setTimeout(
      () => {
        view.stop()
        if (attempts === 1) load()
        else void failed('Сервер не ответил вовремя.')
      },
      attempts === 1 ? 10_000 : 18_000
    )
    void view.loadURL(`${origin}/web/`).catch(() => {
      // Ошибки обрабатывает did-fail-load. Отменённая навигация тоже отклоняет Promise.
    })
  }

  function home() {
    cancel()
    load()
  }

  view.on('will-navigate', () => {
    attempts = 0
  })
  view.on('will-redirect', event => {
    if (event.isMainFrame) attempts = 0
  })
  view.on('did-navigate', (_event, url, code) => {
    attempts = 0
    valid = trusted(url, origin) && ((code >= 200 && code < 300) || code === 304)
    if (!valid) void failed(`Ошибка HTTP ${code}.`)
  })
  view.on('did-finish-load', () => {
    if (!valid) return
    cancel()
    hooks.completed()
  })
  view.once('destroyed', cancel)
  view.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
    if (!mainFrame || code === -3 || win.isDestroyed()) return
    if (attempts === 1 && [-7, -21, -101, -102, -105, -118].includes(code)) {
      load()
      return
    }
    void failed(`Ошибка загрузки (${code}).`)
  })
  view.on('render-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit') void failed('Веб-клиент остановился.')
  })

  return {
    home,
    valid: () => valid,
    blocked() {
      if (!waiting && valid) return false
      void failed('Сервер перенаправил запрос на другой сайт.')
      return true
    },
    reload() {
      if (waiting || !valid) home()
      else view.reload()
    }
  }
}
