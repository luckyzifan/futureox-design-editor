// Foreground-window precondition for native application-menu checks.
// `canvas.focus()` only sets renderer DOM focus. On macOS the host keeps
// editor native menu items disabled while BrowserWindow.isFocused() is false,
// so tests must bring the owned window forward and verify system focus before
// reading or invoking enabled menu items.

export const NATIVE_MENU_FOCUS_PRECONDITION = 'NATIVE_MENU_WINDOW_NOT_FOCUSED'
export const NATIVE_MENU_COMMAND_UNAVAILABLE = 'NATIVE_MENU_COMMAND_UNAVAILABLE'

const defaultWait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

export function nativeMenuFocusError(state, { platform = process.platform, label } = {}) {
  const windowState = state?.found === false
    ? 'ownedWindow=missing'
    : `ownedWindow=present focused=${state?.focused === true} visible=${state?.visible === true} minimized=${state?.minimized === true}`
  const command = label === undefined ? '' : ` before invoking native command ${JSON.stringify(label)}`
  return new Error(
    `${NATIVE_MENU_FOCUS_PRECONDITION}: Owned Electron window is not focused (${windowState}, platform=${platform})${command}. ` +
    'Renderer DOM focus is not system window focus; native menu commands stay disabled while BrowserWindow.isFocused() is false. ' +
    'Bring the Futureox Design test window to the foreground in an unlocked interactive desktop session and rerun.'
  )
}

async function bringOwnedWindowForward(app) {
  return app.evaluate(({ app, BrowserWindow }) => {
    const owned = BrowserWindow?.getAllWindows?.()[0]
    if (!owned || owned.isDestroyed?.()) return { found: false, focused: false, visible: false, minimized: false }
    if (owned.isFocused?.() !== true) {
      if (owned.isMinimized?.()) owned.restore?.()
      if (!owned.isVisible?.()) owned.show?.()
      try { app?.focus?.({ steal: true }) } catch {}
      owned.moveTop?.()
      owned.focus?.()
    }
    return {
      found: true,
      focused: owned.isFocused?.() === true,
      visible: owned.isVisible?.() === true,
      minimized: owned.isMinimized?.() === true,
    }
  })
}

export async function ensureNativeWindowForeground(app, {
  timeoutMs = 4000, intervalMs = 50, platform = process.platform, label, wait = defaultWait, now = () => Date.now(),
} = {}) {
  let state = await bringOwnedWindowForward(app)
  const deadline = now() + timeoutMs
  while (state.focused !== true && now() < deadline) {
    await wait(intervalMs)
    state = await bringOwnedWindowForward(app)
  }
  if (state.focused !== true) throw nativeMenuFocusError(state, { platform, label })
  return state
}

export async function invokeNativeMenuCommand(app, label, options = {}) {
  const platform = options.platform ?? process.platform
  await ensureNativeWindowForeground(app, { ...options, label })
  const result = await app.evaluate(async ({ BrowserWindow, Menu }, label) => {
    const owned = BrowserWindow?.getAllWindows?.()[0]
    if (!owned || owned.isDestroyed?.()) {
      return { status: 'unfocused', found: false, focused: false, visible: false, minimized: false }
    }
    if (owned.isFocused?.() !== true) {
      return { status: 'unfocused', found: true, focused: false, visible: owned.isVisible?.() === true, minimized: owned.isMinimized?.() === true }
    }
    // Let the host's window focus listener refresh editorMenuItems enabled
    // state before we read the native menu.
    await new Promise(resolve => setTimeout(resolve, 0))
    if (owned.isFocused?.() !== true) {
      return { status: 'unfocused', found: true, focused: false, visible: owned.isVisible?.() === true, minimized: owned.isMinimized?.() === true }
    }
    const menu = Menu?.getApplicationMenu?.()
    const visit = node => {
      for (const child of node?.items ?? []) {
        if (!child) continue
        if (child.id === label || child.label === label) return child
        if (child.submenu) {
          const nested = visit(child.submenu)
          if (nested) return nested
        }
      }
    }
    const item = visit(menu) ?? menu?.getMenuItemById?.(label)
    if (!item) return { status: 'missing', focused: true, label }
    if (item.enabled !== true) return { status: 'disabled', focused: true, label }
    item.click(item, owned)
    return { status: 'invoked', focused: true, label }
  }, label)
  if (result?.status === 'unfocused') throw nativeMenuFocusError(result, { platform, label })
  if (result?.status === 'missing') {
    throw new Error(`${NATIVE_MENU_COMMAND_UNAVAILABLE}: Missing enabled native command ${label} (no matching native menu item while the owned window is focused and foreground)`)
  }
  if (result?.status === 'disabled') {
    throw new Error(`${NATIVE_MENU_COMMAND_UNAVAILABLE}: Missing enabled native command ${label} (native menu item is disabled while the owned window is focused and foreground; verify renderer editor-menu state, selection, layout and busy state)`)
  }
  if (result?.status !== 'invoked') {
    throw new Error(`${NATIVE_MENU_COMMAND_UNAVAILABLE}: Native menu command ${label} was not invoked (status=${String(result?.status)})`)
  }
  return result
}
