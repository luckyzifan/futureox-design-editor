import { PLUGIN_UI_BYTES } from './plugin-package.mjs'
import { createPluginUiNetwork } from './plugin-ui-network.mjs'

export const PLUGIN_MESSAGE_BYTES = 4 * 1024 * 1024
const MAX_MESSAGE_DEPTH = 32
const MAX_PENDING_POSTS = 64
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export const PLUGIN_UI_CSP = [
  "default-src 'none'",
  'img-src data:',
  "style-src 'unsafe-inline'",
  'font-src data:',
  "script-src 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
].join('; ')

function clonePluginValue(value, budget, seen, depth) {
  if (depth > MAX_MESSAGE_DEPTH) throw new Error('Plugin message exceeds maximum nesting depth')
  if (value === null) {
    budget.bytes += 4
    if (budget.bytes > PLUGIN_MESSAGE_BYTES) throw new Error('Plugin message exceeds 4 MiB limit')
    return null
  }
  const kind = typeof value
  if (kind === 'boolean') {
    budget.bytes += value ? 4 : 5
    if (budget.bytes > PLUGIN_MESSAGE_BYTES) throw new Error('Plugin message exceeds 4 MiB limit')
    return value
  }
  if (kind === 'number') {
    budget.bytes += 8
    if (budget.bytes > PLUGIN_MESSAGE_BYTES) throw new Error('Plugin message exceeds 4 MiB limit')
    return Number.isFinite(value) ? value : null
  }
  if (kind === 'string') {
    budget.bytes += Buffer.byteLength(value, 'utf8') + 2
    if (budget.bytes > PLUGIN_MESSAGE_BYTES) throw new Error('Plugin message exceeds 4 MiB limit')
    return value
  }
  if (kind !== 'object') throw new Error('Plugin message must be serializable up to 4 MiB')
  if (value instanceof Uint8Array) {
    budget.bytes += value.byteLength + 16
    if (budget.bytes > PLUGIN_MESSAGE_BYTES) throw new Error('Plugin message exceeds 4 MiB limit')
    return new Uint8Array(value)
  }
  if (value instanceof ArrayBuffer) {
    budget.bytes += value.byteLength + 16
    if (budget.bytes > PLUGIN_MESSAGE_BYTES) throw new Error('Plugin message exceeds 4 MiB limit')
    return new Uint8Array(value.slice(0))
  }
  if (seen.has(value)) throw new Error('Plugin message cannot contain circular references')
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      budget.bytes += 2
      if (budget.bytes > PLUGIN_MESSAGE_BYTES) throw new Error('Plugin message exceeds 4 MiB limit')
      const out = new Array(value.length)
      for (let i = 0; i < value.length; i++) {
        const item = value[i]
        out[i] = item === undefined || typeof item === 'function' || typeof item === 'symbol'
          ? null
          : clonePluginValue(item, budget, seen, depth + 1)
      }
      return out
    }
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) {
      throw new Error('Plugin message must be plain data or Uint8Array')
    }
    budget.bytes += 2
    if (budget.bytes > PLUGIN_MESSAGE_BYTES) throw new Error('Plugin message exceeds 4 MiB limit')
    const out = {}
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue
      if (entry === undefined || typeof entry === 'function' || typeof entry === 'symbol') continue
      budget.bytes += Buffer.byteLength(key, 'utf8') + 4
      if (budget.bytes > PLUGIN_MESSAGE_BYTES) throw new Error('Plugin message exceeds 4 MiB limit')
      out[key] = clonePluginValue(entry, budget, seen, depth + 1)
    }
    return out
  } finally {
    seen.delete(value)
  }
}

export function jsonPluginMessage(value) {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
    throw new Error('Plugin message must be JSON or Uint8Array up to 4 MiB')
  }
  return clonePluginValue(value, { bytes: 0 }, new Set(), 0)
}

export function pluginUiSize(width, height) {
  const number = (value, fallback, min, max) => Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback
  return { width: number(width, 300, 200, 800), height: number(height, 240, 140, 800) }
}

function skipHtmlPrologueNoise(html, start) {
  let i = start
  if (i === 0 && html.charCodeAt(0) === 0xfeff) i = 1
  while (i < html.length) {
    while (i < html.length && /[ \t\r\n\f]/.test(html[i])) i++
    if (html.startsWith('<!--', i)) {
      if (html.startsWith('<!-->', i)) { i += 5; continue }
      if (html.startsWith('<!--->', i)) { i += 6; continue }
      const end = html.indexOf('-->', i + 4)
      if (end < 0) return html.length
      i = end + 3
      continue
    }
    if (html.startsWith('<?', i)) {
      const end = html.indexOf('>', i + 2)
      if (end < 0) return html.length
      i = end + 1
      continue
    }
    break
  }
  return i
}

function readTagEnd(html, start) {
  let i = start
  let quote = ''
  while (i < html.length) {
    const ch = html[i]
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '>') {
      return i + 1
    }
    i++
  }
  return -1
}

function matchDoctypeAt(html, pos) {
  if (html.slice(pos, pos + 9).toLowerCase() !== '<!doctype') return -1
  const next = html[pos + 9]
  if (next !== '>' && !/[ \t\r\n\f]/.test(next ?? '')) return -1
  return readTagEnd(html, pos + 9)
}

function matchStartTagAt(html, pos, tagName) {
  if (html[pos] !== '<') return -1
  const nameEnd = pos + 1 + tagName.length
  if (html.slice(pos + 1, nameEnd).toLowerCase() !== tagName) return -1
  const next = html[nameEnd]
  if (next !== '>' && next !== '/' && !/[ \t\r\n\f]/.test(next ?? '')) return -1
  return readTagEnd(html, nameEnd)
}

export function wrapPluginUiDocument(html) {
  if (typeof html !== 'string') throw new TypeError('Plugin UI must be a string')
  if (Buffer.byteLength(html, 'utf8') > PLUGIN_UI_BYTES) throw new Error(`Plugin UI exceeds ${PLUGIN_UI_BYTES} UTF-8 bytes`)
  const csp = `<meta http-equiv="Content-Security-Policy" content="${PLUGIN_UI_CSP}">`
  let pos = skipHtmlPrologueNoise(html, 0)
  let doctypeEnd = -1
  const dt = matchDoctypeAt(html, pos)
  if (dt >= 0) {
    doctypeEnd = dt
    pos = skipHtmlPrologueNoise(html, dt)
  }
  let htmlEnd = -1
  const h = matchStartTagAt(html, pos, 'html')
  if (h >= 0) {
    htmlEnd = h
    pos = skipHtmlPrologueNoise(html, h)
  }
  const headEnd = matchStartTagAt(html, pos, 'head')
  if (headEnd >= 0) return `${html.slice(0, headEnd)}${csp}${html.slice(headEnd)}`
  if (htmlEnd >= 0) return `${html.slice(0, htmlEnd)}<head>${csp}</head>${html.slice(htmlEnd)}`
  if (doctypeEnd >= 0) return `${html.slice(0, doctypeEnd)}<head>${csp}</head>${html.slice(doctypeEnd)}`
  return `<!doctype html><html><head>${csp}</head><body>${html}</body></html>`
}

export function createPluginUiHost({ BrowserWindow, session, ipcMain, preloadPath, send, network = createPluginUiNetwork, platform = process.platform, reportError = null }) {
  let child = null
  let pluginSession = null
  let listening = false
  let activeUrl = null
  const silent = new WeakSet()
  const scopes = new WeakMap()
  const urls = new WeakMap()
  const navigatedAway = new WeakSet()
  const ready = new WeakSet()
  const pendingPosts = new WeakMap()

  function flushPending(target) {
    if (!target || target.isDestroyed() || navigatedAway.has(target) || child !== target) return
    ready.add(target)
    const queue = pendingPosts.get(target)
    if (!queue?.length) return
    pendingPosts.set(target, [])
    for (const pluginMessage of queue) {
      if (target.isDestroyed() || child !== target) break
      target.webContents.send('design-desktop:plugin-ui-deliver', { pluginMessage })
    }
  }

  function isTrustedSender(event, owner, requireMainFrame) {
    if (!owner || owner.isDestroyed() || navigatedAway.has(owner)) return false
    if (event.sender !== owner.webContents) return false
    if (requireMainFrame) {
      if (!event.senderFrame || event.senderFrame !== owner.webContents.mainFrame) return false
    } else if (event.senderFrame !== undefined && event.senderFrame !== owner.webContents.mainFrame) {
      return false
    }
    const expected = urls.get(owner)
    if (!expected) return false
    const frameUrl = event.senderFrame?.url
    if (typeof frameUrl === 'string' && frameUrl !== expected) return false
    return true
  }

  function ensure() {
    if (listening) return
    listening = true
    pluginSession = session.fromPartition('futureox-plugin-ui', { cache: false })
    pluginSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    pluginSession.setPermissionCheckHandler?.(() => false)
    pluginSession.setDevicePermissionHandler?.(() => false)
    pluginSession.on?.('will-download', (event, item) => {
      event?.preventDefault?.()
      item?.cancel?.()
    })
    pluginSession.webRequest.onBeforeRequest((details, callback) => {
      const url = typeof details?.url === 'string' ? details.url : ''
      const lower = url.toLowerCase()
      const isFrame = details?.resourceType === 'mainFrame' || details?.resourceType === 'subFrame'
      if (url === 'about:blank' && !isFrame) {
        callback({ cancel: false })
        return
      }
      if (activeUrl !== null && url === activeUrl) {
        callback({ cancel: false })
        return
      }
      if (!isFrame && lower.startsWith('data:') &&
          !lower.startsWith('data:text/html') &&
          !lower.startsWith('data:application/xhtml')) {
        callback({ cancel: false })
        return
      }
      callback({ cancel: true })
    })
    pluginSession.webRequest.onHeadersReceived?.((details, callback) => {
      const nextHeaders = {}
      for (const [key, value] of Object.entries(details?.responseHeaders ?? {})) {
        if (key.toLowerCase() === 'content-security-policy') continue
        nextHeaders[key] = value
      }
      nextHeaders['Content-Security-Policy'] = [PLUGIN_UI_CSP]
      callback({ responseHeaders: nextHeaders })
    })
    ipcMain.on('design-desktop:plugin-ui-message', (event, value) => {
      if (!isTrustedSender(event, child, true)) return
      try {
        send('design-desktop:plugin-ui-message', { pluginMessage: jsonPluginMessage(value?.pluginMessage) })
      } catch {
        // Fail closed, but never silently: report the bounded, content-free reason (#4717).
        // The host error reporter guards its own writes, so no extra catch here.
        reportError?.('plugin-ui-message')
      }
    })
    ipcMain.on('design-desktop:plugin-ui-drop', (event, value) => {
      if (!isTrustedSender(event, child, true)) return
      try {
        const drop = value?.pluginDrop
        if (!drop || typeof drop !== 'object' || !Array.isArray(drop.items) || drop.items.length === 0 || drop.items.length > 8) return
        const clientX = Number.isFinite(drop.clientX) ? drop.clientX : 0
        const clientY = Number.isFinite(drop.clientY) ? drop.clientY : 0
        const allowed = new Set(['image/svg+xml', 'text/plain'])
        const items = []
        let bytes = 0
        for (const entry of drop.items) {
          if (!entry || typeof entry.type !== 'string' || typeof entry.data !== 'string' || !allowed.has(entry.type)) return
          bytes += Buffer.byteLength(entry.data, 'utf8')
          if (bytes > 512 * 1024) return
          items.push({ type: entry.type, data: entry.data })
        }
        const dropMetadata = drop.dropMetadata === undefined ? undefined : jsonPluginMessage(drop.dropMetadata)
        send('design-desktop:plugin-ui-drop', {
          pluginDrop: { clientX, clientY, items, ...(dropMetadata === undefined ? {} : { dropMetadata }) },
        })
      } catch { /* Drop malformed pluginDrop payloads. */ }
    })
    ipcMain.handle('design-desktop:plugin-ui-fetch', async (event, value) => {
      const owner = child
      if (!isTrustedSender(event, owner, true)) return { ok: false, error: 'Plugin UI network permission denied' }
      try {
        const response = await scopes.get(owner).fetch(value)
        if (owner === child && !owner.isDestroyed() && !navigatedAway.has(owner)) return { ok: true, response }
      } catch (error) {
        return { ok: false, error: (error instanceof Error ? error.message : 'Plugin UI request failed').slice(0, 180) }
      }
      return { ok: false, error: 'Plugin UI closed during the request' }
    })
  }
  return {
    open({ html, width, height, title, visible = true, parent, allowedDomains }) {
      ensure()
      this.close()
      const size = pluginUiSize(width, height)
      const document = wrapPluginUiDocument(html)
      const scope = network(allowedDomains)
      const url = `data:text/html;charset=utf-8;base64,${Buffer.from(document, 'utf8').toString('base64')}`
      const opened = new BrowserWindow({
        parent: parent && !parent.isDestroyed() ? parent : undefined,
        width: size.width,
        height: size.height,
        show: visible !== false,
        title: typeof title === 'string' ? title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80) || 'Plugin' : 'Plugin',
        autoHideMenuBar: true,
        // #3986: Plugin UI is app-owned content; avoid stacking a system native
        // titlebar and OS window buttons on Linux, matching the other app-owned
        // frameless windows (prototype preview and Linux file dialog).
        ...(platform === 'linux' ? { frame: false } : {}),
        backgroundColor: '#ffffff',
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          nodeIntegrationInWorker: false,
          nodeIntegrationInSubFrames: false,
          webviewTag: false,
          navigateOnDragDrop: false,
          allowRunningInsecureContent: false,
          preload: preloadPath,
          session: pluginSession,
          v8CacheOptions: 'bypassHeatCheck',
        },
      })
      if (platform === 'linux') opened.setMenuBarVisibility?.(false)
      child = opened
      activeUrl = url
      scopes.set(opened, scope)
      urls.set(opened, url)
      pendingPosts.set(opened, [])
      opened.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      opened.webContents.on('will-navigate', event => { event.preventDefault() })
      opened.webContents.on('will-frame-navigate', event => { event.preventDefault() })
      opened.webContents.on('will-redirect', event => { event.preventDefault() })
      opened.webContents.on('will-attach-webview', event => { event.preventDefault() })
      opened.webContents.on('did-navigate', (_event, nextUrl) => {
        if (nextUrl !== url) {
          navigatedAway.add(opened)
          scope.close()
        }
      })
      opened.webContents.on('did-finish-load', () => flushPending(opened))
      opened.on('closed', () => {
        scope.close()
        pendingPosts.delete(opened)
        if (child === opened) {
          child = null
          activeUrl = null
        }
        if (!silent.has(opened)) send('design-desktop:plugin-ui-closed', { closed: true })
      })
      return Promise.resolve(opened.loadURL(url)).then(() => {
        flushPending(opened)
      })
    },
    post(pluginMessage) {
      if (!child || child.isDestroyed() || navigatedAway.has(child)) return
      const safe = jsonPluginMessage(pluginMessage)
      if (!ready.has(child)) {
        const queue = pendingPosts.get(child)
        if (queue) {
          if (queue.length >= MAX_PENDING_POSTS) throw new Error('Plugin UI message queue is full')
          queue.push(safe)
          return
        }
      }
      child.webContents.send('design-desktop:plugin-ui-deliver', { pluginMessage: safe })
    },
    resize(width, height) {
      if (!child || child.isDestroyed()) return
      const size = pluginUiSize(width, height)
      child.setSize?.(size.width, size.height)
    },
    setVisible(visible) {
      if (!child || child.isDestroyed()) return
      if (visible) child.show?.()
      else child.hide?.()
    },
    close() {
      if (!child || child.isDestroyed()) { child = null; activeUrl = null; return }
      silent.add(child)
      const closing = child
      child = null
      activeUrl = null
      pendingPosts.delete(closing)
      scopes.get(closing)?.close()
      closing.close()
    },
  }
}
