import { inverse, scene, worldMatrix, type ParentMap } from './geometry'
import type { DesignDocument, DesignNode } from './model'
import { prototypeFrameView } from './prototype'
import { PROTOTYPE_SCROLL_BEHAVIOR_KEY } from './prototype-presentation'
import { readSketchNodeBinding } from './sketch-node-bindings'

/** Viewport position of a sticky edge, in the scrolling frame's space.
 * Before `natural`, the layer scrolls with the content. Between `natural` and
 * `max`, it pins to the viewport edge. Past `max`, the parent bottom pushes it out. */
export function computeStickyScreenTop(natural: number, max: number, scroll: number): number {
  const limit = Math.max(natural, max)
  return Math.max(natural - scroll, Math.min(0, limit - scroll))
}

/** Translation that puts a layer at its sticky viewport position when the
 * camera itself does not scroll. */
export function stickyCameraDelta(natural: number, max: number, scroll: number): number {
  return computeStickyScreenTop(natural, max, scroll) - natural
}

export type StickyLayer = {
  id: string
  naturalX: number
  naturalY: number
  maxX: number
  maxY: number
  descendantIds: Set<string>
}

export type StickySplit = {
  main: DesignDocument
  sticky: DesignDocument
  pageId: string
  layers: StickyLayer[]
  ids: Set<string>
  /** Parent links for the isolated sticky document; reused across scroll frames. */
  parents: ParentMap
}

/** One extra surface for every sticky subtree. Ancestors keep their transforms
 * and lose their paint so the scrolling frame shows through. */
export function prototypeStickySplit(doc: DesignDocument, baseMain: DesignDocument, root: string): StickySplit | null {
  if (!doc.nodes[root]) return null
  const stickyRoots: string[] = []
  const visit = (id: string) => {
    const node = doc.nodes[id]
    if (!node || node.visible === false) return
    if (node.fixedToViewport === true) return
    if (node.stickyScroll === true || readSketchNodeBinding(doc, node, PROTOTYPE_SCROLL_BEHAVIOR_KEY) === 'sticky') {
      stickyRoots.push(id)
      return
    }
    if (node.kind === 'frame' && node.prototypeOverflow && node.prototypeOverflow !== 'none' && id !== root) return
    node.children.forEach(visit)
  }
  doc.nodes[root].children.forEach(visit)
  if (!stickyRoots.length) return null
  const base = prototypeFrameView(doc, root, true)
  const entries = scene(doc, base.pageId)
  const entryMap = new Map(entries.map(entry => [entry.id, entry]))
  const parents: ParentMap = new Map(entries.map(entry => [entry.id, entry.parent]))
  const rootEntry = entryMap.get(root)
  if (!rootEntry) return null
  const mainNodes = { ...baseMain.nodes }
  const layers: StickyLayer[] = []
  const allIds = new Set<string>()
  const pinned = new Set<string>()
  for (const topId of stickyRoots) {
    const entry = entryMap.get(topId)
    if (!entry) continue
    const subtree = new Set<string>()
    const collect = (id: string) => {
      subtree.add(id)
      allIds.add(id)
      pinned.add(id)
      doc.nodes[id]?.children.forEach(collect)
    }
    collect(topId)
    const parent = entryMap.get(entry.parent)
    const naturalX = entry.bounds.x - rootEntry.bounds.x
    const naturalY = entry.bounds.y - rootEntry.bounds.y
    const maxX = parent && entry.parent !== root
      ? Math.max(naturalX, parent.bounds.x + parent.bounds.width - rootEntry.bounds.x - entry.bounds.width)
      : Number.POSITIVE_INFINITY
    const maxY = parent && entry.parent !== root
      ? Math.max(naturalY, parent.bounds.y + parent.bounds.height - rootEntry.bounds.y - entry.bounds.height)
      : Number.POSITIVE_INFINITY
    layers.push({ id: topId, naturalX, naturalY, maxX, maxY, descendantIds: subtree })
    mainNodes[topId] = { ...mainNodes[topId], visible: false }
  }
  if (!layers.length) return null
  const keep = new Set(pinned)
  for (const layer of layers) {
    let parent = entryMap.get(layer.id)?.parent
    while (parent) {
      keep.add(parent)
      parent = entryMap.get(parent)?.parent
    }
  }
  const freezeAutoLayout = (nodes: Record<string, DesignNode>) => {
    for (const id of Object.keys(nodes)) {
      const node = nodes[id]
      if (!node) continue
      const hasLayout = !!node.layout
      const hasNonTextHug = node.kind !== 'text' && (node.sizing?.width === 'hug' || node.sizing?.height === 'hug')
      if (!hasLayout && !hasNonTextHug) continue
      const copy: DesignNode = { ...node }
      if (hasLayout) delete copy.layout
      if (hasNonTextHug && copy.sizing) {
        copy.sizing = {
          ...copy.sizing,
          width: copy.sizing.width === 'hug' ? 'fixed' : copy.sizing.width,
          height: copy.sizing.height === 'hug' ? 'fixed' : copy.sizing.height,
        }
      }
      nodes[id] = copy
    }
  }
  const stickyNodes = { ...base.document.nodes }
  for (const id of Object.keys(stickyNodes)) {
    if (!keep.has(id)) stickyNodes[id] = { ...stickyNodes[id], visible: false }
    else if (!pinned.has(id)) stickyNodes[id] = { ...stickyNodes[id], fills: [], strokes: [], effects: [], clip: false }
  }
  freezeAutoLayout(mainNodes)
  freezeAutoLayout(stickyNodes)
  const pages = base.document.pages.map(page => page.id === base.pageId ? { ...page, background: 'color(srgb 0 0 0 / 0)' } : page)
  return {
    main: { ...baseMain, nodes: mainNodes },
    sticky: { ...base.document, nodes: stickyNodes, pages },
    pageId: base.pageId,
    layers,
    ids: allIds,
    parents,
  }
}

export function offsetStickyDocument(split: StickySplit, scrollX: number, scrollY: number, axes: { x: boolean; y: boolean }): DesignDocument {
  const deltas: Array<{ layer: StickyLayer; worldDx: number; worldDy: number }> = []
  for (const layer of split.layers) {
    const worldDx = axes.x ? stickyCameraDelta(layer.naturalX, layer.maxX, scrollX) : 0
    const worldDy = axes.y ? stickyCameraDelta(layer.naturalY, layer.maxY, scrollY) : 0
    if (worldDx || worldDy) deltas.push({ layer, worldDx, worldDy })
  }
  if (!deltas.length) return split.sticky
  const nodes = { ...split.sticky.nodes }
  const parents = split.parents
  for (const { layer, worldDx, worldDy } of deltas) {
    const node = nodes[layer.id]
    if (!node) continue
    // Sticky camera deltas are world-space. The transform translation is
    // parent-local, so a scaleY=2 ancestor must not move it twice as far.
    const parentId = parents.get(layer.id)
    let localDx = worldDx
    let localDy = worldDy
    if (parentId && split.sticky.nodes[parentId]) {
      try {
        const inverseParent = inverse(worldMatrix(split.sticky, parentId, parents))
        localDx = inverseParent[0] * worldDx + inverseParent[2] * worldDy
        localDy = inverseParent[1] * worldDx + inverseParent[3] * worldDy
      } catch {
        // A singular ancestor cannot place content; leave the authored delta.
      }
    }
    const transform = node.transform.slice() as DesignNode['transform']
    transform[4] += localDx
    transform[5] += localDy
    nodes[layer.id] = { ...node, transform }
  }
  return { ...split.sticky, nodes }
}
