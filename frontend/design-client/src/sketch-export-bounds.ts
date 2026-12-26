import {
  apply,
  bounds as pointBounds,
  boxPoints,
  intersectBounds,
  multiply,
  scene,
  tryInverse,
  unionBounds,
  worldMatrix,
  type SceneEntry,
} from './geometry'
import {
  clippedSiblingBounds,
  outwardDocumentEdge,
  sketchSiblingClip,
  type ExportTarget,
} from './export-metadata'
import { figReceipt } from './fig-document'
import { kernelStrokeContours } from './kernel/picking'
import { isActiveSiblingMask } from './mask-crop'
import { container, type Bounds, type DesignDocument, type DesignNode, type Matrix, type Point } from './model'
import { snapshotParents } from './page-edit-scope'
import { individualStrokeWeights } from './stroke-profile'

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]
const MIN_VISIBLE_STRIP_AREA = 1 / 255

function allowsSketchExportProfile(doc: DesignDocument): boolean {
  const profile = doc.rasterProfile
  if (profile === 'figmaSoftware') return false
  if (profile === 'figma' && !doc.colorManagement) return false
  return true
}

/** True when the document carries Sketch archive metadata (imported from
 * `.sketch`, analytic or managed fine coverage — including Display P3 `.sketch`
 * documents — and not a Figma document). */
export function isSketchExportDocument(doc: DesignDocument): boolean {
  if (!allowsSketchExportProfile(doc)) return false
  if (figReceipt(doc)?.source === 'figma') return false
  const containers = doc.designSystem?.sketchContainers
  if (!containers) return false
  for (const key in containers) {
    if (key !== 'nodeMetadata' && key !== 'figDocument') return true
  }
  return false
}

export function shouldClipSketchAncestors(doc: DesignDocument, target: ExportTarget): boolean {
  if (target.kind !== 'selection') return false
  if (target.clipAncestors === false) return false
  if (target.clipAncestors === true) return true
  return isSketchExportDocument(doc)
}

function isClippingAncestorNode(node: DesignNode | undefined): node is DesignNode {
  return !!node && node.clip === true && !node.mask && (node.kind === 'frame' || node.kind === 'section')
}

function hasVisibleStroke(node: DesignNode): boolean {
  return node.strokes.some(
    s => s.visible && s.paint.visible && (individualStrokeWeights(node, s)?.some(w => w > 0) ?? s.width > 0),
  )
}

function hasVisibleEffect(node: DesignNode): boolean {
  return node.effects.some(e => e.visible)
}

type RootInk = (doc: DesignDocument, entry: SceneEntry, cache?: Map<string, Bounds>,
  byId?: ReadonlyMap<string, SceneEntry>) => Bounds

function outwardBox(box: Bounds, scale: number): Bounds {
  const x = outwardDocumentEdge(box.x * scale, 'floor')
  const y = outwardDocumentEdge(box.y * scale, 'floor')
  const w = outwardDocumentEdge((box.x + box.width) * scale, 'ceil') - x
  const h = outwardDocumentEdge((box.y + box.height) * scale, 'ceil') - y
  return w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h)
    ? { x: x / scale, y: y / scale, width: w / scale, height: h / scale } : box
}

function localLeafHull(node: DesignNode): Bounds | undefined {
  if (node.children.length || node.network || node.vectorGeometry || node.vectorBrush ||
      node.dynamicStroke || node.arc || node.spatial || node.repeat || node.pathOffset ||
      (node.kind !== 'rectangle' && node.kind !== 'ellipse') || hasVisibleEffect(node)) return
  let left = 0, top = 0, right = node.width, bottom = node.height
  if (hasVisibleStroke(node)) {
    const contours = kernelStrokeContours(node)
    for (const [index, stroke] of node.strokes.entries()) {
      if (!stroke.visible || !stroke.paint.visible) continue
      const paths = contours[index]
      if (!paths?.length) return
      for (const path of paths) for (const point of path) {
        left = Math.min(left, point.x); right = Math.max(right, point.x)
        top = Math.min(top, point.y); bottom = Math.max(bottom, point.y)
      }
    }
  }
  return { x: left, y: top, width: right - left, height: bottom - top }
}

// For a plain ellipse clipped by convex frame boxes, extrema occur at a
// surviving axis extremum, a clip corner, or a clip edge/circle crossing.
// Work on the unit circle to handle skew, rotation, and negative determinants.
function ellipseIntersection(node: DesignNode, matrix: Matrix, poly: Point[]): Point[] {
  const inv = tryInverse(matrix)
  const rx = node.width / 2, ry = node.height / 2
  if (!inv || !(rx > 0 && ry > 0)) return poly
  const clip = poly.map(point => {
    const p = apply(inv, point)
    return { x: p.x / rx - 1, y: p.y / ry - 1 }
  })
  const hits: Point[] = []
  const add = (x: number, y: number) => hits.push(apply(matrix, { x: (x + 1) * rx, y: (y + 1) * ry }))
  const extrema: Point[] = []
  for (const axis of [0, 1]) {
    const u = matrix[axis] * rx, v = matrix[axis + 2] * ry
    const length = Math.hypot(u, v)
    if (!(length > 0)) return poly
    extrema.push({ x: u / length, y: v / length }, { x: -u / length, y: -v / length })
  }
  for (let i = 0; i < clip.length; i++) {
    const a = clip[i], b = clip[(i + 1) % clip.length]
    const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy
    if (a.x * a.x + a.y * a.y <= 1 + 1e-12) add(a.x, a.y)
    if (len2 === 0) continue
    const dot = a.x * dx + a.y * dy, cross = a.x * dy - a.y * dx
    const disc = len2 - cross * cross
    if (disc < -1e-12 * len2) continue
    const root = Math.sqrt(Math.max(0, disc))
    for (const t of [(-dot - root) / len2, (-dot + root) / len2]) {
      if (t >= 0 && t <= 1) add(a.x + t * dx, a.y + t * dy)
    }
  }
  for (const point of extrema) {
    let positive = false, negative = false
    for (let i = 0; i < clip.length; i++) {
      const a = clip[i], b = clip[(i + 1) % clip.length]
      const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x)
      positive ||= cross > 1e-10
      negative ||= cross < -1e-10
    }
    if (!positive || !negative) add(point.x, point.y)
  }
  return hits
}

function clipPolygonHalfPlane(
  polygon: readonly Point[],
  inside: (p: Point) => boolean,
  intersect: (a: Point, b: Point) => Point,
): Point[] {
  if (polygon.length === 0) return []
  const output: Point[] = []
  let prev = polygon[polygon.length - 1]
  let prevIn = inside(prev)
  for (const curr of polygon) {
    const currIn = inside(curr)
    if (currIn) {
      if (!prevIn) output.push(intersect(prev, curr))
      output.push(curr)
    } else if (prevIn) {
      output.push(intersect(prev, curr))
    }
    prev = curr
    prevIn = currIn
  }
  return output
}

function clipPolygonToRect(
  polygon: readonly Point[],
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): Point[] {
  let poly = clipPolygonHalfPlane(
    polygon,
    p => p.x >= x0,
    (a, b) => {
      const dx = b.x - a.x
      const t = Math.abs(dx) > 1e-12 ? (x0 - a.x) / dx : 0
      return { x: x0, y: a.y + (b.y - a.y) * t }
    },
  )
  poly = clipPolygonHalfPlane(
    poly,
    p => p.x <= x1,
    (a, b) => {
      const dx = b.x - a.x
      const t = Math.abs(dx) > 1e-12 ? (x1 - a.x) / dx : 0
      return { x: x1, y: a.y + (b.y - a.y) * t }
    },
  )
  poly = clipPolygonHalfPlane(
    poly,
    p => p.y >= y0,
    (a, b) => {
      const dy = b.y - a.y
      const t = Math.abs(dy) > 1e-12 ? (y0 - a.y) / dy : 0
      return { x: a.x + (b.x - a.x) * t, y: y0 }
    },
  )
  return clipPolygonHalfPlane(
    poly,
    p => p.y <= y1,
    (a, b) => {
      const dy = b.y - a.y
      const t = Math.abs(dy) > 1e-12 ? (y1 - a.y) / dy : 0
      return { x: a.x + (b.x - a.x) * t, y: y1 }
    },
  )
}

function polygonArea(poly: readonly Point[]): number {
  if (poly.length < 3) return 0
  let sum = 0
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    sum += a.x * b.y - b.x * a.y
  }
  return Math.abs(sum) * 0.5
}

/** Clip standalone selection bounds by any clipping ancestor frame/section in
 * Sketch documents (#6732). Uses exact polygon clipping for rotated leaf boxes
 * so clipped-away corners never pad the exported width or height. */
export function sketchClippedSelectionBounds(
  doc: DesignDocument,
  pageId: string,
  target: ExportTarget,
  rawBounds: Bounds,
  byIdInput?: ReadonlyMap<string, SceneEntry>,
  rootInk?: RootInk,
): { bounds: Bounds; clipped: boolean } {
  if (!shouldClipSketchAncestors(doc, target) || target.kind !== 'selection' || target.bounds) {
    return { bounds: rawBounds, clipped: false }
  }
  const byId = byIdInput ?? new Map(scene(doc, pageId).map(entry => [entry.id, entry]))
  const selected = new Set(target.nodeIds)
  const roots: SceneEntry[] = []
  for (const id of selected) {
    const entry = byId.get(id)
    if (!entry) continue
    if (!entry.ancestors.some(aid => selected.has(aid))) roots.push(entry)
  }
  if (!roots.length) return { bounds: rawBounds, clipped: false }

  let anyClipped = false
  const parts: Bounds[] = []
  for (const entry of roots) {
    const clipAncestors = entry.ancestors
      .map(aid => ({ node: doc.nodes[aid], entry: byId.get(aid) }))
      .filter((item): item is { node: DesignNode; entry: SceneEntry } =>
        isClippingAncestorNode(item.node) && !!item.entry)
    const rootBounds = roots.length === 1 ? rawBounds : rootInk?.(doc, entry, undefined, byId) ?? entry.bounds
    if (!clipAncestors.length) {
      parts.push(rootBounds)
      continue
    }
    anyClipped = true
    const node = doc.nodes[entry.id]
    let clipped: Bounds | null = null
    let polygonEvaluated = false
    const hull = node && localLeafHull(node)
    if (node && hull) {
      let poly = boxPoints(hull).map(p => apply(entry.matrix, p))
      let polygonOk = true
      for (const anc of clipAncestors) {
        const inv = tryInverse(anc.entry.matrix)
        if (!inv) {
          polygonOk = false
          break
        }
        const localPoly = poly.map(p => apply(inv, p))
        const localClipped = clipPolygonToRect(localPoly, 0, 0, anc.node.width, anc.node.height)
        poly = localClipped.map(p => apply(anc.entry.matrix, p))
      }
      if (polygonOk) {
        polygonEvaluated = true
        if (poly.length >= 3 && polygonArea(poly) > 1e-9) {
          const points = node.kind === 'ellipse' && !hasVisibleStroke(node)
            ? ellipseIntersection(node, entry.matrix, poly) : poly
          if (points.length) {
            const box = pointBounds(points)
            if (box.width > 0 && box.height > 0) clipped = box
          }
        }
      }
    }
    if (!polygonEvaluated && !clipped) {
      let current: Bounds | null = rootBounds
      for (const anc of clipAncestors) {
        if (!current) break
        current = intersectBounds(current, anc.entry.bounds)
      }
      clipped = current
    }
    if (clipped && clipped.width > 0 && clipped.height > 0) {
      parts.push(clipped)
    }
  }
  if (!anyClipped || !parts.length) {
    return { bounds: rawBounds, clipped: anyClipped }
  }
  const merged = unionBounds(parts)
  if (!(merged.width > 0) || !(merged.height > 0) || !Number.isFinite(merged.width) || !Number.isFinite(merged.height)) {
    return { bounds: rawBounds, clipped: anyClipped }
  }
  return { bounds: merged, clipped: true }
}

/** Build an isolated selection document that retains clipping ancestor frames
 * as clip-only shells (no fills, strokes, effects, opacity, or fade) so SVG
 * exports honor parent frame clipping just like the Rust raster path (#6732). */
export function isolateSelectionWithAncestorClips(
  doc: DesignDocument,
  pageId: string,
  selectedIds: ReadonlySet<string>,
): { doc: DesignDocument; rootIds: string[]; hasClipShells: boolean } {
  const page = doc.pages.find(p => p.id === pageId)
  if (!page) return { doc, rootIds: [], hasClipShells: false }

  const subtreeCache = new Map<string, boolean>()
  const containsSelected = (id: string): boolean => {
    const cached = subtreeCache.get(id)
    if (cached !== undefined) return cached
    const node = doc.nodes[id]
    if (!node || !node.visible) {
      subtreeCache.set(id, false)
      return false
    }
    const found = selectedIds.has(id) || node.children.some(containsSelected)
    subtreeCache.set(id, found)
    return found
  }

  const nextNodes: Record<string, DesignNode> = { ...doc.nodes }
  const rootIds: string[] = []
  let hasClipShells = false

  const siblingMaskPlan = (childIds: readonly string[]) => {
    const contributing = new Set<number>()
    for (let i = 0; i < childIds.length; i++) {
      if (containsSelected(childIds[i])) contributing.add(i)
    }
    const retainedMasks = new Set<number>()
    for (const i of contributing) {
      const child = doc.nodes[childIds[i]]
      if (!child || child.maskChain === 'break') continue
      for (let k = i - 1; k >= 0; k--) {
        const sib = doc.nodes[childIds[k]]
        if (!sib) continue
        if (isActiveSiblingMask(sib) && !contributing.has(k)) retainedMasks.add(k)
        if (sib.maskChain === 'break') break
      }
    }
    return { contributing, retainedMasks }
  }

  const visitChildren = (childIds: readonly string[], parentMatrix: Matrix, out: string[]) => {
    const { contributing, retainedMasks } = siblingMaskPlan(childIds)
    let maskOpenOriginal = false
    let maskOpenEmitted = false
    for (let i = 0; i < childIds.length; i++) {
      const child = doc.nodes[childIds[i]]
      if (!child) continue
      if (child.maskChain === 'break') maskOpenOriginal = false
      if (retainedMasks.has(i)) {
        hasClipShells = true
        nextNodes[child.id] = { ...child, transform: [...multiply(parentMatrix, child.transform)] }
        out.push(child.id)
        maskOpenOriginal = true
        maskOpenEmitted = true
        continue
      }
      if (contributing.has(i)) {
        const beforeLen = out.length
        visit(child.id, parentMatrix, out)
        if (out.length > beforeLen) {
          if (maskOpenEmitted && !maskOpenOriginal) {
            const firstId = out[beforeLen]
            nextNodes[firstId] = { ...nextNodes[firstId], maskChain: 'break' }
            maskOpenEmitted = false
          }
          if (isActiveSiblingMask(child)) {
            maskOpenOriginal = true
            maskOpenEmitted = true
          } else if (child.maskChain === 'break') {
            maskOpenEmitted = false
          }
        }
        continue
      }
      if (isActiveSiblingMask(child)) maskOpenOriginal = true
    }
  }

  const visit = (id: string, parentMatrix: Matrix, out: string[]) => {
    const node = doc.nodes[id]
    if (!node || !node.visible) return
    const matrix = multiply(parentMatrix, node.transform)
    if (selectedIds.has(id)) {
      nextNodes[id] = { ...node, transform: [...matrix] }
      out.push(id)
      rootIds.push(id)
      return
    }
    if (isClippingAncestorNode(node) && containsSelected(id)) {
      const keptChildren: string[] = []
      visitChildren(node.children, IDENTITY, keptChildren)
      if (keptChildren.length > 0) {
        hasClipShells = true
        nextNodes[id] = {
          ...node,
          transform: [...matrix],
          children: keptChildren,
          fills: [],
          strokes: [],
          effects: [],
          opacity: 1,
          blend: 'pass-through',
          sketchFade: undefined,
        }
        out.push(id)
      }
      return
    }
    if (containsSelected(id) && siblingMaskPlan(node.children).retainedMasks.size > 0) {
      const keptChildren: string[] = []
      visitChildren(node.children, IDENTITY, keptChildren)
      if (keptChildren.length > 0) {
        nextNodes[id] = {
          ...node,
          transform: [...matrix],
          children: keptChildren,
          fills: [],
          strokes: [],
          effects: [],
          opacity: 1,
          blend: 'pass-through',
          sketchFade: undefined,
        }
        out.push(id)
      }
      return
    }
    visitChildren(node.children, matrix, out)
  }

  const pageChildren: string[] = []
  visitChildren(page.children, IDENTITY, pageChildren)
  return {
    doc: { ...doc, pages: [{ ...page, children: pageChildren }], nodes: nextNodes },
    rootIds,
    hasClipShells,
  }
}

/** Pull any outermost 1-device-pixel stroke-bleed edge inward when that edge
 * extends strictly outside the unstroked geometric frame rect AND the total
 * geometric area of all stroke polygons in that entire 1-px strip is less than
 * 1/255 of a pixel (matching CoreGraphics's 8-bit coverage cutoff, #6736). */
export function trimSubpixelStrokeBleedEdges(
  pixelBox: { x0: number; y0: number; x1: number; y1: number },
  frameBox: { x0: number; y0: number; x1: number; y1: number },
  scaledStrokePolygons: readonly (readonly Point[])[],
): { x0: number; y0: number; x1: number; y1: number } {
  if (!scaledStrokePolygons.length) return pixelBox
  let { x0, y0, x1, y1 } = pixelBox
  const stripArea = (sx0: number, sy0: number, sx1: number, sy1: number): number => {
    let total = 0
    for (const poly of scaledStrokePolygons) {
      if (poly.length < 3) continue
      const clipped = clipPolygonToRect(poly, sx0, sy0, sx1, sy1)
      total += polygonArea(clipped)
      if (total >= MIN_VISIBLE_STRIP_AREA) return total
    }
    return total
  }
  if (x0 < frameBox.x0 && x1 - x0 > 1 && stripArea(x0, y0, x0 + 1, y1) < MIN_VISIBLE_STRIP_AREA) {
    x0 += 1
  }
  if (x1 > frameBox.x1 && x1 - x0 > 1 && stripArea(x1 - 1, y0, x1, y1) < MIN_VISIBLE_STRIP_AREA) {
    x1 -= 1
  }
  if (y0 < frameBox.y0 && y1 - y0 > 1 && stripArea(x0, y0, x1, y0 + 1) < MIN_VISIBLE_STRIP_AREA) {
    y0 += 1
  }
  if (y1 > frameBox.y1 && y1 - y0 > 1 && stripArea(x0, y1 - 1, x1, y1) < MIN_VISIBLE_STRIP_AREA) {
    y1 -= 1
  }
  return { x0, y0, x1, y1 }
}

function isSketchSourceGroup(doc: DesignDocument, id: string): boolean {
  if (doc.nodes[id]?.kind !== 'group') return false
  const sources = doc.designSystem?.sketchContainers?.nodeMetadata as
    | Record<string, { bindings?: Record<string, string> }>
    | undefined
  return sources?.[id]?.bindings?.sketchSourceGroup === 'true'
}

/** Resolve Sketch-accurate raster export bounds at `scale` across all raster
 * formats (PNG, JPEG, WebP, TIFF, HEIC, AVIF, bitmap PDF). Preserves existing
 * Sketch group 1x-first rounding and non-Sketch / Figma tight bounds. */
export function sketchScaledRasterBounds(
  doc: DesignDocument,
  pageId: string,
  target: ExportTarget,
  rawBounds: Bounds,
  scale = 1,
  byIdInput?: ReadonlyMap<string, SceneEntry>,
  rootInk?: RootInk,
): Bounds {
  if (
    !allowsSketchExportProfile(doc) ||
    target.kind !== 'selection' ||
    target.bounds
  ) {
    return rawBounds
  }

  let box = sketchClippedSelectionBounds(doc, pageId, target, rawBounds, byIdInput, rootInk).bounds
  const sibClip = sketchSiblingClip(doc, target)
  if (sibClip && sibClip !== 'complex') {
    const cropped = clippedSiblingBounds(box, sibClip)
    if (cropped.width > 0 && cropped.height > 0) box = cropped
  }

  if (target.nodeIds.length !== 1) {
    return isSketchExportDocument(doc) && Number.isFinite(scale) && scale >= 1 ? outwardBox(box, scale) : box
  }
  const id = target.nodeIds[0]
  const node = doc.nodes[id]
  if (!node) return box

  if (isSketchSourceGroup(doc, id)) {
    const x = outwardDocumentEdge(box.x, 'floor')
    const y = outwardDocumentEdge(box.y, 'floor')
    const width = outwardDocumentEdge(box.x + box.width, 'ceil') - x
    const height = outwardDocumentEdge(box.y + box.height, 'ceil') - y
    if (width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height)) {
      return { x, y, width, height }
    }
    return box
  }

  if (!isSketchExportDocument(doc) || !Number.isFinite(scale) || scale < 1) {
    return box
  }

  let pixelBox = {
    x0: outwardDocumentEdge(box.x * scale, 'floor'),
    y0: outwardDocumentEdge(box.y * scale, 'floor'),
    x1: outwardDocumentEdge((box.x + box.width) * scale, 'ceil'),
    y1: outwardDocumentEdge((box.y + box.height) * scale, 'ceil'),
  }
  if (pixelBox.x1 <= pixelBox.x0 || pixelBox.y1 <= pixelBox.y0) return box

  if (node.children.length === 0 && !container(node) && hasVisibleStroke(node) && !hasVisibleEffect(node)) {
    const entry = byIdInput?.get(id) ?? scene(doc, pageId).find(item => item.id === id)
    if (entry) {
      const frameBox = {
        x0: outwardDocumentEdge(entry.bounds.x * scale, 'floor'),
        y0: outwardDocumentEdge(entry.bounds.y * scale, 'floor'),
        x1: outwardDocumentEdge((entry.bounds.x + entry.bounds.width) * scale, 'ceil'),
        y1: outwardDocumentEdge((entry.bounds.y + entry.bounds.height) * scale, 'ceil'),
      }
      if (
        pixelBox.x0 < frameBox.x0 ||
        pixelBox.x1 > frameBox.x1 ||
        pixelBox.y0 < frameBox.y0 ||
        pixelBox.y1 > frameBox.y1
      ) {
        const strokePolys = kernelStrokeContours(node).flatMap((segments, strokeIdx) => {
          const stroke = node.strokes[strokeIdx]
          if (!stroke?.visible || !stroke.paint.visible) return []
          return segments.map(poly =>
            poly.map(pt => {
              const world = apply(entry.matrix, pt)
              return { x: world.x * scale, y: world.y * scale }
            }),
          )
        })
        pixelBox = trimSubpixelStrokeBleedEdges(pixelBox, frameBox, strokePolys)
      }
    }
  }

  const width = (pixelBox.x1 - pixelBox.x0) / scale
  const height = (pixelBox.y1 - pixelBox.y0) / scale
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return box
  }
  return { x: pixelBox.x0 / scale, y: pixelBox.y0 / scale, width, height }
}

/** Sketch snaps single-selection SVG viewBoxes to integer document points for
 * rotated, stroked, or ancestor-clipped layers (matching `sketchtool` 107x70
 * for #6732 and 20x25 for #6736), while keeping unrotated unstroked groups
 * unchanged (`sketch-group-export-bounds.test.ts`). */
export function sketchSvgSelectionBounds(
  doc: DesignDocument,
  target: ExportTarget,
  box: Bounds,
  hasClipAncestors: boolean,
): Bounds {
  if (
    !isSketchExportDocument(doc) ||
    target.kind !== 'selection' ||
    target.bounds
  ) {
    return box
  }
  if (target.nodeIds.length !== 1) return outwardBox(box, 1)
  const id = target.nodeIds[0]
  const node = doc.nodes[id]
  if (!node) return box
  const matrix = worldMatrix(doc, id, snapshotParents(doc))
  const rotated = Math.abs(matrix[1]) > 1e-9 || Math.abs(matrix[2]) > 1e-9
  const stroked = hasVisibleStroke(node)
  if (!hasClipAncestors && !rotated && !stroked) return box
  return outwardBox(box, 1)
}
