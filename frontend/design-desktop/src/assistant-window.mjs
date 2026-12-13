import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { APP_URL, CSP, isAppResource, record, resourcePath } from './security.mjs'

const assistantUrl = new URL('assistant.html', APP_URL).href
const MAX_MESSAGES = 200
const MAX_MESSAGE_BYTES = 180_000
const MAX_DRAFT = 20_000
const MAX_CONTEXT = 600

function snapshot(input) {
  record(input, ['locale', 'title', 'context', 'messages', 'draft', 'busy'])
  if (!['zh-CN', 'en'].includes(input.locale)) throw new Error('Invalid assistant locale')
  if (typeof input.title !== 'string' || input.title.length > 200) throw new Error('Invalid assistant title')
  if (typeof input.context !== 'string' || input.context.length > MAX_CONTEXT) throw new Error('Invalid assistant context')
  if (typeof input.draft !== 'string' || input.draft.length > MAX_DRAFT) throw new Error('Invalid assistant draft')
  if (typeof input.busy !== 'boolean') throw new Error('Invalid assistant busy state')
  if (!Array.isArray(input.messages) || input.messages.length > MAX_MESSAGES) throw new Error('Invalid assistant transcript')
  const messages = input.messages.map(message => {
    record(message, ['id', 'role', 'text'])
    if (typeof message.id !== 'string' || !/^[\w:-]{1,128}$/.test(message.id)) throw new Error('Invalid assistant message id')
    if (!['user', 'assistant', 'system'].includes(message.role)) throw new Error('Invalid assistant message role')
    if (typeof message.text !== 'string' || Buffer.byteLength(message.text) > MAX_MESSAGE_BYTES)
      throw new Error('Invalid assistant message text')
    return { id: message.id, role: message.role, text: message.text }
  })
  return { locale: input.locale, title: input.title, context: input.context, messages,
    draft: input.draft, busy: input.busy }
}

/** Serve only the window entry and static renderer assets. */
function bundled(url) {
  if (!isAppResource(url)) return false
  const { pathname } = new URL(url)
  if (pathname.split('/').includes('..')) return false
  return pathname === '/assistant.html' ||
    /^\/assets\/[A-Za-z0-9_.-]+\.(js|css|wasm|woff2?|ttf|png|svg)$/.test(pathname)
}

export function createAssistantWindow({ session, BrowserWindow, ipcMain, root, preload, mime, getWindow }) {
  let active
  let partition
  function configureSession() {
    if (partition) return partition
    const isolated = session.fromPartition('design-assistant')
    isolated.setPermissionCheckHandler(() => false)
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    isolated.on('will-download', event => event.preventDefault())
    isolated.webRequest.onBeforeRequest((request, callback) => callback({
      cancel: !bundled(request.url) && !request.url.startsWith('blob:design-app://app/') && !request.url.startsWith('data:'),
    }))
    isolated.protocol.handle('design-app', async request => {
      if (request.method !== 'GET' || !bundled(request.url)) return new Response(null, { status: 403 })
      try {
        const file = await resourcePath(root, request.url)
        const data = await readFile(file)
        return new Response(data, { headers: {
          'Content-Type': mime[path.extname(file)], 'Content-Length': String(data.byteLength),
          'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff',
        } })
      } catch { return new Response(null, { status: 404 }) }
    })
    partition = isolated
    return isolated
  }
  function owner() {
    const win = getWindow()
    return win && !win.isDestroyed() && win.webContents.mainFrame.url === APP_URL ? win : undefined
  }
  function push(state) {
    if (state && !state.child.isDestroyed()) state.child.webContents.send('design-assistant:state', state.snapshot)
  }
  function closedEvent(state) {
    const win = owner()
    if (win && state.parent === win) win.webContents.send('design-desktop:assistant-event', { kind: 'closed' })
  }
  function close() {
    const state = active
    active = undefined
    if (state && !state.child.isDestroyed()) state.child.destroy()
    return { status: 'ok' }
  }
  function child(event) {
    const state = active
    if (!state || state.child.isDestroyed() || event.sender !== state.child.webContents ||
        state.child.webContents.mainFrame.url !== assistantUrl)
      throw new Error('Not the active assistant window')
    return state
  }
  ipcMain.handle('design-assistant:read', event => {
    const state = child(event)
    return state.snapshot
  })
  ipcMain.handle('design-assistant:event', (event, value) => {
    const state = child(event)
    record(value, ['kind', 'text'])
    if (value.kind === 'close') {
      close()
      return { status: 'ok' }
    }
    if (!['prompt', 'draft'].includes(value.kind) || typeof value.text !== 'string' ||
        value.text.length > MAX_DRAFT) throw new Error('Invalid assistant event')
    const win = owner()
    if (win && state.parent === win) win.webContents.send('design-desktop:assistant-event',
      { kind: value.kind, text: value.text })
    return { status: 'ok' }
  })
  function update(input) {
    const state = active
    if (!state) return { status: 'cancelled' }
    const win = owner()
    if (!win || state.parent !== win) { close(); return { status: 'cancelled' } }
    state.snapshot = snapshot(input)
    push(state)
    return { status: 'ok' }
  }
  async function open(input) {
    const win = owner()
    if (!win) return { status: 'cancelled' }
    const next = snapshot(input)
    if (active) {
      active.snapshot = next
      push(active)
      if (active.child.isMinimized()) active.child.restore()
      active.child.show()
      active.child.focus()
      return { status: 'ok' }
    }
    const childWindow = new BrowserWindow({
      width: 430, height: 660, minWidth: 340, minHeight: 420, show: false, autoHideMenuBar: true,
      title: next.locale === 'en' ? 'Design assistant' : '设计助手',
      backgroundColor: '#f5f5f5', webPreferences: {
        session: configureSession(), preload, sandbox: true, contextIsolation: true, webSecurity: true,
        nodeIntegration: false, webviewTag: false, navigateOnDragDrop: false, devTools: false,
      },
    })
    const state = { parent: win, child: childWindow, snapshot: next }
    active = state
    const contents = childWindow.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.setIgnoreMenuShortcuts(true)
    contents.on('before-input-event', (event, key) => {
      if (key.type === 'keyDown' && !key.isComposing && !key.alt && !key.shift &&
          (process.platform === 'darwin' ? key.meta : key.control) && key.code === 'KeyW') {
        event.preventDefault()
        close()
      }
    })
    for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview'])
      contents.on(name, event => event.preventDefault())
    childWindow.on('closed', () => {
      if (active === state) {
        active = undefined
        closedEvent(state)
      }
    })
    contents.on('render-process-gone', () => {
      if (active === state) close()
    })
    try {
      await childWindow.loadURL(assistantUrl)
      if (state !== active) return { status: 'cancelled' }
      childWindow.show()
      childWindow.focus()
      return { status: 'ok' }
    } catch (error) {
      if (state === active) close()
      throw error
    }
  }
  return { open, update, close }
}
