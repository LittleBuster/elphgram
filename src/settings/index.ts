import { defaults, serverOrigin } from '../shared/settings'
import type { Settings, SettingsPage, SettingsState, Theme, NotificationOptions } from '../shared/settings'

const api = window.elphgram
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const input = (id: string) => byId<HTMLInputElement>(id)
const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
const themes = document.querySelectorAll<HTMLInputElement>('[name="theme"]')
const previews = document.querySelectorAll<HTMLInputElement>('[name="preview"]')
const font = byId<HTMLSelectElement>('font')
const server = input('server')
const test = byId<HTMLButtonElement>('test')
const connect = byId<HTMLFormElement>('connect')
const submit = connect.querySelector('button')!
const done = byId<HTMLButtonElement>('done')
const header = document.querySelector('header')!
const footer = document.querySelector('footer')!
const main = document.querySelector('main')!

let settings = defaults
let saved = defaults
let supported = true
let testing = false
let pending = Promise.resolve()

function selectPage(next: SettingsPage, focus = false) {
  const page = settings.server ? next : 'connection'
  for (const tab of tabs) {
    const id = tab.getAttribute('aria-controls')!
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
      case 'ArrowRight': target = index === last ? 0 : index + 1; break
      case 'ArrowLeft': target = index === 0 ? last : index - 1; break
      case 'Home': target = 0; break
      case 'End': target = last; break
      default: return
    }
    event.preventDefault()
    tabs[target].click()
  })
}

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
  byId('sample-text').textContent = notifications.preview === 0 ? 'Созвонимся через пять минут?' : 'Новое сообщение'
  test.disabled = disabled || testing
  if (!testing) {
    byId('test-result').textContent = !supported ? 'Система не поддерживает уведомления.'
      : disabled ? 'Уведомления выключены.' : 'Баннеры и звук также зависят от настроек системы.'
  }

  input('tray').checked = tray
  input('closeToTray').checked = tray && closeToTray
  input('closeToTray').disabled = !tray
}

function load(state: SettingsState) {
  const firstRun = !state.settings.server
  const welcome = firstRun || state.chooseServer === true
  const page = welcome ? 'connection' : state.page
  const changeServer = page === 'connection' && !firstRun
  document.body.classList.toggle('welcome', welcome)
  document.title = welcome ? 'Подключение к Elphgram Nova' : 'Настройки Elphgram Nova'
  header.hidden = footer.hidden = welcome
  byId('tray-settings').hidden = welcome
  byId('server-help').hidden = welcome
  byId('connection').setAttribute('role', welcome ? 'region' : 'tabpanel')
  byId('intro-text').textContent = firstRun
    ? 'Далее вы войдёте в Elph своей организации.'
    : state.chooseServer
      ? 'Войдите снова или укажите другой сервер.'
      : 'Здесь можно изменить сервер вашей организации.'

  // Only an explicit request to change servers discards the edited address.
  if (changeServer || !server.value || server.value === saved.server) {
    server.value = state.settings.server
    serverError('')
  }
  supported = state.notificationsSupported
  saved = state.settings
  render(saved)
  selectPage(page)
  if (page === 'connection') server.focus()
  if (changeServer) server.select()
}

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
  const theme = document.querySelector<HTMLInputElement>('[name="theme"]:checked')!
  const preview = document.querySelector<HTMLInputElement>('[name="preview"]:checked')!
  save({
    server: settings.server,
    theme: theme.value as Theme,
    layout: {
      enabled: input('layout').checked, compact: input('compact').checked,
      labels: input('labels').checked, pattern: input('pattern').checked, font: Number(font.value)
    },
    notifications: {
      enabled: input('alerts').checked, sound: input('sound').checked,
      meetings: input('meetings').checked, foreground: input('foreground').checked,
      preview: Number(preview.value) as NotificationOptions['preview']
    },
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
  const accepted = await api.testNotification().catch(() => false)
  testing = false
  render(settings)
  if (!test.disabled) {
    result.textContent = accepted ? 'Тестовое уведомление передано системе.'
      : 'Не удалось отправить уведомление. Проверьте разрешения системы.'
  }
})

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
    serverError(server.value.trim()
      ? 'Введите HTTPS-адрес сервера без логина, пароля и ссылок на чаты.'
      : 'Укажите адрес сервера Elph.')
    server.focus()
    return
  }
  serverError('')
  submit.disabled = true
  server.readOnly = true
  submit.textContent = 'Подключение…'
  await pending
  try {
    await api.connect(address)
  } catch {
    serverError('Не удалось подключиться. Проверьте адрес сервера и повторите попытку.')
    server.focus()
  } finally {
    submit.disabled = false
    server.readOnly = false
    submit.textContent = 'Подключиться'
  }
})

function close() {
  void pending.then(() => api?.close())
}

done.addEventListener('click', close)
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.defaultPrevented) close()
})

async function initialize() {
  try {
    const state = await api.read()
    document.body.inert = false
    load(state)
    api.subscribe(load)
  } catch {
    document.body.inert = false
    header.hidden = true
    main.hidden = true
    footer.hidden = true
    byId('error').textContent = 'Не удалось загрузить настройки. Закройте окно и откройте его снова.'
  }
}

void initialize()
