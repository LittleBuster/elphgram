export function createComposer(root: HTMLElement) {
  const observers = new WeakMap<ShadowRoot, MutationObserver>()
  const editor = 'el-chat-textarea'
  const buttonSelector = 'button.mac-format-toggle'

  // Keep Nova's form, selection, autosizing and keyboard handling intact.
  // Only the local disclosure button is ours. CSS hides the toolbar while
  // this button is present and collapsed, leaving a usable native fallback.
  function makeToggle() {
    const toggle = root.ownerDocument.createElement('button')
    toggle.type = 'button'
    toggle.className = 'mac-format-toggle'
    toggle.textContent = 'Aa'
    toggle.setAttribute('aria-label', 'Форматирование текста')
    function setExpanded(open: boolean) {
      toggle.setAttribute('aria-expanded', String(open))
      toggle.title = open ? 'Скрыть форматирование' : 'Показать форматирование'
    }
    setExpanded(false)
    toggle.addEventListener('mousedown', event => event.preventDefault())
    toggle.addEventListener('click', () => setExpanded(toggle.getAttribute('aria-expanded') !== 'true'))
    return toggle
  }

  function sync(scope: ShadowRoot) {
    for (const input of scope.querySelectorAll('el-chat-textarea .message-input')) {
      const icons = input.querySelector('.textarea-area .textarea-inside-icons')
      const current = input.querySelector(buttonSelector)
      if (!icons || !input.querySelector(':scope > el-format-bar') ||
        !input.querySelector('textarea.chat-textarea')) {
        current?.remove()
      } else if (current?.parentNode !== icons) {
        icons.prepend(current || makeToggle())
      }
    }
  }

  // Rooms and threads can replace the whole editor without replacing el-main.
  function touchesEditor({ target, addedNodes }: MutationRecord) {
    if (target instanceof Element) {
      if (target.closest(editor)) return true
      if (target.closest('el-chat-messages-feed, el-navigation-panel')) return false
    }
    return Array.from(addedNodes).some(node =>
      node instanceof Element && (node.matches(editor) || node.querySelector(editor)))
  }

  return (scope: ShadowRoot, enabled: boolean) => {
    const existing = observers.get(scope)
    if (!enabled) {
      existing?.disconnect()
      observers.delete(scope)
      scope.querySelectorAll(buttonSelector).forEach(button => button.remove())
      return
    }
    if (!existing) {
      const observer = new MutationObserver(changes => {
        if (changes.some(touchesEditor)) sync(scope)
      })
      observer.observe(scope, { childList: true, subtree: true })
      observers.set(scope, observer)
    }
    sync(scope)
  }
}
