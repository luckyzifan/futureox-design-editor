import type { Editor } from '../engine'
import { isProtectedPage } from '../fig-document'
import { figmaDevMode } from '../figma-dev-mode'
import { interfacePreference } from '../interface-preference'

/** Check again at dispatch, including after pending edits change the page. */
export function aiWriteBlocked(editor: Editor): boolean {
  const { doc, page } = editor.state
  return editor.readOnly || (interfacePreference.getSnapshot().uiMode === 'figma' && figmaDevMode()) ||
    !doc.pages.some(item => item.id === page) || isProtectedPage(doc, page)
}
