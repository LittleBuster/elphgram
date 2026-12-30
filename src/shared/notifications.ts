import type { NotificationOptions } from './settings'

export type NoticeKind = 'MESSAGE' | 'MEETING' | 'RECORDING'
export type NoticeAction = 'click' | 'close'

export interface Notice {
  id: string
  kind: NoticeKind
  title: string
  body: string
  silent: boolean
}

export interface NoticeBridge {
  options(): Promise<NotificationOptions>
  onOptions(listener: (options: NotificationOptions) => void): void
  show(input: Notice): Promise<boolean>
  close(id: string): void
  subscribe(listener: (id: string, action: NoticeAction) => void): void
}

const summaries: Record<NoticeKind, string> = {
  MESSAGE: 'Новое сообщение',
  MEETING: 'Входящий звонок или встреча',
  RECORDING: 'Запись встречи'
}

function clean(input: unknown, length: number): string {
  if (typeof input !== 'string') return ''
  return Array.from(input.slice(0, length * 2)).slice(0, length).join('').replace(/[\p{Cc}]/gu, ' ').trim()
}

export function validateNotice(input: unknown, options: NotificationOptions, active: boolean): Notice | null {
  if (!input || typeof input !== 'object' || !options.enabled || (active && !options.foreground)) return null
  const { id, kind, title, body, silent } = input as Partial<Notice>
  if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return null
  if (kind !== 'MESSAGE' && kind !== 'MEETING' && kind !== 'RECORDING') return null
  if (kind !== 'MESSAGE' && !options.meetings) return null
  return {
    id, kind,
    title: (options.preview < 2 && clean(title, 120)) || 'Elphgram Nova',
    body: (options.preview === 0 && clean(body, 400)) || summaries[kind],
    silent: silent === true || !options.sound || kind !== 'MESSAGE'
  }
}
