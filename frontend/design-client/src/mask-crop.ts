import type { DesignDocument } from './model'

export type MaskCrop = { maskId: string }

/** Siblings in front of a mask are cropped by it until a chain break.
 * Storage order is back-to-front. The layer list reverses that, so the
 * cropped siblings sit above the mask and carry the upward crop mark. */
export function maskCropBySibling(doc: DesignDocument): Map<string, MaskCrop> {
  const result = new Map<string, MaskCrop>()
  const visit = (children: readonly string[]) => {
    let maskId: string | undefined
    for (const id of children) {
      const node = doc.nodes[id]
      if (!node) continue
      if (node.mask) maskId = id
      else if (node.maskChain === 'break') maskId = undefined
      else if (maskId) result.set(id, { maskId })
      if (node.children.length) visit(node.children)
    }
  }
  for (const page of doc.pages) visit(page.children)
  return result
}
