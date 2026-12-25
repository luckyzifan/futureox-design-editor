import type { Editor } from './engine'
import { tryDeleteActiveGradientStop } from './gradient-canvas-edit'

/** Delete the selected canvas material stop (gradient, progressive blur or
 * fade) instead of letting Backspace/Delete remove the whole layer.
 * When a progressive-blur or fade ramp is active, non-deletable states (<= 2
 * stops, locked target, or start/end blur endpoints at offset 0/1) still claim
 * the key as a safe no-op so Backspace never deletes the entire layer (#6498). */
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
    if (node && stops) {
      const stop = stops[blurStopIndex]
      const isEndpoint = blurStopIndex === 0 || blurStopIndex === stops.length - 1 ||
        stop?.offset === 0 || stop?.offset === 1
      if (node.locked || stops.length <= 2 || blurStopIndex < 0 || blurStopIndex >= stops.length || isEndpoint) {
        return true
      }
      const dropIndex = blurStopIndex
      editor.updateProperties([nodeId], (draft) => {
        const target = draft.effects[blurEffectIndex]?.gradientBlur?.sketch?.stops
        if (target && target.length > 2 && dropIndex > 0 && dropIndex < target.length - 1) {
          target.splice(dropIndex, 1)
        }
      }, '删除模糊停靠点')
      onSelectBlurStop?.(Math.min(dropIndex, stops.length - 2))
      return true
    }
  }
  const fadeEdit = editor.state.sketchFadeEdit
  if (fadeEdit) {
    const fadeNode = editor.state.doc.nodes[fadeEdit.id]
    const fadeStops = fadeNode?.sketchFade?.stops
    if (fadeNode && fadeStops) {
      if (fadeNode.locked || fadeStops.length <= 2 || fadeEdit.stop < 0 || fadeEdit.stop >= fadeStops.length) {
        return true
      }
      const dropIndex = fadeEdit.stop
      editor.updateProperties([fadeEdit.id], (draft) => {
        if (draft.sketchFade && draft.sketchFade.stops.length > 2 && dropIndex < draft.sketchFade.stops.length) {
          draft.sketchFade.stops.splice(dropIndex, 1)
        }
      }, '删除渐隐色标')
      editor.set({ sketchFadeEdit: { id: fadeEdit.id, stop: Math.min(dropIndex, fadeStops.length - 2) } })
      return true
    }
  }
  return false
}
