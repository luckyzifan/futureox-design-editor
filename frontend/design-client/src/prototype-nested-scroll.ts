import { apply, bounds, boxPoints, inverse, multiply, translate, type SceneEntry } from './geometry'
import { selectionParentBounds } from './canvas-view'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { clamp } from './shared/format-helpers'
import type { DesignDocument, DesignNode, Matrix, Point } from './model'
import { PROTOTYPE_SCROLL_BEHAVIOR_KEY } from './prototype-presentation'
import { stickyCameraDelta } from './prototype-sticky'

type Offsets = Record<string, Point>
<<<<<<< HEAD
export type NestedPrototypeViewport = { width: number; height: number }
export type NestedPrototypeRange = {
  offset: Point; max: Point; horizontal: boolean; vertical: boolean
  /** Visible viewport size in the frame's local design coordinates. */
  width: number; height: number
}
type Range = NestedPrototypeRange
type NestedSticky = {
  id: string
  parentMatrix: Matrix
  naturalX: number
  naturalY: number
  maxX: number
  maxY: number
  descendantIds: Set<string>
}

function isStickyNode(doc: DesignDocument, node: DesignNode) {
  return node.stickyScroll === true ||
    readSketchNodeBinding(doc, node, PROTOTYPE_SCROLL_BEHAVIOR_KEY) === 'sticky'
}

/** Pin a fixed child back onto the viewport edge its authored margins name.
 * Local coordinates match the scrolling frame's authored geometry. */
function pinFixedChild(layer: DesignNode, rect: { x: number; y: number; width: number; height: number }, frameWidth: number, frameHeight: number, viewWidth: number, viewHeight: number) {
  const area = { left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height }
  const authored = { left: 0, top: 0, right: frameWidth, bottom: frameHeight }
  const view = { left: 0, top: 0, right: viewWidth, bottom: viewHeight }
  const bottomMargin = Math.max(0, authored.bottom - area.bottom)
  const topMargin = Math.max(0, area.top - authored.top)
  const rightMargin = Math.max(0, authored.right - area.right)
  const leftMargin = Math.max(0, area.left - authored.left)
  const vertical = layer.constraints?.vertical
  const horizontal = layer.constraints?.horizontal
  let dy = 0
  if (vertical === 'end' && area.bottom > view.bottom) dy = view.bottom - bottomMargin - area.bottom
  else if (vertical === 'start' && area.top < view.top) dy = view.top + topMargin - area.top
  else if (vertical === 'center' && (area.top < view.top || area.bottom > view.bottom))
    dy = view.top + (view.bottom - view.top) / 2 - (area.top + area.bottom) / 2
  else if (area.bottom <= view.top) dy = view.top - area.top
  else if (area.top >= view.bottom) dy = view.bottom - bottomMargin - area.bottom
  let dx = 0
  if (horizontal === 'end' && area.right > view.right) dx = view.right - rightMargin - area.right
  else if (horizontal === 'start' && area.left < view.left) dx = view.left + leftMargin - area.left
  else if (horizontal === 'center' && (area.left < view.left || area.right > view.right))
    dx = view.left + (view.right - view.left) / 2 - (area.left + area.right) / 2
  else if (area.right <= view.left) dx = view.left - area.left
  else if (area.left >= view.right) dx = view.right - rightMargin - area.right
  return { dx, dy }
}

/** Sticky layers inside a nested scrolling viewport pin to that viewport's
 * own clip instead of the root screen's sticky surface. */
function collectNestedStickies(doc: DesignDocument, root: DesignNode): NestedSticky[] {
  const stickies: NestedSticky[] = []
  const localBounds = (node: DesignNode, matrix: Matrix) =>
    bounds(boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map(point => apply(matrix, point)))
  const collectDescendants = (node: DesignNode, target: Set<string>) => {
    target.add(node.id)
    for (const childId of node.children) {
      const child = doc.nodes[childId]
      if (child) collectDescendants(child, target)
    }
  }
  const visit = (id: string, parentMatrix: Matrix, parentBounds: ReturnType<typeof bounds> | undefined, direct: boolean) => {
    const node = doc.nodes[id]
    if (!node || node.visible === false || node.fixedToViewport === true) return
    const matrix = multiply(parentMatrix, node.transform)
    if (isStickyNode(doc, node)) {
      const box = localBounds(node, matrix)
      const descendantIds = new Set<string>()
      collectDescendants(node, descendantIds)
      stickies.push({
        id,
        parentMatrix,
        naturalX: box.x,
        naturalY: box.y,
        maxX: parentBounds && !direct ? Math.max(box.x, parentBounds.x + parentBounds.width - box.width) : Number.POSITIVE_INFINITY,
        maxY: parentBounds && !direct ? Math.max(box.y, parentBounds.y + parentBounds.height - box.height) : Number.POSITIVE_INFINITY,
        descendantIds,
      })
      return
    }
    if (node.kind === 'frame' && node.prototypeOverflow && node.prototypeOverflow !== 'none') return
    const box = localBounds(node, matrix)
    for (const childId of node.children) visit(childId, matrix, box, false)
  }
  for (const childId of root.children) visit(childId, [1, 0, 0, 1, 0, 0], undefined, true)
  return stickies
}

/** A preview-only projection of the kernel's solved layout. Scroll affects
 * both the displayed document and its hit regions, never the authored file.
 * `viewport` overrides the root frame's presentation viewport (Sketch Custom
 * Viewport) without changing authored frame geometry. */
export function nestedPrototypeView(
  doc: DesignDocument,
  root: string,
  offsets: Offsets,
  enabled: boolean,
  includeRoot = false,
  viewport?: NestedPrototypeViewport,
) {
=======
type Viewport = { width: number; height: number }
type Range = { offset: Point; max: Point; horizontal: boolean; vertical: boolean; viewport?: Viewport }

/** A preview-only projection of the kernel's solved layout. Scroll affects
 * both the displayed document and its hit regions, never the authored file. */
export function nestedPrototypeView(doc: DesignDocument, root: string, offsets: Offsets, enabled: boolean, includeRoot = false, rootViewport?: Viewport) {
>>>>>>> origin/pr-6530
  let nodes = doc.nodes
  const ranges = new Map<string, Range>()
  function visit(id: string) {
    const frame = nodes[id]
    if (!frame?.visible) return
    const mode = frame.prototypeOverflow
    if (frame.kind === 'frame' && mode && mode !== 'none') {
<<<<<<< HEAD
      const override = includeRoot && id === root ? viewport : undefined
      const viewWidth = Math.max(0.01, override?.width ?? frame.width)
      const viewHeight = Math.max(0.01, override?.height ?? frame.height)
      const max = { x: 0, y: 0 }
=======
      const viewport = id === root ? rootViewport : undefined
      const width = viewport?.width ?? frame.width, height = viewport?.height ?? frame.height
      const max = {
        x: viewport && mode !== 'vertical' ? Math.max(0, frame.width - width) : 0,
        y: viewport && mode !== 'horizontal' ? Math.max(0, frame.height - height) : 0,
      }
>>>>>>> origin/pr-6530
      const padding = frame.layout && frame.layout.mode !== 'none' ? frame.layout.padding : undefined
      for (const child of frame.children) {
        const layer = doc.nodes[child]
        if (!layer.visible || layer.fixedToViewport) continue
        const rect = selectionParentBounds(doc, child)
<<<<<<< HEAD
        if (mode !== 'vertical') max.x = Math.max(max.x, rect.x + rect.width + (padding?.[1] ?? 0) - viewWidth)
        if (mode !== 'horizontal') max.y = Math.max(max.y, rect.y + rect.height + (padding?.[2] ?? 0) - viewHeight)
      }
      const offset = { x: clamp(offsets[id]?.x || 0, 0, max.x), y: clamp(offsets[id]?.y || 0, 0, max.y) }
      const horizontal = mode !== 'vertical'
      const vertical = mode !== 'horizontal'
      ranges.set(id, { max, offset, horizontal, vertical, width: viewWidth, height: viewHeight })
      const shifted = new Map<string, DesignNode>()
      for (const child of frame.children) {
        const layer = nodes[child]
        if (!layer) continue
        if (layer.fixedToViewport) {
          const { dx, dy } = pinFixedChild(layer, selectionParentBounds(doc, child), frame.width, frame.height, viewWidth, viewHeight)
          if (dx || dy) {
            const transform = layer.transform.slice() as DesignNode['transform']
            transform[4] += dx
            transform[5] += dy
            shifted.set(child, { ...layer, transform })
          }
          continue
        }
        if (offset.x || offset.y) shifted.set(child, {
          ...layer, transform: multiply(translate(-offset.x, -offset.y), layer.transform),
        })
      }
      const stickies = collectNestedStickies(doc, frame)
      const stickyDeltas = stickies.flatMap(sticky => {
        const dx = horizontal ? stickyCameraDelta(sticky.naturalX, sticky.maxX, offset.x) + offset.x : 0
        const dy = vertical ? stickyCameraDelta(sticky.naturalY, sticky.maxY, offset.y) + offset.y : 0
        if (!dx && !dy) return []
        let localDx = dx
        let localDy = dy
        try {
          const inv = inverse(sticky.parentMatrix)
          localDx = inv[0] * dx + inv[2] * dy
          localDy = inv[1] * dx + inv[3] * dy
        } catch {
          localDx = 0
          localDy = 0
        }
        return localDx || localDy ? [{ id: sticky.id, localDx, localDy }] : []
      })
      if (!frame.clip || shifted.size || offset.x || offset.y || stickyDeltas.length) {
=======
        if (mode !== 'vertical') max.x = Math.max(max.x, rect.x + rect.width + (padding?.[1] ?? 0) - width)
        if (mode !== 'horizontal') max.y = Math.max(max.y, rect.y + rect.height + (padding?.[2] ?? 0) - height)
      }
      const offset = { x: clamp(offsets[id]?.x || 0, 0, max.x), y: clamp(offsets[id]?.y || 0, 0, max.y) }
      ranges.set(id, { max, offset, horizontal: mode !== 'vertical', vertical: mode !== 'horizontal', ...(viewport ? { viewport } : {}) })
      if (!frame.clip || offset.x || offset.y) {
>>>>>>> origin/pr-6530
        if (nodes === doc.nodes) nodes = { ...nodes }
        if (!frame.clip || offset.x || offset.y) {
          const nextFrame = { ...frame, clip: true }
          nodes[id] = nextFrame
          if (offset.x || offset.y) {
            // Keep solved child positions including fixed items during playback.
            // Normalize non-text Hug sizing to Fixed so the projected document stays valid.
            delete nextFrame.layout
            if (nextFrame.kind !== 'text' && nextFrame.sizing) {
              const { width, height } = nextFrame.sizing
              if (width === 'hug' || height === 'hug') {
                nextFrame.sizing = {
                  ...nextFrame.sizing,
                  width: width === 'hug' ? 'fixed' : width,
                  height: height === 'hug' ? 'fixed' : height,
                }
              }
            }
          }
        }
        for (const [child, node] of shifted) nodes[child] = node
        for (const delta of stickyDeltas) {
          const layer = nodes[delta.id]
          if (!layer) continue
          const transform = layer.transform.slice() as Matrix
          transform[4] += delta.localDx
          transform[5] += delta.localDy
          nodes[delta.id] = { ...layer, transform }
        }
      }
    }
    frame.children.forEach(visit)
  }
  if (enabled) {
    if (includeRoot) visit(root)
    else doc.nodes[root]?.children.forEach(visit)
  }
  return { doc: nodes === doc.nodes ? doc : { ...doc, nodes }, root, ranges }
}

type View = ReturnType<typeof nestedPrototypeView>

/** Let a wheel or touch gesture bubble outward once the inner frame has
 * reached its edge. Convert screen deltas to the local axes of each layer. */
export function nestedPrototypeScroll(view: View, entries: readonly SceneEntry[], point: Point, delta: Point, offsets: Offsets) {
  const table = new Map(entries.map(entry => [entry.id, entry]))
  const inside = (entry: SceneEntry) => {
    const layer = view.doc.nodes[entry.id], p = apply(inverse(entry.matrix), point)
<<<<<<< HEAD
    const range = view.ranges.get(entry.id)
    const width = range?.width ?? layer.width, height = range?.height ?? layer.height
    return p.x >= 0 && p.y >= 0 && p.x <= width && p.y <= height
=======
    const viewport = view.ranges.get(entry.id)?.viewport ?? layer
    return p.x >= 0 && p.y >= 0 && p.x <= viewport.width && p.y <= viewport.height
>>>>>>> origin/pr-6530
  }
  let parentChain: readonly string[] | undefined
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index], range = view.ranges.get(entry.id)
    if (!range || parentChain && !parentChain.includes(entry.id) || !inside(entry)) continue
    const ancestors = entry.id === view.root ? [] : entry.ancestors.slice(entry.ancestors.indexOf(view.root) + 1)
    if (ancestors.some(id => view.doc.nodes[id].clip && !inside(table.get(id)!))) continue
    parentChain = ancestors
    const inv = inverse(entry.matrix)
    const rawDx = inv[0] * delta.x + inv[2] * delta.y
    const rawDy = inv[1] * delta.x + inv[3] * delta.y
    const mode = view.doc.nodes[entry.id].prototypeOverflow
    // A mostly vertical trackpad gesture with a 1px horizontal component must
    // not be swallowed by a horizontal-only carousel (and vice versa); let the
    // event bubble to the main page scroll instead.
    if (mode === 'horizontal' && Math.abs(rawDy) > Math.abs(rawDx)) continue
    if (mode === 'vertical' && Math.abs(rawDx) > Math.abs(rawDy)) continue
    const dx = mode === 'vertical' ? 0 : rawDx
    const dy = mode === 'horizontal' ? 0 : rawDy
    const old = offsets[entry.id] ?? range.offset
    const x = clamp(old.x + dx, 0, range.max.x)
    const y = clamp(old.y + dy, 0, range.max.y)
    if (x !== old.x || y !== old.y) return { id: entry.id, x, y }
    // A scroll area that owns the requested axis also consumes the gesture at
    // its edge: continuing to wheel inside a vertical list must not scroll the
    // parent screen. Cross-axis wheel deltas (e.g. vertical wheel over a
    // horizontal-only carousel) still pass through to an ancestor.
    if ((range.horizontal && dx !== 0) || (range.vertical && dy !== 0))
      return { id: entry.id, x, y }
  }
}

/** Intersect the hit rectangle with every nested viewport in world space,
 * including rotated and reflected frames, then project into button space. */
export function nestedPrototypeClip(view: View, table: ReadonlyMap<string, SceneEntry>, entry: SceneEntry, zoom: number) {
  let polygon: Point[] | undefined
  for (const id of entry.ancestors) {
<<<<<<< HEAD
    const range = view.ranges.get(id)
    if (!range) continue
    const matrix = inverse(table.get(id)!.matrix)
=======
    if (!view.ranges.has(id)) continue
    const frame = view.ranges.get(id)?.viewport ?? view.doc.nodes[id], matrix = inverse(table.get(id)!.matrix)
>>>>>>> origin/pr-6530
    polygon ??= boxPoints(entry.bounds)
    for (const distance of [
      (p: Point) => p.x, (p: Point) => range.width - p.x,
      (p: Point) => p.y, (p: Point) => range.height - p.y,
    ]) {
      const kept: Point[] = []
      for (let i = 0; i < polygon.length; i++) {
        const a = polygon[i], b = polygon[(i + 1) % polygon.length]
        const da = distance(apply(matrix, a)), db = distance(apply(matrix, b))
        if (da >= 0) kept.push(a)
        if ((da >= 0) !== (db >= 0)) {
          const t = da / (da - db)
          kept.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
        }
      }
      polygon = kept
      if (!polygon.length) return 'inset(100%)'
    }
  }
  return polygon && 'polygon(' + polygon.map(p =>
    (p.x - entry.bounds.x) * zoom + 'px ' + (p.y - entry.bounds.y) * zoom + 'px').join(',') + ')'
}
