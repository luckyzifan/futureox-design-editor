'use strict'
// Sandboxed preload for the assistant pop-out window. It exposes only the
// fixed snapshot/prompt relay, never the editor bridge, filesystem or raw IPC.
const { contextBridge, ipcRenderer } = require('electron')

function isEvent(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  switch (value.kind) {
    case 'prompt':
    case 'draft':
      return keys.length === 2 && typeof value.text === 'string' && value.text.length <= 20000
    case 'undo':
      return keys.length === 2 && typeof value.undoToken === 'string' && /^[a-f0-9-]{36}$/i.test(value.undoToken)
    case 'plan-dismiss':
    case 'close':
    case 'stop':
      return keys.length === 1
    case 'permission-decision':
      return keys.length === 2 && ['allow', 'allow-session', 'deny'].includes(value.decision)
    case 'write-decision':
      return keys.length === 2 && typeof value.allow === 'boolean'
    default:
      return false
  }
}

contextBridge.exposeInMainWorld('coreAssistant', Object.freeze({
  read: () => ipcRenderer.invoke('design-assistant:read'),
  event: value => {
    if (!isEvent(value)) throw new TypeError('Invalid assistant window event')
    return ipcRenderer.invoke('design-assistant:event', value)
  },
  subscribe: callback => {
    if (typeof callback !== 'function') throw new TypeError('Expected a callback')
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('design-assistant:state', listener)
    return () => ipcRenderer.removeListener('design-assistant:state', listener)
  },
}))
