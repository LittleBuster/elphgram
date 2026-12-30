/**
 * @file settings.ts
 * @brief Единая модель локальных параметров клиента и проверка входящих значений.
 */
/** @brief Стандартная тёмная, мятная, светлая или системная тема. */
export type Theme = 'dark' | 'mint' | 'light' | 'system'
/** @brief Вкладка локального окна настроек. */
export type SettingsPage = 'appearance' | 'notifications' | 'connection'

/** @brief Оформление списка чатов, меню и области сообщений. Размер шрифта задан в пикселях. */
export interface ChatLayout {
  /** Включает изменения вёрстки Nova. */
  enabled: boolean
  /** Уменьшает высоту строк списка чатов. */
  compact: boolean
  /** Показывает фоновый узор в области сообщений. */
  pattern: boolean
  /** Показывает подписи папок, сохраняя счётчики в обоих режимах. */
  labels: boolean
  /** Размер текста сообщений от 13 до 18 пикселей. */
  font: number
}

/** @brief Настройки системных баннеров, включая звук и приватность текста. */
export interface NotificationOptions {
  /** Разрешает системные баннеры приложения. */
  enabled: boolean
  /** Включает системный звук сообщений. */
  sound: boolean
  /** Показывает баннеры при активном окне клиента. */
  foreground: boolean
  /** Разрешает уведомления о встречах, звонках и записях. */
  meetings: boolean
  /** 0 — имя и текст, 1 — только имя, 2 — только название приложения. */
  preview: 0 | 1 | 2
}

/** @brief Параметры профиля, сохраняемые на диске отдельно от сеансов Chromium. */
export interface Settings {
  /** HTTPS-адрес без пути или пустая строка до первого подключения. */
  server: string
  /** Разрешает сетевую проверку и загрузку релиза при старте. */
  autoUpdate: boolean
  /** Выбор оформления для приложения и веб-клиента. */
  theme: Theme
  /** Параметры оформления чатов. */
  layout: ChatLayout
  /** Настройки показа и приватности баннеров. */
  notifications: NotificationOptions
  /** Запрашивает значок в системном трее. */
  tray: boolean
  /** Скрывает окно при закрытии только при доступном трее. */
  closeToTray: boolean
}

/** @brief Результат проверки релиза, готовый пакет и прогресс загрузки в байтах. */
export interface UpdateState {
  /** Текущее состояние сетевой проверки или загрузки. */
  status: 'idle' | 'checking' | 'current' | 'downloading' | 'ready' | 'error' | 'unavailable'
  /** Версия запущенного клиента. */
  current: string
  /** Целевая версия текущей загрузки. */
  version?: string
  /** Версия проверенного установщика на диске, доступная и без сети. */
  readyVersion?: string
  /** Количество записанных байтов. */
  downloaded?: number
  /** Ожидаемый размер пакета в байтах. */
  total?: number
  /** Пояснение к состоянию или текст ошибки для интерфейса. */
  message?: string
}

/** @brief Снимок для инициализации формы и открытия запрошенной вкладки. */
export interface SettingsState {
  /** Нормализованные параметры пользователя. */
  settings: Settings
  /** Снимок последней проверки и локального пакета. */
  update: UpdateState
  /** Вкладка, которую запросила команда меню. */
  page: SettingsPage
  /** Доступен ли системный API уведомлений в данном окружении. */
  notificationsSupported: boolean
}

/** @brief Значения для первого запуска и восстановления повреждённых полей. */
export const defaults: Settings = {
  server: '',
  autoUpdate: true,
  theme: 'dark',
  layout: { enabled: true, compact: false, pattern: true, labels: true, font: 14 },
  notifications: { enabled: true, sound: true, foreground: true, meetings: true, preview: 1 },
  tray: true,
  closeToTray: true
}

/**
 * @brief Разрешает только адрес сервера и необязательный путь /web/.
 * @param value Значение из формы или файла настроек.
 * @returns Канонический HTTPS-адрес без пути либо пустую строку для неподходящего ввода.
 */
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

/**
 * @param value Вложенный раздел настроек.
 * @returns Объект для чтения полей либо пустой набор для отсутствующего раздела.
 */
function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

/**
 * @param value Исходное значение переключателя.
 * @param fallback Значение по умолчанию.
 * @returns Логическое значение без неявного преобразования строк и чисел.
 */
function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * @brief Собирает заново разрешённые поля, исключая сворачивание в отключённый трей.
 * @param raw Необработанные данные IPC или содержимое файла настроек.
 * @returns Нормализованные параметры с резервными значениями.
 */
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
      font:
        typeof font === 'number' && Number.isInteger(font) && font >= 13 && font <= 18
          ? font
          : defaults.layout.font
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
