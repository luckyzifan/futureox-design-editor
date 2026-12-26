// App-owned self-drawn message dialog. Uses a small sandboxed BrowserWindow
// with a fixed CSP and a preload that renders text via DOM APIs, so no OS
// native message box is ever shown (#5436). Works with or without a parent.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { desktopText } from './native-locale.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const DIALOG_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent(
  '<!doctype html><html><head><meta charset="utf-8">' +
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
  '<title>Futureox Design</title></head><body></body></html>',
)
const MAX_TITLE = 160
const MAX_MESSAGE = 4000
const MAX_DETAIL = 16000
const MAX_BUTTONS = 8
const MAX_BUTTON_LABEL = 120
const TYPES = new Set(['none', 'info', 'error', 'question', 'warning'])

function cleanText(value, max) {
  if (value === undefined || value === null) return ''
  return Array.from(String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')).slice(0, max).join('')
}

function normalizeOptions(options, locale) {
  const fallbackTitle = 'Futureox Design'
  const defaultOk = desktopText[locale].dialogOk
  const raw = options && typeof options === 'object' ? options : {}
  const buttons = Array.isArray(raw.buttons) && raw.buttons.length > 0
    ? raw.buttons.slice(0, MAX_BUTTONS).map(label => cleanText(label, MAX_BUTTON_LABEL).trim() || defaultOk)
    : [defaultOk]
  const defaultId = Number.isInteger(raw.defaultId) && raw.defaultId >= 0 && raw.defaultId < buttons.length
    ? raw.defaultId : 0
  const cancelId = Number.isInteger(raw.cancelId) && raw.cancelId >= 0 && raw.cancelId < buttons.length
    ? raw.cancelId : defaultId
  return {
    type: TYPES.has(raw.type) ? raw.type : 'info',
    title: cleanText(raw.title, MAX_TITLE) || fallbackTitle,
    message: cleanText(raw.message, MAX_MESSAGE),
    detail: cleanText(raw.detail, MAX_DETAIL),
    buttons,
    defaultId,
    cancelId,
  }
}

export function createAppMessageDialog({
  BrowserWindow, ipcMain, nativeTheme, getLocale = () => 'zh-CN',
  preload = path.join(here, 'app-dialog-preload.cjs'),
  onRendererGone,
}) {
  let active = null
  let queue = Promise.resolve()
  let sequence = 0
  let ipcRegistered = false

  function finish(response) {
    const state = active
    if (!state) return
    active = null
    state.cleanupParentFocus?.()
    if (state.child && !state.child.isDestroyed?.()) {
      try { state.child.destroy() } catch {}
    }
    state.resolve({ response })
  }

  function assertSender(event, state) {
    if (!state || !event || event.sender !== state.child.webContents ||
        !event.senderFrame || event.senderFrame !== state.child.webContents.mainFrame) {
      throw new Error('Unauthorized app dialog sender')
    }
    return state
  }

  function ensureIpc() {
    if (ipcRegistered) return
    ipcRegistered = true
    ipcMain.on('design-app-dialog:respond', (event, value) => {
      const state = active
      if (!state) return
      try { assertSender(event, state) } catch { return }
      if (!value || typeof value !== 'object' || value.id !== state.payload.id) return
      const response = value.response
      if (!Number.isInteger(response) || response < 0 || response >= state.payload.buttons.length) return
      finish(response)
    })
  }

  function run(parent, rawOptions) {
    const task = () => new Promise(resolve => {
      ensureIpc()
      const rawLocale = getLocale?.()
      const locale = Object.hasOwn(desktopText, rawLocale) ? rawLocale : 'zh-CN'
      const normalized = normalizeOptions(rawOptions, locale)
      const dark = nativeTheme?.shouldUseDarkColors === true
      const id = `dialog-${++sequence}`
      const validParent = !!parent && typeof parent.isDestroyed === 'function' && !parent.isDestroyed()
      let child
      try {
        child = new BrowserWindow({
          width: 460,
          height: normalized.detail ? 320 : 230,
          minWidth: 340,
          minHeight: 190,
          show: false,
          frame: false,
          resizable: false,
          minimizable: false,
          maximizable: false,
          autoHideMenuBar: true,
          ...(validParent ? { modal: true, parent } : {}),
          title: normalized.title,
          backgroundColor: dark ? '#24262b' : '#ffffff',
          webPreferences: {
            preload,
            sandbox: true,
            contextIsolation: true,
            webSecurity: true,
            nodeIntegration: false,
            nodeIntegrationInWorker: false,
            nodeIntegrationInSubFrames: false,
            webviewTag: false,
            navigateOnDragDrop: false,
            devTools: false,
            v8CacheOptions: 'bypassHeatCheck',
          },
        })
      } catch {
        resolve({ response: normalized.cancelId })
        return
      }
      child.setMenuBarVisibility?.(false)
      const raise = () => {
        if (active === state && !child.isDestroyed?.()) {
          child.moveTop?.()
          child.focus?.()
        }
      }
      const state = {
        child,
        id,
        resolve,
        payload: { id, ...normalized, locale, lang: locale, closeLabel: desktopText[locale].dialogClose, dark },
        cleanupParentFocus: validParent && typeof parent.on === 'function'
          ? () => {
              parent.removeListener?.('focus', raise)
              parent.off?.('focus', raise)
            }
          : null,
      }
      if (validParent && typeof parent.on === 'function') parent.on('focus', raise)
      active = state
      const contents = child.webContents
      contents.setWindowOpenHandler?.(() => ({ action: 'deny' }))
      contents.setIgnoreMenuShortcuts?.(true)
      for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
        contents.on?.(name, event => event.preventDefault())
      }
      child.on?.('closed', () => { if (active === state) finish(normalized.cancelId) })
      contents.on?.('render-process-gone', (_event, details) => { onRendererGone?.('message-dialog', details); if (active === state) finish(normalized.cancelId) })
      Promise.resolve(child.loadURL(DIALOG_URL)).then(() => {
        if (active !== state || child.isDestroyed?.()) return
        contents.send?.('design-app-dialog:init', state.payload)
        child.show?.()
        child.moveTop?.()
        child.focus?.()
      }).catch(() => {
        if (active === state) finish(normalized.cancelId)
      })
    })
    const next = queue.then(task, task)
    queue = next.then(() => undefined, () => undefined)
    return next
  }

  return {
    ask(window, options) {
      let parent = window
      let prompt = options
      if (prompt === undefined && window && typeof window === 'object' &&
          typeof window.isDestroyed !== 'function' && !Array.isArray(window)) {
        prompt = window
        parent = undefined
      }
      return run(parent, prompt)
    },
  }
}
