// Cross-platform shortcut defaults shared by the Electron host and renderer.
// Accept both Node process.platform ids and renderer ShortcutPlatform ids so
// the two shortcut tables cannot drift into conflicting Win/Linux chords.

/** Canonical renderer combo for View > Show Pixels on Zoom. macOS keeps
 * Control+P (distinct from Command+P); Windows/Linux cannot use Ctrl+P because
 * it is Print in Figma and Preview Prototype in Sketch, and Alt+Shift+P also
 * avoids the Pen/Pencil keys on both layouts. */
export function pixelPreviewShortcut(platform) {
  return platform === 'darwin' || platform === 'mac' ? 'Ctrl+P' : 'Alt+Shift+P'
}

/** Sketch Plugins menu accelerators. Control+Shift+K/R collide with Place
 * Image and Paste and Replace on Windows/Linux (where Control is the primary
 * modifier), and Alt+Ctrl+P collides with Show Prototyping, so those platforms
 * use non-colliding Alt+Shift+K/L chords while macOS keeps its Sketch-native
 * Control+Shift+K/R pair. */
export function sketchPluginAccelerator(platform, command) {
  const mac = platform === 'darwin' || platform === 'mac'
  if (command === 'sketch-run-script') return mac ? 'Control+Shift+K' : 'Alt+Shift+K'
  if (command === 'sketch-run-last-plugin') return mac ? 'Control+Shift+R' : 'Alt+Shift+L'
  return undefined
}

const SKETCH_SHORTCUT_MODIFIERS = new Map([
  ['cmd', 'Mod'], ['command', 'Mod'], ['meta', 'Mod'],
  ['ctrl', 'Ctrl'], ['control', 'Ctrl'],
  ['alt', 'Alt'], ['option', 'Alt'], ['opt', 'Alt'],
  ['shift', 'Shift'],
])
const SKETCH_SHORTCUT_KEYS = new Map([
  ['return', 'Enter'], ['enter', 'Enter'], ['space', 'Space'], ['spacebar', 'Space'],
  ['tab', 'Tab'], ['backspace', 'Backspace'], ['delete', 'Delete'], ['del', 'Delete'],
  ['esc', 'Escape'], ['escape', 'Escape'],
  ['up', 'ArrowUp'], ['down', 'ArrowDown'], ['left', 'ArrowLeft'], ['right', 'ArrowRight'],
  ['arrowup', 'ArrowUp'], ['arrowdown', 'ArrowDown'], ['arrowleft', 'ArrowLeft'], ['arrowright', 'ArrowRight'],
  ['comma', ','], ['period', '.'], ['slash', '/'], ['backslash', '\\'],
  ['minus', '-'], ['equal', '='], ['plus', '='],
  ['leftbracket', '['], ['rightbracket', ']'], ['semicolon', ';'], ['quote', "'"],
])

/** Convert one Sketch manifest command shortcut (for example "cmd shift r")
 * into a bounded Electron accelerator. Invalid or empty values fail closed. */
export function sketchManifestAccelerator(platform, shortcut) {
  if (typeof shortcut !== 'string') return undefined
  const tokens = shortcut.trim().toLowerCase().split(/[\s+]+/).filter(Boolean)
  if (!tokens.length || tokens.length > 8) return undefined
  const modifiers = new Set()
  let key = null
  for (const token of tokens) {
    const modifier = SKETCH_SHORTCUT_MODIFIERS.get(token)
    if (modifier) { modifiers.add(modifier); continue }
    if (key !== null) return undefined
    if (/^[a-z0-9]$/.test(token)) key = token.toUpperCase()
    else if (/^f(?:[1-9]|1[0-2])$/.test(token)) key = token.toUpperCase()
    else if (SKETCH_SHORTCUT_KEYS.has(token)) key = SKETCH_SHORTCUT_KEYS.get(token)
    else if (/^[\/.,\[\]\\;'`\-=]$/.test(token)) key = token
    else return undefined
  }
  if (!key || !modifiers.size) return undefined
  const ordered = []
  if (modifiers.has('Mod')) ordered.push('CmdOrCtrl')
  if (modifiers.has('Ctrl')) ordered.push('Control')
  if (modifiers.has('Alt')) ordered.push('Alt')
  if (modifiers.has('Shift')) ordered.push('Shift')
  return [...ordered, key].join('+')
}
