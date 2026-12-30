import type { ChatLayout, Settings, Theme } from '../shared/settings'
import { createRail, isSearchShortcut } from './rail'
import { createComposer } from './composer'
import { createHistory } from './history'
import mint from './Mint.css'
import graphite from './Graphite.css'
import windowStyle from './Window.css'
import chat from './Chat.css'
import rows from './Rows.css'
import signin from './Signin.css'
import startup from './Startup.css'

const palette = [mint, graphite, windowStyle].join('\n')
const conversation = [chat, rows].join('\n')
const containers = 'el-main, app-sidebar, app-sidebar .sidebar, .sidebar__section-avatar, .sidebar__section-buttons'

function storeTheme(dark: boolean) {
  try {
    localStorage.setItem('local-elph_app.isDarkTheme', String(dark))
  } catch { /* The stylesheet also works without storage. */ }
}

// Preload runs before the site's inline theme selection and before <html>.
// Do not wait for settings IPC or DOMContentLoaded to cover the first frame.
export function prepareAppearance(chat: boolean) {
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(startup)
  document.adoptedStyleSheets.push(sheet)
  if (chat) storeTheme(matchMedia('(prefers-color-scheme: dark)').matches)
}

function containsHost(node: Node) {
  return node instanceof Element && (node.matches(containers) || node.querySelector(containers))
}

// Each tree gets one stylesheet. Some Nova deployments disallow inline style
// elements via CSP. Use a constructed sheet there, keeping the site's own sheets.
function createStyles() {
  const sheets = new WeakMap<Document | ShadowRoot, { element: HTMLStyleElement, fallback?: CSSStyleSheet }>()
  return (scope: Document | ShadowRoot, text: string) => {
    let sheet = sheets.get(scope)
    if (!sheet) {
      sheet = { element: document.createElement('style') }
      sheet.element.setAttribute('data-elph-mac', '')
      sheets.set(scope, sheet)
    }
    const { element } = sheet
    const changed = element.textContent !== text
    if (changed) element.textContent = text
    if (!sheet.fallback) {
      if (!element.isConnected) {
        const parent = scope instanceof Document ? scope.documentElement : scope
        parent.append(element)
      }
      if (element.sheet) return
      element.remove()
      sheet.fallback = new CSSStyleSheet()
      sheet.fallback.replaceSync(text)
    } else if (changed) {
      sheet.fallback.replaceSync(text)
    }
    if (!scope.adoptedStyleSheets.includes(sheet.fallback)) {
      scope.adoptedStyleSheets.push(sheet.fallback)
    }
  }
}

export function installDesign(initial: Settings, openSettings: () => void, requestLogout: () => void): (next: Settings) => void {
  const root = document.documentElement
  const chatPage = /^\/web(?:\/|$)/.test(location.pathname)
  const navigation = chatPage ? createRail(root, openSettings, requestLogout) : null
  const composer = chatPage ? createComposer(root) : null
  const historyScroll = chatPage ? createHistory(root) : null
  const system = matchMedia('(prefers-color-scheme: dark)')
  const style = createStyles()
  let appearance: Theme = initial.theme
  let preferences: ChatLayout = initial.layout
  let dark = false
  let retry: number | undefined
  let queued = false

  function setAppearance(node: HTMLElement) {
    const requested = dark ? 'dark' : 'light'
    if (node.getAttribute('puitheme') !== requested) node.setAttribute('puitheme', requested)
    if (node.dataset.macTheme !== appearance) node.dataset.macTheme = appearance
  }

  const attributes = new MutationObserver(records => {
    for (const { target } of records) {
      if (target instanceof HTMLElement && target.isConnected) setAppearance(target)
    }
  })

  function track(node: HTMLElement) {
    setAppearance(node)
    attributes.observe(node, { attributes: true, attributeFilter: ['puitheme', 'data-mac-theme'] })
  }

  function mount(attempt = 0) {
    queued = false
    clearTimeout(retry)
    // Nova can destroy and recreate its chat module.
    attributes.disconnect()
    track(root)
    let pending = false
    for (const host of document.querySelectorAll<HTMLElement>('el-main')) {
      track(host)
      host.toggleAttribute('data-mac-compact', preferences.compact)
      host.toggleAttribute('data-mac-plain', !preferences.pattern)
      host.style.setProperty('--mac-message-size', preferences.font + 'px')
      if (host.shadowRoot) {
        style(host.shadowRoot, preferences.enabled ? conversation : '')
        composer?.(host.shadowRoot, preferences.enabled)
      } else {
        pending = true
      }
    }
    navigation?.(preferences)
    if (pending && attempt < 8) {
      retry = window.setTimeout(() => mount(attempt + 1), Math.min(800, 20 * (2 ** attempt)))
    }
  }

  function apply() {
    dark = appearance === 'system' ? system.matches : appearance !== 'light'
    root.toggleAttribute('data-mac-signin', location.pathname.startsWith('/auth/'))
    root.toggleAttribute('data-mac-design', chatPage && preferences.enabled)
    root.style.setProperty('color-scheme', dark ? 'dark' : 'light', 'important')
    style(document, root.hasAttribute('data-mac-signin') ? palette + '\n' + signin : palette)
    if (!chatPage) return track(root)
    historyScroll?.(preferences.enabled)
    storeTheme(dark)
    mount()
  }

  function refresh(next: Settings) {
    appearance = next.theme
    preferences = next.layout
    apply()
  }

  apply()
  system.addEventListener('change', () => {
    if (appearance === 'system') apply()
  })
  if (!chatPage) return refresh
  document.addEventListener('DOMContentLoaded', () => mount(), { once: true })

  // Observe only the module and sidebar in the outer document. The message
  // feed lives in the shadow tree and cannot trigger a remount on each scroll.
  new MutationObserver(changes => {
    if (queued) return
    if (changes.some(record => Array.from(record.addedNodes).some(containsHost) ||
        Array.from(record.removedNodes).some(containsHost))) {
      queued = true
      queueMicrotask(() => mount())
    }
  }).observe(root, { childList: true, subtree: true })

  document.addEventListener('keydown', event => {
    if (!preferences.enabled || event.defaultPrevented || !isSearchShortcut(event)) return
    for (const host of document.querySelectorAll('el-main')) {
      const scope = host.shadowRoot
      if (!scope || scope.querySelector('[aria-modal="true"]')) continue
      const compactSearch = scope.querySelector<HTMLButtonElement>('el-navigation-panel el-header .compact-exit button:not(:disabled)')
      if (compactSearch) {
        event.preventDefault()
        compactSearch.click()
        return
      }
      const search = scope.querySelector<HTMLInputElement>('el-navigation-panel el-header el-simple-filter input:not(:disabled)')
      if (search?.getClientRects().length) {
        event.preventDefault()
        search.focus()
        return
      }
    }
  })
  return refresh
}
