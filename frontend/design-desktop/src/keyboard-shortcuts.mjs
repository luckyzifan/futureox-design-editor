/** Electron input boundary only. The renderer owns profile/tool commands and
 * focused-control/modal checks. No Electron import is needed for policy tests. */
import { pixelPreviewShortcut } from './shortcut-platform.mjs'

export const MAPPED_FIGMA_KEYBOARD_LAYOUTS = Object.freeze(['zh-pinyin', 'da-danish', 'fi-finnish', 'fr-azerty', 'de-qwertz', 'it-italian', 'ja-kana', 'ko-korean', 'nb-norwegian', 'pt-portuguese', 'es-spanish', 'es-latam', 'sv-swedish', 'uk-qwerty', 'us-qwerty'])
/** Keep in sync with FIGMA_KEYBOARD_LAYOUTS's mapped entries in the renderer. */
export function isMappedFigmaKeyboardLayout(value) {
  return MAPPED_FIGMA_KEYBOARD_LAYOUTS.includes(value)
}

function effectiveShortcutMode(interfaceMode, shortcutProfile) {
  if (shortcutProfile === 'sketch-like') return 'sketch'
  if (shortcutProfile === 'figma-like') return 'figma'
  return interfaceMode
}

export function nativeSettingsAccelerator(interfaceMode, figmaKeyboardLayout, shortcutProfile) {
  const figmaShortcuts = effectiveShortcutMode(interfaceMode, shortcutProfile) === 'figma'
  return figmaShortcuts && figmaKeyboardLayout === 'de-qwertz' ? undefined : 'CmdOrCtrl+,'
}

const SKETCH_COMMAND_BAR_KEY = /^(?:[A-Z0-9]|Space|[\/.,\[\]\\'\-=])$/
const SKETCH_COMMAND_BAR_MODIFIERS = ['Mod', 'Ctrl', 'Alt', 'Shift']
/** Structural validation for the renderer-owned Sketch Command Bar chord.
 * Matches isSketchCommandBarCombo() without accepting reserved presentation mode. */
export function isSketchCommandBarShortcut(value, platform = process.platform) {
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
  if (actualModifiers(parts, platform).size !== parts.length) return false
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

const NATIVE_SHORTCUT_MODIFIER_ORDER = ['Mod', 'Ctrl', 'Meta', 'Alt', 'Shift']
const SHORTCUT_KEY_PATTERN = /^(?:[A-Z0-9]|Space|Enter|Return|Tab|Backspace|Delete|Escape|Arrow(?:Up|Down|Left|Right)|F(?:[1-9]|1[0-2])|[\/.,\[\]\\;'`\-=])$/
const ACTUAL_MODIFIER_ORDER = ['Alt', 'Ctrl', 'Meta', 'Shift']

function splitShortcutCombo(combo) {
  const parts = combo.split('+')
  const key = parts.pop() ?? ''
  return { modifiers: parts, key }
}

/** Canonical renderer override validation, shared with the IPC boundary. */
export function isNativeShortcutCombo(value, platform = process.platform) {
  if (typeof value !== 'string' || value.length > 64) return false
  const { modifiers, key } = splitShortcutCombo(value)
  if (!modifiers.length) return false
  let lastOrder = -1
  let hasPrimaryModifier = false
  for (const part of modifiers) {
    const order = NATIVE_SHORTCUT_MODIFIER_ORDER.indexOf(part)
    if (order <= lastOrder) return false
    lastOrder = order
    if (part !== 'Shift') hasPrimaryModifier = true
  }
  if (!hasPrimaryModifier || actualModifiers(modifiers, platform).size !== modifiers.length) return false
  return SHORTCUT_KEY_PATTERN.test(key)
}

function isMacPlatform(platform) {
  return platform === 'darwin' || platform === 'mac'
}

function actualModifiers(modifiers, platform) {
  const actual = new Set()
  for (const part of modifiers) {
    if (part === 'Mod') actual.add(isMacPlatform(platform) ? 'Meta' : 'Ctrl')
    else if (part === 'Ctrl') actual.add('Ctrl')
    else if (part === 'Meta') actual.add('Meta')
    else if (part === 'Alt') actual.add('Alt')
    else if (part === 'Shift') actual.add('Shift')
  }
  return actual
}

function normalizeKey(key) {
  if (key === 'Return') return 'Enter'
  return /^[a-z]$/i.test(key) ? key.toUpperCase() : key
}

function signatureFor(actual, key) {
  if (!key) return undefined
  const modifiers = ACTUAL_MODIFIER_ORDER.filter(name => actual.has(name))
  return `${modifiers.join('+')}|${normalizeKey(key)}`
}

export function shortcutComboSignature(combo, platform = process.platform) {
  if (!isNativeShortcutCombo(combo,platform)) return undefined
  const { modifiers, key } = splitShortcutCombo(combo)
  return signatureFor(actualModifiers(modifiers, platform), normalizeKey(key))
}

function electronModifier(part, platform) {
  if (part === 'Mod') return 'CmdOrCtrl'
  if (part === 'Ctrl') return 'Control'
  if (part === 'Alt') return 'Alt'
  if (part === 'Shift') return 'Shift'
  return isMacPlatform(platform) ? 'Command' : 'Super'
}

function electronKey(key) {
  if (/^Arrow(?:Up|Down|Left|Right)$/.test(key)) return key.slice(5)
  return normalizeKey(key)
}

/** Convert a renderer override combo (`Mod+Shift+D`) to an Electron accelerator. */
export function nativeAcceleratorFromShortcut(combo, platform = process.platform) {
  if (!isNativeShortcutCombo(combo,platform)) return undefined
  const { modifiers, key } = splitShortcutCombo(combo)
  const ordered = []
  for (const name of NATIVE_SHORTCUT_MODIFIER_ORDER) {
    if (modifiers.includes(name)) ordered.push(electronModifier(name, platform))
  }
  return [...ordered, electronKey(key)].join('+')
}

function electronModifierToActual(part, platform) {
  if (part === 'CmdOrCtrl' || part === 'CommandOrControl') return isMacPlatform(platform) ? 'Meta' : 'Ctrl'
  if (part === 'Command' || part === 'Cmd' || part === 'Meta' || part === 'Super') return 'Meta'
  if (part === 'Control' || part === 'Ctrl') return 'Ctrl'
  if (part === 'Alt' || part === 'Option') return 'Alt'
  if (part === 'Shift') return 'Shift'
  return undefined
}

function electronKeyToCanonical(key) {
  if (key === 'Up' || key === 'Down' || key === 'Left' || key === 'Right') return `Arrow${key}`
  if (key === 'Plus') return '+'
  if (key === 'Comma') return ','
  if (key === 'Period') return '.'
  return normalizeKey(key)
}

export function acceleratorSignature(accelerator, platform = process.platform) {
  if (typeof accelerator !== 'string' || !accelerator) return undefined
  let parts
  let key
  if (accelerator === '+') {
    parts = []
    key = '+'
  } else if (accelerator.endsWith('++')) {
    parts = accelerator.slice(0, -2).split('+')
    key = '+'
  } else {
    parts = accelerator.split('+')
    key = parts.pop()
  }
  if (!key || !parts.length) return undefined
  const actual = new Set()
  for (const part of parts) {
    const modifier = electronModifierToActual(part, platform)
    if (!modifier || actual.has(modifier)) return undefined
    actual.add(modifier)
  }
  return signatureFor(actual, electronKeyToCanonical(key))
}

function isEffectiveShortcutOverride(combo, platform) {
  return combo === '' || combo === null || (typeof combo === 'string' && isNativeShortcutCombo(combo, platform))
}

/** Resolve the menu accelerator for a renderer command. Invalid overrides fail
 * closed to the platform default instead of leaking raw text into Electron.
 * If another command explicitly claimed the fallback chord, omit the stale
 * fallback so native menus never advertise conflicting accelerators. */
export function resolveNativeAccelerator(command, fallback, { platform = process.platform, shortcutOverrides = null, aliases = [] } = {}) {
  if (!shortcutOverrides || typeof shortcutOverrides !== 'object') return fallback
  const ownNames = new Set([command, ...aliases])
  for (const candidate of ownNames) {
    if (!Object.prototype.hasOwnProperty.call(shortcutOverrides, candidate)) continue
    const override = shortcutOverrides[candidate]
    if (override === '' || override === null) return undefined
    if (typeof override !== 'string') continue
    const converted = nativeAcceleratorFromShortcut(override, platform)
    if (converted !== undefined) return converted
  }
  if (typeof fallback === 'string') {
    const fallbackSig = acceleratorSignature(fallback, platform)
    if (fallbackSig) {
      for (const [otherCommand, combo] of Object.entries(shortcutOverrides)) {
        if (ownNames.has(otherCommand)) continue
        if (typeof combo === 'string' && shortcutComboSignature(combo, platform) === fallbackSig) {
          return undefined
        }
      }
    }
  }
  return fallback
}

/** Spreadable menu item fields that keep native menu accelerators in sync with
 * Settings > Shortcuts overrides while preserving each item's registration policy. */
export function nativeMenuShortcut(command, fallback, { platform = process.platform, shortcutOverrides = null, aliases = [], registerAccelerator } = {}) {
  const accelerator = resolveNativeAccelerator(command, fallback, { platform, shortcutOverrides, aliases })
  const result = {}
  if (accelerator !== undefined) {
    result.accelerator = accelerator
    if (registerAccelerator !== undefined) result.registerAccelerator = registerAccelerator
  }
  return result
}

function nativeCommandIdForOverrides(command) {
  if (command === 'zoomIn') return 'zoom-in'
  if (command === 'zoomOut') return 'zoom-out'
  if (command === 'zoom100') return 'zoom-100'
  if (command === 'settings') return 'open-settings'
  return command
}

const CODE_KEYS = Object.freeze({
  Backquote: '`',
  Slash: '/', Period: '.', Comma: ',', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Quote: "'", Semicolon: ';', Minus: '-', Equal: '=', Space: 'Space',
  Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Escape: 'Escape',
  ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight',
})

function inputKeyName(input, key) {
  const code = String(input.code || '')
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (/^F(?:[1-9]|1[0-2])$/.test(code)) return code
  if (Object.prototype.hasOwnProperty.call(CODE_KEYS, code)) return CODE_KEYS[code]
  if (key.length === 1 && /^[a-z0-9]$/i.test(key)) return key.toUpperCase()
  if (/^(?:Enter|Return|Tab|Backspace|Delete|Escape|Arrow(?:Up|Down|Left|Right))$/.test(key)) return normalizeKey(key)
  if (key === ' ') return 'Space'
  if (key.length === 1 && /[\/.,\[\]\\;'`\-=]/.test(key)) return key
  return undefined
}

function inputComboSignature(input, key, platform) {
  const actual = new Set()
  if (input.meta) actual.add('Meta')
  if (input.control) actual.add('Ctrl')
  if (input.alt) actual.add('Alt')
  if (input.shift) actual.add('Shift')
  return signatureFor(actual, inputKeyName(input, key))
}

/** Default chords of host-menu commands that are not all in nativeShortcutRoute's
 * key map; used only to suppress stale native accelerators after a rebind. */
const DEFAULT_COMMAND_CHORDS = Object.freeze({
  'new': () => 'Mod+N',
  'save': () => 'Mod+S',
  'rename': () => 'Mod+R',
  'open-settings': () => 'Mod+,',
  'edit-selection': () => 'Mod+Enter',
  'preview-prototype': () => 'Mod+P',
  'sketch-preview': () => 'Mod+P',
  'print-document': () => 'Mod+P',
  'toggle-pixel-preview': (platform, interfaceMode) => pixelPreviewShortcut(platform, interfaceMode),
  'place-image': () => 'Mod+Shift+K',
  'paste-to-replace': () => 'Mod+Shift+R',
  'duplicate-behind': () => 'Mod+Shift+D',
  'open-layer-find': () => 'Mod+F',
  'find-next': () => 'Mod+Shift+F',
  'find-previous': () => 'Mod+Shift+D',
  'select-matching': () => 'Mod+Alt+A',
  'select-inverse': () => 'Mod+Shift+A',
  'select-all': () => 'Mod+A',
  'sketch-run-script': platform => isMacPlatform(platform) ? 'Ctrl+Shift+K' : 'Alt+Shift+K',
  'sketch-run-last-plugin': platform => isMacPlatform(platform) ? 'Ctrl+Shift+R' : 'Alt+Shift+L',
  'figma-run-last-plugin': platform => isMacPlatform(platform) ? 'Mod+Alt+P' : 'Ctrl+Alt+P',
})

function shortcutOverridesAffectRoute(shortcutOverrides, command, input, key, platform = process.platform, interfaceMode = 'figma') {
  if (!shortcutOverrides || typeof shortcutOverrides !== 'object') return false
  const mappedCommand = command ? nativeCommandIdForOverrides(command) : undefined
  if (mappedCommand) {
    if (Object.hasOwn(shortcutOverrides, mappedCommand) && isEffectiveShortcutOverride(shortcutOverrides[mappedCommand], platform)) {
      return true
    }
    if (command && Object.hasOwn(shortcutOverrides, command) && isEffectiveShortcutOverride(shortcutOverrides[command], platform)) {
      return true
    }
  }
  const pressed = inputComboSignature(input, key, platform)
  if (!pressed) return false
  for (const [overrideCommand, combo] of Object.entries(shortcutOverrides)) {
    if (!isEffectiveShortcutOverride(combo, platform)) continue
    if (typeof combo === 'string' && shortcutComboSignature(combo, platform) === pressed) return true
    const baseline = Object.hasOwn(DEFAULT_COMMAND_CHORDS, overrideCommand)
      ? DEFAULT_COMMAND_CHORDS[overrideCommand](platform, interfaceMode)
      : undefined
    if (baseline && shortcutComboSignature(baseline, platform) === pressed) return true
  }
  return false
}

export function nativeShortcutRoute(input, platform, interfaceMode = 'figma', figmaKeyboardLayout = 'us-qwerty', recordingShortcut = false, shortcutOverrides = null, shortcutProfile = undefined) {
  if (recordingShortcut) return { suppressMenu: true, consume: false }
  const effectiveMode = effectiveShortcutMode(interfaceMode, shortcutProfile)
  const key = String(input.key || '').toLowerCase()
  const composing = input.isComposing || input.keyCode === 229 || key === 'dead' || key === 'process'
  if (composing) return { suppressMenu: true, consume: false }
  const mod = platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta
  // Let the active renderer resolve editing chords in non-Latin layouts on all
  // platforms before Electron can fire a second, physical-key accelerator
  // (keeping bare OS Q/W/H chords available to the system menu).
  const nonLatinCode = input.shift ? /^Key[A-Z]$/ : /^Key[ABCDEFGIJKLMNOPRSTUVXYZ]$/
  if (mod && !input.alt && nonLatinCode.test(input.code) &&
      /^\p{L}$/u.test(key) && !/\p{Script=Latin}/u.test(key)) {
    return { suppressMenu: input.type !== 'keyUp', consume: false }
  }
  // Leave the Windows Insert aliases to the focused editor or native text
  // field. A menu accelerator must not duplicate a paste into the canvas.
  if (platform === 'win32' && key === 'insert' && !input.meta && !input.alt &&
      (!!input.control !== !!input.shift)) {
    return { suppressMenu: input.type !== 'keyUp', consume: false }
  }
  // Backspace/Delete are renderer-owned single-key commands. On Linux the
  // hidden native Edit > Delete item can still race the canvas when the
  // application menu is hidden, and a second dispatch lands after Sketch has
  // already moved selection to the neighboring frame (#5199). Suppress menu
  // shortcuts for these keys so the renderer handles them exactly once; text
  // inputs still receive the browser's native editing default.
  const rendererDelete = key === 'backspace' || key === 'delete' ||
    input.code === 'Backspace' || input.code === 'Delete'
  if (!mod) {
    const overrideAffects = shortcutOverridesAffectRoute(shortcutOverrides, undefined, input, key, platform, effectiveMode)
    return { suppressMenu: (rendererDelete && input.type !== 'keyUp') || (overrideAffects && input.type !== 'keyUp'), consume: false }
  }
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
  )) || (effectiveMode === 'sketch' && !input.alt && input.shift && key === 'a')
  if (layoutSelection) return { suppressMenu: true, consume: false }
  // German Figma assigns this chord to the renderer's Quick actions route.
  if (!input.alt && !input.shift && key === ',' && !nativeSettingsAccelerator(interfaceMode, figmaKeyboardLayout, shortcutProfile))
    return { suppressMenu: true, consume: false }
  const zoom = !input.alt && ['=', '+', '-'].includes(key) && (!input.shift || key === '+')
  const suppressMenu = !!input.isAutoRepeat && !zoom
  if (input.type !== 'keyDown') return { suppressMenu, consume: false }
  let command
  if (input.alt) {
    if (!input.shift) command = { __proto__: null, KeyC: 'copy-properties', KeyV: 'paste-properties' }[input.code]
  } else if (zoom) command = key === '-' ? 'zoomOut' : 'zoomIn'
  else if (input.shift) command = { __proto__: null, z: 'redo', r: 'paste-to-replace', v: 'paste-over-selection',
    a: 'select-inverse', g: 'ungroup' }[key]
  else command = { __proto__: null, ',': 'settings', '0': 'zoom100', z: 'undo', c: 'copy', x: 'cut', v: 'paste', a: 'select-all', d: 'duplicate', g: 'group' }[key]
  // Honor user shortcut overrides: if the default command was rebound or
  // another command was rebound onto this chord, defer to the renderer (#4983).
  if (shortcutOverridesAffectRoute(shortcutOverrides, command, input, key, platform, effectiveMode)) {
    return { suppressMenu: true, consume: false }
  }
  return { suppressMenu, consume: !!command, command: suppressMenu ? undefined : command }
}
/** macOS Sketch 2026.4 Show Pixels on Zoom is Control+P, distinct from Command+P.
 * Windows/Linux move pixel preview to Alt+Shift+P so Ctrl+P stays Print/Preview
 * Prototype; those platforms are renderer-owned and never intercepted here.
 * User overrides always defer to the renderer (#4983, #5438). */
export function sketchPixelPreviewShortcut(input, interfaceMode, platform = process.platform, shortcutOverrides = null, shortcutProfile = undefined) {
  const effectiveMode = effectiveShortcutMode(interfaceMode, shortcutProfile)
  if (effectiveMode !== 'sketch' || input.type !== 'keyDown' || input.isAutoRepeat) return false
  if (!isMacPlatform(platform)) return false
  const key = String(input.key || '').toLowerCase()
  if (input.isComposing || input.keyCode === 229 || key === 'dead' || key === 'process') return false
  if (shortcutOverridesAffectRoute(shortcutOverrides, 'toggle-pixel-preview', input, key, platform, effectiveMode)) return false
  const pressed = inputComboSignature(input, key, platform)
  return pressed !== undefined && pressed === shortcutComboSignature(pixelPreviewShortcut(platform), platform)
}
export function forwardNativeEditorShortcut(event, input, { platform, interfaceMode, figmaKeyboardLayout, shortcutProfile, recordingShortcut = false, shortcutOverrides = null, sendCommand, setIgnoreMenuShortcuts }) {
  const route = nativeShortcutRoute(input, platform, interfaceMode, figmaKeyboardLayout, recordingShortcut, shortcutOverrides, shortcutProfile)
  setIgnoreMenuShortcuts(route.suppressMenu)
  if (route.consume) event.preventDefault()
  if (route.command) sendCommand(route.command)
  if (!recordingShortcut && !route.consume && !route.command && sketchPixelPreviewShortcut(input, interfaceMode, platform, shortcutOverrides, shortcutProfile)) {
    event.preventDefault()
    sendCommand('toggle-pixel-preview')
    return true
  }
  return route.consume
}
