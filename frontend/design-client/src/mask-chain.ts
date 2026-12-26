import type { DesignDocument, DesignNode } from './model'

export type SiblingMaskOwner = { mask: DesignNode; maskAt: number; self: boolean }

/** An active sibling mask: visible, or a hidden Sketch shape/outline mask
 * that still clips (engine click picking rule). */
export const activeSiblingMask = (n: DesignNode | undefined): boolean =>
  !!n?.mask && (n.visible || n.maskType === 'shape')

function siblingChildren(doc: DesignDocument, parentId: string): string[] | undefined {
  const parent = doc.nodes[parentId]
  if (parent) return parent.children
  return doc.pages.find(page => page.id === parentId)?.children
}

/** The sibling mask that currently clips `id`, mirroring the engine's click
 * picking and the rendered mask chain: the nearest active mask below the
 * layer, stopping at `Ignore Underlying Mask` breaks. Page roots count as
 * containers, so page-level masks resolve too. `self` marks a layer that is
 * itself an active mask. */
export function owningSiblingMask(doc: DesignDocument, parentId: string | undefined, id: string): SiblingMaskOwner | undefined {
  const node = doc.nodes[id]
  if (!node || node.maskChain === 'break') return undefined
  const parent = parentId ? doc.nodes[parentId] : undefined
  if (parent?.booleanOperation) return undefined
  const children = parentId ? siblingChildren(doc, parentId) : undefined
  const at = children?.indexOf(id) ?? -1
  if (!children || at < 0) return undefined
  if (activeSiblingMask(node)) return { mask: node, maskAt: at, self: true }
  for (let i = at - 1; i >= 0; i--) {
    const sibling = doc.nodes[children[i]]
    if (!sibling) continue
    if (activeSiblingMask(sibling)) return { mask: sibling, maskAt: i, self: false }
    if (sibling.maskChain === 'break') break
  }
  return undefined
}

/** Whether any active sibling mask lives in this container. Group marquee
 * recursion uses this to test children individually instead of trusting the
 * group's overflow bounds; hidden shape masks count. */
export function hasActiveMaskChild(doc: DesignDocument, n: DesignNode): boolean {
  if (n.booleanOperation) return false
  return n.children.some(childId => activeSiblingMask(doc.nodes[childId]))
}
