import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateNotice } from '../src/shared/notifications.ts'
import { defaults, parseSettings, serverOrigin } from '../src/shared/settings.ts'
import {
  chatPage,
  downloadAllowed,
  externalLink,
  trusted,
  unreadBadge,
  unreadCount
} from '../src/shared/site.ts'

const origin = 'https://nova.example.org'

test('first run, stored preferences and invalid options', () => {
  assert.deepEqual(parseSettings(null), defaults)
  assert.equal(parseSettings({}).theme, 'dark')
  const stored = { ...defaults, server: origin, theme: 'mint' }
  assert.deepEqual(parseSettings(stored), stored)
  assert.deepEqual(
    parseSettings({ theme: 'oops', layout: { font: 100 }, notifications: { preview: -1 }, other: 'ignored' }),
    defaults
  )
  assert.equal(parseSettings({ tray: false, closeToTray: true }).closeToTray, false)
})

test('connection accepts only an HTTPS server, optionally ending in /web/', () => {
  assert.equal(serverOrigin(' HTTPS://NOVA.EXAMPLE.ORG:443/web/ '), origin)
  assert.equal(serverOrigin(`${origin}:8443`), `${origin}:8443`)
  for (const bad of [
    null,
    123,
    'http://example.org',
    'file:///tmp',
    'https://user@example.org',
    `${origin}/web/room`,
    `${origin}?query`,
    `${origin}/auth/`,
    `${origin}/#room`
  ]) {
    assert.equal(serverOrigin(bad), '')
  }
})

test('navigation, downloads and web integration have separate scopes', () => {
  assert.ok(trusted(`${origin}/auth/`, origin))
  assert.ok(!chatPage(`${origin}/auth/`, origin))
  assert.ok(chatPage(`${origin}/web/chat`, origin))
  assert.ok(!chatPage(`${origin}/webview`, origin))
  assert.ok(!trusted(`${origin}:8443`, origin))
  assert.ok(!trusted(`${origin}.example.com`, origin))
  assert.ok(downloadAllowed(`blob:${origin}/uuid`, origin))
  assert.ok(!downloadAllowed('blob:https://example.com/uuid', origin))
  assert.ok(externalLink('https://example.com/'))
  assert.ok(!externalLink('file:///tmp'))
  assert.ok(!externalLink('data:text/plain,Hello'))
  assert.ok(!externalLink('invalid'))
})

test('badge reads the leading Nova unread count only', () => {
  assert.equal(unreadCount('Elph Nova'), 0)
  assert.equal(unreadCount('(7) Elph Nova'), 7)
  assert.equal(unreadCount('[120] Nova'), 100)
  assert.equal(unreadCount('Title (3)'), 0)
})

test('message titles without counts get a dot without inventing a numeric unread count', () => {
  assert.equal(unreadBadge('New message (Team)'), '•')
  assert.equal(unreadBadge('Новое сообщение (Общий)'), '•')
  assert.equal(unreadBadge('(4) New message (Team)'), 4)
  assert.equal(unreadBadge('Team (7)'), 0)
  assert.equal(unreadBadge('Elph Nova'), 0)
})

test('notifications respect preview, audio and active window preferences', () => {
  const options = defaults.notifications
  const message = { id: crypto.randomUUID(), kind: 'MESSAGE', title: 'Team', body: 'Hello' }
  assert.equal(validateNotice(message, options, false)?.body, 'Новое сообщение')
  assert.equal(validateNotice(message, { ...options, preview: 2 }, false)?.title, 'Elphgram Nova')
  assert.equal(validateNotice(message, { ...options, preview: 0 }, false)?.body, 'Hello')
  assert.equal(validateNotice(message, { ...options, foreground: false }, true), null)
  assert.equal(validateNotice(message, { ...options, enabled: false }, false), null)
  assert.equal(validateNotice(message, { ...options, sound: false }, false)?.silent, true)
  assert.equal(validateNotice({ ...message, kind: 'MEETING' }, { ...options, meetings: false }, false), null)
  assert.equal(validateNotice({ ...message, kind: 'OTHER' }, options, false), null)
  assert.equal(validateNotice({ ...message, id: 'invalid' }, options, false), null)
})
