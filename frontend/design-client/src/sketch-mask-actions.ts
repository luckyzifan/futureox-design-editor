/** Sketch image masking actions (Layer > Mask > Mask Image). */
import { parentRebaseMatrix, rebaseNodeAnimations } from './animation-rebase'
import { isSlotHost } from './component-slots'
import type { Editor } from './engine'
import { cloneValue } from './draft'
import { allParents, type ParentMap } from './geometry'
import { interfacePreference, type UiMode } from './interface-preference'
import { node, type DesignDocument, type DesignNode } from './model'
import { replaceSlotRoots, slotRootAssignment } from './node-edit-guards'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { embeddedRasterUri } from './raster-assets'
import { base64ToBytes } from './shared/encoding'
import { decodePngBytes, isOpaqueRgba } from './png-rgba'
import { isImageLayer, primaryImageFill } from './sketch-image-commands'

function webpBytesAreOpaque(bytes: Uint8Array): boolean {
  if (bytes.length < 24 ||
      bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
      bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50) {
    return false
  }
  const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15])
  if (chunk === 'VP8 ') {
    return bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a
  }
  if (chunk === 'VP8L') {
    return bytes.length >= 25 && bytes[20] === 0x2f && (bytes[24] & 0x10) === 0
  }
  if (chunk === 'VP8X') {
    if (bytes.length < 30) return false
    const flags = bytes[20]
    if ((flags & 0x10) !== 0 || (flags & 0x02) !== 0) return false
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (view.getUint32(4,true) !== bytes.length-8 || view.getUint32(16,true) !== 10) return false
    let offset = 30, hasImage = false
    while (offset + 8 <= bytes.length) {
      const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3])
      const size = view.getUint32(offset + 4, true)
      const start = offset + 8
      if (start + size > bytes.length || id === 'ALPH' || id === 'ANIM' || id === 'ANMF' || id === 'VP8X') return false
      if (id === 'VP8L' || id === 'VP8 ') {
        if (hasImage) return false
        if (id === 'VP8L') {
          if (size <= 5 || bytes[start] !== 0x2f || (bytes[start+4] & 0xf0) !== 0) return false
        } else if (size <= 10 || bytes[start+3] !== 0x9d || bytes[start+4] !== 1 || bytes[start+5] !== 0x2a) return false
        hasImage = true
      }
      offset = start + size + (size & 1)
    }
    return hasImage && offset === bytes.length
  }
  return false
}

/** Clip a selected opaque image with a newly created shape mask layer.
 * Pure raster metadata check (JPEG always opaque, PNG exact alpha, WebP header
 * alpha flag); unverified or potentially transparent formats fail closed. */
export function imageLayerIsOpaque(doc: Pick<DesignDocument, 'designSystem'>, layer: DesignNode | undefined): boolean {
  if (!layer || layer.kind === 'slice' || layer.opacity < 1 || !isImageLayer(layer)) return false
  const fill = primaryImageFill(layer)
  if (!fill || !fill.visible || fill.opacity < 1) return false
  const image = embeddedRasterUri(doc, fill.image)
  if (!image) return false
  if (image.startsWith('data:image/jpeg;base64,') || image.startsWith('data:image/jpg;base64,')) return true
  if (image.startsWith('data:image/png;base64,')) {
    const decoded = decodePngBytes(base64ToBytes(image.slice('data:image/png;base64,'.length)))
    if (!decoded) return false
    return isOpaqueRgba(decoded.rgba)
  }
  if (image.startsWith('data:image/webp;base64,')) {
    return webpBytesAreOpaque(base64ToBytes(image.slice('data:image/webp;base64,'.length)))
  }
  return false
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
  if (layer.booleanOperation || layer.component || layer.componentSet) return true
  let inComponent = false
  let currentId = layer.id
  const seen = new Set<string>([currentId])
  for (let at = parents.get(currentId); at && doc.nodes[at]; at = parents.get(currentId)) {
    if (seen.has(at)) return true
    seen.add(at)
    const slotOwner = slotRootAssignment(doc, currentId, at)
    if (slotOwner) {
      let bridge: string | undefined = at
      while (bridge && doc.nodes[bridge]) {
        const bridgeNode: DesignNode = doc.nodes[bridge]
        if (bridgeNode.booleanOperation) return true
        if (bridge === slotOwner.ownerId) break
        bridge = parents.get(bridge)
        if (bridge && seen.has(bridge)) return true
        if (bridge) seen.add(bridge)
      }
      currentId = slotOwner.ownerId
      continue
    }
    const ancestor = doc.nodes[at]
    if (ancestor.booleanOperation || ancestor.instance || ancestor.instanceOrigin) return true
    if (ancestor.componentSet && !inComponent) return true
    if (ancestor.component) inComponent = true
    currentId = at
  }
  return false
}

export function canApplyMaskImage(editor: Editor): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const roots = editor.topSelection()
  if (roots.length !== 1 || editor.state.selection.length !== 1 || lockedInHierarchy(editor, editor.state.selection)) return false
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return false
  const layer = doc.nodes[roots[0]]
  if (!layer || layer.component || layer.componentSet || layer.instance || layer.instanceOrigin || layer.mask) return false
  const parents = editor.parentMap(doc)
  if (protectedNodeReason(doc, layer.id, createProtectedNodeScope(doc, parents)) !== null) return false
  if (inRestrictedMaskContainer(doc, layer, parents)) return false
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
  if (layer.maskChain === 'break') group.maskChain = 'break'
  if (layer.repeat) group.repeat = cloneValue(layer.repeat)
  // Transfer only layout-owned bindings with the fields that moved.
  const transferred = Object.entries(layer.bindings ?? {}).filter(([path]) =>
    path === 'sketchFixedUnpinnedAxes' || (layer.sizing && path.startsWith('sizing.')) ||
    (layer.constraints && path.startsWith('constraints.')))
  if (transferred.length) group.bindings = Object.fromEntries(transferred)
  group.children = [mask.id, layer.id]
  const result = editor.change(en ? 'Mask Image' : '蒙版图像', draft => {
    const image = draft.nodes[id]
    if (!image) throw new Error('Image layer no longer exists')
    const draftParents = allParents(draft)
    if (protectedNodeReason(draft, id, createProtectedNodeScope(draft, draftParents)) !== null) {
      throw new Error('Cannot apply mask image on a protected page or library layer')
    }
    if (inRestrictedMaskContainer(draft, image, draftParents))
      throw new Error('Cannot apply mask image inside boolean or component set container')
    const list = parentId
      ? draft.nodes[parentId]?.children ?? draft.pages.find(page => page.id === parentId)?.children
      : draft.pages.find(page => page.id === editor.state.page)?.children
    if (!list) throw new Error('Image layer parent no longer exists')
    const index = list.indexOf(id)
    if (index < 0) throw new Error('Image layer parent changed')
    const sibling = cloneValue(mask)
    const wrapper = cloneValue(group)
    wrapper.transform = cloneValue(image.transform)
    draft.nodes[sibling.id] = sibling
    draft.nodes[wrapper.id] = wrapper
    list.splice(index, 1, wrapper.id)
    if (parentId && isSlotHost(draft, parentId)) {
      replaceSlotRoots(draft, parentId, [id], [wrapper.id])
    }
    const rebase = parentRebaseMatrix([1, 0, 0, 1, 0, 0], wrapper.transform)
    image.transform = [1, 0, 0, 1, 0, 0]
    if (rebase) rebaseNodeAnimations(draft, [image.id], rebase)
    delete image.constraints
    delete image.sizing
    delete image.repeat
    if (image.bindings && transferred.length) {
      for (const [path] of transferred) delete image.bindings[path]
      if (!Object.keys(image.bindings).length) delete image.bindings
    }
    image.mask = false
    delete image.maskType
    delete image.maskChain
    if (draft.schemaVersion < 4) draft.schemaVersion = 4
    if (group.repeat && draft.schemaVersion < 15) draft.schemaVersion = 15
  }, [group.id])
  return result.status === 'committed'
}
