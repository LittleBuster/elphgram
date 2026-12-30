/**
 * @file api.d.ts
 * @brief Контракт между локальной формой настроек и основным процессом.
 */
import type { Settings, SettingsState, UpdateState } from './settings'

/** @brief Команды, доступные только локальному окну настроек. */
export interface SettingsBridge {
  /** @returns Снимок настроек, состояния обновлений и доступности уведомлений. */
  read(): Promise<SettingsState>
  /** @param listener Обработчик запроса смены вкладки. */
  subscribe(listener: (state: SettingsState) => void): void
  /**
   * @param settings Параметры, выбранные пользователем.
   * @returns Фактически сохранённые значения.
   */
  save(settings: Settings): Promise<Settings>
  /**
   * @param server HTTPS-адрес нового сервера.
   * @returns Причина отказа или отсутствие ошибки.
   */
  connect(server: string): Promise<string | undefined>
  /** @returns Подтверждение ОС, отказ или отсутствие ответа. */
  testNotification(): Promise<'shown' | 'failed' | 'unknown'>
  /** @brief Начинает ручную проверку релиза. */
  checkUpdate(): Promise<void>
  /** @brief Повторно проверяет установщик и показывает его в файловом менеджере. */
  showUpdate(): Promise<void>
  /** @param listener Обработчик статуса загрузки. */
  subscribeUpdate(listener: (state: UpdateState) => void): void
  /** @brief Закрывает окно настроек. */
  close(): void
}

declare global {
  interface Window {
    elphgram: SettingsBridge
  }
}
