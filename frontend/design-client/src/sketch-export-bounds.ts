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
import { kernelBounds, kernelStrokeContours, kernelTextLayout } from './kernel/picking'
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

function growBounds(box: Bounds, margin: number): Bounds {
  return {
    x: box.x - margin,
    y: box.y - margin,
    width: box.width + margin * 2,
    height: box.height + margin * 2,
  }
}

const MAX_EFFECT_INK_MARGIN = 2048

function finiteNonNeg(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function finiteAbs(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.abs(value) : 0
}

function effectInkMargin(effect: DesignNode['effects'][number], node?: DesignNode): number {
  if (!effect.visible) return 0
  if (
    effect.kind === 'background-blur' ||
    effect.kind === 'inner-shadow' ||
    effect.kind === 'glass' ||
    effect.kind === 'noise'
  ) {
    return 0
  }
  const radius = finiteNonNeg(effect.radius)
  if (effect.kind === 'texture') {
    if (effect.texture?.clipToShape !== false && effect.texture) return 0
    return Math.min(MAX_EFFECT_INK_MARGIN, effect.texture ? radius * 2 : finiteAbs(effect.amount) * 2)
  }
  if (effect.kind === 'zoom-blur') {
    const amount = finiteNonNeg(effect.zoomBlur?.amount ?? effect.radius)
    if (amount <= 0) return 0
    const near = Math.max(1e-6, Math.min(Math.pow(0.98, amount), Math.exp(-amount / 50)))
    const factor = Math.min(16, 1 / near - 1)
    let maxDist = 0
    if (node && Number.isFinite(node.width) && Number.isFinite(node.height)) {
      const rawCx = effect.zoomBlur?.center?.[0]
      const rawCy = effect.zoomBlur?.center?.[1]
      const cx = (typeof rawCx === 'number' && Number.isFinite(rawCx) ? rawCx : 0.5) * node.width
      const cy = (typeof rawCy === 'number' && Number.isFinite(rawCy) ? rawCy : 0.5) * node.height
      maxDist = Math.max(
        Math.hypot(0 - cx, 0 - cy),
        Math.hypot(node.width - cx, 0 - cy),
        Math.hypot(0 - cx, node.height - cy),
        Math.hypot(node.width - cx, node.height - cy),
      )
    }
    return Math.min(MAX_EFFECT_INK_MARGIN, Math.max(maxDist * factor, 3 * amount)) + 2
  }
  if (effect.kind === 'gaussian-blur') {
    if (effect.gradientBlur?.sketch) {
      const strongest = effect.gradientBlur.sketch.stops.reduce(
        (m, s) => Math.max(m, Number.isFinite(s.strength) ? Math.max(0, Math.min(1, s.strength)) : 0),
        0,
      )
      return Math.min(MAX_EFFECT_INK_MARGIN, radius * strongest * 3 + 2)
    }
    return radius > 0 ? Math.min(MAX_EFFECT_INK_MARGIN, radius * 3) + 2 : 0
  }
  if (effect.kind === 'blur') {
    if (effect.gradientBlur && !effect.gradientBlur.sketch) {
      const startCount = finiteNonNeg(effect.gradientBlur.startCount)
      const endCount = finiteNonNeg(effect.gradientBlur.endCount)
      const peak = Math.max(startCount, endCount, 1)
      return Math.min(MAX_EFFECT_INK_MARGIN, radius * peak * 2)
    }
    return Math.min(MAX_EFFECT_INK_MARGIN, radius * 2)
  }
  if (effect.kind === 'motion-blur') {
    return radius > 0 ? Math.min(MAX_EFFECT_INK_MARGIN, radius * 3) + 2 : 0
  }
  return Math.min(MAX_EFFECT_INK_MARGIN, radius * 2 + finiteAbs(effect.spread)) + Math.min(4096, finiteAbs(effect.x) + finiteAbs(effect.y))
}

function strokeInkMargin(node: DesignNode, matrix: Matrix): number {
  const scale = Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3]))
  const margin = node.strokes
    .filter(s => s.visible && s.paint.visible)
    .reduce((best, s) => {
      const factor = s.align === 'inside' ? 0 : s.align === 'outside' ? 1 : 0.5
      if (factor === 0) return best
      const width = individualStrokeWeights(node, s)?.reduce((max, w) => Math.max(max, w), 0) ?? s.width
      return Math.max(best, width * factor)
    }, 0)
  return margin * scale
}

function maskHasZeroCoverage(mask: DesignNode): boolean {
  if (mask.maskType === 'shape' || mask.sketchFade?.enabled || mask.opacity > 0) return false
  const hasFill = mask.fills.some(p => p.visible && p.opacity > 0)
  const hasStroke = hasVisibleStroke(mask)
  const bareOutline = mask.maskType === 'outline' && !hasFill && !hasStroke && mask.children.length === 0
  return !bareOutline
}

function nodeInkBounds(
  doc: DesignDocument,
  node: DesignNode,
  matrix: Matrix,
  cache: Map<string, Bounds>,
  byId: ReadonlyMap<string, SceneEntry>,
  entryBounds?: Bounds,
  visiting: Set<string> = new Set(),
): Bounds {
  const cached = cache.get(node.id)
  if (cached) return cached
  const hasStrokeInk = hasVisibleStroke(node)
  const baseBounds = entryBounds ?? byId.get(node.id)?.bounds
  const ownFallback =
    baseBounds ??
    pointBounds(boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map(point => apply(matrix, point)))
  if (visiting.has(node.id)) return ownFallback
  visiting.add(node.id)
  const isPlainGroup = node.kind === 'group' && !node.booleanOperation
  const childParts: Bounds[] = []
  let fallbackMask: Bounds | null = null
  if (node.clip === false) {
    let activeMask: Bounds | 'empty' | null = null
    for (const childId of node.children) {
      const child = doc.nodes[childId]
      if (!child) continue
      const childEntry = byId.get(childId)
      if (isActiveSiblingMask(child)) {
        const childMatrix = childEntry?.matrix ?? multiply(matrix, child.transform)
        const maskBounds = child.visible
          ? nodeInkBounds(doc, child, childMatrix, cache, byId, childEntry?.bounds, visiting)
          : (kernelBounds(child, childMatrix) ??
            pointBounds(
              boxPoints({ x: 0, y: 0, width: child.width, height: child.height }).map(point => apply(childMatrix, point)),
            ))
        if (maskHasZeroCoverage(child)) {
          activeMask = 'empty'
        } else {
          activeMask = maskBounds
          fallbackMask ??= maskBounds
        }
        if (child.maskType === 'shape' && child.visible && (child.opacity > 0 || !!child.sketchFade?.enabled)) {
          childParts.push(maskBounds)
        }
        continue
      }
      if (!child.visible || !childEntry) continue
      if (child.maskChain === 'break') activeMask = null
      if (activeMask === 'empty') continue
      const childBounds = nodeInkBounds(doc, child, childEntry.matrix, cache, byId, childEntry.bounds, visiting)
      if (activeMask) {
        const clipped = intersectBounds(childBounds, activeMask)
        if (clipped) childParts.push(clipped)
      } else {
        childParts.push(childBounds)
      }
    }
  }
  visiting.delete(node.id)
  let value = isPlainGroup
    ? (childParts.length ? unionBounds(childParts) : (fallbackMask ?? ownFallback))
    : ownFallback
  if (hasStrokeInk && !container(node)) {
    try {
      const paths = kernelStrokeContours(node)
      const points = paths.flatMap((segments, index) =>
        node.strokes[index]?.visible && node.strokes[index]?.paint.visible
          ? segments.flat().map(point => apply(matrix, point))
          : [],
      )
      if (points.length) value = unionBounds([value, pointBounds(points)])
      else value = growBounds(value, strokeInkMargin(node, matrix))
    } catch {
      value = growBounds(value, strokeInkMargin(node, matrix))
    }
  } else if (hasStrokeInk) {
    value = growBounds(value, strokeInkMargin(node, matrix))
  }
  const scale = Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3]))
  const effects = node.effects.reduce((sum, f) => sum + effectInkMargin(f, node), 0) * scale
  if (effects > 0) value = growBounds(value, effects)
  if (!isPlainGroup && childParts.length) {
    value = unionBounds([value, ...childParts])
  }
  cache.set(node.id, value)
  return value
}

function nodeLocalInkBox(node: DesignNode): Bounds {
  let box: Bounds = { x: 0, y: 0, width: node.width, height: node.height }
  if (
    node.network ||
    node.vectorGeometry ||
    node.kind === 'vector' ||
    node.kind === 'line' ||
    node.kind === 'polygon' ||
    node.kind === 'star'
  ) {
    try {
      const exact = kernelBounds(node, IDENTITY)
      if (exact && Number.isFinite(exact.width) && Number.isFinite(exact.height)) box = exact
    } catch {
      box = { x: 0, y: 0, width: node.width, height: node.height }
    }
  } else if (node.kind === 'text') {
    try {
      const ink = kernelTextLayout(node).bounds
      if (ink && Number.isFinite(ink.width) && Number.isFinite(ink.height)) {
        box = unionBounds([box, ink])
      }
    } catch {
      box = { x: 0, y: 0, width: node.width, height: node.height }
    }
  }
  if (hasVisibleStroke(node)) {
    if (!container(node)) {
      let expanded = false
      try {
        const paths = kernelStrokeContours(node)
        const pts = paths.flatMap((segments, index) =>
          node.strokes[index]?.visible && node.strokes[index]?.paint.visible ? segments.flat() : [],
        )
        if (pts.length) {
          box = unionBounds([box, pointBounds(pts)])
          expanded = true
        }
      } catch {
        expanded = false
      }
      if (!expanded) {
        const margin = strokeInkMargin(node, IDENTITY)
        if (margin > 0) box = growBounds(box, margin)
      }
    } else {
      let top = 0, right = 0, bottom = 0, left = 0
      for (const s of node.strokes) {
        if (!s.visible || !s.paint.visible) continue
        const factor = s.align === 'inside' ? 0 : s.align === 'outside' ? 1 : 0.5
        if (factor === 0) continue
        const weights = individualStrokeWeights(node, s)
        if (weights) {
          top = Math.max(top, weights[0] * factor)
          right = Math.max(right, weights[1] * factor)
          bottom = Math.max(bottom, weights[2] * factor)
          left = Math.max(left, weights[3] * factor)
        } else if (s.width > 0) {
          top = Math.max(top, s.width * factor)
          right = Math.max(right, s.width * factor)
          bottom = Math.max(bottom, s.width * factor)
          left = Math.max(left, s.width * factor)
        }
      }
      if (top || right || bottom || left) {
        box = { x: box.x - left, y: box.y - top, width: box.width + left + right, height: box.height + top + bottom }
      }
    }
  }
  const fx = node.effects.reduce((sum, f) => sum + effectInkMargin(f, node), 0)
  if (fx > 0) box = growBounds(box, fx)
  return box
}

function collectWorldInkPolygons(
  doc: DesignDocument,
  node: DesignNode,
  matrix: Matrix,
  byId: ReadonlyMap<string, SceneEntry>,
  out: Point[][],
  depth = 0,
  visiting: Set<string> = new Set(),
): void {
  if (depth > 64 || visiting.has(node.id)) return
  visiting.add(node.id)
  const isPlainGroup = node.kind === 'group' && !node.booleanOperation
  if (!isPlainGroup) {
    const localBox = nodeLocalInkBox(node)
    out.push(boxPoints(localBox).map(p => apply(matrix, p)))
  }
  if (!node.clip && node.children.length > 0 && !node.booleanOperation) {
    for (const childId of node.children) {
      const child = doc.nodes[childId]
      if (!child || !child.visible) continue
      const childEntry = byId.get(childId)
      const childMatrix = childEntry?.matrix ?? multiply(matrix, child.transform)
      collectWorldInkPolygons(doc, child, childMatrix, byId, out, depth + 1, visiting)
    }
  }
  visiting.delete(node.id)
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
): { bounds: Bounds; clipped: boolean; empty?: boolean } {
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
  const inkCache = new Map<string, Bounds>()
  for (const entry of roots) {
    const clipAncestors = entry.ancestors
      .map(aid => ({ node: doc.nodes[aid], entry: byId.get(aid) }))
      .filter((item): item is { node: DesignNode; entry: SceneEntry } =>
        isClippingAncestorNode(item.node) && !!item.entry)
    const node = doc.nodes[entry.id]
    const rootBounds = roots.length === 1
      ? rawBounds
      : (node ? nodeInkBounds(doc, node, entry.matrix, inkCache, byId, entry.bounds) : entry.bounds)
    if (!clipAncestors.length) {
      parts.push(rootBounds)
      continue
    }
    anyClipped = true
    let clipped: Bounds | null = null
    let polygonEvaluated = false
    if (node) {
      const worldPolys: Point[][] = []
      collectWorldInkPolygons(doc, node, entry.matrix, byId, worldPolys)
      let polygonOk = worldPolys.length > 0
      const ancestorInvs: Array<{ anc: { node: DesignNode; entry: SceneEntry }; inv: Matrix }> = []
      if (polygonOk) {
        for (const anc of clipAncestors) {
          const inv = tryInverse(anc.entry.matrix)
          if (!inv) {
            polygonOk = false
            break
          }
          ancestorInvs.push({ anc, inv })
        }
      }
      if (polygonOk) {
        polygonEvaluated = true
        const clippedBoxes: Bounds[] = []
        for (let poly of worldPolys) {
          for (const { anc, inv } of ancestorInvs) {
            const localPoly = poly.map(p => apply(inv, p))
            const localClipped = clipPolygonToRect(localPoly, 0, 0, anc.node.width, anc.node.height)
            poly = localClipped.map(p => apply(anc.entry.matrix, p))
            if (poly.length < 3) break
          }
          if (poly.length >= 3 && polygonArea(poly) > 1e-9) {
            const box = pointBounds(poly)
            if (box.width > 0 && box.height > 0) clippedBoxes.push(box)
          }
        }
        if (clippedBoxes.length) {
          const mergedPolyBox = unionBounds(clippedBoxes)
          const clamped = intersectBounds(mergedPolyBox, rootBounds)
          clipped = clamped && clamped.width > 0 && clamped.height > 0 ? clamped : mergedPolyBox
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
  if (!anyClipped) {
    return { bounds: rawBounds, clipped: false }
  }
  if (!parts.length) {
    return { bounds: { x: 0, y: 0, width: 0, height: 0 }, clipped: true, empty: true }
  }
  const merged = unionBounds(parts)
  if (!(merged.width > 0) || !(merged.height > 0) || !Number.isFinite(merged.width) || !Number.isFinite(merged.height)) {
    return { bounds: { x: 0, y: 0, width: 0, height: 0 }, clipped: true, empty: true }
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
  const visitingSelected = new Set<string>()
  const containsSelected = (id: string): boolean => {
    const cached = subtreeCache.get(id)
    if (cached !== undefined) return cached
    if (visitingSelected.has(id)) return false
    const node = doc.nodes[id]
    if (!node || !node.visible) {
      subtreeCache.set(id, false)
      return false
    }
    visitingSelected.add(id)
    const found = selectedIds.has(id) || node.children.some(containsSelected)
    visitingSelected.delete(id)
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

  const activeVisit = new Set<string>()
  const visit = (id: string, parentMatrix: Matrix, out: string[]) => {
    if (activeVisit.has(id)) return
    const node = doc.nodes[id]
    if (!node || !node.visible) return
    activeVisit.add(id)
    try {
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
      visitChildren(node.children, matrix, out)
    } finally {
      activeVisit.delete(id)
    }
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
): Bounds {
  if (
    !allowsSketchExportProfile(doc) ||
    target.kind !== 'selection' ||
    target.bounds
  ) {
    return rawBounds
  }

  const clipped = sketchClippedSelectionBounds(doc, pageId, target, rawBounds, byIdInput)
  if (clipped.empty) return clipped.bounds
  let box = clipped.bounds
  const sibClip = sketchSiblingClip(doc, target)
  if (sibClip && sibClip !== 'complex') {
    const cropped = clippedSiblingBounds(box, sibClip)
    if (cropped.width > 0 && cropped.height > 0) box = cropped
  }

  if (target.nodeIds.length === 0) return box
  const singleId = target.nodeIds.length === 1 ? target.nodeIds[0] : undefined
  const node = singleId ? doc.nodes[singleId] : undefined
  if (singleId && !node) return box

  if (singleId && isSketchSourceGroup(doc, singleId)) {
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

  if (singleId && node && node.children.length === 0 && !container(node) && hasVisibleStroke(node) && !hasVisibleEffect(node)) {
    const entry = byIdInput?.get(singleId) ?? scene(doc, pageId).find(item => item.id === singleId)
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

/** Sketch snaps selection SVG viewBoxes to integer document points for
 * multi-selections and for rotated, stroked, or ancestor-clipped single layers
 * (matching `sketchtool` 107x70 for #6732 and 20x25 for #6736), while keeping
 * unrotated unstroked single groups unchanged (`sketch-group-export-bounds.test.ts`). */
export function sketchSvgSelectionBounds(
  doc: DesignDocument,
  target: ExportTarget,
  box: Bounds,
  hasClipAncestors: boolean,
): Bounds {
  if (
    !isSketchExportDocument(doc) ||
    target.kind !== 'selection' ||
    target.nodeIds.length === 0 ||
    target.bounds ||
    !(box.width > 0) ||
    !(box.height > 0) ||
    !Number.isFinite(box.width) ||
    !Number.isFinite(box.height)
  ) {
    return box
  }
  if (target.nodeIds.length === 1) {
    const id = target.nodeIds[0]
    const node = doc.nodes[id]
    if (!node) return box
    const matrix = worldMatrix(doc, id, snapshotParents(doc))
    const rotated = Math.abs(matrix[1]) > 1e-9 || Math.abs(matrix[2]) > 1e-9
    const stroked = hasVisibleStroke(node)
    if (!hasClipAncestors && !rotated && !stroked) return box
  } else if (!target.nodeIds.some(id => Boolean(doc.nodes[id]))) {
    return box
  }
  const x = outwardDocumentEdge(box.x, 'floor')
  const y = outwardDocumentEdge(box.y, 'floor')
  const width = outwardDocumentEdge(box.x + box.width, 'ceil') - x
  const height = outwardDocumentEdge(box.y + box.height, 'ceil') - y
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return box
  }
  return { x, y, width, height }
}
