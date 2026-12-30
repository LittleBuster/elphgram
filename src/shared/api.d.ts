import type { Settings, SettingsState } from './settings'

export interface SettingsBridge {
  read(): Promise<SettingsState>
  subscribe(listener: (state: SettingsState) => void): void
  save(settings: Settings): Promise<Settings>
  connect(server: string): Promise<void>
  testNotification(): Promise<boolean>
  close(): void
}

declare global {
  interface Window { elphgram: SettingsBridge }
}
