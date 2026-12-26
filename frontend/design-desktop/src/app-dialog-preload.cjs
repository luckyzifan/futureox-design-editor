'use strict'
// Self-drawn app-owned message dialog. Renders fixed text via DOM APIs in an
// isolated sandboxed renderer; never uses OS-native message boxes (#5436).
const { ipcRenderer } = require('electron')

let active = null

const STYLE = [
  ':root { color-scheme: light; --bg: #ffffff; --text: #16181d; --muted: #5d6573; --border: #d9dde5; --subtle: #f1f3f6; --accent: #0d6efd; --accent-hover: #0b5ed7; --danger: #c92a2a; }',
  ':root[data-theme="dark"] { color-scheme: dark; --bg: #24262b; --text: #f1f3f5; --muted: #aeb5c0; --border: #3b4049; --subtle: #2d3036; --accent: #3b82f6; --accent-hover: #2563eb; --danger: #f87171; }',
  '* { box-sizing: border-box; }',
  'html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: var(--bg); color: var(--text); font-family: system-ui, -apple-system, "Noto Sans SC", "PingFang SC", sans-serif; font-size: 13px; user-select: none; }',
  '.shell { display: flex; flex-direction: column; width: 100%; height: 100%; border: 1px solid var(--border); background: var(--bg); }',
  '.titlebar { display: flex; align-items: center; justify-content: space-between; height: 38px; padding: 0 8px 0 14px; background: var(--subtle); border-bottom: 1px solid var(--border); flex-shrink: 0; }',
  '.drag { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; height: 100%; -webkit-app-region: drag; }',
  '.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); flex-shrink: 0; }',
  '.dot[data-type="error"] { background: var(--danger); }',
  '.title { margin: 0; font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
  '.close { width: 26px; height: 26px; border: 0; border-radius: 6px; background: transparent; color: var(--muted); font-size: 18px; line-height: 1; cursor: pointer; -webkit-app-region: no-drag; }',
  '.close:hover { background: var(--border); color: var(--text); }',
  '.body { flex: 1; min-height: 0; padding: 16px 18px 8px; overflow: auto; display: flex; flex-direction: column; gap: 10px; }',
  '.message { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.45; overflow-wrap: anywhere; white-space: pre-wrap; }',
  '.detail { margin: 0; font-size: 12px; line-height: 1.5; color: var(--muted); overflow-wrap: anywhere; white-space: pre-wrap; }',
  '.actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 8px; padding: 10px 18px 16px; flex-shrink: 0; }',
  '.btn { min-width: 76px; max-width: 220px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); color: var(--text); padding: 7px 14px; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
  '.btn:hover { background: var(--subtle); }',
  '.btn.primary { border-color: var(--accent); background: var(--accent); color: #ffffff; }',
  '.btn.primary:hover { background: var(--accent-hover); }',
  '.btn.danger { border-color: var(--danger); color: var(--danger); }',
  '.btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }',
].join('\n')

function render(payload) {
  if (!payload || typeof payload !== 'object') return
  if (active) window.removeEventListener('keydown', active.onKeyDown, true)
  const dismiss = response => {
    if (active !== current) return
    active = null
    window.removeEventListener('keydown', current.onKeyDown, true)
    ipcRenderer.send('design-app-dialog:respond', { id: payload.id, response })
  }
  document.documentElement.lang = payload.lang
  document.documentElement.dataset.theme = payload.dark ? 'dark' : 'light'
  document.title = payload.title
  for (const child of [...document.body.children]) child.remove()
  const style = document.createElement('style')
  style.textContent = STYLE
  const shell = document.createElement('div')
  shell.className = 'shell'
  const titlebar = document.createElement('div')
  titlebar.className = 'titlebar'
  const drag = document.createElement('div')
  drag.className = 'drag'
  const dot = document.createElement('span')
  dot.className = 'dot'
  dot.dataset.type = payload.type
  const title = document.createElement('h1')
  title.className = 'title'
  title.textContent = payload.title
  drag.append(dot, title)
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'close'
  close.textContent = '×'
  close.setAttribute('aria-label', payload.closeLabel)
  close.addEventListener('click', () => dismiss(payload.cancelId))
  titlebar.append(drag, close)
  const body = document.createElement('div')
  body.className = 'body'
  const message = document.createElement('p')
  message.className = 'message'
  message.textContent = payload.message
  body.append(message)
  if (payload.detail) {
    const detail = document.createElement('p')
    detail.className = 'detail'
    detail.textContent = payload.detail
    body.append(detail)
  }
  const actions = document.createElement('div')
  actions.className = 'actions'
  const buttons = payload.buttons.map((label, index) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'btn' + (index === payload.defaultId ? ' primary' : '') +
      (index === payload.cancelId && index !== payload.defaultId ? ' danger' : '')
    button.textContent = label
    button.dataset.index = String(index)
    button.addEventListener('click', () => dismiss(index))
    actions.append(button)
    return button
  })
  const onKeyDown = event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat ||
        event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      dismiss(payload.cancelId)
      return
    }
    if (event.key === 'Enter' && !(event.target && event.target.tagName === 'BUTTON')) {
      event.preventDefault()
      event.stopPropagation()
      dismiss(payload.defaultId)
    }
  }
  const current = { onKeyDown }
  active = current
  window.addEventListener('keydown', onKeyDown, true)
  shell.append(titlebar, body, actions)
  document.body.append(style, shell)
  const focusButton = buttons[payload.defaultId] ?? buttons[0]
  try { focusButton?.focus({ preventScroll: true }) } catch {}
}

ipcRenderer.on('design-app-dialog:init', (_event, payload) => render(payload))
