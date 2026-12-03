import { selectionParentBounds } from './canvas-view'
import { allParents, unionBounds, type ParentMap } from './geometry'
import { frameCropPatches } from './selection-properties'
import type { Bounds, DesignDocument, DesignNode } from './model'

/** Sketch 2026.4 Section placement. These rules apply to Sketch editing
 * actions only. Switching layout never normalizes authored Figma containers. */
export const SKETCH_SECTION_PADDING = 50

export function canNestSketchRoots(parent: DesignNode | undefined, roots: readonly DesignNode[]) {
  if (!parent) return true
  if (parent.componentSet) return roots.every(node => !!node.component)
  return parent.kind === 'section' || roots.every(node => node.kind !== 'section')
}

export function canChangeSketchContainer(doc: DesignDocument, node: DesignNode, parent: DesignNode | undefined,
  target: 'section' | 'frame' | 'group' | 'graphic') {
  if (!['section', 'frame', 'group'].includes(node.kind) || node.locked || node.component ||
      node.componentSet || node.instance || node.instanceOrigin || node.booleanOperation) return false
  if (target === 'section') return !parent || parent.kind === 'section' && !parent.componentSet
  return !node.children.some(id => doc.nodes[id]?.kind === 'section')
}

const right = (box: Bounds) => box.x + box.width
const bottom = (box: Bounds) => box.y + box.height

/** Tile new roots as a unit. Parent-local measurements preserve rotations
 * and the spacing within the pasted selection. Rebase constraint references
 * so increasing a section's bounds cannot stretch its existing contents. */
export function tileSketchSection(doc: DesignDocument, id: string, additions: readonly string[], parents?: ParentMap) {
  const section = doc.nodes[id]
  if (!additions.length || section?.kind !== 'section' || section.layout && section.layout.mode !== 'none') return
  const added = new Set(additions)
  const boxes = section.children.filter(child => !added.has(child)).map(child => selectionParentBounds(doc, child))
  const incoming = unionBounds(additions.map(child => selectionParentBounds(doc, child)))
  const previous = boxes.length ? unionBounds(boxes) : undefined
  let x = SKETCH_SECTION_PADDING, y = SKETCH_SECTION_PADDING
  if (previous) {
    boxes.sort((a, b) => right(b) - right(a))
    const last = boxes[0], prior = boxes.find(box => box !== last && right(box) <= last.x)
    x = right(last) + (prior ? last.x - right(prior) : SKETCH_SECTION_PADDING)
    y = last.y
  }
  for (const child of additions) {
    const n = doc.nodes[child]
    n.transform[4] = x + (n.transform[4] - incoming.x)
    n.transform[5] = y + (n.transform[5] - incoming.y)
  }
  // Preserve trailing padding and grow through nested freeform sections.
  let outer: DesignNode | undefined = section, old = previous
  while (outer?.kind === 'section' && (!outer.layout || outer.layout.mode === 'none')) {
    const content = unionBounds(outer.children.map(child => selectionParentBounds(doc, child)))
    const width = Math.max(outer.width, right(content) + (old ? Math.max(0, outer.width - right(old)) : SKETCH_SECTION_PADDING))
    const height = Math.max(outer.height, bottom(content) + (old ? Math.max(0, outer.height - bottom(old)) : SKETCH_SECTION_PADDING))
    if (width === outer.width && height === outer.height) break
    parents ??= allParents(doc)
    const parent: DesignNode | undefined = doc.nodes[parents.get(outer.id) || '']
    old = parent?.kind === 'section' ? unionBounds(parent.children.map(child => selectionParentBounds(doc, child))) : undefined
    const patches = frameCropPatches(doc, outer.id, { width, height })
    for (const [key, patch] of Object.entries(patches)) Object.assign(doc.nodes[key], patch)
    outer = parent
  }
}
