const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('prototypeWindow', Object.freeze({
  close: () => ipcRenderer.invoke('design-prototype:action', { kind: 'close' }),
  read: revision => ipcRenderer.invoke('design-prototype:read', revision),
  onChange: callback => {
    const listener = () => callback()
    ipcRenderer.on('design-prototype:changed', listener)
    return () => ipcRenderer.removeListener('design-prototype:changed', listener)
  },
  follow: enabled => ipcRenderer.invoke('design-prototype:action', { kind: 'follow', enabled }),
  floating: enabled => ipcRenderer.invoke('design-prototype:action', { kind: 'floating', enabled }),
  flag: (id, page, revision, enabled) =>
    ipcRenderer.invoke('design-prototype:action', { kind: 'flag', id, page, revision, enabled }),
  reveal: (id, revision) => ipcRenderer.invoke('design-prototype:action', { kind: 'reveal', id, revision }),
  openExternalLink: url => ipcRenderer.invoke('design-prototype:action', { kind: 'open-external-link', url }),
}))
