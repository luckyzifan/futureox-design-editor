// Focused helper and source contracts for #5310: native menu checks require a
// foreground owned Electron window in addition to renderer DOM focus. The
// host's inactive-window menu guard stays intact. No live Electron GUI.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { localizeNativeMenu } from '../src/native-locale.mjs'
import {
  NATIVE_MENU_COMMAND_UNAVAILABLE,
  NATIVE_MENU_FOCUS_PRECONDITION,
  ensureNativeWindowForeground,
  invokeNativeMenuCommand,
} from './native-menu-focus.mjs'

function menuHost({
  focused = false, visible = true, minimized = false, focusable = true, enabled = true,
  label = 'Copy as PNG', id = 'editor-copy-as-png',
} = {}) {
  const state = {
    focused, visible, minimized, focusable, enabled, label, id, active: focused,
    clicked: 0, clickTarget: undefined, appFocusOptions: undefined,
  }
  const calls = { focus: 0, show: 0, restore: 0, moveTop: 0, appFocus: 0 }
  const owned = {
    isDestroyed: () => false,
    isFocused: () => state.focused,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
    show() { calls.show++; state.visible = true },
    restore() { calls.restore++; state.minimized = false },
    moveTop() { calls.moveTop++ },
    // Real BrowserWindow.focus() only becomes key when the app is active and
    // the window is visible/focusable; this fake never fabricates isFocused().
    focus() {
      calls.focus++
      if (state.focusable && state.visible && state.active) state.focused = true
    },
  }
  const item = {
    id,
    label,
    get enabled() { return state.enabled },
    click(clickedItem, targetWindow) {
      state.clicked++
      assert.equal(clickedItem, item)
      state.clickTarget = targetWindow
    },
  }
  const menu = {
    items: [{ label: 'Edit', submenu: { items: [{ label: 'Copy', submenu: { items: [item] } }] } }],
    getMenuItemById: target => target === id ? item : null,
  }
  const electron = {
    app: {
      focus(options) { calls.appFocus++; state.appFocusOptions = options; state.active = true },
    },
    BrowserWindow: { getAllWindows: () => [owned] },
    Menu: { getApplicationMenu: () => menu },
  }
  return { app: { evaluate: async (fn, arg) => fn(electron, arg) }, state, calls, owned }
}

test('#5310 native menu helper invokes an enabled command when the owned window is focused', async () => {
  const host = menuHost({ focused: true, visible: true })
  const result = await invokeNativeMenuCommand(host.app, 'Copy as PNG', { timeoutMs: 20, intervalMs: 5 })
  assert.deepEqual(result, { status: 'invoked', focused: true, label: 'Copy as PNG' })
  assert.equal(host.state.clicked, 1)
  assert.equal(host.state.clickTarget, host.owned)
  assert.equal(host.calls.focus, 0, 'an already-focused window is not refocused')
  assert.equal(host.calls.show, 0, 'an already-visible window is not reshown')
})

test('#5310 native menu helper shows and activates an unfocused hidden owned window first', async () => {
  const host = menuHost({ focused: false, visible: false, minimized: true })
  const result = await invokeNativeMenuCommand(host.app, 'Copy as PNG', { timeoutMs: 50, intervalMs: 5 })
  assert.equal(result.status, 'invoked')
  assert.equal(host.state.focused, true)
  assert.equal(host.state.visible, true)
  assert.equal(host.state.minimized, false)
  assert.deepEqual(host.state.appFocusOptions, { steal: true })
  assert.ok(host.calls.restore >= 1 && host.calls.show >= 1 && host.calls.appFocus >= 1 && host.calls.focus >= 1)
  assert.equal(host.state.clicked, 1)
  assert.equal(host.state.clickTarget, host.owned)
})

test('#5310 native menu helper fails closed on an unfocused non-active window with actionable focus guidance', async () => {
  const host = menuHost({ focused: false, visible: true, focusable: false, enabled: false })
  await assert.rejects(
    invokeNativeMenuCommand(host.app, 'Copy as PNG', { timeoutMs: 30, intervalMs: 5 }),
    error => {
      assert.ok(error.message.startsWith(NATIVE_MENU_FOCUS_PRECONDITION))
      assert.match(error.message, /focused=false visible=true/)
      assert.match(error.message, /Renderer DOM focus is not system window focus/)
      assert.match(error.message, /BrowserWindow\.isFocused\(\)/)
      assert.match(error.message, /foreground/)
      assert.doesNotMatch(error.message, /Missing enabled native command/)
      return true
    },
  )
  assert.equal(host.state.clicked, 0, 'an unfocused non-active menu item is never clicked')
  assert.equal(host.state.enabled, false, 'the disabled-on-inactive menu guard stays intact')
  assert.ok(host.calls.focus > 0, 'real BrowserWindow focus was attempted before the precondition failed')
  assert.equal(host.state.focused, false, 'the helper does not fabricate window focus')
})

test('#5310 native menu helper refuses a disabled command when the window is foregrounded', async () => {
  const host = menuHost({ focused: true, enabled: false })
  await assert.rejects(
    invokeNativeMenuCommand(host.app, 'Copy as PNG', { timeoutMs: 20, intervalMs: 5 }),
    error => {
      assert.match(error.message, new RegExp(`^${NATIVE_MENU_COMMAND_UNAVAILABLE}: Missing enabled native command Copy as PNG`))
      assert.match(error.message, /disabled while the owned window is focused and foreground/)
      assert.doesNotMatch(error.message, new RegExp(NATIVE_MENU_FOCUS_PRECONDITION))
      return true
    },
  )
  assert.equal(host.state.clicked, 0)
})

test('#5310 native menu helper reports a missing command separately from a focus precondition failure', async () => {
  const host = menuHost({ focused: true, label: 'Other command' })
  await assert.rejects(
    invokeNativeMenuCommand(host.app, 'Copy as PNG', { timeoutMs: 20, intervalMs: 5 }),
    error => {
      assert.match(error.message, new RegExp(`^${NATIVE_MENU_COMMAND_UNAVAILABLE}: Missing enabled native command Copy as PNG`))
      assert.match(error.message, /no matching native menu item/)
      return true
    },
  )
  assert.equal(host.state.clicked, 0)
})

test('#5310 foreground helper returns the verified focus state without changing activation policy', async () => {
  const host = menuHost({ focused: false, visible: false })
  const result = await ensureNativeWindowForeground(host.app, { timeoutMs: 20, intervalMs: 5 })
  assert.deepEqual(result, { found: true, focused: true, visible: true, minimized: false })
  assert.equal(host.state.focused, true)
})

test('#5310 Sketch zh-CN Copy as PNG label matches the layout-isolation E2E lookup', () => {
  const [item] = localizeNativeMenu([{ id: 'editor-copy-as-png', label: 'Copy as PNG', registerAccelerator: false }], 'zh-CN', 'sketch')
  assert.equal(item.label, '拷贝为 PNG')
})

test('#5310 source contracts preserve the inactive-window menu guard and foreground precondition', async () => {
  const [main, ghent, check, helper] = await Promise.all([
    readFile(new URL('../src/main.mjs', import.meta.url), 'utf8'),
    readFile(new URL('./ghent-window.mjs', import.meta.url), 'utf8'),
    readFile(new URL('./check-sketch-figma-isolation.mjs', import.meta.url), 'utf8'),
    readFile(new URL('./native-menu-focus.mjs', import.meta.url), 'utf8'),
  ])
  // Windows and Linux can blur while the native menu owns focus. The GUI
  // helper still requires an actual foreground window before invoking commands.
  assert.match(main, /function refreshEditorMenu\(focused = window\?\.isFocused\?\.\(\) === true, notify = false, targetMenu = applicationMenu\)/)
  assert.match(main, /const active = \(focused \|\| process\.platform === 'linux' \|\| process\.platform === 'win32'\) && rendererReady && editorMenuState\?\.mode === interfaceMode/)
  assert.match(main, /ownedWindow\.on\('focus', \(\) => \{ if \(window === ownedWindow\) refreshEditorMenu\(true\) \}\)/)
  assert.match(main, /ownedWindow\.on\('blur', \(\) => \{ if \(window === ownedWindow\) refreshEditorMenu\(false\) \}\)/)
  // The GUI helper keeps DOM focus for renderer input but delegates native menu
  // checks to the shared foreground helper; it never fakes focus or menu state.
  assert.match(ghent, /import \{ invokeNativeMenuCommand \} from '\.\/native-menu-focus\.mjs'/)
  assert.match(ghent, /async function native\(label\) \{\s*await canvas\.focus\(\)[\s\S]*?await invokeNativeMenuCommand\(app, label\)/)
  assert.match(check, /await native\('拷贝为 PNG'\)/)
  assert.doesNotMatch(ghent, /isFocused\s*=|setEditorMenuState|enabled\s*=\s*true/)
  assert.doesNotMatch(check, /isFocused\s*=|setEditorMenuState|enabled\s*=\s*true/)
  // The helper checks BrowserWindow.isFocused() before discovering the menu
  // item and before checking item.enabled, and never alters host activation.
  const invocation = helper.slice(helper.indexOf('export async function invokeNativeMenuCommand'))
  const focusCheck = invocation.indexOf('if (owned.isFocused?.() !== true)')
  const menuLookup = invocation.indexOf('Menu?.getApplicationMenu?.()')
  const enabledCheck = invocation.indexOf('item.enabled !== true')
  assert.ok(focusCheck > 0 && menuLookup > focusCheck && enabledCheck > menuLookup)
  assert.doesNotMatch(helper, /setActivationPolicy|setEditorMenuState|isFocused\s*=|activeElement|dispatchEvent/)
})
