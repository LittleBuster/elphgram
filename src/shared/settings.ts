export type Theme = 'dark' | 'mint' | 'light' | 'system'
export type SettingsPage = 'appearance' | 'notifications' | 'connection'

export interface ChatLayout {
  enabled: boolean
  compact: boolean
  pattern: boolean
  labels: boolean
  font: number
}

export interface NotificationOptions {
  enabled: boolean
  sound: boolean
  foreground: boolean
  meetings: boolean
  preview: 0 | 1 | 2
}

export interface Settings {
  server: string
  autoUpdate: boolean
  theme: Theme
  layout: ChatLayout
  notifications: NotificationOptions
  tray: boolean
  closeToTray: boolean
}

export interface UpdateState {
  status: 'idle' | 'checking' | 'current' | 'downloading' | 'ready' | 'error' | 'unavailable'
  current: string
  version?: string
  downloaded?: number
  total?: number
  message?: string
}

export interface SettingsState {
  settings: Settings
  update: UpdateState
  page: SettingsPage
  notificationsSupported: boolean
}

export const defaults: Settings = {
  server: '',
  autoUpdate: true,
  theme: 'dark',
  layout: { enabled: true, compact: false, pattern: true, labels: true, font: 14 },
  notifications: { enabled: true, sound: true, foreground: true, meetings: true, preview: 1 },
  tray: true,
  closeToTray: true
}

// Only the origin belongs in preferences. Never store credentials, query strings or room links.
export function serverOrigin(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) return ''
  const input = value.trim()
  if (!/^https:\/\/[^/?#\\@\s]+(?:\/(?:web\/?)?)?$/i.test(input)) return ''
  try {
    const url = new URL(input)
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return ''
    return url.origin
  } catch {
    return ''
  }
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

// Reconstruct the allowlisted fields, both for IPC and for preferences from disk.
export function parseSettings(raw: unknown): Settings {
  const value = object(raw)
  const layout = object(value.layout)
  const alerts = object(value.notifications)
  const { theme, tray } = value
  const { font } = layout
  const { preview } = alerts
  return {
    server: serverOrigin(value.server),
    autoUpdate: boolean(value.autoUpdate, defaults.autoUpdate),
    theme: theme === 'mint' || theme === 'system' || theme === 'light' ? theme : 'dark',
    layout: {
      enabled: boolean(layout.enabled, defaults.layout.enabled),
      compact: boolean(layout.compact, defaults.layout.compact),
      pattern: boolean(layout.pattern, defaults.layout.pattern),
      labels: boolean(layout.labels, defaults.layout.labels),
      font: typeof font === 'number' && Number.isInteger(font) && font >= 13 && font <= 18 ? font : defaults.layout.font
    },
    notifications: {
      enabled: boolean(alerts.enabled, defaults.notifications.enabled),
      sound: boolean(alerts.sound, defaults.notifications.sound),
      foreground: boolean(alerts.foreground, defaults.notifications.foreground),
      meetings: boolean(alerts.meetings, defaults.notifications.meetings),
      preview: preview === 0 || preview === 2 ? preview : 1
    },
    tray: boolean(tray, defaults.tray),
    closeToTray: boolean(tray, defaults.tray) && boolean(value.closeToTray, defaults.closeToTray)
  }
}
