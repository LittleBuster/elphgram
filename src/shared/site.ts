export function trusted(url: string, origin: string): boolean {
  try {
    const target = new URL(url)
    return target.protocol === 'https:' && target.origin === origin && !target.username && !target.password
  } catch {
    return false
  }
}

export function chatPage(url: string, origin: string): boolean {
  return trusted(url, origin) && /^\/web(?:\/|$)/.test(new URL(url).pathname)
}

export function downloadAllowed(url: string, origin: string): boolean {
  return trusted(url.startsWith('blob:') ? url.slice(5) : url, origin)
}

export function externalLink(url: string): boolean {
  try {
    const target = new URL(url)
    return ['https:', 'http:', 'mailto:'].includes(target.protocol) && !target.username && !target.password
  } catch {
    return false
  }
}

export function unreadCount(title: string): number {
  const match = /^(?:\((\d+)\)|\[(\d+)\])/.exec(title.trimStart())
  return match ? Math.min(Number(match[1] ?? match[2]), 100) : 0
}
