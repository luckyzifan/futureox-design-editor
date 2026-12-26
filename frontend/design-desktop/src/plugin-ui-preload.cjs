'use strict'
const { contextBridge, ipcRenderer } = require('electron')
const pluginUiProtocol = window.location.protocol
// The host navigation policy admits only its sandboxed data: document and
// manifest-granted hosted UI origins. Keep the same bridge for hosted pages so
// their parent.postMessage handshake still reaches the plugin main script.
if (window.top === window && (pluginUiProtocol === 'data:' || pluginUiProtocol === 'http:' || pluginUiProtocol === 'https:')) {
  const MAX_PENDING_INCOMING = 64
  const INCOMING_FALLBACK_MS = 2000
  let incomingReady = typeof document === 'undefined' || !document
  let readyTimer = null
  let fallbackTimer = null
  const pendingIncoming = []
  // Capture native postMessage before executeInMainWorld wraps main-world window.postMessage.
  const nativeIsolatedPostMessage = window.postMessage.bind(window)

  const deliverIncoming = (pluginMessage, pluginId) => {
    const data = { pluginMessage }
    if (typeof pluginId === 'string' && pluginId) data.pluginId = pluginId
    nativeIsolatedPostMessage(data, '*')
  }

  const clearIncomingTimers = () => {
    if (typeof clearTimeout !== 'function') return
    if (readyTimer !== null) {
      clearTimeout(readyTimer)
      readyTimer = null
    }
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer)
      fallbackTimer = null
    }
  }

  const flushIncoming = () => {
    if (incomingReady) return
    incomingReady = true
    clearIncomingTimers()
    while (pendingIncoming.length > 0) {
      const entry = pendingIncoming.shift()
      deliverIncoming(entry.pluginMessage, entry.pluginId)
    }
  }

  const scheduleReadyAfterMount = () => {
    if (incomingReady) return
    if (typeof setTimeout !== 'function') {
      flushIncoming()
      return
    }
    // Allow React/Preact useEffect and Svelte mount callbacks to register
    // window.onmessage / addEventListener('message') before delivering startup
    // figma.ui.postMessage payloads (#4628, #4633). Keep a bounded timer
    // fallback for hidden (visible: false) windows where rAF may throttle.
    if (readyTimer === null) {
      readyTimer = setTimeout(flushIncoming, 120)
    }
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => setTimeout(flushIncoming, 0))
    } else {
      setTimeout(flushIncoming, 0)
    }
  }

  if (!incomingReady) {
    // Hard bound for hidden windows whose load/DOMContentLoaded events are
    // throttled or delayed by a stalled subresource (#4780). Normal windows
    // flush well before this via load + rAF + the mount timer above.
    if (typeof setTimeout === 'function') {
      fallbackTimer = setTimeout(flushIncoming, INCOMING_FALLBACK_MS)
    }
    if (document.readyState === 'complete') {
      scheduleReadyAfterMount()
    } else {
      window.addEventListener('load', scheduleReadyAfterMount, { once: true })
      window.addEventListener('DOMContentLoaded', scheduleReadyAfterMount, { once: true })
    }
  }

  ipcRenderer.on('design-desktop:plugin-ui-deliver', (_event, value) => {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'pluginMessage')) return
    const pluginId = typeof value.pluginId === 'string' ? value.pluginId : undefined
    if (!incomingReady) {
      if (pendingIncoming.length < MAX_PENDING_INCOMING) pendingIncoming.push({ pluginMessage: value.pluginMessage, pluginId })
      return
    }
    deliverIncoming(value.pluginMessage, pluginId)
  })

  const NOTICE_TEXT = {
    en: {
      networkBlocked: 'Local sandbox policy blocked external network resources requested by this plugin UI.',
      networkWildcardUnsupported: 'This plugin declares wildcard network access allowedDomains ["*"], which is not supported by the local host policy. External network requests were blocked.',
      dismiss: 'Dismiss',
    },
    'zh-CN': {
      networkBlocked: '本机离线沙箱策略已阻止此插件界面加载外部网络资源。',
      networkWildcardUnsupported: '此插件声明了通配网络权限 allowedDomains ["*"]，本机宿主安全策略不支持通配域名，外部网络请求已被拒绝。',
      dismiss: '知道了',
    },
  }
  let shownNoticeKind = null
  let noticeHost = null
  const mountNoticeBanner = (locale, kind) => {
    if (typeof document === 'undefined' || !document) return
    if (shownNoticeKind === kind || (shownNoticeKind === 'network-wildcard-unsupported' && kind === 'network-blocked')) return
    const attach = () => {
      if (shownNoticeKind === kind || (shownNoticeKind === 'network-wildcard-unsupported' && kind === 'network-blocked')) return
      const parent = document.body || document.documentElement
      if (!parent) return
      if (noticeHost) {
        try { noticeHost.remove() } catch {}
        noticeHost = null
      }
      shownNoticeKind = kind
      const copy = NOTICE_TEXT[locale] ?? NOTICE_TEXT['zh-CN']
      const host = document.createElement('div')
      host.setAttribute('data-futureox-plugin-notice', kind)
      const shadow = host.attachShadow({ mode: 'closed' })
      const style = document.createElement('style')
      style.textContent = [
        ':host { all: initial; position: fixed; top: 0; left: 0; right: 0; z-index: 2147483646; font-family: system-ui, -apple-system, sans-serif; }',
        '.bar { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; padding: 8px 10px; background: #fff8eb; color: #5c3b09; border-bottom: 1px solid #f0c97a; font-size: 12px; line-height: 1.4; box-shadow: 0 2px 6px rgba(0,0,0,0.08); }',
        '.msg { flex: 1 1 auto; }',
        '.btn { flex: none; border: 1px solid #d7b269; border-radius: 4px; background: #fff; color: #5c3b09; padding: 2px 8px; font-size: 11px; cursor: pointer; }',
        '.btn:hover { background: #fdf1d6; }',
      ].join('\n')
      const bar = document.createElement('div')
      bar.className = 'bar'
      bar.setAttribute('role', 'status')
      const msg = document.createElement('span')
      msg.className = 'msg'
      msg.textContent = kind === 'network-wildcard-unsupported' ? copy.networkWildcardUnsupported : copy.networkBlocked
      const closeBtn = document.createElement('button')
      closeBtn.type = 'button'
      closeBtn.className = 'btn'
      closeBtn.textContent = copy.dismiss
      closeBtn.addEventListener('click', () => { host.remove(); if (noticeHost === host) noticeHost = null })
      bar.append(msg, closeBtn)
      shadow.append(style, bar)
      parent.append(host)
      noticeHost = host
    }
    if (document.body || document.documentElement) attach()
    else window.addEventListener('DOMContentLoaded', attach, { once: true })
  }

  ipcRenderer.on('design-desktop:plugin-ui-notice', (_event, value) => {
    if (!value || typeof value !== 'object') return
    if (value.kind === 'network-blocked' || value.kind === 'network-wildcard-unsupported') {
      mountNoticeBanner(Object.hasOwn(NOTICE_TEXT, value.locale) ? value.locale : 'zh-CN', value.kind)
    }
  })

  contextBridge.exposeInMainWorld('__futureoxPluginSendMessage', pluginMessage => {
    ipcRenderer.send('design-desktop:plugin-ui-message', { pluginMessage })
    if (!incomingReady) {
      if (typeof setTimeout === 'function') setTimeout(flushIncoming, 0)
      else flushIncoming()
    }
  })
  contextBridge.exposeInMainWorld('__futureoxPluginSendDrop', pluginDrop => {
    ipcRenderer.send('design-desktop:plugin-ui-drop', { pluginDrop })
  })
  contextBridge.exposeInMainWorld('__futureoxPluginFetch', (url, method, headers, body, redirect) =>
    ipcRenderer.invoke('design-desktop:plugin-ui-fetch', {
      url, method,
      ...(headers ? { headers } : {}),
      ...(body === undefined ? {} : { body }),
      ...(redirect ? { redirect } : {}),
    }))
  contextBridge.executeInMainWorld({
    func: () => {
      const selfWindow = window
      const sendMessage = selfWindow.__futureoxPluginSendMessage
      const sendDrop = selfWindow.__futureoxPluginSendDrop
      const ask = selfWindow.__futureoxPluginFetch
      try { delete selfWindow.__futureoxPluginSendMessage } catch {}
      try { delete selfWindow.__futureoxPluginSendDrop } catch {}
      try { delete selfWindow.__futureoxPluginFetch } catch {}

      // Plugin windows are host-owned sandboxed documents: never let them open
      // native file/directory/color pickers or trigger <input type=file> /
      // <input type=color>. Non-picker clicks and ordinary controls keep their
      // normal behavior.
      const pickerError = kind => {
        const message = kind === 'color'
          ? 'Color pickers are not available in plugin windows'
          : 'File pickers are not available in plugin windows'
        if (typeof DOMException === 'function') return new DOMException(message, 'NotAllowedError')
        const error = new Error(message)
        error.name = 'NotAllowedError'
        return error
      }
      const filePickerError = () => pickerError('file')
      const rejectFilePicker = () => Promise.reject(filePickerError())
      for (const name of ['showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker']) {
        try {
          Object.defineProperty(selfWindow, name, {
            value: rejectFilePicker,
            writable: false,
            configurable: false,
          })
        } catch {
          try { selfWindow[name] = rejectFilePicker } catch {}
        }
      }
      const inputType = node => {
        const tag = typeof node?.tagName === 'string' ? node.tagName.toUpperCase() : ''
        return tag === 'INPUT' ? String(node?.type || '').toLowerCase() : ''
      }
      const isFileInput = node => inputType(node) === 'file'
      const isPickerInput = node => inputType(node) === 'file' || inputType(node) === 'color'
      const isPickerLabel = node => {
        const tag = typeof node?.tagName === 'string' ? node.tagName.toUpperCase() : ''
        if (tag !== 'LABEL') return false
        try { if (node.control && isPickerInput(node.control)) return true } catch {}
        try {
          const target = typeof node.htmlFor === 'string' ? node.htmlFor : (typeof node.getAttribute === 'function' ? node.getAttribute('for') : '')
          if (target && typeof document !== 'undefined' && document && typeof document.getElementById === 'function') {
            const control = document.getElementById(target)
            if (control && isPickerInput(control)) return true
          }
        } catch {}
        try {
          if (typeof node.querySelector === 'function' && node.querySelector('input[type="file"], input[type="color"]')) return true
        } catch {}
        return false
      }
      const isPickerInputTarget = target => {
        let node = target
        for (let depth = 0; node && depth < 16; depth++) {
          if (isPickerInput(node) || isPickerLabel(node)) return true
          if (typeof node.closest === 'function') {
            try { if (node.closest('input[type="file"], input[type="color"]')) return true } catch {}
          }
          node = node.parentElement || node.parentNode
        }
        return false
      }
      const blockPickerInputClick = event => {
        if (!event) return
        // Retargeting exposes the shadow host as event.target. The composed
        // path still contains the actual control for an open shadow root.
        let blocked = isPickerInputTarget(event.target)
        if (!blocked && typeof event.composedPath === 'function') {
          try {
            const path = event.composedPath()
            blocked = Array.isArray(path) && path.some(node => isPickerInput(node) || isPickerLabel(node))
          } catch { blocked = true }
        }
        if (!blocked) return
        if (typeof event.preventDefault === 'function') event.preventDefault()
        if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation()
        else if (typeof event.stopPropagation === 'function') event.stopPropagation()
      }
      if (typeof document !== 'undefined' && document && typeof document.addEventListener === 'function') {
        document.addEventListener('click', blockPickerInputClick, true)
      }
      const inputPrototype = selfWindow.HTMLInputElement && selfWindow.HTMLInputElement.prototype
      const elementPrototype = selfWindow.HTMLElement && selfWindow.HTMLElement.prototype
      // Guard the shared DOM method too. A detached input has no document
      // capture listener, and input.click may itself be inherited.
      for (const prototype of new Set([inputPrototype, elementPrototype])) {
        const nativeClick = prototype && prototype.click
        if (typeof nativeClick !== 'function') continue
        try {
          prototype.click = function () {
            if (isPickerInput(this) || isPickerLabel(this)) return
            return nativeClick.apply(this, arguments)
          }
        } catch {}
      }
      const nativeShowPicker = inputPrototype && inputPrototype.showPicker
      if (typeof nativeShowPicker === 'function') {
        try {
          inputPrototype.showPicker = function () {
            if (isFileInput(this)) throw filePickerError()
            if (inputType(this) === 'color') throw pickerError('color')
            return nativeShowPicker.apply(this, arguments)
          }
        } catch {}
      }

      // Intercept parent.postMessage / window.postMessage (including Window.prototype)
      // for Figma plugin payloads so a top-level BrowserWindow (where window.parent === window)
      // forwards directly to the host without echoing back into the UI's own
      // window.onmessage listener (#4636, #4628, #4652, #4699, #4702).
      const nativePostMessage = typeof selfWindow.Window === 'function' && selfWindow.Window.prototype && typeof selfWindow.Window.prototype.postMessage === 'function'
        ? selfWindow.Window.prototype.postMessage
        : selfWindow.postMessage
      const readDropFile = async file => {
        const bytes = new Uint8Array(await file.arrayBuffer())
        let binary = ''
        for (let index = 0; index < bytes.length; index += 32768) {
          binary += String.fromCharCode(...bytes.subarray(index, index + 32768))
        }
        return { name: file.name, type: file.type, base64: btoa(binary) }
      }
      const forwardDrop = pluginDrop => {
        const files = pluginDrop?.files
        if (!Array.isArray(files) || !files.some(file => typeof file?.arrayBuffer === 'function')) {
          sendDrop(pluginDrop)
          return
        }
        if (files.length > 8) return
        let totalBytes = 0
        for (const file of files) {
          if (typeof file?.arrayBuffer !== 'function') continue
          if (!Number.isSafeInteger(file.size) || file.size < 0) return
          totalBytes += file.size
          if (totalBytes > 512 * 1024) return
        }
        void Promise.all(files.map(file => typeof file?.arrayBuffer === 'function' ? readDropFile(file) : file))
          .then(serializedFiles => {
            const forwarded = { clientX: pluginDrop.clientX, clientY: pluginDrop.clientY, files: serializedFiles }
            if (Object.hasOwn(pluginDrop, 'items')) forwarded.items = pluginDrop.items
            if (Object.hasOwn(pluginDrop, 'dropMetadata')) forwarded.dropMetadata = pluginDrop.dropMetadata
            sendDrop(forwarded)
          })
          .catch(() => {})
      }
      function wrappedPostMessage(message) {
        if (this === selfWindow && message && typeof message === 'object') {
          if (Object.hasOwn(message, 'pluginMessage')) {
            sendMessage(message.pluginMessage)
            return
          }
          if (Object.hasOwn(message, 'pluginDrop')) {
            forwardDrop(message.pluginDrop)
            return
          }
        }
        return Reflect.apply(nativePostMessage, this, arguments)
      }
      if (typeof selfWindow.Window === 'function' && selfWindow.Window.prototype) {
        try {
          Object.defineProperty(selfWindow.Window.prototype, 'postMessage', {
            value: wrappedPostMessage,
            writable: true,
            configurable: true,
          })
        } catch {}
      }
      try {
        Object.defineProperty(selfWindow, 'postMessage', {
          value: wrappedPostMessage,
          writable: true,
          configurable: true,
        })
      } catch {
        selfWindow.postMessage = wrappedPostMessage
      }

      // Render plugin window.alert()/confirm()/prompt() as app-owned in-window
      // modals instead of OS-native dialogs that block the renderer thread
      // (#4630, #5436). Synthetic confirm/prompt cannot await a GUI choice in a
      // synchronous JS call, so they fail closed (false/null) while showing the
      // bounded app-owned notice; plugins never get a native dialog.
      const dialogQueue = []
      let dialogHost = null
      const showNextDialog = () => {
        if (dialogHost || dialogQueue.length === 0) return
        const mount = () => {
          if (dialogHost || dialogQueue.length === 0) return
          const parent = document.body || document.documentElement
          if (!parent) return
          const request = dialogQueue.shift()
          const text = request.text
          const host = document.createElement('div')
          host.setAttribute('data-futureox-plugin-alert', '1')
          if (request.kind !== 'alert') host.setAttribute('data-futureox-plugin-dialog', request.kind)
          dialogHost = host
          const shadow = host.attachShadow({ mode: 'closed' })
          const style = document.createElement('style')
          style.textContent = [
            ':host { all: initial; position: fixed; inset: 0; z-index: 2147483647; font-family: system-ui, -apple-system, sans-serif; }',
            '.backdrop { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(0, 0, 0, 0.38); }',
            '.card { box-sizing: border-box; width: 100%; max-width: 300px; background: var(--figma-color-bg, #ffffff); color: var(--figma-color-text, #1f2329); border: 1px solid var(--figma-color-border, #d8dde6); border-radius: 10px; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.24); padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; }',
            '.body { margin: 0; font-size: 13px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 220px; overflow: auto; }',
            '.input { box-sizing: border-box; width: 100%; border: 1px solid var(--figma-color-border, #d8dde6); border-radius: 6px; padding: 6px 8px; font: inherit; font-size: 12px; background: var(--figma-color-bg, #ffffff); color: var(--figma-color-text, #1f2329); }',
            '.actions { display: flex; justify-content: flex-end; gap: 8px; }',
            '.ok { border: 0; border-radius: 6px; background: var(--figma-color-bg-brand, #0d99ff); color: var(--figma-color-text-onbrand, #ffffff); padding: 6px 16px; font-size: 12px; font-weight: 600; cursor: pointer; }',
            '.cancel { border: 1px solid var(--figma-color-border, #d8dde6); border-radius: 6px; background: var(--figma-color-bg, #ffffff); color: var(--figma-color-text, #1f2329); padding: 6px 16px; font-size: 12px; font-weight: 600; cursor: pointer; }',
            '.ok:focus-visible, .cancel:focus-visible { outline: 2px solid var(--figma-color-border-brand, #0d99ff); outline-offset: 2px; }',
          ].join('\n')
          const backdrop = document.createElement('div')
          backdrop.className = 'backdrop'
          const card = document.createElement('div')
          card.className = 'card'
          card.setAttribute('role', 'alertdialog')
          card.setAttribute('aria-modal', 'true')
          const body = document.createElement('p')
          body.className = 'body'
          body.textContent = text
          const actions = document.createElement('div')
          actions.className = 'actions'
          const lang = (document.documentElement && document.documentElement.lang) || navigator.language || ''
          const zh = /^zh\b/i.test(lang)
          const ok = document.createElement('button')
          ok.type = 'button'
          ok.className = 'ok'
          ok.textContent = zh ? '确定' : 'OK'
          let cancelButton = null
          if (request.kind !== 'alert') {
            cancelButton = document.createElement('button')
            cancelButton.type = 'button'
            cancelButton.className = 'cancel'
            cancelButton.textContent = zh ? '取消' : 'Cancel'
          }
          const dismiss = () => {
            selfWindow.removeEventListener('keydown', onKeyDown, true)
            host.remove()
            if (dialogHost === host) dialogHost = null
            showNextDialog()
          }
          const onKeyDown = event => {
            if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat ||
                event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              if (request.kind === 'alert' || cancelButton) dismiss()
              return
            }
            if (event.key === 'Enter') {
              event.preventDefault()
              event.stopPropagation()
              dismiss()
            }
          }
          ok.addEventListener('click', dismiss)
          cancelButton?.addEventListener('click', dismiss)
          selfWindow.addEventListener('keydown', onKeyDown, true)
          if (request.kind === 'prompt') {
            const input = document.createElement('input')
            input.type = 'text'
            input.className = 'input'
            input.value = request.value || ''
            card.append(body, input, actions)
            if (cancelButton) actions.append(cancelButton)
            actions.append(ok)
            shadow.append(style, backdrop)
            parent.append(host)
            backdrop.append(card)
            try { input.focus({ preventScroll: true }) } catch {}
            return
          }
          if (cancelButton) actions.append(cancelButton)
          actions.append(ok)
          card.append(body, actions)
          backdrop.append(card)
          shadow.append(style, backdrop)
          parent.append(host)
          try { (cancelButton && request.kind === 'confirm' ? cancelButton : ok).focus({ preventScroll: true }) } catch {}
        }
        if (document.body || document.documentElement) mount()
        else selfWindow.addEventListener('DOMContentLoaded', mount, { once: true })
      }
      const enqueueDialog = (kind, message, value = '') => {
        if (dialogQueue.length >= 16) return
        dialogQueue.push({
          kind,
          text: message === undefined ? '' : String(message).slice(0, 2000),
          value: typeof value === 'string' ? value.slice(0, 2000) : value === undefined ? '' : String(value).slice(0, 2000),
        })
        showNextDialog()
      }
      selfWindow.alert = function (message) {
        enqueueDialog('alert', message)
      }
      selfWindow.confirm = function (message) {
        enqueueDialog('confirm', message)
        return false
      }
      selfWindow.prompt = function (message, value) {
        enqueueDialog('prompt', message, value)
        return null
      }
      const browserFetch = window.fetch.bind(window)
      window.fetch = async function (input, init) {
        const request = new Request(input, init)
        const protocol = new URL(request.url).protocol
        if (protocol === 'data:' || protocol === 'blob:') return browserFetch(input, init)
        request.signal.throwIfAborted()
        if (request.credentials === 'include' || request.mode !== 'cors')
          throw new TypeError('Plugin UI fetch supports public CORS requests without credentials')
        const headers = {}
        for (const [name, value] of request.headers.entries()) headers[name] = value
        let body
        if (request.method !== 'GET' && request.method !== 'HEAD' && request.body !== null) {
          body = await request.clone().text()
        }
        const result = await ask(request.url, request.method, headers, body, request.redirect)
        request.signal.throwIfAborted()
        if (!result.ok) throw new TypeError(result.error)
        const { status, headers: responseHeaders, url, base64 } = result.response
        const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0))
        const empty = request.method === 'HEAD' || status === 204 || status === 205 || status === 304
        const response = new Response(empty ? null : bytes, { status, headers: responseHeaders })
        Object.defineProperty(response, 'url', { value: url })
        if (result.response.redirected) Object.defineProperty(response, 'redirected', { value: true })
        return response
      }
    },
  })
}
