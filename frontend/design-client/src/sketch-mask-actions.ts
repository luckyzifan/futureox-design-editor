/** Sketch image masking actions (Layer > Mask > Mask Image). */
import type { Editor } from './engine'
import { cloneValue } from './draft'
import { allParents, type ParentMap } from './geometry'
import { interfacePreference, type UiMode } from './interface-preference'
import { node, type DesignDocument, type DesignNode } from './model'
import { embeddedRasterUri } from './raster-assets'
import { base64ToBytes } from './shared/encoding'
import { decodePngBytes, isOpaqueRgba } from './png-rgba'
import { isImageLayer, primaryImageFill } from './sketch-image-commands'

/** Clip a selected opaque image with a newly created shape mask layer.
 * Pure raster metadata check only (PNG exact alpha, JPEG always opaque);
 * unknown formats remain eligible rather than blocking a local crop action. */
export function imageLayerIsOpaque(doc: Pick<DesignDocument, 'designSystem'>, layer: DesignNode | undefined): boolean {
  if (!layer || layer.kind === 'slice' || layer.opacity < 1 || !isImageLayer(layer)) return false
  const fill = primaryImageFill(layer)
  if (!fill || !fill.visible || fill.opacity < 1) return false
  const image = embeddedRasterUri(doc, fill.image)
  if (!image) return false
  if (image.startsWith('data:image/jpeg;base64,') || image.startsWith('data:image/jpg;base64,')) return true
  if (image.startsWith('data:image/png;base64,')) {
    const decoded = decodePngBytes(base64ToBytes(image.slice('data:image/png;base64,'.length)))
    if (!decoded) return true
    return isOpaqueRgba(decoded.rgba)
  }
  return true
}

/** Sketch masks with a shape above an opaque image use the shape as the mask
 * and place it below the image; alpha images keep the bottom-layer mask rule. */
export function applyMaskGroupTarget(draft: DesignDocument, planIds: readonly string[], uiMode: UiMode): { maskId: string; promote: boolean } {
  const bottomId = planIds[0]
  const bottom = draft.nodes[bottomId]
  let maskId = bottomId
  let promote = false
  if (uiMode === 'sketch' && planIds.length >= 2 && isImageLayer(bottom) && !bottom.mask && imageLayerIsOpaque(draft, bottom)) {
    const shapeId = [...planIds].reverse().find(id => id !== bottomId && draft.nodes[id] && !isImageLayer(draft.nodes[id]))
    if (shapeId) { maskId = shapeId; promote = true }
  }
  const maskNode = draft.nodes[maskId]
  if (!maskNode) throw new Error('蒙版目标已删除')
  maskNode.mask = true
  if (maskNode.maskChain === 'break') delete maskNode.maskChain
  if (promote) maskNode.maskChain = 'start'
  maskNode.maskType ??= uiMode === 'sketch' ? 'shape' : 'alpha'
  if (draft.schemaVersion < 4) draft.schemaVersion = 4
  return { maskId, promote }
}

function lockedInHierarchy(editor: Editor, ids: readonly string[]): boolean {
  const doc = editor.state.doc, parents = editor.parentMap(doc)
  for (const selected of ids) {
    for (let id: string | undefined = selected; id && doc.nodes[id]; id = parents.get(id))
      if (doc.nodes[id].locked) return true
  }
  return false
}

function inRestrictedMaskContainer(doc: DesignDocument, layer: DesignNode, parents: ParentMap): boolean {
  if (layer.booleanOperation || layer.componentSet) return true
  let inComponent = false
  for (let at = parents.get(layer.id); at && doc.nodes[at]; at = parents.get(at)) {
    const ancestor = doc.nodes[at]
    if (ancestor.booleanOperation || ancestor.instance || ancestor.instanceOrigin) return true
    if (ancestor.componentSet && !inComponent) return true
    if (ancestor.component) inComponent = true
  }
  return false
}

export function canApplyMaskImage(editor: Editor): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const roots = editor.topSelection()
  if (roots.length !== 1 || editor.state.selection.length !== 1 || lockedInHierarchy(editor, editor.state.selection)) return false
  const doc = editor.state.doc
  const layer = doc.nodes[roots[0]]
  if (!layer || layer.instance || layer.instanceOrigin || layer.mask) return false
  if (inRestrictedMaskContainer(doc, layer, editor.parentMap(doc))) return false
  return imageLayerIsOpaque(doc, layer)
}

/** Create a rectangle mask with the image bounds and group both layers.
 * The mask sits underneath the image (Sketch layer-list order) and the
 * wrapper keeps the image's exact world transform. */
export function applyMaskImage(editor: Editor): boolean {
  if (!canApplyMaskImage(editor)) return false
  const id = editor.topSelection()[0]
  const before = editor.state.doc
  const layer = before.nodes[id]
  const parentId = editor.parentMap(before).get(id)
  const parentList = parentId
    ? before.nodes[parentId]?.children ?? before.pages.find(page => page.id === parentId)?.children
    : undefined
  const at = parentList?.indexOf(id) ?? -1
  if (!layer || !parentList || at < 0) return false
  const { locale } = interfacePreference.getSnapshot()
  const en = locale === 'en'
  const maskKind = layer.kind === 'ellipse' || layer.kind === 'polygon' || layer.kind === 'star' || layer.kind === 'vector'
    ? layer.kind
    : 'rectangle'
  const mask = node(maskKind, 0, 0, layer.width, layer.height)
  mask.name = en ? 'Mask' : '蒙版'
  mask.fills = []
  mask.strokes = []
  mask.transform = [1, 0, 0, 1, 0, 0]
  mask.mask = true
  mask.maskType = 'shape'
  mask.maskChain = 'start'
  if (maskKind === 'ellipse') {
    if (layer.arc) {
      mask.arc = cloneValue(layer.arc)
      if (layer.cornerRadius !== undefined) mask.cornerRadius = layer.cornerRadius
    }
  } else if (maskKind === 'polygon' || maskKind === 'star') {
    mask.points = layer.points
    if (maskKind === 'star') mask.innerRadius = layer.innerRadius
    if (layer.cornerRadius !== undefined) mask.cornerRadius = layer.cornerRadius
    mask.smoothing = layer.smoothing
    if (layer.cornerStyle) mask.cornerStyle = layer.cornerStyle
  } else if (maskKind === 'vector') {
    if (layer.cornerRadius !== undefined) mask.cornerRadius = layer.cornerRadius
    mask.smoothing = layer.smoothing
    if (layer.cornerStyle) mask.cornerStyle = layer.cornerStyle
  } else {
    mask.radii = [...layer.radii] as DesignNode['radii']
    if (layer.cornerRadius !== undefined) mask.cornerRadius = layer.cornerRadius
    mask.smoothing = layer.smoothing
    if (layer.autoCorners !== undefined) mask.autoCorners = layer.autoCorners
    if (layer.cornerStyle) mask.cornerStyle = layer.cornerStyle
    if (layer.cornerStyles) mask.cornerStyles = cloneValue(layer.cornerStyles)
  }
  if (layer.network) mask.network = cloneValue(layer.network)
  if (layer.vectorGeometry) mask.vectorGeometry = cloneValue(layer.vectorGeometry)
  if (layer.pathOffset !== undefined) mask.pathOffset = layer.pathOffset
  const group = node('group', 0, 0, layer.width, layer.height)
  group.name = en ? 'Mask group' : '蒙版组'
  group.transform = cloneValue(layer.transform)
  if (layer.sizing) group.sizing = cloneValue(layer.sizing)
  if (layer.constraints) group.constraints = cloneValue(layer.constraints)
  const fixedUnpinnedAxes = layer.bindings?.sketchFixedUnpinnedAxes
  if (fixedUnpinnedAxes !== undefined) group.bindings = { sketchFixedUnpinnedAxes: fixedUnpinnedAxes }
  group.children = [mask.id, layer.id]
  const result = editor.change(en ? 'Mask Image' : '蒙版图像', draft => {
    const image = draft.nodes[id]
    if (!image) throw new Error('Image layer no longer exists')
    if (inRestrictedMaskContainer(draft, image, allParents(draft)))
      throw new Error('Cannot apply mask image inside boolean or component set container')
    const list = parentId
      ? draft.nodes[parentId]?.children ?? draft.pages.find(page => page.id === parentId)?.children
      : draft.pages.find(page => page.id === editor.state.page)?.children
    if (!list) throw new Error('Image layer parent no longer exists')
    const index = list.indexOf(id)
    if (index < 0) throw new Error('Image layer parent changed')
    const sibling = cloneValue(mask)
    draft.nodes[sibling.id] = sibling
    draft.nodes[group.id] = cloneValue(group)
    list.splice(index, 1, group.id)
    image.transform = [1, 0, 0, 1, 0, 0]
    delete image.constraints
    delete image.sizing
    if (image.bindings && Object.hasOwn(image.bindings, 'sketchFixedUnpinnedAxes')) {
      delete image.bindings.sketchFixedUnpinnedAxes
      if (!Object.keys(image.bindings).length) delete image.bindings
    }
    image.mask = false
    delete image.maskType
    delete image.maskChain
    if (draft.schemaVersion < 4) draft.schemaVersion = 4
  }, [group.id])
  return result.status === 'committed'
}
