import { contextBridge, ipcRenderer } from 'electron'
import { installDesign, prepareAppearance } from '../design'
import { installSignin } from '../design/signin'
import { createLogout } from '../design/logout'
import { chatPage, trusted } from '../shared/site'
import type { Settings } from '../shared/settings'
import type { NoticeBridge } from '../shared/notifications'
import { installNotifications } from './notification-adapter'

async function start() {
  const origin = process.argv.find(arg => arg.startsWith('--elphgram-origin='))?.split('=')[1]
  if (!process.isMainFrame || !origin || !trusted(location.href, origin)) return

  const chat = chatPage(location.href, origin)
  const signin = location.pathname.startsWith('/auth/')
  if (chat || signin) prepareAppearance(chat)
  if (chat) {
    const bridge: NoticeBridge = {
      options: () => ipcRenderer.invoke('nova:notification-options'),
      onOptions: listener => {
        ipcRenderer.on('nova:update', (_event, value: Settings) => listener(value.notifications))
      },
      show: input => ipcRenderer.invoke('nova:notify', input),
      close: id => ipcRenderer.send('nova:close', id),
      subscribe: listener => {
        ipcRenderer.on('nova:action', (_event, id, action) => listener(id, action))
      }
    }
    contextBridge.executeInMainWorld({ func: installNotifications, args: [bridge] })
  }

  // The document does not necessarily have an <html> node yet when preload runs.
  const ready = new Promise<void>(resolve => {
    if (document.documentElement) return resolve()
    const observer = new MutationObserver(() => {
      if (document.documentElement) {
        observer.disconnect()
        resolve()
      }
    })
    observer.observe(document, { childList: true })
  })
  const settings: Settings = await ipcRenderer.invoke('nova:read')
  await ready
  const logout = createLogout(opened => ipcRenderer.send('nova:logout-dialog', opened))
  const refresh = installDesign(settings, () => ipcRenderer.send('nova:open-settings'), logout)
  if (chat) ipcRenderer.on('nova:logout', logout)
  if (signin) installSignin(() => ipcRenderer.send('nova:connection'), () => ipcRenderer.send('nova:login-ready'))
  ipcRenderer.on('nova:update', (_event, value: Settings) => refresh(value))
}

void start().catch(() => console.error('Could not initialize the desktop integration'))
