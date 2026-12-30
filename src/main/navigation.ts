import { dialog, session, shell, type BrowserWindow, type WebContents } from 'electron'
import { createHash } from 'node:crypto'
import { chatPage, downloadAllowed, externalLink, trusted } from '../shared/site'

export function profile(origin: string) {
  // Isolate cookies, IndexedDB and service workers when switching servers.
  const key = createHash('sha256').update(origin).digest('hex')
  return session.fromPartition('persist:nova-' + key)
}

export function restrictNavigation(win: BrowserWindow, origin: string) {
  const view = win.webContents
  const site = view.session
  const local = (url: string) => trusted(url, origin)
  const isClient = (contents: WebContents | null) =>
    contents === view && !view.isDestroyed() && local(view.getURL())

  let asking = false
  async function external(url: string) {
    if (asking || !externalLink(url) || win.isDestroyed()) return
    asking = true
    try {
      const address = new URL(url)
      const answer = await dialog.showMessageBox(win, {
        type: 'question', message: 'Открыть ссылку во внешнем приложении?',
        detail: address.protocol === 'mailto:' ? 'Почтовое приложение' : address.origin,
        buttons: ['Отмена', 'Открыть'], defaultId: 0, cancelId: 0
      })
      if (answer.response === 1 && !win.isDestroyed()) await shell.openExternal(address.href)
    } catch {
      if (!win.isDestroyed()) dialog.showErrorBox('Elphgram Nova', 'Не удалось открыть ссылку.')
    } finally {
      asking = false
    }
  }

  view.on('will-navigate', event => {
    if (local(event.url)) return
    event.preventDefault()
    if (event.url.startsWith('blob:') && downloadAllowed(event.url, origin)) view.downloadURL(event.url)
    else void external(event.url)
  })
  view.on('will-redirect', event => {
    if (event.isMainFrame && !local(event.url)) {
      event.preventDefault()
      void external(event.url)
    }
  })
  view.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('blob:') && downloadAllowed(url, origin)) view.downloadURL(url)
    else if (local(url)) void view.loadURL(url).catch(() => {})
    else void external(url)
    return { action: 'deny' }
  })

  // Keep the default Save As dialog, including overwrite confirmation.
  const download = (event: Electron.Event, item: Electron.DownloadItem, sender: WebContents) => {
    if (!isClient(sender) || !downloadAllowed(item.getURL(), origin)) event.preventDefault()
  }
  site.on('will-download', download)
  site.setPermissionCheckHandler((sender, permission, requestingOrigin) =>
    isClient(sender) && local(requestingOrigin) &&
    (permission === 'fullscreen' || permission === 'clipboard-sanitized-write'))
  site.setPermissionRequestHandler((sender, permission, respond, details) => {
    if (!isClient(sender) || !details.isMainFrame || !local(details.requestingUrl)) return respond(false)
    if (permission === 'fullscreen' || permission === 'clipboard-sanitized-write') return respond(true)
    if (permission !== 'media' || !chatPage(details.requestingUrl, origin)) return respond(false)
    const types = 'mediaTypes' in details ? details.mediaTypes : undefined
    const devices = types?.length ? types.map(t => t === 'audio' ? 'микрофон' : 'камеру').join(' и ') :
      'микрофон и камеру'
    void dialog.showMessageBox(win, {
      type: 'question', message: 'Разрешить доступ к устройствам?',
      detail: origin + ' запрашивает ' + devices + '.', buttons: ['Запретить', 'Разрешить'],
      defaultId: 0, cancelId: 0
    }).then(({ response }) => respond(response === 1 && isClient(sender)), () => respond(false))
  })
  view.once('destroyed', () => {
    site.off('will-download', download)
    site.setPermissionCheckHandler(() => false)
    site.setPermissionRequestHandler((_w, _p, reply) => reply(false))
  })
}
