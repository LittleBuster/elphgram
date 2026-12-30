import type { NoticeBridge } from '../shared/notifications'

// This function runs in the main world before Nova's scripts. Keep it self-contained.
// The page receives no IPC object, URL opener, filesystem or other Node APIs.
export function installNotifications(bridge: NoticeBridge) {
  const active = new Map<string, DesktopNotice>()
  let permission: NotificationPermission = 'default'
  let preview = 2

  class DesktopNotice extends EventTarget {
    readonly id = crypto.randomUUID()
    readonly tag: string
    onclick: ((e: Event) => void) | null = null
    onclose: ((e: Event) => void) | null = null
    onshow: ((e: Event) => void) | null = null

    static get permission() { return permission }
    static async requestPermission(callback?: (value: NotificationPermission) => void) {
      const current = await bridge.options().catch(() => null)
      permission = current?.enabled ? 'granted' : 'denied'
      preview = current?.preview ?? 2
      callback?.(permission)
      return permission
    }

    constructor(title: string, options: NotificationOptions = {}) {
      super()
      const kind = options.tag
      // Nova uses one MESSAGE tag for every room. Keep independent click targets.
      this.tag = kind === 'MESSAGE' ? kind + '.' + this.id : kind ?? ''
      if (permission !== 'granted' || (kind !== 'MESSAGE' && kind !== 'MEETING' && kind !== 'RECORDING')) return
      active.set(this.id, this)
      void bridge.show({
        id: this.id, kind, silent: options.silent === true,
        title: preview < 2 ? String(title ?? '').slice(0, 240) : '',
        body: preview === 0 ? String(options.body ?? '').slice(0, 800) : ''
      }).catch(() => false).then(shown => {
        if (!active.has(this.id)) return
        if (shown) this.emit('show')
        else this.finish(false)
      })
    }

    emit(type: 'show' | 'close' | 'click') {
      const event = new Event(type)
      this.dispatchEvent(event)
      this[('on' + type) as 'onshow' | 'onclick' | 'onclose']?.(event)
    }

    finish(notify: boolean) {
      if (!active.delete(this.id)) return
      if (notify) bridge.close(this.id)
      this.emit('close')
    }

    close() { this.finish(true) }
  }

  bridge.onOptions(current => {
    preview = current.preview
    permission = current.enabled ? 'granted' : 'denied'
  })
  bridge.subscribe((id, action) => {
    const item = active.get(id)
    if (!item) return
    try {
      if (action === 'click') item.emit('click')
    } finally {
      item.finish(false)
    }
  })
  Object.defineProperty(window, 'Notification', { value: DesktopNotice, configurable: true })
  window.addEventListener('pagehide', () => {
    for (const item of active.values()) item.close()
  })
  void DesktopNotice.requestPermission()
}
