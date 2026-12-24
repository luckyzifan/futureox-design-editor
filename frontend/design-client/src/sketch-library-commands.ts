import type { Editor } from './engine'
import type { InterfaceLocale } from './interface-preference'
import { addCurrentDocumentAsLibrary, enableCurrentDocumentLibrary } from './sketch-library-operations'
import { sketchDocumentType } from './sketch-document-settings'

/** Handle the native File menu's library commands. Returns a Document Settings
 * tab when the document is not itself a library that can be enabled. */
export function runSketchLibraryMenuCommand(
  name: string,
  editor: Editor,
  locale: InterfaceLocale,
): 'libraries' | undefined {
  if (name === 'sketch-add-as-library') {
    void addCurrentDocumentAsLibrary(editor, locale)
    return undefined
  }
  if (name === 'sketch-enable-library') {
    if (sketchDocumentType(editor.authoredDocument) === 'library') {
      void enableCurrentDocumentLibrary(editor, locale)
      return undefined
    }
    return 'libraries'
  }
  return undefined
}
