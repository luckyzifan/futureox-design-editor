import { cloneValue } from './draft'
import type { Editor } from './engine'
import { insertKeyboardPlacedNode, keyboardPlacedNode, keyboardPlacementPoint } from './keyboard-placement'
import type { Effect, LayoutGrid, Point } from './model'
import { commitPendingEdits } from './pending-edits'
import { applySketchLayerStyle } from './sketch-layer-style'
import { applyAssetTextStyle, type Typography } from './sketch-shared-style'

function placementPoint(editor: Editor): Point {
  const host = typeof document === 'undefined' ? undefined : document.querySelector<HTMLElement>('[data-testid="canvas"]')
  const width = host?.clientWidth && host.clientWidth > 0 ? host.clientWidth : 800
  const height = host?.clientHeight && host.clientHeight > 0 ? host.clientHeight : 600
  try {
    return keyboardPlacementPoint(editor.state.view, { width, height }, editor.state.snapPixels)
  } catch {
    return { x: 100, y: 100 }
  }
}

/** Insert a new layer carrying a shared style, matching the Assets View and
 * Sketch command bar insertion semantics. */
export function insertSketchSharedStyle(editor: Editor, styleId: string): string | undefined {
  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
  const style = editor.state.doc.designSystem?.styles[styleId]
  if (!style) return
  const point = placementPoint(editor)
  const page = editor.state.page
  if (style.kind === 'text') {
    const layer = keyboardPlacedNode('text', point, editor.state.snapPixels)
    const result = editor.change('置入文字样式', draft => {
      const shared = draft.designSystem?.styles[styleId]
      if (shared?.kind !== 'text') return
      layer.name = shared.name
      layer.text = shared.name
      applyAssetTextStyle(draft, layer, styleId, shared.value as Typography)
      layer.styleRefs = { ...layer.styleRefs, textStyle: styleId }
      if (draft.schemaVersion < 4) draft.schemaVersion = 4
      insertKeyboardPlacedNode(draft, page, layer)
    }, [layer.id])
    if (result.status !== 'committed') return
    editor.select([layer.id])
    return layer.id
  }
  if (style.kind === 'grid') {
    const layer = keyboardPlacedNode('frame', point, editor.state.snapPixels)
    const result = editor.change('置入布局样式', draft => {
      const shared = draft.designSystem?.styles[styleId]
      if (shared?.kind !== 'grid') return
      layer.name = shared.name
      layer.layoutGrids = cloneValue(shared.value as LayoutGrid[])
      layer.styleRefs = { ...layer.styleRefs, layoutGrids: styleId }
      if (draft.schemaVersion < 12) draft.schemaVersion = 12
      insertKeyboardPlacedNode(draft, page, layer)
    }, [layer.id])
    if (result.status !== 'committed') return
    editor.select([layer.id])
    return layer.id
  }
  const layer = keyboardPlacedNode('rectangle', point, editor.state.snapPixels)
  const result = editor.change('置入共享样式', draft => {
    const shared = draft.designSystem?.styles[styleId]
    if (!shared) return
    layer.name = shared.name
    if (shared.kind === 'paint') {
      applySketchLayerStyle(layer, styleId, shared, draft)
    } else if (shared.kind === 'effect') {
      layer.effects = cloneValue(shared.value as Effect[])
      layer.styleRefs = { ...layer.styleRefs, effects: styleId }
    } else return
    if (draft.schemaVersion < 12) draft.schemaVersion = 12
    insertKeyboardPlacedNode(draft, page, layer)
  }, [layer.id])
  if (result.status !== 'committed') return
  editor.select([layer.id])
  return layer.id
}
