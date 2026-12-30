/**
 * @file storage.ts
 * @brief Чтение и атомарная замена локальных настроек Electron.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { parseSettings, type Settings } from '../shared/settings'

const directory = app.getPath('userData')
const path = join(directory, 'elphgram.json')

/** @returns Проверенные параметры или начальные значения с учётом поддержки трея на Linux. */
export function readSettings(): Settings {
  try {
    return parseSettings(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    // A Linux desktop without a status notifier host cannot expose the tray menu.
    return parseSettings({ closeToTray: process.platform !== 'linux' })
  }
}

/**
 * @brief Заменяет файл настроек после полной записи временной копии в том же каталоге.
 * @param value Проверенные настройки для следующего запуска.
 * @throws Error При отказе записи или переименования.
 */
export function storeSettings(value: Settings) {
  mkdirSync(directory, { recursive: true })
  writeFileSync(`${path}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 })
  renameSync(`${path}.tmp`, path)
}
