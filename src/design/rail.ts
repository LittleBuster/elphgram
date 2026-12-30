import type { ChatLayout } from '../shared/settings'

export function isSearchShortcut(event: KeyboardEvent) {
  return event.code === 'KeyK' && event.metaKey !== event.ctrlKey && !event.altKey && !event.shiftKey
}

type Controls = {
  menu: HTMLButtonElement
  backdrop: HTMLDivElement
  shortcuts: HTMLElement
  profile: HTMLButtonElement
  dismiss: HTMLButtonElement
  settings: HTMLButtonElement
  logout: HTMLButtonElement
}

export function createRail(root: HTMLElement, openSettings: () => void, requestLogout: () => void) {
  // The trigger is in the chat's shadow tree. Keep the actual Nova profile
  // and service controls in the outer document so their popovers still work.
  let host: HTMLElement | null = null
  let sidebar: HTMLElement | null = null
  let folders: Element | null = null
  let controls: Controls | undefined
  let labels = true
  const captions = new Map([
    ['Messages', 'Сообщения'], ['Calls', 'Звонки'], ['Mini apps', 'Мини-приложения'],
    ['Settings', 'Настройки Nova'], ['Support', 'Поддержка']
  ])
  const paths = {
    exit: 'M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M9 12h12m-5-5 5 5-5 5',
    display: 'M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM12 18v3M8 21h8',
    all: 'M13 14H7l-4 3V5a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v6a3 3 0 0 1-3 3Z M9 17v1a1 1 0 0 0 1 1h7l4 3V10a1 1 0 0 0-1-1h-1',
    person: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z M5 20a7 6 0 0 1 14 0',
    group: 'M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z M3 20a7 6 0 0 1 14 0 M17 5a4 4 0 0 1 0 7 M18 14a6 6 0 0 1 3 6',
    new: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM3 7l9 6 9-6',
    saved: 'M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4Z',
    meeting: 'M3 7a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM16 10l5-3v10l-5-3',
    folder: 'M3 6a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
    settings: 'M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z'
  }
  const types = new Map<string, keyof typeof paths>([
    ['Все чаты', 'all'], ['All chats', 'all'], ['Группы', 'group'], ['Groups', 'group'],
    ['Личные чаты', 'person'], ['Личные', 'person'], ['Personal chats', 'person'],
    ['Избранное', 'saved'], ['Favorites', 'saved'], ['Новые', 'new'], ['Unread', 'new'],
    ['Встречи', 'meeting'], ['Meetings', 'meeting']
  ])

  function button(className: string, title: string, action: (event: MouseEvent) => void) {
    const element = document.createElement('button')
    element.type = 'button'
    element.className = className
    element.title = title
    element.setAttribute('aria-label', title)
    element.addEventListener('click', action)
    return element
  }

  function icon(key: keyof typeof paths) {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('viewBox', '0 0 24 24')
    const line = document.createElementNS(ns, 'path')
    line.setAttribute('d', paths[key])
    svg.append(line)
    return svg
  }

  // Only mirror folder labels and counters. Nova handles the actual selection.
  function fillFolders() {
    if (!controls) return
    const { shortcuts } = controls
    const contents = document.createDocumentFragment()
    for (const item of folders?.querySelectorAll<HTMLElement>('.folder-element:not(.cdk-drag-placeholder)') || []) {
      const settings = !!item.closest('.folder-element_settings-container')
      const title = settings ? 'Настроить папки' : item.querySelector('.folder-element__name')?.textContent.trim()
      if (!title) continue
      const key = settings ? 'settings' : types.get(title) || 'folder'
      const row = button('mac-folder', title, () => {
        if (!item.isConnected) return fillFolders()
        close(false)
        item.click()
      })
      if (item.classList.contains('active')) row.setAttribute('aria-current', 'true')
      const label = document.createElement('span')
      label.textContent = title
      row.append(icon(key), label)
      const counter = item.querySelector('el-unread-counter-badge')?.textContent.trim()
      if (counter) {
        const badge = document.createElement('small')
        badge.textContent = counter
        row.append(badge)
      }
      contents.append(row)
    }
    shortcuts.toggleAttribute('data-mac-icons', !labels)
    shortcuts.replaceChildren(contents)
  }

  function isOpen() {
    return !!sidebar?.hasAttribute('data-mac-open')
  }

  function close(restore = true) {
    sidebar?.removeAttribute('data-mac-open')
    if (!controls) return
    controls.backdrop.hidden = true
    controls.menu.setAttribute('aria-expanded', 'false')
    if (restore) controls.menu.focus({ preventScroll: true })
  }

  function toggle(event: MouseEvent) {
    if (!sidebar || !controls) return
    if (isOpen()) return close()
    const { backdrop, menu, dismiss } = controls
    for (const control of sidebar.querySelectorAll<HTMLButtonElement>('.sidebar__section-buttons button')) {
      const text = control.closest('app-sidebar-button')?.getAttribute('text')
      const title = captions.get(text ?? '') || (control.matches('[icon="persons"]') ? 'Контакты' : null)
      if (title) control.dataset.macCaption = title
    }
    fillFolders()
    backdrop.hidden = false
    sidebar.setAttribute('data-mac-open', '')
    menu.setAttribute('aria-expanded', 'true')
    sidebar.scrollTop = 0
    if (event.detail === 0) dismiss.focus({ preventScroll: true })
  }

  function remove() {
    close(false)
    if (controls) {
      for (const item of Object.values(controls)) item.remove()
      controls = undefined
    }
    sidebar?.querySelectorAll('[data-mac-caption]').forEach(x => x.removeAttribute('data-mac-caption'))
    root.removeAttribute('data-mac-drawer')
    host?.removeAttribute('data-mac-drawer')
    folderChanges.disconnect()
    folders = null
  }

  function mount() {
    const panel = host?.shadowRoot?.querySelector('el-navigation-panel')
    const header = panel?.querySelector('.navigation-right-side .rooms el-header')
    const avatar = sidebar?.querySelector('.sidebar__section-avatar')
    const services = sidebar?.querySelector('.sidebar__section-buttons')
    if (!panel || !header || !avatar || !services || !host?.isConnected || !sidebar?.isConnected) {
      remove()
      return
    }
    if (!controls || controls.menu.parentElement !== header ||
        Object.values(controls).some(item => !item.isConnected)) {
      remove()
      const menu = button('mac-menu', 'Главное меню', toggle)
      menu.setAttribute('aria-expanded', 'false')
      header.prepend(menu)
      const backdrop = document.createElement('div')
      backdrop.className = 'mac-scrim'
      backdrop.hidden = true
      backdrop.addEventListener('click', () => close())
      sidebar.before(backdrop)
      const profile = button('mac-profile', 'Мой профиль', () => {
        avatar.querySelector<HTMLElement>('app-contact-avatar')?.click()
      })
      profile.textContent = 'Мой профиль'
      const dismiss = button('mac-dismiss', 'Закрыть меню', () => close())
      avatar.append(profile, dismiss)
      const shortcuts = document.createElement('nav')
      shortcuts.className = 'mac-folders'
      shortcuts.setAttribute('aria-label', 'Папки чатов')
      services.after(shortcuts)
      const settings = button('mac-folder mac-preferences', 'Настройки', event => {
        if (!event.isTrusted) return
        close(false)
        openSettings()
      })
      const shortcut = document.createElement('small')
      shortcut.textContent = navigator.platform.startsWith('Mac') ? '⌘ ,' : 'Ctrl+,'
      settings.append(icon('display'), document.createTextNode('Настройки'), shortcut)
      const groups = sidebar.querySelectorAll('.sidebar__section-buttons')
      groups[groups.length - 1].prepend(settings)
      const logout = button('mac-folder mac-logout', 'Выйти из аккаунта', event => {
        if (event.isTrusted) requestLogout()
      })
      logout.append(icon('exit'), 'Выйти из аккаунта')
      groups[groups.length - 1].append(logout)
      controls = { menu, backdrop, shortcuts, profile, dismiss, settings, logout }
      root.setAttribute('data-mac-drawer', '')
      host.setAttribute('data-mac-drawer', '')
    }
    const next = panel.querySelector('.navigation-left-side el-folders-list')
    if (next !== folders) {
      folderChanges.disconnect()
      folders = next
      if (folders) {
        folderChanges.observe(folders, {
          subtree: true, childList: true, characterData: true,
          attributes: true, attributeFilter: ['class']
        })
      }
    }
    if (isOpen()) fillFolders()
  }

  const folderChanges = new MutationObserver(() => {
    if (isOpen()) fillFolders()
  })
  const panelChanges = new MutationObserver(records => {
    if (!controls?.menu.isConnected || (folders && !folders.isConnected)) return mount()
    if (!folders && records.some(record => Array.from(record.addedNodes).some(node =>
      node instanceof Element && (node.matches('el-folders-list') || node.querySelector('el-folders-list'))))) {
      mount()
    }
  })
  document.addEventListener('click', event => {
    if (isOpen() && event.target instanceof Element && sidebar?.contains(event.target) &&
        event.target.closest('.sidebar__section-buttons button:not(.mac-preferences, .mac-logout)')) {
      queueMicrotask(() => close(false))
    }
  }, true)
  document.addEventListener('keydown', event => {
    if (!sidebar || !isOpen()) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (isSearchShortcut(event)) {
      close(false)
    } else if (event.key === 'Tab') {
      const focusable = Array.from(sidebar.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]'))
        .filter(item => item.getClientRects().length)
      if (!focusable.length) return
      const index = focusable.findIndex(element => element === document.activeElement)
      if (index < 0 || (event.shiftKey ? index === 0 : index === focusable.length - 1)) {
        event.preventDefault()
        focusable[event.shiftKey ? focusable.length - 1 : 0].focus()
      }
    }
  }, true)

  return (preferences: ChatLayout) => {
    const { enabled } = preferences
    labels = preferences.labels
    const nextSidebar = enabled ? document.querySelector<HTMLElement>('.main__sidebar app-sidebar .sidebar') : null
    const nextHost = enabled ? document.querySelector<HTMLElement>('app-chat-container el-main') : null
    if (nextHost !== host || nextSidebar !== sidebar) {
      remove()
      panelChanges.disconnect()
      host = nextHost
      sidebar = nextSidebar
    }
    if (host?.shadowRoot) panelChanges.observe(host.shadowRoot, { subtree: true, childList: true })
    mount()
  }
}
