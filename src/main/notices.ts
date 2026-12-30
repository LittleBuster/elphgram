/**
 * @file notices.ts
 * @brief Управление системными уведомлениями Electron и переходами к чатам Nova.
 */
import type { BrowserWindow, Notification } from 'electron'
import { type NoticeAction, type NoticeKind, validateNotice } from '../shared/notifications.ts'
import type { NotificationOptions } from '../shared/settings'
import { chatPage } from '../shared/site.ts'

/** @brief Результат проверки с учётом доступных сигналов операционной системы. */
type CheckResult = 'shown' | 'failed' | 'unknown'

/** @brief Хранит связь между баннерами текущей страницы и обработчиками Nova. */
export class Notices {
  /** Значок приложения в системном баннере. */
  private readonly icon: string
  /** Конструктор Electron или его тестовая реализация. */
  private readonly native: typeof Notification
  /** Активные баннеры, включая ожидающие клика в центре уведомлений. */
  private readonly live = new Map<string, { kind: NoticeKind; close: () => void }>()
  /** Снимает предыдущий тестовый баннер перед повторной проверкой. */
  private closeTest?: () => void

  /**
   * @param icon Путь к значку приложения.
   * @param native Конструктор системных уведомлений Electron.
   */
  constructor(icon: string, native: typeof Notification) {
    this.icon = icon
    this.native = native
  }

  /**
   * @brief Показывает тестовый баннер без участия веб-клиента.
   * @param options Настройки системных уведомлений пользователя.
   * @returns shown при подтверждении показа, failed при ошибке, unknown без ответа ОС.
   */
  async check(options: NotificationOptions): Promise<CheckResult> {
    this.closeTest?.()
    if (!options.enabled || !this.native.isSupported()) return 'failed'
    let notice: Notification
    try {
      notice = new this.native({
        title: 'Elphgram Nova',
        body: 'Проверка уведомлений на этом компьютере.',
        silent: !options.sound,
        icon: this.icon
      })
    } catch {
      return 'failed'
    }

    return new Promise<CheckResult>(resolve => {
      const finish = (result: CheckResult) => {
        clearTimeout(timeout)
        notice.off('show', shown)
        notice.off('failed', failed)
        notice.off('close', unconfirmed)
        resolve(result)
      }
      const shown = () => finish('shown')
      const failed = () => {
        this.closeTest = undefined
        finish('failed')
      }
      const unconfirmed = () => finish('unknown')
      const timeout = setTimeout(unconfirmed, 5000)
      this.closeTest = () => {
        this.closeTest = undefined
        unconfirmed()
        notice.close()
      }
      notice.once('show', shown)
      notice.once('failed', failed)
      notice.once('close', unconfirmed)
      try {
        notice.show()
      } catch {
        failed()
      }
    })
  }

  /**
   * @brief Передаёт разрешённый баннер в ОС и привязывает его к исходному чату.
   * @param win Окно клиента, создавшее уведомление.
   * @param origin Адрес сервера этого окна.
   * @param input Данные события от адаптера страницы.
   * @param options Актуальные настройки пользователя.
   * @returns Принят ли запрос на показ.
   */
  show(win: BrowserWindow, origin: string, input: unknown, options: NotificationOptions): boolean {
    const active = win.isFocused() && win.isVisible() && !win.isMinimized()
    const value = validateNotice(input, options, active)
    if (!value || this.live.has(value.id) || !this.native.isSupported()) return false
    // Некоторые окружения не сообщают о закрытии баннеров по таймауту.
    if (this.live.size >= 64) {
      const oldest = this.live.keys().next().value
      if (oldest) this.dismiss(win, oldest)
    }
    const { id, kind, title, body, silent, requireInteraction } = value
    let notice: Notification
    try {
      notice = new this.native({
        id,
        title,
        body,
        silent,
        icon: this.icon,
        // Запрашиваем длительный показ звонка в Windows и Linux.
        timeoutType: requireInteraction ? 'never' : 'default'
      })
    } catch {
      return false
    }
    const forget = () => {
      this.live.delete(id)
      notice.off('click', clicked)
      notice.off('close', closed)
      notice.off('failed', failed)
    }
    const finish = (action: NoticeAction) => {
      forget()
      if (win.isDestroyed() || !chatPage(win.webContents.getURL(), origin)) return
      if (action === 'click') {
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
      }
      win.webContents.send('nova:action', id, action)
    }
    const clicked = () => finish('click')
    const closed = (event: Electron.NotificationCloseEventParams) => {
      // После таймаута баннер всё ещё доступен в центре уведомлений Windows.
      if (event?.reason !== 'timedOut') finish('close')
    }
    const failed = () => finish('close')
    this.live.set(id, {
      kind,
      close: () => {
        forget()
        notice.close()
      }
    })
    notice.once('click', clicked)
    notice.on('close', closed)
    notice.once('failed', failed)
    try {
      notice.show()
      return true
    } catch {
      forget()
      return false
    }
  }

  /** @param id Идентификатор баннера, который Nova попросила закрыть. */
  close(id: string) {
    this.live.get(id)?.close()
  }

  /** @brief Снимает все уведомления предыдущей страницы при выходе или навигации. */
  clear() {
    for (const id of this.live.keys()) this.close(id)
  }

  /**
   * @brief Снимает баннер и освобождает его обработчики на странице.
   * @param win Окно чата.
   * @param id Идентификатор баннера.
   */
  private dismiss(win: BrowserWindow, id: string) {
    this.close(id)
    win.webContents.send('nova:action', id, 'close')
  }

  /**
   * @brief Снимает ранее показанные баннеры, которые больше нельзя показывать.
   * @param win Окно чата.
   * @param old Настройки до изменения.
   * @param next Новые параметры показа.
   */
  update(win: BrowserWindow, old: NotificationOptions, next: NotificationOptions) {
    if (!next.enabled) this.closeTest?.()
    for (const [id, item] of this.live) {
      if (!next.enabled || next.preview > old.preview || (!next.meetings && item.kind !== 'MESSAGE')) {
        this.dismiss(win, id)
      }
    }
  }
}
