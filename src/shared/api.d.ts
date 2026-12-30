import type { Settings, SettingsState, UpdateState } from './settings'

export interface SettingsBridge {
  read(): Promise<SettingsState>
  subscribe(listener: (state: SettingsState) => void): void
  save(settings: Settings): Promise<Settings>
  connect(server: string): Promise<void>
  testNotification(): Promise<boolean>
  checkUpdate(): Promise<void>
  showUpdate(): Promise<void>
  subscribeUpdate(listener: (state: UpdateState) => void): void
  close(): void
}

declare global {
  interface Window { elphgram: SettingsBridge }
}
