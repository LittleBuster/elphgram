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
  close: () => ipcRenderer.send('settings:close')
}
if (process.isMainFrame && location.protocol === 'file:') contextBridge.exposeInMainWorld('elphgram', bridge)
