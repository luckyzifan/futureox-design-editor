import type { Editor } from './engine'
import { resolveShortcut, type ShortcutBinding, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'
import { closeShortcutReference, recordShortcutUse, requestShortcutReference, shortcutReferenceOpen } from './shortcut-reference-session'

type PanelEvent = ShortcutKey & { target?: EventTarget | null; preventDefault(): void }

/** The panel advertises ⌃⇧/ and `shortcut-profiles` registers Ctrl+Shift+/,
 * but Shift+Slash reports '?' on US macOS and '/' elsewhere, so the reported
 * glyph alone is not a reliable match in every host. Accept the resolved
 * binding, or the physical Control+Shift+Slash press itself, and toggle the
 * dock instead of only opening it (#4722). */
export function shortcutReferenceChord(editor: Editor, event: PanelEvent, binding: ShortcutBinding | null, context: ShortcutContext): boolean {
  // A command that resolves for this key keeps its claim: the physical fallback
  // only serves a press that matched no binding at all.
  const hit = binding ?? resolveShortcut(event, context)
  if (hit && hit.command !== 'open-shortcut-reference') return false
  const physical = !hit && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
    !event.getModifierState?.('AltGraph') && event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey &&
    (event.code === 'Slash' || event.key === '/' || event.key === '?')
  if (!hit && !physical) return false
  event.preventDefault()
  if (!event.repeat && !editor.interactionActive) {
    if (hit && !editor.state.busy) recordShortcutUse(hit)
    if (shortcutReferenceOpen()) closeShortcutReference()
    else requestShortcutReference(event.target instanceof HTMLElement ? event.target : null)
  }
  return true
}
