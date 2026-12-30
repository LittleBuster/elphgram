import { Notification, type BrowserWindow } from 'electron'
import { validateNotice, type NoticeAction, type NoticeKind } from '../shared/notifications'
import type { NotificationOptions } from '../shared/settings'
import { chatPage } from '../shared/site'

export class Notices {
  private readonly live = new Map<string, { notice: Notification, kind: NoticeKind }>()
  private test?: Notification

  constructor(private readonly icon: string) {}

  check(options: NotificationOptions): boolean {
    if (!options.enabled || !Notification.isSupported()) return false
    this.test?.close()
    this.test = new Notification({
      title: 'Elphgram Nova', body: 'Проверка уведомлений на этом компьютере.',
      silent: !options.sound, icon: this.icon
    })
    this.test.show()
    return true
  }

  show(win: BrowserWindow, origin: string, input: unknown, options: NotificationOptions): boolean {
    const active = win.isFocused() && win.isVisible() && !win.isMinimized()
    const value = validateNotice(input, options, active)
    if (!value || this.live.has(value.id) || !Notification.isSupported()) return false
    // Some desktops omit close events for expired banners.
    if (this.live.size >= 64) {
      const oldest = this.live.keys().next().value
      if (oldest) this.dismiss(win, oldest)
    }
    const { id, kind, title, body, silent } = value
    const notice = new Notification({ title, body, silent, icon: this.icon })
    this.live.set(id, { notice, kind })
    const finish = (action: NoticeAction) => {
      if (this.live.get(id)?.notice !== notice) return
      this.live.delete(id)
      if (win.isDestroyed() || !chatPage(win.webContents.getURL(), origin)) return
      if (action === 'click') {
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
      }
      win.webContents.send('nova:action', id, action)
    }
    notice.once('click', () => finish('click'))
    notice.once('close', () => finish('close'))
    notice.once('failed', () => finish('close'))
    notice.show()
    return true
  }

  close(id: string) {
    const item = this.live.get(id)
    this.live.delete(id)
    item?.notice.close()
  }

  clear() {
    for (const id of this.live.keys()) this.close(id)
  }

  private dismiss(win: BrowserWindow, id: string) {
    this.close(id)
    win.webContents.send('nova:action', id, 'close')
  }

  update(win: BrowserWindow, old: NotificationOptions, next: NotificationOptions) {
    if (!next.enabled) this.test?.close()
    for (const [id, item] of this.live) {
      if (!next.enabled || next.preview > old.preview || (!next.meetings && item.kind !== 'MESSAGE')) {
        this.dismiss(win, id)
      }
    }
  }
}
