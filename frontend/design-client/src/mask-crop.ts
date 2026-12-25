import { projectedNode } from './immutable-document'
import type { DesignDocument, DesignNode } from './model'

export type MaskCrop = { maskId: string }

export function isActiveSiblingMask(node: DesignNode | undefined): boolean {
  return !!node && node.mask && (node.maskType === 'shape' || node.visible || !!node.sketchFade?.enabled)
}

export function startsExplicitMaskChain(node: DesignNode | undefined): boolean {
  return !!node && node.mask && (
    node.maskType === 'shape' ||
    ((node.visible || !!node.sketchFade?.enabled) && node.maskChain !== undefined)
  )
}

function needsMaskIntervalsAt(
  nodeAt: (id: string) => DesignNode | undefined,
  ids: readonly string[],
  isPage: boolean,
): boolean {
  let firstActive = false
  for (let index = 0; index < ids.length; index++) {
    const node = nodeAt(ids[index])
    if (!node) continue
    if (startsExplicitMaskChain(node)) return true
    if (isActiveSiblingMask(node)) {
      if (isPage || index > 0) return true
      firstActive = true
    } else if (firstActive && index > 0 && node.maskChain === 'break') {
      return true
    }
  }
  return false
}

export function needsMaskIntervals(
  nodes: Readonly<Record<string, DesignNode>>,
  ids: readonly string[],
  isPage: boolean,
): boolean {
  return needsMaskIntervalsAt(id => nodes[id], ids, isPage)
}

export function needsMaskIntervalsInDocument(
  document: DesignDocument,
  ids: readonly string[],
  isPage: boolean,
): boolean {
  return needsMaskIntervalsAt(id => projectedNode(document, id), ids, isPage)
}

export function documentNeedsMaskIntervals(doc: DesignDocument): boolean {
  if (doc.pages.some(page => needsMaskIntervalsInDocument(doc, page.children, true))) return true
  for (const node of Object.values(doc.nodes)) {
    if (!node.booleanOperation && needsMaskIntervalsInDocument(doc, node.children, false)) return true
  }
  return false
}

/** Siblings in front of a mask are cropped by it until a chain break.
 * Storage order is back-to-front. The layer list reverses that, so the
 * cropped siblings sit above the mask and carry the upward crop mark. */
export function maskCropBySibling(doc: DesignDocument, pageId?: string): Map<string, MaskCrop> {
  const result = new Map<string, MaskCrop>()
  const visit = (children: readonly string[]) => {
    let maskId: string | undefined
    for (const id of children) {
      const node = projectedNode(doc, id)
      if (!node) continue
      if (isActiveSiblingMask(node)) maskId = id
      else if (node.maskChain === 'break') maskId = undefined
      else if (maskId) result.set(id, { maskId })
      if (node.children.length && !node.booleanOperation) visit(node.children)
    }
  }
  if (pageId !== undefined) {
    const page = doc.pages.find(p => p.id === pageId)
    if (page) visit(page.children)
    return result
  }
  for (const page of doc.pages) visit(page.children)
  return result
}
