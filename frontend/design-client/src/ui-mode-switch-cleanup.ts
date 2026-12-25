import type { Editor } from './engine'
import type { UiMode } from './interface-preference'
import { resetInterfaceModeSessions } from './ui-mode-sessions'
import { clearSketchShapePreset } from './sketch-shape-tool-presets'
import { cancelQuadTransform, quadTransformSnapshot } from './quad-transform-session'
import { clearPlaceImageQueue, releaseImageCropSession } from './image-editing'
import { clearMultiEditVariants } from './multi-edit-variants'
import { closeLayerFind } from './layer-find-session'
import { cancelToolActivation } from './tool-activation'
import { closeBatchRename } from './batch-rename-session'
import { sketchToolbarSupportsTool, vectorEditFallbackTool } from './interface-layout'
import { figmaToolbarTools, freehandToolIds } from './app-tool-catalog'
import { isVectorEditableNode, setVectorBranchArmed } from './vector-editing-depth'

/** Editor and session state owned by one interface layout is cleared atomically
 * when the shell switches layouts. Document content and history stay intact. */
export function resetUiModeRuntime(editor: Editor, uiMode?: UiMode) {
  editor.settleOwnedPropertyPreview('navigation')
  if (editor.interactionActive) editor.cancel()
  setVectorBranchArmed(editor, false)
  resetInterfaceModeSessions()
  closeBatchRename(editor)
  clearSketchShapePreset(editor)
  if (quadTransformSnapshot()) cancelQuadTransform(editor)
  releaseImageCropSession(editor)
  clearPlaceImageQueue()
  clearMultiEditVariants(editor, true)
  // Dev Mode's read-only gate belongs to the Figma layout; dropping the reason
  // leaves file locks and other restrictions stacked on the editor intact.
  editor.setMutationRestriction(undefined, 'figma-dev')
  if (editor.selectionPivot) editor.setSelectionPivot(null)
  const state = editor.state
  if (state.commentDraft !== undefined || state.commentSelection !== undefined ||
      state.sketchFadeEdit !== undefined || state.alignmentReference !== undefined ||
      (uiMode === 'figma' && state.grid) || state.showOverview ||
      state.message || state.messagePresentation !== undefined)
    editor.set({
      commentDraft: undefined, commentSelection: undefined, sketchFadeEdit: undefined,
      alignmentReference: undefined, ...(uiMode === 'figma' ? { grid: false } : {}),
      ...(state.showOverview ? { showOverview: false } : {}),
      message: '', messagePresentation: undefined,
    })
}

/** Close canvas-only interactive overlays when entering LocalHome. */
export function resetHomeCanvasSessions(editor: Editor) {
  if (quadTransformSnapshot()) cancelQuadTransform(editor)
  releaseImageCropSession(editor)
  clearPlaceImageQueue()
  closeLayerFind(false)
}

/** The active tool must be valid in the destination layout. Sketch shape presets
 * are cleared first; a live vector edit keeps anchor editing for Sketch. */
export function reconcileUiModeTool(editor: Editor, uiMode: UiMode) {
  editor.settleOwnedPropertyPreview('navigation')
  if (editor.interactionActive) editor.cancel()
  const { tool } = editor.state
  const editable = editor.state.selection.length === 1 && isVectorEditableNode(editor.state.doc.nodes[editor.state.selection[0]])
  if (editable && tool === 'vector') return
  const fallback = uiMode === 'figma' && tool === 'cut' ? 'vector' : vectorEditFallbackTool(tool, uiMode)
  if (fallback && editable) {
    editor.set({ tool: fallback, frameCrop: null, editingHandle: null })
    return
  }
  const requiresEditableTarget = (tool === 'vector' || tool === 'cut') && !editable
  const modeScoped = tool === 'comments' || tool === 'annotate' || (uiMode === 'figma' && freehandToolIds.has(tool))
  const available = !requiresEditableTarget && !modeScoped && (
    (tool === 'shape-builder' && uiMode === 'figma') ||
    (uiMode === 'sketch' ? sketchToolbarSupportsTool(tool) : figmaToolbarTools.has(tool))
  )
  if (available) return
  cancelToolActivation(editor)
  editor.set({ tool: 'select', frameCrop: null, editingVertex: null, editingVertices: [], editingHandle: null })
}
