import { app } from 'electron'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSettings, type Settings } from '../shared/settings'

const directory = app.getPath('userData')
const path = join(directory, 'elphgram.json')

export function readSettings(): Settings {
  try {
    return parseSettings(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    // A Linux desktop without a status notifier host cannot expose the tray menu.
    return parseSettings({ closeToTray: process.platform !== 'linux' })
  }
}

export function storeSettings(value: Settings) {
  mkdirSync(directory, { recursive: true })
  writeFileSync(path + '.tmp', JSON.stringify(value, null, 2), { mode: 0o600 })
  renameSync(path + '.tmp', path)
}
