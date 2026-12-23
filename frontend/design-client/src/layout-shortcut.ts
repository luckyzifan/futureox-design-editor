import type { Editor } from './engine'
import { shortcutTargetOwnsKeyboard } from './editor-shortcuts'
import { applyInterfaceLayout, interfaceLayoutFromShortcut, sketchLayerFindOwnsChord } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { getShortcutProfile } from './shortcut-preference'

/** Window bubble handler for the layout chords. Sketch find owns Option+Command+F
 * before this runs (capture). This still refuses the switch if that listener
 * is absent, and it leaves text, menus, and modals in possession of the key. */
export function applyInterfaceLayoutShortcut(event: KeyboardEvent, editor?: Editor): boolean {
  if (event.getModifierState?.('AltGraph') || event.defaultPrevented || event.isComposing || event.keyCode === 229 || shortcutTargetOwnsKeyboard(event.target)) return false
  if (sketchLayerFindOwnsChord(event, getShortcutProfile(), interfacePreference.getSnapshot().uiMode)) {
    event.preventDefault()
    return false
  }
  const mode = interfaceLayoutFromShortcut(event)
  if (!mode || mode === interfacePreference.getSnapshot().uiMode) return false
  event.preventDefault()
  if (editor?.interactionActive) editor.cancel()
  applyInterfaceLayout(mode)
  return true
}
