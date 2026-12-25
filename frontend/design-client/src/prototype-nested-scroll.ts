import { apply, boxPoints, inverse, multiply, translate, type SceneEntry } from './geometry'
import { selectionParentBounds } from './canvas-view'
import { clamp } from './shared/format-helpers'
import type { DesignDocument, Point } from './model'

type Offsets = Record<string, Point>
type Viewport = { width: number; height: number }
type Range = { offset: Point; max: Point; horizontal: boolean; vertical: boolean; viewport?: Viewport }

/** A preview-only projection of the kernel's solved layout. Scroll affects
 * both the displayed document and its hit regions, never the authored file. */
export function nestedPrototypeView(doc: DesignDocument, root: string, offsets: Offsets, enabled: boolean, includeRoot = false, rootViewport?: Viewport) {
  let nodes = doc.nodes
  const ranges = new Map<string, Range>()
  function visit(id: string) {
    const frame = nodes[id]
    if (!frame?.visible) return
    const mode = frame.prototypeOverflow
    if (frame.kind === 'frame' && mode && mode !== 'none') {
      const viewport = id === root ? rootViewport : undefined
      const width = viewport?.width ?? frame.width, height = viewport?.height ?? frame.height
      const max = {
        x: viewport && mode !== 'vertical' ? Math.max(0, frame.width - width) : 0,
        y: viewport && mode !== 'horizontal' ? Math.max(0, frame.height - height) : 0,
      }
      const padding = frame.layout && frame.layout.mode !== 'none' ? frame.layout.padding : undefined
      for (const child of frame.children) {
        const layer = doc.nodes[child]
        if (!layer.visible || layer.fixedToViewport) continue
        const rect = selectionParentBounds(doc, child)
        if (mode !== 'vertical') max.x = Math.max(max.x, rect.x + rect.width + (padding?.[1] ?? 0) - width)
        if (mode !== 'horizontal') max.y = Math.max(max.y, rect.y + rect.height + (padding?.[2] ?? 0) - height)
      }
      const offset = { x: clamp(offsets[id]?.x || 0, 0, max.x), y: clamp(offsets[id]?.y || 0, 0, max.y) }
      ranges.set(id, { max, offset, horizontal: mode !== 'vertical', vertical: mode !== 'horizontal', ...(viewport ? { viewport } : {}) })
      if (!frame.clip || offset.x || offset.y) {
        if (nodes === doc.nodes) nodes = { ...nodes }
        nodes[id] = { ...frame, clip: true }
        if (offset.x || offset.y) {
          // Keep solved child positions including fixed items during playback.
          // Normalize non-text Hug sizing to Fixed so the projected document stays valid.
          delete nodes[id].layout
          if (nodes[id].kind !== 'text' && nodes[id].sizing) {
            const { width, height } = nodes[id].sizing
            if (width === 'hug' || height === 'hug') {
              nodes[id].sizing = {
                ...nodes[id].sizing,
                width: width === 'hug' ? 'fixed' : width,
                height: height === 'hug' ? 'fixed' : height,
              }
            }
          }
          for (const child of frame.children) {
            const layer = nodes[child]
            if (!layer.fixedToViewport) nodes[child] = {
              ...layer, transform: multiply(translate(-offset.x, -offset.y), layer.transform),
            }
          }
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
    const viewport = view.ranges.get(entry.id)?.viewport ?? layer
    return p.x >= 0 && p.y >= 0 && p.x <= viewport.width && p.y <= viewport.height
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
    if (!view.ranges.has(id)) continue
    const frame = view.ranges.get(id)?.viewport ?? view.doc.nodes[id], matrix = inverse(table.get(id)!.matrix)
    polygon ??= boxPoints(entry.bounds)
    for (const distance of [
      (p: Point) => p.x, (p: Point) => frame.width - p.x,
      (p: Point) => p.y, (p: Point) => frame.height - p.y,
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
