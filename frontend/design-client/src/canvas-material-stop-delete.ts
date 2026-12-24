import type { Editor } from './engine'
import { tryDeleteActiveGradientStop } from './gradient-canvas-edit'

/** Delete the selected canvas material stop (gradient, progressive blur or
 * fade) instead of letting Backspace/Delete remove the whole layer. */
export function tryDeleteActiveMaterialStop(
  editor: Editor,
  blurEffectIndex?: number,
  blurStopIndex?: number,
  onSelectBlurStop?: (index: number) => void,
): boolean {
  if (tryDeleteActiveGradientStop(editor)) return true
  if (blurEffectIndex !== undefined && blurStopIndex !== undefined && editor.state.selection.length === 1) {
    const nodeId = editor.state.selection[0]
    const node = editor.state.doc.nodes[nodeId]
    const stops = node?.effects[blurEffectIndex]?.gradientBlur?.sketch?.stops
    if (node && !node.locked && stops && stops.length > 2 && blurStopIndex < stops.length) {
      const dropIndex = blurStopIndex
      editor.updateProperties([nodeId], (draft) => {
        const target = draft.effects[blurEffectIndex]?.gradientBlur?.sketch?.stops
        if (target && target.length > 2 && dropIndex < target.length) target.splice(dropIndex, 1)
      }, '删除模糊停靠点')
      onSelectBlurStop?.(Math.min(dropIndex, stops.length - 2))
      return true
    }
  }
  const fadeEdit = editor.state.sketchFadeEdit
  const fadeNode = fadeEdit ? editor.state.doc.nodes[fadeEdit.id] : undefined
  const fadeStops = fadeNode?.sketchFade?.stops
  if (fadeEdit && fadeNode && !fadeNode.locked && fadeStops && fadeStops.length > 2 && fadeEdit.stop < fadeStops.length) {
    const dropIndex = fadeEdit.stop
    editor.updateProperties([fadeEdit.id], (draft) => {
      if (draft.sketchFade && draft.sketchFade.stops.length > 2 && dropIndex < draft.sketchFade.stops.length) {
        draft.sketchFade.stops.splice(dropIndex, 1)
      }
    }, '删除渐隐色标')
    editor.set({ sketchFadeEdit: { id: fadeEdit.id, stop: Math.min(dropIndex, fadeStops.length - 2) } })
    return true
  }
  return false
}
