import { apply, boxPoints, inverse, multiply, translate, type SceneEntry } from './geometry'
import { selectionParentBounds } from './canvas-view'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { clamp } from './shared/format-helpers'
import type { DesignDocument, DesignNode, Point } from './model'

type Offsets = Record<string, Point>
export type NestedPrototypeViewport = { width: number; height: number }
export type NestedPrototypeRange = {
  offset: Point; max: Point; horizontal: boolean; vertical: boolean
  /** Visible viewport size in the frame's local design coordinates. */
  width: number; height: number
}
type Range = NestedPrototypeRange

function stickyScroll(doc: DesignDocument, layer: DesignNode) {
  return layer.stickyScroll === true || readSketchNodeBinding(doc, layer, 'prototypeScrollBehavior') === 'sticky'
}

/** Same top/leading sticky curve used by the main scroll surface. */
function stickyScreenTop(natural: number, max: number, scroll: number) {
  const limit = Math.max(natural, max)
  return Math.max(natural - scroll, Math.min(0, limit - scroll))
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
  let nodes = doc.nodes
  const ranges = new Map<string, Range>()
  function visit(id: string) {
    const frame = nodes[id]
    if (!frame?.visible) return
    const mode = frame.prototypeOverflow
    if (frame.kind === 'frame' && mode && mode !== 'none') {
      const override = includeRoot && id === root ? viewport : undefined
      const viewWidth = Math.max(0.01, override?.width ?? frame.width)
      const viewHeight = Math.max(0.01, override?.height ?? frame.height)
      const max = { x: 0, y: 0 }
      const padding = frame.layout && frame.layout.mode !== 'none' ? frame.layout.padding : undefined
      for (const child of frame.children) {
        const layer = doc.nodes[child]
        if (!layer.visible || layer.fixedToViewport) continue
        const rect = selectionParentBounds(doc, child)
        if (mode !== 'vertical') max.x = Math.max(max.x, rect.x + rect.width + (padding?.[1] ?? 0) - viewWidth)
        if (mode !== 'horizontal') max.y = Math.max(max.y, rect.y + rect.height + (padding?.[2] ?? 0) - viewHeight)
      }
      const offset = { x: clamp(offsets[id]?.x || 0, 0, max.x), y: clamp(offsets[id]?.y || 0, 0, max.y) }
      ranges.set(id, { max, offset, horizontal: mode !== 'vertical', vertical: mode !== 'horizontal',
        width: viewWidth, height: viewHeight })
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
        if (stickyScroll(doc, layer)) {
          const rect = selectionParentBounds(doc, child)
          const dx = mode !== 'vertical' && offset.x ? stickyScreenTop(rect.x, Number.POSITIVE_INFINITY, offset.x) - rect.x : -offset.x
          const dy = mode !== 'horizontal' && offset.y ? stickyScreenTop(rect.y, Number.POSITIVE_INFINITY, offset.y) - rect.y : -offset.y
          if (dx || dy) {
            const transform = multiply(translate(dx, dy), layer.transform)
            if (transform.some((value, index) => value !== layer.transform[index])) shifted.set(child, { ...layer, transform })
          }
          continue
        }
        if (offset.x || offset.y) shifted.set(child, {
          ...layer, transform: multiply(translate(-offset.x, -offset.y), layer.transform),
        })
      }
      if (!frame.clip || shifted.size || offset.x || offset.y) {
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
    const range = view.ranges.get(entry.id)
    const width = range?.width ?? layer.width, height = range?.height ?? layer.height
    return p.x >= 0 && p.y >= 0 && p.x <= width && p.y <= height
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
    const range = view.ranges.get(id)
    if (!range) continue
    const matrix = inverse(table.get(id)!.matrix)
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
