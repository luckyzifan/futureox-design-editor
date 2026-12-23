/** Electron input boundary only. The renderer owns profile/tool commands and
 * focused-control/modal checks. No Electron import is needed for policy tests. */
export const MAPPED_FIGMA_KEYBOARD_LAYOUTS = Object.freeze(['zh-pinyin', 'da-danish', 'fi-finnish', 'fr-azerty', 'de-qwertz', 'it-italian', 'ja-kana', 'ko-korean', 'nb-norwegian', 'pt-portuguese', 'es-spanish', 'es-latam', 'sv-swedish', 'uk-qwerty', 'us-qwerty'])
/** Keep in sync with FIGMA_KEYBOARD_LAYOUTS's mapped entries in the renderer. */
export function isMappedFigmaKeyboardLayout(value) {
  return MAPPED_FIGMA_KEYBOARD_LAYOUTS.includes(value)
}

export function nativeSettingsAccelerator(interfaceMode, figmaKeyboardLayout) {
  return interfaceMode === 'figma' && figmaKeyboardLayout === 'de-qwertz' ? undefined : 'CmdOrCtrl+,'
}

const SKETCH_COMMAND_BAR_KEY = /^(?:[A-Z0-9]|Space|[\/.,\[\]\\'\-=])$/
const SKETCH_COMMAND_BAR_MODIFIERS = ['Mod', 'Ctrl', 'Alt', 'Shift']
/** Structural validation for the renderer-owned Sketch Command Bar chord.
 * Matches isSketchCommandBarCombo() without accepting reserved presentation mode. */
export function isSketchCommandBarShortcut(value) {
  if (typeof value !== 'string' || value.length > 64) return false
  const parts = value.split('+')
  const key = parts.pop()
  if (!key || !SKETCH_COMMAND_BAR_KEY.test(key) || parts[0] !== 'Mod') return false
  let last = -1
  for (const part of parts) {
    const index = SKETCH_COMMAND_BAR_MODIFIERS.indexOf(part)
    if (index <= last) return false
    last = index
  }
  return value !== 'Mod+.'
}

/**
 * Windows and Linux have no Command key, so an accelerator that names one never
 * parses there and the item silently loses its shortcut. A chord that exists
 * only in the macOS Figma menus therefore carries its non-macOS form instead of
 * being rewritten: text-editing chords already use CmdOrCtrl and are untouched.
 */
export function crossPlatformAccelerator(mac, other, platform = process.platform) {
  if (typeof mac !== 'string' || typeof other !== 'string') throw new TypeError('Accelerators must be strings')
  return platform === 'darwin' ? mac : other
}

function nativeCommandIdForOverrides(command) {
  if (command === 'zoomIn') return 'zoom-in'
  if (command === 'zoomOut') return 'zoom-out'
  if (command === 'zoom100') return 'zoom-100'
  return command
}

function inputModCombo(input, key) {
  const mods = ['Mod']
  if (input.alt) mods.push('Alt')
  if (input.shift) mods.push('Shift')
  const code = String(input.code || '')
  let normalizedKey = key.length === 1 ? key.toUpperCase() : key
  if (/^Key([A-Z])$/.test(code)) normalizedKey = code.slice(3)
  else if (/^Digit([0-9])$/.test(code)) normalizedKey = code.slice(5)
  else if (code === 'Comma') normalizedKey = ','
  else if (code === 'Equal') normalizedKey = input.shift ? '+' : '='
  else if (code === 'Minus') normalizedKey = '-'
  return `${mods.join('+')}+${normalizedKey}`
}

function shortcutOverridesAffectRoute(shortcutOverrides, command, input, key) {
  if (!shortcutOverrides || typeof shortcutOverrides !== 'object') return false
  const mappedCommand = command ? nativeCommandIdForOverrides(command) : undefined
  if (mappedCommand && (Object.hasOwn(shortcutOverrides, mappedCommand) || (command && Object.hasOwn(shortcutOverrides, command)))) {
    return true
  }
  const pressed = inputModCombo(input, key).toUpperCase()
  for (const combo of Object.values(shortcutOverrides)) {
    if (typeof combo === 'string' && combo.toUpperCase() === pressed) return true
  }
  return false
}

export function nativeShortcutRoute(input, platform, interfaceMode = 'figma', figmaKeyboardLayout = 'us-qwerty', recordingShortcut = false, shortcutOverrides = null) {
  if (recordingShortcut) return { suppressMenu: true, consume: false }
  const key = String(input.key || '').toLowerCase()
  const composing = input.isComposing || input.keyCode === 229 || key === 'dead' || key === 'process'
  if (composing) return { suppressMenu: true, consume: false }
  const mod = platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta
  // Backspace/Delete are renderer-owned single-key commands. On Linux the
  // hidden native Edit > Delete item can still race the canvas when the
  // application menu is hidden, and a second dispatch lands after Sketch has
  // already moved selection to the neighboring frame (#5199). Suppress menu
  // shortcuts for these keys so the renderer handles them exactly once; text
  // inputs still receive the browser's native editing default.
  const rendererDelete = key === 'backspace' || key === 'delete' ||
    input.code === 'Backspace' || input.code === 'Delete'
  if (!mod) return { suppressMenu: rendererDelete && input.type !== 'keyUp', consume: false }
  // Electron does not expose AltGraph here. Let renderer getModifierState make
  // that distinction on Windows/Linux, without a native accelerator racing it.
  if (platform !== 'darwin' && input.alt) return { suppressMenu: true, consume: false }
  // Copy as PNG is a Figma shortcut. Route it through the renderer so a
  // frame can use its current layout even before the native menu finishes
  // synchronizing after a switch.
  if (!input.alt && input.shift && key === 'c')
    return { suppressMenu: true, consume: false }
  // The native menu can still describe the previous layout during a switch.
  // Let the active Mac renderer resolve frame selection, inverse selection
  // and matching, including chords reserved by just one of the two layouts.
  // Also never hijack Sketch Ctrl+Shift+A as select-inverse on Windows/Linux.
  const layoutSelection = (platform === 'darwin' && (
    (!input.alt && input.shift && (key === 'a' || key === 'm')) ||
    (input.alt && !input.shift && input.code === 'KeyA')
  )) || (interfaceMode === 'sketch' && !input.alt && input.shift && key === 'a')
  if (layoutSelection) return { suppressMenu: true, consume: false }
  // German Figma assigns this chord to the renderer's Quick actions route.
  if (!input.alt && !input.shift && key === ',' && !nativeSettingsAccelerator(interfaceMode, figmaKeyboardLayout))
    return { suppressMenu: true, consume: false }
  const zoom = !input.alt && ['=', '+', '-'].includes(key) && (!input.shift || key === '+')
  const suppressMenu = !!input.isAutoRepeat && !zoom
  if (input.type !== 'keyDown') return { suppressMenu, consume: false }
  let command
  if (input.alt) {
    if (!input.shift) command = { KeyC: 'copy-properties', KeyV: 'paste-properties' }[input.code]
  } else if (zoom) command = key === '-' ? 'zoomOut' : 'zoomIn'
  else if (input.shift) command = { z: 'redo', r: 'paste-to-replace', v: 'paste-over-selection',
    a: 'select-inverse', g: 'ungroup' }[key]
  else command = { ',': 'settings', '0': 'zoom100', z: 'undo', c: 'copy', x: 'cut', v: 'paste', a: 'select-all', d: 'duplicate', g: 'group' }[key]
  // Honor user shortcut overrides: if the default command was rebound or
  // another command was rebound onto this chord, defer to the renderer (#4983).
  if (shortcutOverridesAffectRoute(shortcutOverrides, command, input, key)) {
    return { suppressMenu: true, consume: false }
  }
  return { suppressMenu, consume: !!command, command: suppressMenu ? undefined : command }
}
/** Sketch 2026.4 Show Pixels on Zoom is Control+P. On Linux and Windows that
 * chord is also Print, so the host owns it and the page does not see it twice. */
export function sketchPixelPreviewShortcut(input, interfaceMode) {
  if (interfaceMode !== 'sketch' || input.type !== 'keyDown' || input.isAutoRepeat) return false
  if (input.alt || input.shift || input.meta || input.isComposing || input.keyCode === 229) return false
  if (!input.control) return false
  const key = String(input.key || '').toLowerCase()
  return key === 'p' || key === '\u0010' || input.code === 'KeyP'
}
export function forwardNativeEditorShortcut(event, input, { platform, interfaceMode, figmaKeyboardLayout, recordingShortcut = false, shortcutOverrides = null, sendCommand, setIgnoreMenuShortcuts }) {
  const route = nativeShortcutRoute(input, platform, interfaceMode, figmaKeyboardLayout, recordingShortcut, shortcutOverrides)
  setIgnoreMenuShortcuts(route.suppressMenu)
  if (route.consume) event.preventDefault()
  if (route.command) sendCommand(route.command)
  if (!recordingShortcut && !route.consume && !route.command && sketchPixelPreviewShortcut(input, interfaceMode)) {
    event.preventDefault()
    sendCommand('toggle-pixel-preview')
    return true
  }
  return route.consume
}
