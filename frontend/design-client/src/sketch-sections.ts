import { isSketchHotspot } from './sketch-hotspot'
import { dormantVariantSet, variantOwner } from './sketch-variants'
import type { Editor } from './engine'
import { screenToWorld, type CanvasCamera } from './canvas-camera'
import { interactivePath } from './selection-hierarchy'
import { selectionParentBounds } from './canvas-view'
import { allParents, apply, boxPoints, inverse, worldMatrix, unionBounds, type ParentMap } from './geometry'
import { frameCropPatches } from './selection-properties'
import type { Bounds, DesignDocument, DesignNode } from './model'

/** Sketch 2026.4 Section placement. These rules apply to Sketch editing
 * actions only. Switching layout never normalizes authored Figma containers. */
export const SKETCH_SECTION_PADDING = 50

export function canNestSketchRoots(parent: DesignNode | undefined, roots: readonly DesignNode[]) {
  if (!parent) return true
  if (parent.componentSet) return roots.every(node =>
    !!node.component || (node.kind === 'section' && !node.componentSet && !node.instance))
  return parent.kind === 'section' || roots.every(node => node.kind !== 'section')
}

export function canChangeSketchContainer(doc: DesignDocument, node: DesignNode, parent: DesignNode | undefined,
  target: 'section' | 'frame' | 'group' | 'graphic') {
  if (!['section', 'frame', 'group'].includes(node.kind) || node.locked || node.component ||
      node.componentSet || node.instance || node.instanceOrigin || node.booleanOperation ||
      isSketchHotspot(doc, node)) return false
  if (target === 'section') return !parent || parent.kind === 'section' && !parent.componentSet
  return !node.children.some(id => doc.nodes[id]?.kind === 'section')
}

const right = (box: Bounds) => box.x + box.width
const bottom = (box: Bounds) => box.y + box.height

/** Freeform growth is an explicit geometry edit. Drop only bindings on
 * axes that actually grow so the next materialization cannot shrink them back. */
export function growSketchSection(doc: DesignDocument, section: DesignNode, width: number, height: number) {
  const bindings = section.bindings
  if (bindings && (width !== section.width || height !== section.height)) {
    const next = { ...bindings }
    if (width !== section.width) delete next.width
    if (height !== section.height) delete next.height
    if (Object.keys(next).length) section.bindings = next
    else delete section.bindings
  }
  const patches = frameCropPatches(doc, section.id, { width, height })
  for (const [id, patch] of Object.entries(patches)) Object.assign(doc.nodes[id], patch)
}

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
    growSketchSection(doc, outer, width, height)
    outer = parent
  }
}

/** Tile copied roots under their source freeform Sections in one unit per
 * Section. In-place/stepping policy stays with the caller. */
export function tilePastedSketchSections(
  doc: DesignDocument,
  created: readonly string[],
  plan: readonly { parent: string }[],
) {
  const grouped = new Map<string, string[]>()
  for (const [i, id] of created.entries()) {
    const parent = plan[i]?.parent
    if (!parent || doc.nodes[parent]?.kind !== 'section') continue
    const additions = grouped.get(parent)
    if (additions) additions.push(id)
    else grouped.set(parent, [id])
  }
  for (const [id, additions] of grouped) tileSketchSection(doc, id, additions)
}

export function sketchSectionCoversViewport(doc: DesignDocument, id: string, parents: ParentMap,
  view: CanvasCamera, size: { width: number; height: number }) {
  const section = doc.nodes[id]
  if (section?.kind !== 'section' || size.width <= 0 || size.height <= 0) return false
  const toLocal = inverse(worldMatrix(doc, id, parents))
  return boxPoints({ x: 0, y: 0, ...size }).every(corner => {
    const point = apply(toLocal, screenToWorld(view, corner))
    return point.x >= 0 && point.y >= 0 && point.x <= section.width && point.y <= section.height
  })
}

/** Templates use the closest editable section shared by the selection.
 * Without a selection only a section covering the entire viewport qualifies. */
export function sketchTemplateSection(editor: Editor): string | undefined {
  const { doc, page, selection, view } = editor.state, parents = editor.parentMap()
  const path = (id: string) => interactivePath(doc, page, id, false, parents)
    .filter(id => doc.nodes[id].kind === 'section' && !doc.nodes[id].componentSet &&
      !dormantVariantSet(doc,doc.nodes[id]) && !variantOwner(doc,id,parents))
  if (selection.length) {
    const paths = selection.map(path)
    return paths[0].reverse().find(id => paths.every(ids => ids.includes(id)))
  }
  const host = globalThis.document?.querySelector<HTMLElement>('[data-testid="canvas"]')
  if (!host) return
  const size = { width: host.clientWidth, height: host.clientHeight }
  const roots = doc.pages.find(item => item.id === page)!.children
  const covering = (ids: string[]): string | undefined => {
    for (let i = ids.length - 1; i >= 0; i--) {
      const node = doc.nodes[ids[i]]
      if (node.kind !== 'section' || node.locked || !node.visible || node.componentSet || dormantVariantSet(doc,node)) continue
      const inner = covering(node.children)
      if (inner) return inner
      if (sketchSectionCoversViewport(doc, node.id, parents, view, size)) return node.id
    }
  }
  return covering(roots)
}
