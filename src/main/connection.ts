import { dialog, type BrowserWindow } from 'electron'

// Only repeat the initial GET. Never replay a form submission or an auth redirect.
export function connection(win: BrowserWindow, origin: string, settings: () => void) {
  const view = win.webContents
  let timer: NodeJS.Timeout | undefined
  let attempts = 0
  let reporting = false

  function cancel() {
    clearTimeout(timer)
    attempts = 0
  }

  async function failed(message: string) {
    cancel()
    if (reporting || win.isDestroyed()) return
    reporting = true
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', message: 'Не удалось открыть Elph Nova',
      detail: message + '\nПроверьте адрес сервера и подключение к сети организации.',
      buttons: ['Повторить', 'Настройки подключения', 'Закрыть'], defaultId: 0, cancelId: 2
    })
    reporting = false
    if (win.isDestroyed()) return
    if (response === 0) home()
    if (response === 1) settings()
  }

  function load() {
    clearTimeout(timer)
    attempts += 1
    timer = setTimeout(() => {
      view.stop()
      if (attempts === 1) load()
      else void failed('Сервер не ответил вовремя.')
    }, attempts === 1 ? 10_000 : 18_000)
    void view.loadURL(origin + '/web/').catch(() => {
      // did-fail-load provides the error code. Superseded navigations reject too.
    })
  }

  function home() {
    cancel()
    load()
  }

  view.on('will-navigate', cancel)
  view.on('will-redirect', event => { if (event.isMainFrame) cancel() })
  view.on('did-navigate', cancel)
  view.once('destroyed', cancel)
  view.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
    if (!mainFrame || code === -3 || win.isDestroyed()) return
    if (attempts === 1 && [-7, -21, -101, -102, -105, -118].includes(code)) {
      load()
      return
    }
    void failed('Ошибка загрузки (' + code + ').')
  })
  view.on('render-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit') void failed('Веб-клиент остановился.')
  })

  return { home, reload: () => {
    if (attempts || !view.getURL()) home()
    else view.reload()
  } }
}
