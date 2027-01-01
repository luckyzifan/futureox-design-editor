import { apply, bounds, boxPoints, inverse, multiply, translate, type SceneEntry } from './geometry'
import { selectionLocalBounds, selectionParentBounds } from './canvas-view'
import { sketchViewport } from './sketch-prototype-viewport'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { clamp } from './shared/format-helpers'
import type { DesignDocument, DesignNode, Matrix, Point } from './model'
import { PROTOTYPE_SCROLL_BEHAVIOR_KEY } from './prototype-presentation'
import { stickyCameraDelta } from './prototype-sticky'

type Offsets = Record<string, Point>
export type NestedPrototypeViewport = { width: number; height: number }
export type NestedPrototypeRange = {
  offset: Point; max: Point; horizontal: boolean; vertical: boolean
  /** Visible viewport size in the frame's local design coordinates. */
  width: number; height: number; viewport?: NestedPrototypeViewport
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
  ancestors: string[]
}
type NestedFixed = {
  id: string
  parentMatrix: Matrix
  box: { x: number; y: number; width: number; height: number }
  ancestors: string[]
}

function isStickyNode(doc: DesignDocument, node: DesignNode) {
  return node.stickyScroll === true ||
    readSketchNodeBinding(doc, node, PROTOTYPE_SCROLL_BEHAVIOR_KEY) === 'sticky'
}

function safeInverse(matrix: Matrix): Matrix | undefined {
  const det = matrix[0] * matrix[3] - matrix[1] * matrix[2]
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-12) return undefined
  try {
    const inv = inverse(matrix)
    return inv.every(Number.isFinite) ? inv : undefined
  } catch (error) {
    void error
    return undefined
  }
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
  const resizedY = Math.abs(viewHeight - frameHeight) > 1e-9
  const resizedX = Math.abs(viewWidth - frameWidth) > 1e-9
  let dy = 0
  let targetHeight: number | undefined
  if (vertical === 'scale') {
    if (frameHeight > 0) {
      const ratio = viewHeight / frameHeight
      dy = area.top * (ratio - 1)
      targetHeight = rect.height * ratio
    }
  } else if (vertical === 'end') {
    if (resizedY || area.bottom > view.bottom) dy = view.bottom - bottomMargin - area.bottom
  } else if (vertical === 'start') {
    if (viewHeight < frameHeight && area.top < view.top) dy = view.top + topMargin - area.top
  } else if (vertical === 'center') {
    if (resizedY || area.top < view.top || area.bottom > view.bottom)
      dy = view.top + (view.bottom - view.top) / 2 - (area.top + area.bottom) / 2
  } else if (vertical === 'stretch') {
    if (resizedY) {
      dy = view.top + topMargin - area.top
      targetHeight = Math.max(1, view.bottom - bottomMargin - (view.top + topMargin))
    }
  } else if (area.bottom <= view.top) dy = view.top - area.top
  else if (area.top >= view.bottom) dy = view.bottom - bottomMargin - area.bottom
  let dx = 0
  let targetWidth: number | undefined
  if (horizontal === 'scale') {
    if (frameWidth > 0) {
      const ratio = viewWidth / frameWidth
      dx = area.left * (ratio - 1)
      targetWidth = rect.width * ratio
    }
  } else if (horizontal === 'end') {
    if (resizedX || area.right > view.right) dx = view.right - rightMargin - area.right
  } else if (horizontal === 'start') {
    if (viewWidth < frameWidth && area.left < view.left) dx = view.left + leftMargin - area.left
  } else if (horizontal === 'center') {
    if (resizedX || area.left < view.left || area.right > view.right)
      dx = view.left + (view.right - view.left) / 2 - (area.left + area.right) / 2
  } else if (horizontal === 'stretch') {
    if (resizedX) {
      dx = view.left + leftMargin - area.left
      targetWidth = Math.max(1, view.right - rightMargin - (view.left + leftMargin))
    }
  } else if (area.right <= view.left) dx = view.left - area.left
  else if (area.left >= view.right) dx = view.right - rightMargin - area.right
  return { dx, dy, targetWidth, targetHeight }
}

function customViewport(doc: DesignDocument, layer: DesignNode) {
  if (layer.kind !== 'frame' || !layer.prototypeOverflow || layer.prototypeOverflow === 'none') return
  const size = sketchViewport(doc, layer)
  if (size) return { width: size.width, height: size.height }
}

// Groups derive their bounds from their children. Exclude all fixedToViewport
// descendants at every depth so pinned layers inside mixed groups never expand
// the scroll range with phantom blank space.
function scrollingContentBounds(
  doc: DesignDocument,
  id: string,
  seen: Set<string>,
  sketch: boolean,
): { x: number; y: number; width: number; height: number } | undefined {
  if (seen.has(id)) return undefined
  const layer = doc.nodes[id]
  if (!layer || !layer.visible || layer.fixedToViewport) return undefined
  if (layer.kind !== 'group' || layer.booleanOperation) {
    // The parent scrolls past the clipped child, including through groups.
    const size = sketch ? customViewport(doc, layer) : undefined
    const b = size
      ? bounds(boxPoints({ x: 0, y: 0, ...size }).map(point => apply(layer.transform, point)))
      : selectionParentBounds(doc, id)
    return [b.x, b.y, b.width, b.height].every(Number.isFinite) ? b : undefined
  }
  seen.add(id)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let found = false
  for (const childId of layer.children) {
    const childBox = scrollingContentBounds(doc, childId, seen, sketch)
    if (!childBox) continue
    for (const point of boxPoints(childBox)) {
      const mapped = apply(layer.transform, point)
      if (!Number.isFinite(mapped.x) || !Number.isFinite(mapped.y)) continue
      if (mapped.x < minX) minX = mapped.x
      if (mapped.y < minY) minY = mapped.y
      if (mapped.x > maxX) maxX = mapped.x
      if (mapped.y > maxY) maxY = mapped.y
      found = true
    }
  }
  seen.delete(id)
  return found ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : undefined
}

function projectedNodeBounds(doc: DesignDocument, node: DesignNode, matrix: Matrix) {
  const local = node.kind === 'group'
    ? selectionLocalBounds(doc, node.id)
    : { x: 0, y: 0, width: node.width, height: node.height }
  return bounds(boxPoints(local).map(point => apply(matrix, point)))
}

/** Sticky layers inside a nested scrolling viewport pin to that viewport's
 * own clip instead of the root screen's sticky surface. */
function collectNestedStickies(doc: DesignDocument, root: DesignNode): NestedSticky[] {
  const stickies: NestedSticky[] = []
  const localBounds = (node: DesignNode, matrix: Matrix) => projectedNodeBounds(doc, node, matrix)
  const collectDescendants = (node: DesignNode, target: Set<string>) => {
    if (target.has(node.id)) return
    target.add(node.id)
    for (const childId of node.children) {
      const child = doc.nodes[childId]
      if (child) collectDescendants(child, target)
    }
  }
  const seen = new Set<string>([root.id])
  const visit = (id: string, parentMatrix: Matrix, parentBounds: ReturnType<typeof bounds> | undefined, direct: boolean, ancestors: string[]) => {
    if (seen.has(id)) return
    seen.add(id)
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
        ancestors,
      })
      return
    }
    if (node.kind === 'frame' && node.prototypeOverflow && node.prototypeOverflow !== 'none') return
    const box = localBounds(node, matrix)
    const nextAncestors = [...ancestors, id]
    for (const childId of node.children) visit(childId, matrix, box, false, nextAncestors)
  }
  for (const childId of root.children) visit(childId, [1, 0, 0, 1, 0, 0], undefined, true, [])
  return stickies
}

/** Non-direct `fixedToViewport` descendants inside non-fixed groups/containers
 * of a scrollable frame/overlay must counter-shift against the scroll offset
 * and honor viewport pinning just like direct fixed children. */
function collectNestedFixed(doc: DesignDocument, root: DesignNode): NestedFixed[] {
  const fixed: NestedFixed[] = []
  const localBounds = (node: DesignNode, matrix: Matrix) => projectedNodeBounds(doc, node, matrix)
  const seen = new Set<string>([root.id])
  const visit = (id: string, parentMatrix: Matrix, ancestors: string[]) => {
    if (seen.has(id)) return
    seen.add(id)
    const node = doc.nodes[id]
    if (!node || node.visible === false) return
    const matrix = multiply(parentMatrix, node.transform)
    if (node.fixedToViewport === true) {
      fixed.push({ id, parentMatrix, box: localBounds(node, matrix), ancestors })
      return
    }
    if (node.kind === 'frame' && node.prototypeOverflow && node.prototypeOverflow !== 'none') return
    const nextAncestors = [...ancestors, id]
    for (const childId of node.children) visit(childId, matrix, nextAncestors)
  }
  for (const childId of root.children) {
    if (seen.has(childId)) continue
    seen.add(childId)
    const child = doc.nodes[childId]
    if (!child || child.visible === false || child.fixedToViewport === true) continue
    if (child.kind === 'frame' && child.prototypeOverflow && child.prototypeOverflow !== 'none') continue
    const matrix = child.transform
    for (const grandChildId of child.children) visit(grandChildId, matrix, [childId])
  }
  return fixed
}

function freezeProjectedLayout(node: DesignNode): DesignNode {
  const next = { ...node }
  delete next.layout
  if (next.kind !== 'text' && next.sizing) {
    const { width, height } = next.sizing
    if (width === 'hug' || height === 'hug') {
      next.sizing = {
        ...next.sizing,
        width: width === 'hug' ? 'fixed' : width,
        height: height === 'hug' ? 'fixed' : height,
      }
    }
  }
  return next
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
  sketch = false,
) {
  let nodes = doc.nodes
  const ranges = new Map<string, Range>()
  const visited = new Set<string>()
  const validViewport = viewport &&
    Number.isFinite(viewport.width) && viewport.width > 0 &&
    Number.isFinite(viewport.height) && viewport.height > 0
    ? viewport
    : undefined
  function visit(id: string) {
    if (visited.has(id)) return
    visited.add(id)
    const frame = nodes[id]
    if (!frame?.visible) return
    const custom = sketch && id !== root ? customViewport(doc, frame) : undefined
    const resized = !!custom && (custom.width !== frame.width || custom.height !== frame.height)
    const mode = frame.prototypeOverflow
    if (frame.kind === 'frame' && mode && mode !== 'none') {
      const override = includeRoot && id === root ? validViewport : custom
      const frameWidth = Number.isFinite(frame.width) && frame.width > 0 ? frame.width : 0.01
      const frameHeight = Number.isFinite(frame.height) && frame.height > 0 ? frame.height : 0.01
      const viewWidth = Math.max(0.01, override?.width ?? frameWidth)
      const viewHeight = Math.max(0.01, override?.height ?? frameHeight)
      const max = {
        x: override && mode !== 'vertical' ? Math.max(0, frameWidth - viewWidth) : 0,
        y: override && mode !== 'horizontal' ? Math.max(0, frameHeight - viewHeight) : 0,
      }
      const padding = frame.layout && frame.layout.mode !== 'none' ? frame.layout.padding : undefined
      for (const child of frame.children) {
        const layer = doc.nodes[child]
        if (!layer) continue
        const rect = scrollingContentBounds(doc, child, new Set<string>([id]), sketch)
        if (!rect) continue
        const inset = layer.sizing?.absolute ? undefined : padding
        if (mode !== 'vertical') max.x = Math.max(max.x, rect.x + rect.width + (inset?.[1] ?? 0) - viewWidth)
        if (mode !== 'horizontal') max.y = Math.max(max.y, rect.y + rect.height + (inset?.[2] ?? 0) - viewHeight)
      }
      const rawOffset = offsets[id]
      const rawX = rawOffset && Number.isFinite(rawOffset.x) ? rawOffset.x : 0
      const rawY = rawOffset && Number.isFinite(rawOffset.y) ? rawOffset.y : 0
      const offset = { x: clamp(rawX, 0, max.x), y: clamp(rawY, 0, max.y) }
      const horizontal = mode !== 'vertical'
      const vertical = mode !== 'horizontal'
      ranges.set(id, { max, offset, horizontal, vertical, width: viewWidth, height: viewHeight, ...(override ? { viewport: override } : {}) })
      const shifted = new Map<string, DesignNode>()
      for (const child of frame.children) {
        const layer = nodes[child]
        if (!layer) continue
        if (layer.fixedToViewport) {
          const { dx, dy, targetWidth, targetHeight } = pinFixedChild(layer, selectionParentBounds(doc, child), frame.width, frame.height, viewWidth, viewHeight)
          const axisAligned = layer.kind !== 'group' && Math.abs(layer.transform[1]) < 1e-9 && Math.abs(layer.transform[2]) < 1e-9
          const scaleX = Math.abs(layer.transform[0])
          const scaleY = Math.abs(layer.transform[3])
          const nextWidth = targetWidth !== undefined && axisAligned && scaleX > 1e-9 ? targetWidth / scaleX : undefined
          const nextHeight = targetHeight !== undefined && axisAligned && scaleY > 1e-9 ? targetHeight / scaleY : undefined
          const resizedWidth = nextWidth !== undefined && Math.abs(nextWidth - layer.width) > 1e-9
          const resizedHeight = nextHeight !== undefined && Math.abs(nextHeight - layer.height) > 1e-9
          if (dx || dy || resizedWidth || resizedHeight) {
            const transform = layer.transform.slice() as DesignNode['transform']
            transform[4] += dx
            transform[5] += dy
            const nextLayer: DesignNode = {
              ...layer,
              transform,
              ...(resizedWidth ? { width: nextWidth } : {}),
              ...(resizedHeight ? { height: nextHeight } : {}),
            }
            if ((resizedWidth || resizedHeight) && nextLayer.sizing) {
              const nextSizing = { ...nextLayer.sizing }
              if (resizedWidth && nextSizing.width === 'hug') nextSizing.width = 'fixed'
              if (resizedHeight && nextSizing.height === 'hug') nextSizing.height = 'fixed'
              nextLayer.sizing = nextSizing
            }
            shifted.set(child, nextLayer)
          }
          continue
        }
        if (offset.x || offset.y) shifted.set(child, {
          ...layer, transform: multiply(translate(-offset.x, -offset.y), layer.transform),
        })
      }
      const stickies = collectNestedStickies(doc, frame)
      const freezeAncestors = new Set<string>()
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
        } catch (error) {
          void error
          localDx = 0
          localDy = 0
        }
        if (!localDx && !localDy) return []
        for (const ancId of sticky.ancestors) freezeAncestors.add(ancId)
        return [{ id: sticky.id, localDx, localDy }]
      })
      const nestedFixed = collectNestedFixed(doc, frame)
      type ProjectedDelta = { id: string; localDx: number; localDy: number; width?: number; height?: number }
      const nestedFixedDeltas: ProjectedDelta[] = nestedFixed.flatMap(item => {
        const layer = doc.nodes[item.id]
        if (!layer) return []
        const { dx: pinDx, dy: pinDy, targetWidth, targetHeight } = pinFixedChild(layer, item.box, frame.width, frame.height, viewWidth, viewHeight)
        const dx = offset.x + pinDx
        const dy = offset.y + pinDy
        const worldMat = multiply(item.parentMatrix, layer.transform)
        const axisAligned = layer.kind !== 'group' && Math.abs(worldMat[1]) < 1e-9 && Math.abs(worldMat[2]) < 1e-9
        const scaleX = Math.abs(worldMat[0])
        const scaleY = Math.abs(worldMat[3])
        const nextWidth = targetWidth !== undefined && axisAligned && scaleX > 1e-9 ? targetWidth / scaleX : undefined
        const nextHeight = targetHeight !== undefined && axisAligned && scaleY > 1e-9 ? targetHeight / scaleY : undefined
        const resizedWidth = nextWidth !== undefined && Math.abs(nextWidth - layer.width) > 1e-9
        const resizedHeight = nextHeight !== undefined && Math.abs(nextHeight - layer.height) > 1e-9
        if (!dx && !dy && !resizedWidth && !resizedHeight) return []
        let localDx = dx
        let localDy = dy
        if (dx || dy) {
          try {
            const inv = inverse(item.parentMatrix)
            localDx = inv[0] * dx + inv[2] * dy
            localDy = inv[1] * dx + inv[3] * dy
          } catch (error) {
            void error
            localDx = 0
            localDy = 0
          }
        }
        if (!localDx && !localDy && !resizedWidth && !resizedHeight) return []
        for (const ancId of item.ancestors) freezeAncestors.add(ancId)
        return [{
          id: item.id,
          localDx,
          localDy,
          ...(resizedWidth ? { width: nextWidth } : {}),
          ...(resizedHeight ? { height: nextHeight } : {}),
        }]
      })
      const displaced = resized || !!(shifted.size || offset.x || offset.y || stickyDeltas.length || nestedFixedDeltas.length)
      if (!frame.clip || displaced) {
        if (nodes === doc.nodes) nodes = { ...nodes }
        // The host clips the root. Nested viewports must clip the pixels
        // in the projected document as well as the hit regions in ranges.
        const clipped = { ...frame, ...custom, clip: true }
        nodes[id] = displaced ? freezeProjectedLayout(clipped) : clipped
        for (const [child, node] of shifted) nodes[child] = node
        for (const ancId of freezeAncestors) {
          const anc = nodes[ancId]
          if (anc && (anc.layout || (anc.kind !== 'text' && (anc.sizing?.width === 'hug' || anc.sizing?.height === 'hug')))) {
            nodes[ancId] = freezeProjectedLayout(anc)
          }
        }
        for (const delta of [...stickyDeltas, ...nestedFixedDeltas] as ProjectedDelta[]) {
          const layer = nodes[delta.id]
          if (!layer) continue
          const transform = layer.transform.slice() as Matrix
          transform[4] += delta.localDx
          transform[5] += delta.localDy
          const resizedWidth = delta.width !== undefined
          const resizedHeight = delta.height !== undefined
          const nextLayer: DesignNode = {
            ...layer,
            transform,
            ...(resizedWidth ? { width: delta.width } : {}),
            ...(resizedHeight ? { height: delta.height } : {}),
          }
          if ((resizedWidth || resizedHeight) && nextLayer.sizing) {
            const nextSizing = { ...nextLayer.sizing }
            if (resizedWidth && nextSizing.width === 'hug') nextSizing.width = 'fixed'
            if (resizedHeight && nextSizing.height === 'hug') nextSizing.height = 'fixed'
            nextLayer.sizing = nextSizing
          }
          nodes[delta.id] = nextLayer
        }
      }
    }
    return visitChildren(frame) || resized
  }
  function visitChildren(frame: DesignNode): boolean {
    let resized = false
    for (const child of frame.children) if (visit(child)) resized = true
    // Keep the kernel's solved sibling positions when the presentation
    // viewport is smaller or larger than its slot in an auto layout.
    if (resized && (frame.layout || frame.sizing?.width === 'hug' || frame.sizing?.height === 'hug'))
      nodes[frame.id] = freezeProjectedLayout(nodes[frame.id])
    return resized
  }
  if (enabled) {
    if (includeRoot) visit(root)
    else if (doc.nodes[root]) visitChildren(doc.nodes[root])
  }
  return { doc: nodes === doc.nodes ? doc : { ...doc, nodes }, root, ranges }
}

type View = ReturnType<typeof nestedPrototypeView>

/** Let a wheel or touch gesture bubble outward once the inner frame has
 * reached its edge. Convert screen deltas to the local axes of each layer. */
export function nestedPrototypeScroll(view: View, entries: readonly SceneEntry[], point: Point, delta: Point, offsets: Offsets) {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y) ||
      !Number.isFinite(delta.x) || !Number.isFinite(delta.y)) {
    return undefined
  }
  const table = new Map(entries.map(entry => [entry.id, entry]))
  const inside = (entry: SceneEntry | undefined) => {
    if (!entry) return false
    const layer = view.doc.nodes[entry.id]
    if (!layer) return false
    const inv = safeInverse(entry.matrix)
    if (!inv) return false
    const p = apply(inv, point)
    const range = view.ranges.get(entry.id)
    const width = range?.viewport?.width ?? range?.width ?? layer.width, height = range?.viewport?.height ?? range?.height ?? layer.height
    return p.x >= 0 && p.y >= 0 && p.x <= width && p.y <= height
  }
  let parentChain: readonly string[] | undefined
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index], range = view.ranges.get(entry.id)
    if (!range || parentChain && !parentChain.includes(entry.id) || !inside(entry)) continue
    const rootIndex = entry.ancestors.indexOf(view.root)
    const start = rootIndex >= 0 && view.ranges.has(view.root) ? rootIndex : rootIndex + 1
    const ancestors = entry.id === view.root ? [] : entry.ancestors.slice(start)
    if (ancestors.some(id => view.doc.nodes[id]?.clip && !inside(table.get(id)))) continue
    const inv = safeInverse(entry.matrix)
    if (!inv) continue
    parentChain = ancestors
    const rawDx = inv[0] * delta.x + inv[2] * delta.y
    const rawDy = inv[1] * delta.x + inv[3] * delta.y
    if (!Number.isFinite(rawDx) || !Number.isFinite(rawDy)) continue
    const mode = view.doc.nodes[entry.id].prototypeOverflow
    // A mostly vertical trackpad gesture with a 1px horizontal component must
    // not be swallowed by a horizontal-only carousel (and vice versa); let the
    // event bubble to the main page scroll instead.
    if (mode === 'horizontal' && Math.abs(rawDy) > Math.abs(rawDx)) continue
    if (mode === 'vertical' && Math.abs(rawDx) > Math.abs(rawDy)) continue
    const dx = mode === 'vertical' ? 0 : rawDx
    const dy = mode === 'horizontal' ? 0 : rawDy
    const rawOld = offsets[entry.id] ?? range.offset
    const oldX = rawOld && Number.isFinite(rawOld.x) ? clamp(rawOld.x, 0, range.max.x) : 0
    const oldY = rawOld && Number.isFinite(rawOld.y) ? clamp(rawOld.y, 0, range.max.y) : 0
    const x = clamp(oldX + dx, 0, range.max.x)
    const y = clamp(oldY + dy, 0, range.max.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    if (x !== oldX || y !== oldY) return { id: entry.id, x, y }
    // A scroll area that actually overflows on the requested axis consumes the
    // gesture at its edge: continuing to wheel inside a vertical list must not
    // scroll the parent screen. Non-overflowing containers and cross-axis wheel
    // deltas (e.g. vertical wheel over a horizontal-only carousel) pass through.
    if ((range.horizontal && range.max.x > 0 && dx !== 0) || (range.vertical && range.max.y > 0 && dy !== 0))
      return { id: entry.id, x, y }
  }
}

/** World and transformed hotspots must use the same ancestor clip boxes. */
export function prototypeClipBox(
  doc: DesignDocument, id: string,
  range?: { width?: number; height?: number; viewport?: NestedPrototypeViewport },
) {
  const layer = doc.nodes[id]
  if (!range && !layer?.clip) return
  const size = range?.viewport ?? layer
  if (!size) return
  return { width: range?.width ?? size.width, height: range?.height ?? size.height }
}

/** Intersect the hit rectangle with every nested viewport in world space,
 * including rotated and reflected frames, then project into button space. */
export function nestedPrototypeClip(view: View, table: ReadonlyMap<string, SceneEntry>, entry: SceneEntry, zoom: number) {
  if (!Number.isFinite(zoom) || zoom <= 0) return 'inset(100%)'
  if (!Number.isFinite(entry.bounds.x) || !Number.isFinite(entry.bounds.y)) return 'inset(100%)'
  let polygon: Point[] | undefined
  for (const id of entry.ancestors) {
    const range = prototypeClipBox(view.doc, id, view.ranges.get(id))
    if (!range) continue
    if (!Number.isFinite(range.width) || !Number.isFinite(range.height)) return 'inset(100%)'
    const ancestor = table.get(id)
    if (!ancestor) return 'inset(100%)'
    const matrix = safeInverse(ancestor.matrix)
    if (!matrix) return 'inset(100%)'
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
  if (!polygon) return undefined
  if (!polygon.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))) return 'inset(100%)'
  return 'polygon(' + polygon.map(p =>
    (p.x - entry.bounds.x) * zoom + 'px ' + (p.y - entry.bounds.y) * zoom + 'px').join(',') + ')'
}
