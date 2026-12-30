interface Tracking {
  list: HTMLElement
  inner: HTMLElement
  observer: ResizeObserver
  events: AbortController
}

export function createHistory(root: HTMLElement) {
  // Nova can update both the virtual height and scrollTop as it measures
  // older messages. The screen position of a surviving row is what matters.
  let active: Tracking | null = null
  let timeout: number | undefined

  function stop() {
    if (!active) return
    clearTimeout(timeout)
    active.observer.disconnect()
    active.events.abort()
    active = null
  }

  function follow(list: HTMLElement, inner: HTMLElement) {
    const events = new AbortController()
    const options = { capture: true, passive: true, signal: events.signal }
    let row: HTMLElement | null = null
    let y = 0
    let height: string
    let transform: string | undefined

    function measure() {
      if (active?.inner !== inner) return
      if (!inner.isConnected || list.classList.contains('scroll-container_hidden')) {
        stop()
        return
      }
      const frame = list.getBoundingClientRect()
      const nextHeight = inner.style.height
      if (row?.parentElement === inner) {
        const rect = row.getBoundingClientRect()
        const moved = nextHeight !== height || row.style.transform !== transform
        const reversal = y - rect.top
        // Keep the full page offset applied by Nova. Only compensate
        // for a small residual movement opposite to the current gesture.
        if (moved && reversal > 1 && reversal <= 64 && rect.bottom > frame.top &&
            rect.top < frame.bottom && list.scrollTop >= reversal) {
          list.scrollTop -= reversal
          y = rect.top + reversal
        } else {
          y = rect.top
        }
        if (y > frame.top + frame.height * 0.65 || rect.bottom < frame.top) row = null
      } else {
        row = null
      }
      if (!row) {
        for (const candidate of inner.querySelectorAll<HTMLElement>(':scope > .msg-wrap:not(.msg-wrap_overlay)')) {
          const rect = candidate.getBoundingClientRect()
          if (rect.top >= frame.bottom) break
          if (rect.bottom <= frame.top + frame.height * 0.25) continue
          row = candidate
          y = rect.top
          break
        }
      }
      height = nextHeight
      transform = row?.style.transform
    }

    const observer = new ResizeObserver(measure)
    active = { list, inner, observer, events }
    observer.observe(inner)
    list.addEventListener('scroll', measure, options)
    for (const name of ['pointerdown', 'keydown', 'resize', 'blur']) {
      window.addEventListener(name, stop, options)
    }
    measure()
  }

  function wheel(event: WheelEvent) {
    if (event.ctrlKey || event.metaKey || event.deltaY >= 0 ||
      Math.abs(event.deltaX) > -event.deltaY) {
      stop()
      return
    }
    const list = event.composedPath().find((node): node is HTMLElement =>
      node instanceof HTMLElement && node.matches('el-chat-messages-feed .scroll-container'))
    if (list !== active?.list) stop()
    const scope = list?.getRootNode()
    if (!list || !(scope instanceof ShadowRoot) || scope.host.localName !== 'el-main') return
    if (!active) {
      const inner = list.querySelector<HTMLElement>('.virtual-inner')
      if (!inner) return
      follow(list, inner)
    }
    clearTimeout(timeout)
    timeout = window.setTimeout(stop, 250)
  }

  return (enabled: boolean) => {
    stop()
    root.removeEventListener('wheel', wheel, true)
    if (enabled) root.addEventListener('wheel', wheel, { capture: true, passive: true })
  }
}
