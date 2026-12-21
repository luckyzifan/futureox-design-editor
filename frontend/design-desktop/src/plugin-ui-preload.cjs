'use strict'
const { contextBridge, ipcRenderer } = require('electron')
if (window.top === window && window.location.protocol === 'data:') {
  const PLUGIN_CHANNELS = new Set([
    'design-desktop:plugin-ui-message',
    'design-desktop:plugin-ui-drop',
  ])
  ipcRenderer.on('design-desktop:plugin-ui-deliver', (_event, value) => {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'pluginMessage')) return
    window.postMessage({ pluginMessage: value.pluginMessage }, '*')
  })
  contextBridge.exposeInMainWorld('__futureoxPluginPost', (channel, payload) => {
    if (typeof channel !== 'string' || !PLUGIN_CHANNELS.has(channel)) return
    ipcRenderer.send(channel, payload)
  })
  contextBridge.exposeInMainWorld('__futureoxPluginFetch', (url, method, accept) =>
    ipcRenderer.invoke('design-desktop:plugin-ui-fetch', { url, method, accept }))
  contextBridge.executeInMainWorld({
    func: () => {
      const sendPlugin = window.__futureoxPluginPost
      try { delete window.__futureoxPluginPost } catch {}
      const ask = window.__futureoxPluginFetch
      try { delete window.__futureoxPluginFetch } catch {}
      const nativePostMessage = typeof window.Window === 'function' && window.Window.prototype && typeof window.Window.prototype.postMessage === 'function'
        ? window.Window.prototype.postMessage
        : window.postMessage
      function wrappedPostMessage(message) {
        if (this === window && message && typeof message === 'object') {
          if (Object.hasOwn(message, 'pluginMessage')) {
            sendPlugin('design-desktop:plugin-ui-message', { pluginMessage: message.pluginMessage })
            return
          }
          if (Object.hasOwn(message, 'pluginDrop')) {
            sendPlugin('design-desktop:plugin-ui-drop', { pluginDrop: message.pluginDrop })
            return
          }
        }
        return Reflect.apply(nativePostMessage, this, arguments)
      }
      if (typeof window.Window === 'function' && window.Window.prototype) {
        try {
          Object.defineProperty(window.Window.prototype, 'postMessage', {
            value: wrappedPostMessage,
            writable: true,
            configurable: true,
          })
        } catch {}
      }
      try {
        Object.defineProperty(window, 'postMessage', {
          value: wrappedPostMessage,
          writable: true,
          configurable: true,
        })
      } catch {
        window.postMessage = wrappedPostMessage
      }
      const browserFetch = window.fetch.bind(window)
      window.fetch = async function (input, init) {
        const request = new Request(input, init)
        if (new URL(request.url).protocol === 'data:') return browserFetch(input, init)
        request.signal.throwIfAborted()
        if (request.credentials === 'include' || request.mode !== 'cors' ||
            [...request.headers.keys()].some(name => name !== 'accept'))
          throw new TypeError('Plugin UI fetch supports public CORS requests without credentials')
        const result = await ask(request.url, request.method, request.headers.get('accept') ?? '*/*')
        request.signal.throwIfAborted()
        if (!result.ok) throw new TypeError(result.error)
        const { status, headers, url, base64 } = result.response
        const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0))
        const empty = request.method === 'HEAD' || status === 204 || status === 205
        const response = new Response(empty ? null : bytes, { status, headers })
        Object.defineProperty(response, 'url', { value: url })
        return response
      }
    },
  })
}
