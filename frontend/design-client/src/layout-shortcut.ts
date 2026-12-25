import type { Editor } from './engine'
import { editableOwnsKeyboard, modalOwnsKeyboard } from './modal-keyboard'
import { paintRowOwnsKeyboard } from './paint-row-keyboard'
import { applyInterfaceLayout, interfaceLayoutFromShortcut, sketchLayerFindOwnsChord } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { getShortcutProfile } from './shortcut-preference'

/** Global layout chords are handled in capture so open context menus, dialogs and
 * popovers cannot swallow them (they only stop propagation). Focused text editing
 * and paint rows keep possession of the keyboard. Sketch find owns
 * Option+Command+F before this runs. */
export function applyInterfaceLayoutShortcut(event: KeyboardEvent, editor?: Editor): boolean {
  if (event.getModifierState?.('AltGraph') || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      editableOwnsKeyboard(event.target) || paintRowOwnsKeyboard(event.target, event) ||
      (modalOwnsKeyboard(event.target) && !(event.target as Element | null)?.closest?.('.canvas-context-menu, #variables-workspace'))) return false
  if (sketchLayerFindOwnsChord(event, getShortcutProfile(), interfacePreference.getSnapshot().uiMode)) {
    event.preventDefault()
    return false
  }
  const mode = interfaceLayoutFromShortcut(event)
  if (!mode || mode === interfacePreference.getSnapshot().uiMode) return false
  event.preventDefault()
  if (editor) {
    if (!editor.settleOwnedPropertyPreview('navigation')) return false
    if (editor.interactionActive) editor.cancel()
  }
  applyInterfaceLayout(mode)
  return true
}
