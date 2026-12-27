import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { APP_URL, CSP, isAppResource, isSafeSubresourceDataUrl, record, resourcePath } from './security.mjs'

const assistantUrl = new URL('assistant.html', APP_URL).href
const MAX_MESSAGES = 200
const MAX_MESSAGE_BYTES = 180_000
const MAX_REASONING_BYTES = 20_000
const MAX_TOOLS = 40
const MAX_TOOL_OUTPUT_BYTES = 4_000
const MAX_TOOL_ERROR_BYTES = 1_000
const MAX_AFFECTED_NODES = 32
const MAX_PLAN_STEPS = 50
const MAX_PLAN_TEXT = 500
const MAX_DRAFT = 20_000
const MAX_CONTEXT = 600
const MAX_ERROR_BYTES = 2_000
const MAX_PERMISSION_SUMMARY_BYTES = 600
const MAX_PERMISSION_TEXT = 300
const MAX_WRITE_PAGE = 200
const MAX_WRITE_LINES = 20
const MAX_WRITE_LINE_BYTES = 500
const ID_PATTERN = /^[\w:-]{1,128}$/

function defined(value) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined))
}

function toolSnapshot(input) {
  record(input, ['id', 'name', 'server', 'readOnly', 'status', 'durationMs', 'mutated', 'output', 'error', 'affectedNodeIds'])
  if (typeof input.id !== 'string' || !ID_PATTERN.test(input.id)) throw new Error('Invalid assistant tool id')
  if (typeof input.name !== 'string' || !input.name || input.name.length > 120) throw new Error('Invalid assistant tool name')
  if (typeof input.server !== 'string' || input.server.length > 80) throw new Error('Invalid assistant tool server')
  if (typeof input.readOnly !== 'boolean') throw new Error('Invalid assistant tool readOnly')
  if (!['running', 'completed', 'error', 'denied'].includes(input.status)) throw new Error('Invalid assistant tool status')
  if (input.durationMs !== undefined && (typeof input.durationMs !== 'number' || !Number.isFinite(input.durationMs) ||
      input.durationMs < 0 || input.durationMs > 86_400_000)) throw new Error('Invalid assistant tool duration')
  if (input.mutated !== undefined && typeof input.mutated !== 'boolean') throw new Error('Invalid assistant tool mutated')
  if (input.output !== undefined && (typeof input.output !== 'string' || Buffer.byteLength(input.output) > MAX_TOOL_OUTPUT_BYTES))
    throw new Error('Invalid assistant tool output')
  if (input.error !== undefined && (typeof input.error !== 'string' || Buffer.byteLength(input.error) > MAX_TOOL_ERROR_BYTES))
    throw new Error('Invalid assistant tool error')
  if (input.affectedNodeIds !== undefined && (!Array.isArray(input.affectedNodeIds) ||
      input.affectedNodeIds.length > MAX_AFFECTED_NODES ||
      input.affectedNodeIds.some(id => typeof id !== 'string' || !ID_PATTERN.test(id))))
    throw new Error('Invalid assistant tool nodes')
  return defined({
    id: input.id, name: input.name, server: input.server, readOnly: input.readOnly, status: input.status,
    durationMs: input.durationMs, mutated: input.mutated, output: input.output, error: input.error,
    affectedNodeIds: input.affectedNodeIds,
  })
}

function planSnapshot(input) {
  if (input === null) return null
  record(input, ['title', 'steps'])
  if (typeof input.title !== 'string' || input.title.length > 200) throw new Error('Invalid assistant plan title')
  if (!Array.isArray(input.steps) || input.steps.length > MAX_PLAN_STEPS) throw new Error('Invalid assistant plan steps')
  const steps = input.steps.map(step => {
    record(step, ['id', 'title', 'status', 'note'])
    if (typeof step.id !== 'string' || !ID_PATTERN.test(step.id)) throw new Error('Invalid assistant plan step id')
    if (typeof step.title !== 'string' || step.title.length > MAX_PLAN_TEXT) throw new Error('Invalid assistant plan step title')
    if (!['pending', 'in_progress', 'completed', 'failed'].includes(step.status)) throw new Error('Invalid assistant plan step status')
    if (step.note !== undefined && (typeof step.note !== 'string' || step.note.length > MAX_PLAN_TEXT))
      throw new Error('Invalid assistant plan step note')
    return defined({ id: step.id, title: step.title, status: step.status, note: step.note })
  })
  return { title: input.title, steps }
}

function permissionSnapshot(input) {
  record(input, ['id', 'toolName', 'server', 'reason', 'expiresAt', 'allowSession', 'summary'])
  if (typeof input.id !== 'string' || !ID_PATTERN.test(input.id)) throw new Error('Invalid assistant permission id')
  if (typeof input.toolName !== 'string' || !input.toolName || input.toolName.length > 120)
    throw new Error('Invalid assistant permission tool')
  if (typeof input.server !== 'string' || input.server.length > 80) throw new Error('Invalid assistant permission server')
  if (typeof input.reason !== 'string' || input.reason.length > MAX_PERMISSION_TEXT)
    throw new Error('Invalid assistant permission reason')
  if (typeof input.expiresAt !== 'number' || !Number.isFinite(input.expiresAt) ||
      input.expiresAt < 0 || input.expiresAt > 8_640_000_000_000_000) throw new Error('Invalid assistant permission expiry')
  if (input.allowSession !== undefined && typeof input.allowSession !== 'boolean')
    throw new Error('Invalid assistant permission session flag')
  if (input.summary !== undefined && (typeof input.summary !== 'string' ||
      Buffer.byteLength(input.summary) > MAX_PERMISSION_SUMMARY_BYTES)) throw new Error('Invalid assistant permission summary')
  return defined({
    id: input.id, toolName: input.toolName, server: input.server, reason: input.reason,
    expiresAt: input.expiresAt, allowSession: input.allowSession, summary: input.summary,
  })
}

function writeConfirmationSnapshot(input) {
  record(input, ['pageName', 'summary'])
  if (typeof input.pageName !== 'string' || input.pageName.length > MAX_WRITE_PAGE)
    throw new Error('Invalid assistant write page')
  if (!Array.isArray(input.summary) || input.summary.length > MAX_WRITE_LINES ||
      input.summary.some(line => typeof line !== 'string' || Buffer.byteLength(line) > MAX_WRITE_LINE_BYTES))
    throw new Error('Invalid assistant write summary')
  return { pageName: input.pageName, summary: input.summary }
}

function messageSnapshot(input) {
  record(input, ['id', 'role', 'text', 'reasoning', 'tools'])
  if (typeof input.id !== 'string' || !ID_PATTERN.test(input.id)) throw new Error('Invalid assistant message id')
  if (!['user', 'assistant', 'system'].includes(input.role)) throw new Error('Invalid assistant message role')
  if (typeof input.text !== 'string' || Buffer.byteLength(input.text) > MAX_MESSAGE_BYTES)
    throw new Error('Invalid assistant message text')
  if (input.reasoning !== undefined && (typeof input.reasoning !== 'string' ||
      Buffer.byteLength(input.reasoning) > MAX_REASONING_BYTES)) throw new Error('Invalid assistant reasoning')
  let tools
  if (input.tools !== undefined) {
    if (!Array.isArray(input.tools) || input.tools.length > MAX_TOOLS) throw new Error('Invalid assistant tool timeline')
    tools = input.tools.map(toolSnapshot)
  }
  return defined({ id: input.id, role: input.role, text: input.text, reasoning: input.reasoning, tools })
}

function snapshot(input) {
  record(input, ['locale', 'title', 'context', 'messages', 'draft', 'busy', 'appearance', 'sketchAppearance', 'theme', 'plan', 'changeCount', 'canUndo', 'undoToken', 'error', 'permission', 'writeConfirmation'])
  if (!['zh-CN', 'en'].includes(input.locale)) throw new Error('Invalid assistant locale')
  if (typeof input.title !== 'string' || input.title.length > 200) throw new Error('Invalid assistant title')
  if (typeof input.context !== 'string' || input.context.length > MAX_CONTEXT) throw new Error('Invalid assistant context')
  if (typeof input.draft !== 'string' || input.draft.length > MAX_DRAFT) throw new Error('Invalid assistant draft')
  if (typeof input.busy !== 'boolean') throw new Error('Invalid assistant busy state')
  for (const key of ['appearance', 'sketchAppearance', 'theme']) {
    if (input[key] !== undefined && !['system', 'light', 'dark'].includes(input[key]))
      throw new Error(`Invalid assistant ${key}`)
  }
  if (!Array.isArray(input.messages) || input.messages.length > MAX_MESSAGES) throw new Error('Invalid assistant transcript')
  const messages = input.messages.map(messageSnapshot)
  const next = { locale: input.locale, title: input.title, context: input.context, messages,
    draft: input.draft, busy: input.busy }
  for (const key of ['appearance', 'sketchAppearance', 'theme']) {
    if (input[key] !== undefined) next[key] = input[key]
  }
  if (input.plan !== undefined) next.plan = planSnapshot(input.plan)
  if (input.changeCount !== undefined) {
    if (!Number.isInteger(input.changeCount) || input.changeCount < 0 || input.changeCount > 10_000)
      throw new Error('Invalid assistant change count')
    next.changeCount = input.changeCount
  }
  if (input.canUndo !== undefined) {
    if (typeof input.canUndo !== 'boolean') throw new Error('Invalid assistant undo state')
    next.canUndo = input.canUndo
  }
  if (input.undoToken !== undefined) {
    if (!input.canUndo || typeof input.undoToken !== 'string' || !/^[a-f0-9-]{36}$/i.test(input.undoToken)) {
      throw new Error('Invalid assistant undo token')
    }
    next.undoToken = input.undoToken
  }
  if (input.error !== undefined) {
    if (typeof input.error !== 'string' || Buffer.byteLength(input.error) > MAX_ERROR_BYTES)
      throw new Error('Invalid assistant error')
    next.error = input.error
  }
  if (input.permission !== undefined) next.permission = permissionSnapshot(input.permission)
  if (input.writeConfirmation !== undefined) next.writeConfirmation = writeConfirmationSnapshot(input.writeConfirmation)
  return next
}

/** Serve only the window entry and static renderer assets. */
function bundled(url) {
  if (!isAppResource(url)) return false
  const { pathname } = new URL(url)
  if (pathname.split('/').includes('..')) return false
  return pathname === '/assistant.html' ||
    /^\/assets\/[A-Za-z0-9_.-]+\.(js|css|wasm|woff2?|ttf|png|svg)$/.test(pathname)
}

export function createAssistantWindow({ session, BrowserWindow, ipcMain, root, preload, mime, getWindow, nativeTheme, platform = process.platform, onRendererGone }) {
  let active
  let partition
  function configureSession() {
    if (partition) return partition
    const isolated = session.fromPartition('design-assistant')
    isolated.setPermissionCheckHandler(() => false)
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    isolated.on('will-download', event => event.preventDefault())
    isolated.webRequest.onBeforeRequest((request, callback) => {
      const url = typeof request?.url === 'string' ? request.url : ''
      const isFrame = request?.resourceType === 'mainFrame' || request?.resourceType === 'subFrame'
      callback({
        cancel: !bundled(url) &&
          !(url.startsWith('blob:design-app://app/') && !isFrame) &&
          !isSafeSubresourceDataUrl(url, request?.resourceType),
      })
    })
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
  function notifyClosed(state) {
    if (state.closed) return
    state.closed = true
    closedEvent(state)
  }
  function close() {
    const state = active
    active = undefined
    if (state) {
      if (!state.child.isDestroyed()) state.child.destroy()
      notifyClosed(state)
    }
    return { status: 'ok' }
  }
  function child(event) {
    const state = active
    if (!state || state.child.isDestroyed() || event?.sender !== state.child.webContents ||
        !event.senderFrame || event.senderFrame !== state.child.webContents.mainFrame || event.senderFrame.url !== assistantUrl)
      throw new Error('Not the active assistant window')
    return state
  }
  ipcMain.handle('design-assistant:read', event => {
    const state = child(event)
    return state.snapshot
  })
  ipcMain.handle('design-assistant:event', (event, value) => {
    const state = child(event)
    if (value?.kind === 'undo') {
      record(value, ['kind', 'undoToken'])
      const { undoToken } = state.snapshot
      if (!state.snapshot.canUndo || !undoToken || undoToken !== value.undoToken) throw new Error('Stale assistant undo')
      const win = owner()
      if (!win || state.parent !== win) throw new Error('Stale assistant owner')
      delete state.snapshot.undoToken
      state.snapshot.canUndo = false
      win.webContents.send('design-desktop:assistant-event', { kind: 'undo', undoToken })
      return { status: 'ok' }
    }
    if (value?.kind === 'stop') {
      record(value, ['kind'])
      const win = owner()
      if (win && state.parent === win) win.webContents.send('design-desktop:assistant-event', { kind: 'stop' })
      return { status: 'ok' }
    }
    if (value?.kind === 'permission-decision') {
      record(value, ['kind', 'decision'])
      if (!['allow', 'allow-session', 'deny'].includes(value.decision)) throw new Error('Invalid assistant event')
      if (!state.snapshot.permission) throw new Error('Stale assistant permission decision')
      if (value.decision === 'allow-session' && state.snapshot.permission.allowSession === false)
        throw new Error('Invalid assistant event')
      const win = owner()
      if (!win || state.parent !== win) throw new Error('Stale assistant owner')
      delete state.snapshot.permission
      win.webContents.send('design-desktop:assistant-event',
        { kind: 'permission-decision', decision: value.decision })
      return { status: 'ok' }
    }
    if (value?.kind === 'write-decision') {
      record(value, ['kind', 'allow'])
      if (typeof value.allow !== 'boolean') throw new Error('Invalid assistant event')
      if (!state.snapshot.writeConfirmation) throw new Error('Stale assistant write decision')
      const win = owner()
      if (!win || state.parent !== win) throw new Error('Stale assistant owner')
      delete state.snapshot.writeConfirmation
      win.webContents.send('design-desktop:assistant-event',
        { kind: 'write-decision', allow: value.allow })
      return { status: 'ok' }
    }
    record(value, ['kind', 'text'])
    if (value.kind === 'close') {
      record(value, ['kind'])
      close()
      return { status: 'ok' }
    }
    if (value.kind === 'plan-dismiss') {
      record(value, ['kind'])
      const win = owner()
      if (win && state.parent === win) win.webContents.send('design-desktop:assistant-event', { kind: value.kind })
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
    // A pending message from the old renderer must never reach the next document.
    if (active && active.parent !== win) close()
    if (active) {
      active.snapshot = next
      push(active)
      if (active.child.isMinimized()) active.child.restore()
      active.child.show()
      active.child.focus()
      return { status: 'ok' }
    }
    const requestedAppearance = next.appearance ?? next.sketchAppearance ?? next.theme
    const dark = requestedAppearance === 'dark' || (requestedAppearance !== 'light' && nativeTheme?.shouldUseDarkColors === true)
    const childWindow = new BrowserWindow({
      width: 430, height: 660, minWidth: 340, minHeight: 420, show: false, frame: false, autoHideMenuBar: true,
      title: next.locale === 'en' ? 'Design assistant' : '设计助手',
      backgroundColor: dark ? '#1e1e1e' : '#f5f5f5', webPreferences: {
        session: configureSession(), preload, sandbox: true, contextIsolation: true, webSecurity: true,
        nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
        webviewTag: false, navigateOnDragDrop: false, devTools: false,
        v8CacheOptions: 'bypassHeatCheck',
      },
    })
    childWindow.setMenuBarVisibility?.(false)
    const state = { parent: win, child: childWindow, snapshot: next }
    active = state
    const contents = childWindow.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.setIgnoreMenuShortcuts(true)
    contents.on('before-input-event', (event, key) => {
      if (key.type === 'keyDown' && !key.isComposing && !key.alt && !key.shift &&
          (platform === 'darwin' ? key.meta : key.control) && key.code === 'KeyW') {
        event.preventDefault()
        if (active === state) close()
      }
    })
    for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview'])
      contents.on(name, event => event.preventDefault())
    childWindow.on('closed', () => {
      if (active === state) active = undefined
      notifyClosed(state)
    })
    contents.on('render-process-gone', (_event, details) => {
      onRendererGone?.('assistant-window', details)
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
