import type { DesignSystem, StyleCorners } from './design-system'
import { cloneValue } from './draft'
import { equalValue } from './document-patch'
import type { Editor } from './engine'
import type { DesignDocument, DesignNode, Paint } from './model'
import { commitPendingEdits } from './pending-edits'

export type LayerStyle = DesignSystem['styles'][string]

export function layerStyleCorners(node: DesignNode): StyleCorners | undefined {
  const meaningful = node.radii.some(radius => radius !== 0) || !!node.cornerStyle || !!node.autoCorners || node.smoothing > 0
  if (!meaningful) return
  const corners: StyleCorners = { radii: [...node.radii] }
  if (node.cornerStyle) corners.cornerStyle = node.cornerStyle
  if (node.autoCorners) corners.autoCorners = true
  const smoothing = node.cornerStyle ? 0 : node.smoothing
  if (smoothing) corners.smoothing = smoothing
  return corners
}

export function applyLayerStyleCorners(node: DesignNode, style: LayerStyle) {
  if (style.kind !== 'paint' || style.skipCorners || !style.corners) return
  const corners = style.corners
  node.radii = [...corners.radii]
  if (corners.cornerStyle) node.cornerStyle = corners.cornerStyle
  else delete node.cornerStyle
  delete node.cornerStyles
  node.smoothing = corners.cornerStyle ? 0 : corners.smoothing ?? 0
  if (corners.autoCorners) node.autoCorners = true
  else delete node.autoCorners
}

export function captureLayerStyle(node: DesignNode, name: string, keepCorners = false): LayerStyle {
  const corners = layerStyleCorners(node) ?? (keepCorners ? { radii: [...node.radii] as StyleCorners['radii'] } : undefined)
  return {
    kind: 'paint', name, value: cloneValue(node.fills),
    strokes: cloneValue(node.strokes), effects: cloneValue(node.effects),
    ...(corners ? { corners } : {}),
  }
}

export function copyLayerStyle(node: DesignNode, style: LayerStyle) {
  node.fills = cloneValue(style.value as Paint[])
  if (style.strokes?.length && !node.styleRefs?.strokes) node.strokes = cloneValue(style.strokes)
  if (style.effects?.length) {
    node.effects = cloneValue(style.effects)
    if (node.styleRefs) delete node.styleRefs.effects
  }
  applyLayerStyleCorners(node, style)
  delete node.sketchLayerStyleOverridden
}

export function applySketchLayerStyle(node: DesignNode, id: string, style: LayerStyle) {
  copyLayerStyle(node, style)
  node.styleRefs = { ...node.styleRefs, fills: id }
}

export function linkedLayerStyle(doc: DesignDocument, node: DesignNode) {
  const id = node.styleRefs?.fills
  const style = id && doc.designSystem?.styles[id]
  if (id && style && style.kind === 'paint') return { id, style }
}

export function keepSketchLayerStyleEdit(doc: DesignDocument, node: DesignNode, before: DesignNode) {
  if (node.sketchLayerStyleOverridden || node.instance || node.instanceOrigin || !linkedLayerStyle(doc, node)) return
  const linked = linkedLayerStyle(doc, node)
  const cornersLinked = !!linked && !linked.style.skipCorners && !!linked.style.corners
  const cornersChanged = !equalValue(node.radii, before.radii) || node.cornerStyle !== before.cornerStyle ||
    !equalValue(node.cornerStyles, before.cornerStyles) || node.smoothing !== before.smoothing ||
    !!node.autoCorners !== !!before.autoCorners
  if (!equalValue(node.fills, before.fills) ||
      (!node.styleRefs?.strokes && !equalValue(node.strokes, before.strokes)) ||
      (!node.styleRefs?.effects && !equalValue(node.effects, before.effects)) ||
      (cornersLinked && cornersChanged)) {
    node.sketchLayerStyleOverridden = true
    if (doc.schemaVersion < 26) doc.schemaVersion = 26
  }
}

function editLayerStyle(editor: Editor, styleId: string | undefined, label: string,
  edit: (doc: DesignDocument, node: DesignNode, id: string, style: LayerStyle) => void) {
  const { doc, page, selection } = editor.state
  const [id] = selection
  const generation = editor.sessionGeneration
  const selectedStyle = () => {
    if (editor.sessionGeneration !== generation || editor.state.page !== page || editor.state.doc.id !== doc.id ||
        editor.state.selection.length !== 1 || editor.state.selection[0] !== id || editor.interactionActive ||
        editor.state.busy || editor.topSelection()[0] !== id) return
    const selected = editor.state.doc.nodes[id]
    if (!selected || selected.instance || selected.instanceOrigin) return
    const styleKey = styleId ?? selected.styleRefs?.fills
    const style = styleKey && editor.state.doc.designSystem?.styles[styleKey]
    if (style && style.kind === 'paint') return styleKey
  }
  const linked = selectedStyle()
  if (!linked || !commitPendingEdits(editor) || selectedStyle() !== linked) return false
  const result = editor.change(label, draft => {
    const node = draft.nodes[id]
    const style = draft.designSystem?.styles[linked]
    if (style?.kind === 'paint') edit(draft, node, linked, style)
  })
  return result.status === 'committed' || result.status === 'unchanged'
}

function restoreLayerStyle(node: DesignNode, style: LayerStyle) {
  node.fills = cloneValue(style.value as Paint[])
  if (!node.styleRefs?.strokes) node.strokes = cloneValue(style.strokes ?? [])
  if (!node.styleRefs?.effects) node.effects = cloneValue(style.effects ?? [])
  applyLayerStyleCorners(node, style)
  delete node.sketchLayerStyleOverridden
}

export function resetSketchLayerStyle(editor: Editor) {
  return editLayerStyle(editor, undefined, '还原共享样式', (_doc, node, _id, style) => restoreLayerStyle(node, style))
}

export function updateSketchLayerStyle(editor: Editor, styleId?: string) {
  return editLayerStyle(editor, styleId, '更新共享样式', (doc, source, id, style) => {
    const updated = captureLayerStyle(source, style.name, !!style.corners)
    if (style.skipCorners) updated.skipCorners = true
    if (!source.sketchLayerStyleOverridden && equalValue(updated.value, style.value) &&
        equalValue(updated.strokes, style.strokes ?? []) && equalValue(updated.effects, style.effects ?? []) &&
        equalValue(updated.corners ?? null, style.corners ?? null) && !!updated.skipCorners === !!style.skipCorners) return
    Object.assign(style, updated)
    if (!updated.corners) delete style.corners
    if (!updated.skipCorners) delete style.skipCorners
    if (doc.schemaVersion < 12) doc.schemaVersion = 12
    for (const node of Object.values(doc.nodes)) {
      if (node.styleRefs?.fills === id && (!node.sketchLayerStyleOverridden || node.id === source.id))
        restoreLayerStyle(node, updated)
    }
  })
}
