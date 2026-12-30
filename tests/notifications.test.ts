/**
 * @file notifications.test.ts
 * @brief Тесты адаптера Nova и системных уведомлений без окон, сети и реальных баннеров.
 */
import assert from 'node:assert/strict'
import { EventEmitter, getEventListeners } from 'node:events'
import { type TestContext, test } from 'node:test'
import type { BrowserWindow, Notification as Native, NotificationConstructorOptions } from 'electron'
import { Notices } from '../src/main/notices.ts'
import { installNotifications } from '../src/preload/notification-adapter.ts'
import type { Notice, NoticeAction, NoticeBridge } from '../src/shared/notifications.ts'
import { defaults, type NotificationOptions } from '../src/shared/settings.ts'

const origin = 'https://nova.example.org'
const options: NotificationOptions = { ...defaults.notifications, preview: 0 }

/** @returns Подмены Electron и окна чатов с управляемыми событиями ОС. */
function fixture() {
  const issued: Banner[] = []
  const actions: [string, NoticeAction][] = []
  const listeners = new Set<(id: string, action: NoticeAction) => void>()
  let focused = false
  let minimized = true
  class Banner extends EventEmitter {
    static isSupported() {
      return true
    }
    readonly options: NotificationConstructorOptions
    closed = false
    constructor(input: NotificationConstructorOptions) {
      super()
      this.options = input
      issued.push(this)
    }
    show() {}
    close() {
      this.closed = true
      this.emit('close', { reason: 'applicationHidden' })
    }
  }
  const win = {
    isDestroyed: () => false,
    isFocused: () => focused,
    isVisible: () => !minimized,
    isMinimized: () => minimized,
    restore() {
      minimized = false
    },
    show() {},
    focus() {
      focused = true
    },
    webContents: {
      getURL: () => `${origin}/web/`,
      send(channel: string, id: string, action: NoticeAction) {
        assert.equal(channel, 'nova:action')
        actions.push([id, action])
        for (const listener of listeners) listener(id, action)
      }
    }
  } as unknown as BrowserWindow
  const notices = new Notices('mock', Banner as unknown as typeof Native)
  const show = (input: Partial<Notice> = {}) => {
    const value = { id: crypto.randomUUID(), kind: 'MESSAGE', ...input }
    assert.ok(notices.show(win, origin, value, options))
    return value.id
  }
  return { Banner, issued, actions, listeners, win, notices, show }
}

test('click after Windows banner timeout still opens the original chat exactly once', () => {
  const { win, issued, actions, show } = fixture()
  const first = show()
  show()
  issued[0].emit('close', { reason: 'timedOut' })
  assert.deepEqual(actions, [])
  issued[0].emit('click')
  issued[0].emit('click')
  issued[0].emit('close', { reason: 'userCanceled' })
  assert.deepEqual(actions, [[first, 'click']])
  assert.ok(win.isFocused() && !win.isMinimized())
})

test('dismissal, failure, explicit close and navigation retire timed out banners', () => {
  const { issued, actions, notices, show } = fixture()
  const ids = Array.from({ length: 4 }, () => show())
  for (const item of issued) item.emit('close', { reason: 'timedOut' })
  issued[0].emit('close', { reason: 'userCanceled' })
  issued[1].emit('failed')
  notices.close(ids[2])
  notices.clear()
  for (const item of issued) item.emit('click')
  assert.deepEqual(actions, [
    [ids[0], 'close'],
    [ids[1], 'close']
  ])
  assert.ok(issued[2].closed && issued[3].closed)
})

test('retained notifications are bounded and cleared on stricter privacy settings', () => {
  const { win, issued, actions, notices, show } = fixture()
  const oldest = show()
  issued[0].emit('close', { reason: 'timedOut' })
  for (let i = 0; i < 64; i++) show()
  assert.deepEqual(actions, [[oldest, 'close']])
  assert.ok(issued[0].closed)
  notices.update(win, options, { ...options, preview: 2 })
  for (const item of issued) item.emit('click')
  assert.ok(issued.every(item => item.closed))
  assert.equal(actions.length, 65)
  assert.ok(actions.every(([, action]) => action === 'close'))
})

test('test notification waits for native confirmation, failure or a bounded timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { Banner, issued, notices } = fixture()
  const pending = notices.check(options)
  issued[0].emit('failed')
  assert.equal(await pending, 'failed')
  const noResponse = notices.check(options)
  t.mock.timers.tick(5000)
  assert.equal(await noResponse, 'unknown')
  assert.deepEqual(issued[1].eventNames(), [])
  Banner.prototype.show = function () {
    this.emit('show')
  }
  assert.equal(await notices.check(options), 'shown')
  Banner.prototype.show = () => {
    throw new Error('test failure')
  }
  assert.equal(await notices.check(options), 'failed')
  assert.equal(await notices.check({ ...options, enabled: false }), 'failed')
  assert.equal(issued.length, 4)
})

test('disabling notifications cancels a pending check and ignores late replies', async () => {
  const { win, issued, notices } = fixture()
  const pending = notices.check(options)
  notices.update(win, options, { ...options, enabled: false })
  assert.ok(issued[0].closed)
  assert.deepEqual(issued[0].eventNames(), [])
  issued[0].emit('show')
  assert.equal(await pending, 'unknown')
})

/**
 * @param t Контекст теста для восстановления глобального окружения.
 * @returns Тестовую страницу с мостом между адаптером и подменой Electron.
 */
function page(t: TestContext) {
  const native = fixture()
  const browser = Object.assign(new EventTarget(), {
    Notification: class {} as unknown as typeof Notification
  })
  const settings = new Set<(value: NotificationOptions) => void>()
  const bridge: NoticeBridge = {
    options: async () => options,
    show: async input => native.notices.show(native.win, origin, input, options),
    close: id => native.notices.close(id),
    onOptions(listener) {
      settings.add(listener)
      return () => settings.delete(listener)
    },
    subscribe(listener) {
      native.listeners.add(listener)
      return () => native.listeners.delete(listener)
    }
  }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window')
  })
  return { ...native, browser, settings, bridge }
}

test('only incoming meetings requesting interaction persist until Nova closes them', async t => {
  const { browser, bridge, issued, actions, show } = page(t)
  const dispose = installNotifications(bridge)
  assert.equal(await browser.Notification.requestPermission(), 'granted')
  const meeting = new browser.Notification('Call', { tag: 'MEETING', requireInteraction: true })
  let closed = 0
  meeting.onclose = () => {
    closed++
  }
  new browser.Notification('Meeting', { tag: 'MEETING' })
  new browser.Notification('Recording', { tag: 'RECORDING', requireInteraction: true })
  new browser.Notification('Message', { tag: 'MESSAGE', requireInteraction: true })
  show({ kind: 'MESSAGE', requireInteraction: true })
  assert.deepEqual(
    issued.map(item => item.options.timeoutType),
    ['never', 'default', 'default', 'default', 'default']
  )
  meeting.close()
  meeting.close()
  assert.ok(issued[0].closed)
  assert.equal(closed, 1)
  assert.deepEqual(actions, [])
  dispose()
})

test('SPA cleanup restores the browser API, closes banners and removes stale listeners', async t => {
  const { browser, bridge, issued, settings, listeners } = page(t)
  const original = Object.getOwnPropertyDescriptor(browser, 'Notification')
  for (let i = 0; i < 2; i++) {
    const dispose = installNotifications(bridge)
    assert.equal(await browser.Notification.requestPermission(), 'granted')
    const first = new browser.Notification('One', { tag: 'MESSAGE' })
    const last = new browser.Notification('Two', { tag: 'MESSAGE' })
    assert.notEqual(first.tag, last.tag)
    let clicks = 0
    first.onclick = () => {
      clicks++
      first.close()
    }
    issued.at(-2)?.emit('click')
    assert.equal(clicks, 1)
    assert.equal(settings.size, 1)
    assert.equal(listeners.size, 1)
    assert.equal(getEventListeners(browser, 'pagehide').length, 1)
    dispose()
    dispose()
    assert.ok(issued.at(-1)?.closed)
    assert.equal(settings.size, 0)
    assert.equal(listeners.size, 0)
    assert.equal(getEventListeners(browser, 'pagehide').length, 0)
    assert.deepEqual(Object.getOwnPropertyDescriptor(browser, 'Notification'), original)
  }
  assert.equal(issued.length, 4)
})

test('permission replies cannot overwrite a newer setting or reactivate a disposed adapter', async t => {
  const { browser, bridge, settings, issued } = page(t)
  const dispose = installNotifications(bridge)
  const adapter = browser.Notification
  const first = adapter.requestPermission()
  for (const listener of settings) listener({ ...options, enabled: false })
  assert.equal(await first, 'denied')
  new adapter('Suppressed', { tag: 'MESSAGE' })
  const pending = adapter.requestPermission()
  dispose()
  assert.equal(await pending, 'denied')
  new adapter('Stale', { tag: 'MESSAGE' })
  assert.deepEqual(issued, [])
})
