import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('daydockDesktop', {
  getRuntimeInfo: () => ipcRenderer.invoke('daydock:get-runtime-info'),
  openDataDir: () => ipcRenderer.invoke('daydock:open-data-dir'),
})
