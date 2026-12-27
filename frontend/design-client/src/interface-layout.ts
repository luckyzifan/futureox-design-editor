import { interfacePreference, type UiMode } from './interface-preference'
import { layoutSwitchOwnsFocus, requestLayoutSwitchFocus } from './layout-focus'
import { shortcutPreference } from './shortcut-preference'
import { shortcutProfileForUiMode, type ShortcutProfile } from './shortcut-profiles'
import { resetInterfaceModeSessions } from './ui-mode-sessions'
import { LAYOUT_GAP_LIMIT, type AutoLayout } from './model'
import type { Tool } from './engine'

export const sketchInsertShapeTools = ['rectangle', 'ellipse', 'line', 'arrow', 'polygon', 'star'] as const
export const sketchInsertPrimaryTools = ['frame', 'graphic', 'section', 'text', 'pen', 'pencil', 'slice'] as const
export const sketchInsertTools = ['frame', 'graphic', 'section', 'slice', 'hotspot', ...sketchInsertShapeTools, 'pen', 'pencil', 'text'] as const
export const sketchToolMenu = ['select', 'marquee', 'hand', 'scale', 'zoom', 'pencil', 'brush', 'eraser', 'comments', 'eyedropper', 'cut', 'offset-path', 'text-path'] as const
const sketchToolbarTools = new Set<Tool>([...sketchInsertTools, ...sketchToolMenu])
export function sketchToolbarSupportsTool(tool: Tool) { return sketchToolbarTools.has(tool) }

/** Sketch has no bend or paint-bucket sub-tool of its own. A live vector edit
 * session falls back to anchor editing instead of silently dropping to select. */
export function vectorEditFallbackTool(tool: Tool, mode: UiMode): Tool | null {
  return mode === 'sketch' && (tool === 'bend' || tool === 'paint-bucket') ? 'vector' : null
}

/** Grid tracks and Figma's cross-axis spacing stop at zero in their controls. */
export function layoutGapMinimum(mode: AutoLayout['mode'], field: 'gap' | 'lineGap', uiMode: UiMode) {
  return mode === 'grid' || (field === 'lineGap' && uiMode === 'figma') ? 0 : -LAYOUT_GAP_LIMIT
}

/** On desktop, Mod+F frames the Sketch selection or opens Figma Find.
 * The Sketch layout and shortcut profile together assign Mod+Alt+F to
 * the layer search field. Figma keeps Mod+Alt+S for Save to Version History
 * and Sketch reserves Option+Shift+Cmd+S for Save As, so switching layouts
 * uses the Shift chords without taking either file command. */
export const FIGMA_LAYOUT_COMBO = 'Mod+Alt+Shift+F'
export const SKETCH_LAYOUT_COMBO = 'Mod+Alt+Shift+L'

export function applyInterfaceLayout(mode: UiMode) {
  if (interfacePreference.getSnapshot().uiMode !== mode) {
    resetInterfaceModeSessions()
    if (typeof document !== 'undefined' && layoutSwitchOwnsFocus(document.activeElement))
      requestLayoutSwitchFocus(mode)
  }
  if (shortcutPreference.getMode() !== 'follow-layout') return interfacePreference.set({ uiMode: mode })
  // Persist the follow-layout profile before the single interface notification:
  // subscribers read both stores during that render without a second update.
  const keyboardSaved = shortcutPreference.syncFollowLayout(shortcutProfileForUiMode(mode))
  const layoutSaved = interfacePreference.set({ uiMode: mode })
  return layoutSaved && keyboardSaved
}

export function interfaceLayoutFromShortcut(event: {
  key: string
  /** Physical key. US Mac Option+F / Option+S produce ƒ (U+0192) and ß (U+00DF), so `key` is not "f" / "s". */
  code?: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  repeat?: boolean
}): UiMode | null {
  if (event.repeat || !event.altKey) return null
  if (!(event.metaKey || event.ctrlKey) || (event.metaKey && event.ctrlKey)) return null
  // Accept the physical F/L keys, and the plain letters tests and other platforms produce.
  // Do not map other Option symbols; an unknown character without KeyF/KeyL is not this chord.
  const key = event.key.toLowerCase()
  const letter = event.code === 'KeyF' || event.code === 'KeyL'
    ? (event.code === 'KeyF' ? 'f' : 'l')
    : key === 'f' || key === 'l' ? key : ''
  if (letter === 'f') return 'figma'
  if (letter === 'l' && event.shiftKey) return 'sketch'
  return null
}

/** Native Sketch Option+Command+F focuses layer find. It owns that chord only
 * for the default Sketch shortcut scheme on the Sketch layout. Figma-like
 * profiles keep the layout switch, and the Figma layout does not take the
 * chord (Figma find is a different shortcut). */
export function sketchLayerFindOwnsChord(event: {
  key: string
  code?: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  repeat?: boolean
}, profile: ShortcutProfile, uiMode: UiMode): boolean {
  return !event.shiftKey && profile === 'sketch-like' && uiMode === 'sketch' && interfaceLayoutFromShortcut(event) === 'figma'
}
