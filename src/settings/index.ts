/**
 * @file index.ts
 * @brief Управление вкладками, доступностью элементов и сохранением параметров клиента.
 */

import type {
  NotificationOptions,
  Settings,
  SettingsPage,
  SettingsState,
  Theme,
  UpdateState
} from '../shared/settings'
import { defaults, serverOrigin } from '../shared/settings'

const api = window.elphgram
/**
 * @brief Проверяет наличие элемента в локальной разметке до подключения обработчиков.
 * @param selector CSS-селектор элемента.
 * @returns Найденный элемент формы.
 * @throws Error Если разметка и сценарий настроек не согласованы.
 */
function required<T extends HTMLElement = HTMLElement>(selector: string) {
  const element = document.querySelector<T>(selector)
  if (!element) throw new Error(`Missing settings element ${selector}`)
  return element
}
const byId = <T extends HTMLElement = HTMLElement>(id: string) => required<T>(`#${id}`)
const input = (id: string) => byId<HTMLInputElement>(id)
const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
const themes = document.querySelectorAll<HTMLInputElement>('[name="theme"]')
const previews = document.querySelectorAll<HTMLInputElement>('[name="preview"]')
const font = byId<HTMLSelectElement>('font')
const server = input('server')
const test = byId<HTMLButtonElement>('test')
const updateAction = byId<HTMLButtonElement>('update-action')
const showUpdate = byId<HTMLButtonElement>('show-update')
const updateStatus = byId('update-status')
const updateProgress = byId<HTMLProgressElement>('update-progress')
const connect = byId<HTMLFormElement>('connect')
const submit = required<HTMLButtonElement>('#connect button')
const done = byId<HTMLButtonElement>('done')
const header = required('header')
const footer = required('footer')
const main = required('main')

let settings = defaults
let saved = defaults
let update: UpdateState
let supported = true
let testing = false
let pending = Promise.resolve()

/**
 * @param next Вкладка настроек, доступная после настройки сервера.
 * @param focus Перенести ли фокус на выбранную вкладку.
 */
function selectPage(next: SettingsPage, focus = false) {
  const page = settings.server ? next : 'connection'
  for (const tab of tabs) {
    const id = tab.getAttribute('aria-controls')
    if (!id) continue
    const selected = id === page
    tab.setAttribute('aria-selected', String(selected))
    tab.tabIndex = selected ? 0 : -1
    byId(id).hidden = !selected
    if (selected && focus) tab.focus()
  }
  main.scrollTop = 0
  byId('reset').hidden = page !== 'appearance'
  test.hidden = page !== 'notifications'
}

for (const [index, tab] of tabs.entries()) {
  tab.addEventListener('click', () => selectPage(tab.getAttribute('aria-controls') as SettingsPage, true))
  tab.addEventListener('keydown', event => {
    const last = tabs.length - 1
    let target: number
    switch (event.key) {
      case 'ArrowRight':
        target = index === last ? 0 : index + 1
        break
      case 'ArrowLeft':
        target = index === 0 ? last : index - 1
        break
      case 'Home':
        target = 0
        break
      case 'End':
        target = last
        break
      default:
        return
    }
    event.preventDefault()
    tabs[target].click()
  })
}

/** @param value Параметры для отображения в элементах формы и предпросмотре уведомления. */
function render(value: Settings) {
  settings = value
  const { theme, layout, notifications, tray, closeToTray } = value
  document.documentElement.dataset.theme = theme
  for (const radio of themes) radio.checked = radio.value === theme
  input('layout').checked = layout.enabled
  for (const key of ['compact', 'labels', 'pattern'] as const) {
    input(key).checked = layout[key]
    input(key).disabled = !layout.enabled
  }
  font.value = String(layout.font)
  font.disabled = !layout.enabled

  input('alerts').checked = notifications.enabled
  input('alerts').disabled = !supported
  const disabled = !supported || !notifications.enabled
  for (const key of ['sound', 'foreground', 'meetings'] as const) {
    input(key).checked = notifications[key]
    input(key).disabled = disabled
  }
  for (const radio of previews) {
    radio.checked = Number(radio.value) === notifications.preview
    radio.disabled = disabled
  }
  byId('sample-name').textContent = notifications.preview === 2 ? 'Elphgram Nova' : 'Анна Смирнова'
  byId('sample-text').textContent =
    notifications.preview === 0 ? 'Созвонимся через пять минут?' : 'Новое сообщение'
  test.disabled = disabled || testing
  if (!testing) {
    byId('test-result').textContent = !supported
      ? 'Система не поддерживает уведомления.'
      : disabled
        ? 'Уведомления выключены.'
        : 'Баннеры и звук также зависят от настроек системы.'
  }

  input('tray').checked = tray
  input('closeToTray').checked = tray && closeToTray
  input('closeToTray').disabled = !tray
  input('autoUpdate').checked = value.autoUpdate
}

/** @param state Состояние сетевой проверки и независимо доступного установщика. */
function renderUpdate(state: UpdateState) {
  update = state
  const { status, version, downloaded = 0, total = 0 } = state
  const busy = status === 'checking' || status === 'downloading'
  byId('update-version').textContent = `Версия ${state.current}`
  showUpdate.hidden = !state.readyVersion
  showUpdate.textContent =
    state.readyVersion && status !== 'ready' ? `Показать ${state.readyVersion} в папке` : 'Показать в папке'
  updateAction.disabled = busy || status === 'unavailable'
  updateProgress.hidden = !busy
  updateStatus.classList.toggle('failed', status === 'error')
  let amount = ''
  if (status === 'downloading' && total > 0) {
    updateProgress.max = total
    updateProgress.value = downloaded
    amount = `${Math.floor(updateProgress.position * 100)} %`
  } else {
    updateProgress.removeAttribute('value')
    if (status === 'downloading' && downloaded > 0) {
      amount = `${(downloaded / 1_000_000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} МБ`
    }
  }
  const messages = {
    idle: state.message || 'Проверка ещё не выполнялась.',
    checking: 'Проверяем обновления…',
    current: 'Установлена последняя версия.',
    downloading:
      (version ? `Загрузка версии ${version}` : 'Загрузка обновления') + (amount ? ` · ${amount}` : '…'),
    ready: version ? `Версия ${version} загружена.` : 'Обновление загружено.',
    error: state.message || 'Не удалось получить обновление.',
    unavailable: state.message || 'Обновления недоступны для этой сборки.'
  }
  updateStatus.textContent = messages[status]
}

updateAction.addEventListener('click', async () => {
  const initial = update
  updateAction.disabled = true
  try {
    await api.checkUpdate()
  } catch {
    if (update !== initial) return
    updateStatus.classList.add('failed')
    updateStatus.textContent = 'Не удалось проверить обновления.'
  } finally {
    if (update === initial) updateAction.disabled = false
  }
})

showUpdate.addEventListener('click', async () => {
  showUpdate.disabled = true
  try {
    await api.showUpdate()
  } catch {
    updateStatus.classList.add('failed')
    updateStatus.textContent = 'Не удалось открыть папку с обновлением.'
  } finally {
    showUpdate.disabled = false
  }
})

/** @param state Снимок настроек для первого показа или повторного открытия вкладки из меню. */
function load(state: SettingsState) {
  const welcome = !state.settings.server
  const page = welcome ? 'connection' : state.page
  const changeServer = page === 'connection' && !welcome
  document.body.classList.toggle('welcome', welcome)
  document.title = welcome ? 'Подключение к Elphgram Nova' : 'Настройки Elphgram Nova'
  header.hidden = footer.hidden = welcome
  byId('tray-settings').hidden = welcome
  byId('update-settings').hidden = welcome
  byId('server-help').hidden = welcome
  byId('connection').setAttribute('role', welcome ? 'region' : 'tabpanel')
  byId('intro-text').textContent = welcome
    ? 'Далее вы войдёте в Elph своей организации.'
    : 'Здесь можно изменить сервер вашей организации.'

  // Only an explicit request to change servers discards the edited address.
  if (changeServer || !server.value || server.value === saved.server) {
    server.value = state.settings.server
    serverError('')
  }
  supported = state.notificationsSupported
  saved = state.settings
  render(saved)
  renderUpdate(state.update)
  selectPage(page)
  if (page === 'connection') server.focus()
  if (changeServer) server.select()
}

/**
 * @brief Ставит изменения в очередь, откатывая форму к сохранённой версии при ошибке записи.
 * @param next Значения, выбранные пользователем.
 */
function save(next: Settings) {
  render(next)
  byId('error').textContent = ''
  // Keep writes ordered and never replace a newer choice with a slow IPC response.
  pending = pending.then(async () => {
    if (settings !== next) return
    try {
      saved = await api.save(next)
      if (settings === next) render(saved)
    } catch {
      if (settings === next) {
        render(saved)
        byId('error').textContent = 'Не удалось сохранить настройки. Повторите изменение.'
      }
    }
  })
}

main.addEventListener('change', event => {
  const field = event.target
  if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement) || field === server) return
  const theme = required<HTMLInputElement>('[name="theme"]:checked')
  const preview = required<HTMLInputElement>('[name="preview"]:checked')
  save({
    server: settings.server,
    theme: theme.value as Theme,
    layout: {
      enabled: input('layout').checked,
      compact: input('compact').checked,
      labels: input('labels').checked,
      pattern: input('pattern').checked,
      font: Number(font.value)
    },
    notifications: {
      enabled: input('alerts').checked,
      sound: input('sound').checked,
      meetings: input('meetings').checked,
      foreground: input('foreground').checked,
      preview: Number(preview.value) as NotificationOptions['preview']
    },
    autoUpdate: input('autoUpdate').checked,
    tray: input('tray').checked,
    closeToTray: input('tray').checked && input('closeToTray').checked
  })
})

byId('reset').addEventListener('click', () => save({ ...settings, layout: { ...defaults.layout } }))

test.addEventListener('click', async () => {
  testing = true
  test.disabled = true
  const result = byId('test-result')
  result.textContent = 'Отправляем тестовое уведомление…'
  await pending
  const outcome = await api.testNotification().catch(() => 'failed' as const)
  testing = false
  render(settings)
  if (!test.disabled) {
    result.textContent = {
      shown: 'Система подтвердила показ уведомления.',
      failed: 'Не удалось отправить уведомление. Проверьте разрешения системы.',
      unknown: 'Система не подтвердила показ. Проверьте центр уведомлений.'
    }[outcome]
  }
})

/** @param message Сообщение под полем адреса либо пустая строка для сброса ошибки. */
function serverError(message: string) {
  byId('server-error').textContent = message
  server.setAttribute('aria-invalid', String(Boolean(message)))
}

server.addEventListener('input', () => serverError(''))
connect.addEventListener('submit', async event => {
  event.preventDefault()
  if (submit.disabled) return
  const address = serverOrigin(server.value)
  if (!address) {
    serverError(
      server.value.trim()
        ? 'Введите HTTPS-адрес сервера без логина, пароля и ссылок на чаты.'
        : 'Укажите адрес сервера Elph.'
    )
    server.focus()
    return
  }
  serverError('')
  submit.disabled = true
  server.readOnly = true
  submit.textContent = 'Подключение…'
  await pending
  try {
    const error = await api.connect(address)
    if (error) {
      serverError(error)
      server.focus()
    }
  } catch {
    serverError('Не удалось подключиться. Проверьте адрес сервера и повторите попытку.')
    server.focus()
  } finally {
    submit.disabled = false
    server.readOnly = false
    submit.textContent = 'Подключиться'
  }
})

/** @brief Ждёт завершения записи перед закрытием окна. */
function close() {
  void pending.then(() => api?.close())
}

done.addEventListener('click', close)
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.defaultPrevented) close()
})

/** @brief Активирует форму после чтения настроек и подписывает её на обновления. */
async function initialize() {
  try {
    const state = await api.read()
    document.body.inert = false
    load(state)
    api.subscribe(load)
    api.subscribeUpdate(renderUpdate)
  } catch {
    document.body.inert = false
    header.hidden = true
    main.hidden = true
    footer.hidden = true
    byId('error').textContent = 'Не удалось загрузить настройки. Закройте окно и откройте его снова.'
  }
}

void initialize()
