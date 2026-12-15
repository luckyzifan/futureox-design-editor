const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('linuxFileDialog', Object.freeze({
  init: () => ipcRenderer.invoke('design-linux-dialog:init'),
  list: directoryPath => ipcRenderer.invoke('design-linux-dialog:list', directoryPath),
  mkdir: (parentPath, name) => ipcRenderer.invoke('design-linux-dialog:mkdir', { parentPath, name }),
  confirm: payload => ipcRenderer.invoke('design-linux-dialog:confirm', payload),
  cancel: () => ipcRenderer.invoke('design-linux-dialog:cancel'),
}))
