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
 * modifier), so those native accelerators stay macOS-only. */
export function sketchPluginAccelerator(platform, command) {
  if (platform !== 'darwin' && platform !== 'mac') return undefined
  if (command === 'sketch-run-script') return 'Control+Shift+K'
  if (command === 'sketch-run-last-plugin') return 'Control+Shift+R'
  return undefined
}
