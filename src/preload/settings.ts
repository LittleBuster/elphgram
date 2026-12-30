/**
 * @file settings.ts
 * @brief Предоставляет локальной странице настроек фиксированный набор команд IPC.
 */
import { contextBridge, ipcRenderer } from 'electron'
import type { SettingsBridge } from '../shared/api'

const bridge: SettingsBridge = {
  read: () => ipcRenderer.invoke('settings:read'),
  save: settings => ipcRenderer.invoke('settings:save', settings),
  connect: server => ipcRenderer.invoke('settings:connect', server),
  subscribe: listener => {
    ipcRenderer.on('settings:update', (_event, state) => listener(state))
  },
  testNotification: () => ipcRenderer.invoke('settings:test'),
  checkUpdate: () => ipcRenderer.invoke('settings:check-update'),
  showUpdate: () => ipcRenderer.invoke('settings:show-update'),
  subscribeUpdate: listener => {
    ipcRenderer.on('settings:update-state', (_event, state) => listener(state))
  },
  close: () => ipcRenderer.send('settings:close')
}
if (process.isMainFrame && location.protocol === 'file:') contextBridge.exposeInMainWorld('elphgram', bridge)
