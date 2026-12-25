import { setFigmaDevMode } from './figma-dev-mode'
import { setFigmaDrawMode } from './figma-toolbelt'
import { closeSketchRunScript } from './sketch-run-script-session'
import { closeCommandSearch } from './command-search-session'
import { closeShortcutReference } from './shortcut-reference-session'
import { closeLayerFind } from './layer-find-session'

/** Session-only editors state that must not survive an interface layout switch. */
export function resetInterfaceModeSessions() {
  setFigmaDevMode(false)
  setFigmaDrawMode(false)
  closeSketchRunScript()
  closeCommandSearch()
  closeShortcutReference(false)
  closeLayerFind(false)
}
