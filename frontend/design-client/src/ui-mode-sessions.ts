import { setFigmaDevMode } from './figma-dev-mode'
import { setFigmaDrawMode } from './figma-toolbelt'
import { closeSketchRunScript } from './sketch-run-script-session'
import { closeCommandSearch } from './command-search-session'
import { closeShortcutReference } from './shortcut-reference-session'
import { closeLayerFind } from './layer-find-session'
import { closeBitmapEdit } from './bitmap-pixel-edit'
import { endGradientCanvasEdit } from './gradient-canvas-edit'
import { cancelPatternSourcePick } from './pattern-source-picker'
import { closeFirstDraft } from './design-ai/first-draft-session'
import { closeLocalComponentSearch } from './design-ai/local-component-search'
import { closeSelectionAiOptions } from './design-ai/selection-ai-options-session'

/** Session-only editors state that must not survive an interface layout switch. */
export function resetInterfaceModeSessions() {
  setFigmaDevMode(false)
  setFigmaDrawMode(false)
  closeSketchRunScript()
  closeCommandSearch()
  closeShortcutReference(false)
  closeLayerFind(false)
  closeBitmapEdit()
  endGradientCanvasEdit()
  cancelPatternSourcePick()
  closeFirstDraft()
  closeLocalComponentSearch()
  closeSelectionAiOptions()
}
