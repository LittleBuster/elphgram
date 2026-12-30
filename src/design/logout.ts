const profileAction = 'app-user-profile .logout-menu-item'

function visibleLogout() {
  for (const item of document.querySelectorAll<HTMLElement>(profileAction)) {
    if (!item.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
    const box = item.getBoundingClientRect()
    if (box.width && box.height && item.contains(document.elementFromPoint(
      box.x + box.width / 2, box.y + box.height / 2
    ))) return item
  }
}

// Open Nova's own confirmation. Only the user decides whether to sign out.
export function createLogout(report: (opened: boolean) => void) {
  let opening = false
  return async () => {
    if (opening || document.querySelector('dialog[open], [aria-modal="true"]')?.checkVisibility({ checkVisibilityCSS: true })) return
    opening = true
    try {
      // Let the initiating click finish before opening a dropdown, otherwise
      // Nova can interpret it as an outside click.
      await new Promise(requestAnimationFrame)
      let item = visibleLogout()
      if (!item) {
        const menu = document.querySelector('app-chat-container el-main')?.shadowRoot
          ?.querySelector<HTMLButtonElement>('.mac-menu')
        if (menu?.getAttribute('aria-expanded') === 'false') menu.click()
        const avatar = document.querySelector<HTMLElement>('app-sidebar .sidebar__section-avatar > app-contact-avatar')
        if (!avatar?.checkVisibility({ checkVisibilityCSS: true })) return report(false)
        avatar.scrollIntoView({ block: 'nearest' })
        avatar.click()
        // The dropdown is mounted outside the sidebar and can animate in.
        for (let attempt = 0; attempt < 25 && !item; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 40))
          item = visibleLogout()
        }
      }
      if (!item) return report(false)
      report(true)
      item.click()
      document.querySelector<HTMLButtonElement>('app-sidebar [data-mac-open] .mac-dismiss')?.click()
    } finally {
      opening = false
    }
  }
}
