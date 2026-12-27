import type { Bounds, DesignDocument, DesignNode, Matrix, Point } from './model'
import { apply, inverse, multiply, boxPoints, bounds } from './commands/affine'
import { intersectBounds } from './geometry'
import { captureBoardFrame, retainedCaptureGeometry } from './retained-board-capture'
import { concealCanvasFeedback, moveFrameTitleFeedback, restoreCanvasFeedbackTransforms, restoreCanvasFeedbackVisibility } from './canvas-move-feedback'
import { formatAngleDegrees } from './selection-handles'
import { SELECTION_BLUE, SELECTION_UNION_STROKE_PX } from './selection-blue'

export type FollowCamera = { x: number; y: number; zoom: number }

/** Screen-pixel camera. World deltas become the same CSS pixels the snapshot uses. */
export function followCamera(view: FollowCamera): Matrix {
  return [view.zoom, 0, 0, view.zoom, view.x, view.y]
}

/**
 * Map a screen point of the gesture-start snapshot to where that content
 * should be now. `worldDelta` is the same matrix the editor applies to each
 * selected world matrix (`transform * world`).
 */
/** Clamp the rotation angle HUD pill inside the canvas viewport. */
export function clampRotationHintPosition(screen: Point, viewport: { width: number; height: number }, insets: { top?: number; bottom?: number } = {}): Point {
  const pillW = 58, pillH = 24, offset = 18, pad = 8
  const topInset = Math.max(pad, insets.top ?? pad), bottomInset = Math.max(pad, insets.bottom ?? pad)
  const rawX = screen.x + offset
  const rawY = screen.y + offset
  const left = viewport.width > pillW + pad * 2
    ? (rawX + pillW + pad > viewport.width ? Math.max(pad, screen.x - pillW - 10) : Math.max(pad, rawX))
    : Math.max(pad, rawX)
  const top = viewport.height > pillH + topInset + bottomInset
    ? (rawY + pillH + bottomInset > viewport.height ? Math.max(topInset, screen.y - pillH - 10) : Math.max(topInset, rawY))
    : Math.max(topInset, rawY)
  return { x: left, y: top }
}

/** Format the live canvas rotation HUD text with a canonical degree suffix. */
export function formatRotationHint(degrees: number): string {
  return `${formatAngleDegrees(degrees)}°`
}

export function screenWarp(view: FollowCamera, worldDelta: Matrix): Matrix | null {
  if (view.zoom <= 0 || !Number.isFinite(view.zoom) || worldDelta.length !== 6 ||
      !worldDelta.every(Number.isFinite)) return null
  const determinant = worldDelta[0] * worldDelta[3] - worldDelta[1] * worldDelta[2]
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) return null
  try {
    const camera = followCamera(view)
    return multiply(camera, multiply(worldDelta, inverse(camera)))
  } catch {
    return null
  }
}

/**
 * CSS transform for an element whose layout origin is `origin` (the snapshot
 * crop). The element's local (0, 0) is that screen point before the gesture.
 */
export function elementMatrix(warp: Matrix, origin: { x: number; y: number }): Matrix {
  const [a, b, c, d, e, f] = warp
  return [a, b, c, d,
    a * origin.x + c * origin.y + e - origin.x,
    b * origin.x + d * origin.y + f - origin.y]
}

/** Keep the snapshot inside the viewport. The capture rejects any crop that
 * crosses the canvas edge, which would otherwise disable follow for objects
 * near that edge. */
export function visibleFollowBox(box: Bounds, view: FollowCamera, width: number, height: number): Bounds | null {
  if (view.zoom <= 0 || width <= 0 || height <= 0) return null
  const inset = 4 / view.zoom
  const left = -view.x / view.zoom + inset
  const top = -view.y / view.zoom + inset
  const right = (width - view.x) / view.zoom - inset
  const bottom = (height - view.y) / view.zoom - inset
  const x = Math.max(box.x, left)
  const y = Math.max(box.y, top)
  const farX = Math.min(box.x + box.width, right)
  const farY = Math.min(box.y + box.height, bottom)
  const minWorld = Math.min(1, 4 / view.zoom)
  if (!(farX - x >= minWorld) || !(farY - y >= minWorld)) return null
  return { x, y, width: farX - x, height: farY - y }
}

/** Both the lifted crop (including its two CSS pixel capture border) and its
 * destination must be independent of stationary paint in the completed frame. */
export function isolatedGestureCrop(box: Bounds, others: readonly Bounds[], view: FollowCamera, delta: Matrix,
  width: number, height: number): Bounds | undefined {
  const margin = 2/view.zoom
  const crop = {x:box.x-margin,y:box.y-margin,width:box.width+2*margin,height:box.height+2*margin}
  if (crop.x*view.zoom+view.x < 0 || crop.y*view.zoom+view.y < 0 ||
      (crop.x+crop.width)*view.zoom+view.x > width || (crop.y+crop.height)*view.zoom+view.y > height) return
  const moved = bounds(boxPoints(crop).map(point=>apply(delta,point)))
  const overlaps = (a: Bounds,b: Bounds) => a.x<b.x+b.width && b.x<a.x+a.width && a.y<b.y+b.height && b.y<a.y+a.height
  if (!others.some(other=>overlaps(crop,other) || overlaps(moved,other))) return box
}

/** Copy the nearest pixel just outside a cleared rectangle into that rectangle.
 * A backdrop blur has no second layer in the composited frame; the border of
 * the lifted leaf is the blur already on screen, and stretching it across the
 * hole keeps the leaf from leaving a flat rectangle while the exact frame
 * catches up. */
export function fillHoleFromBorder(pixels: Uint8ClampedArray, width: number, height: number,
  hole: { x: number; y: number; width: number; height: number }): void {
  const x0 = Math.max(0, Math.floor(hole.x))
  const y0 = Math.max(0, Math.floor(hole.y))
  const x1 = Math.min(width, Math.ceil(hole.x + hole.width))
  const y1 = Math.min(height, Math.ceil(hole.y + hole.height))
  if (!(x1 > x0) || !(y1 > y0) || pixels.length < width * height * 4) return
  // Coordinates inside the clipped hole are in range, so validity reduces to
  // whether each side of the hole exists. Left, right, top, bottom wins ties
  // in exactly that original order.
  const hasLeft = x0 > 0, hasRight = x1 < width, hasTop = y0 > 0, hasBottom = y1 < height
  if (!hasLeft && !hasRight && !hasTop && !hasBottom) return
  for (let y = y0; y < y1; y++) {
    const rowBase = y * width
    for (let x = x0; x < x1; x++) {
      let distance = Infinity
      let source = -1
      if (hasLeft) {
        const span = x - x0 + 1
        if (span < distance) { distance = span; source = rowBase + x0 - 1 }
      }
      if (hasRight) {
        const span = x1 - x
        if (span < distance) { distance = span; source = rowBase + x1 }
      }
      if (hasTop) {
        const span = y - y0 + 1
        if (span < distance) { distance = span; source = (y0 - 1) * width + x }
      }
      if (hasBottom) {
        const span = y1 - y
        if (span < distance) { distance = span; source = y1 * width + x }
      }
      if (source < 0) continue
      const from = source * 4, to = (rowBase + x) * 4
      pixels[to] = pixels[from]
      pixels[to + 1] = pixels[from + 1]
      pixels[to + 2] = pixels[from + 2]
      pixels[to + 3] = pixels[from + 3]
    }
  }
}

const backdropKinds = new Set(['background-blur', 'glass'])

function boundsOverlap(a: Bounds, b: Bounds): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

function containsBounds(outer: Bounds, inner: Bounds): boolean {
  return outer.x <= inner.x && outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
}

function paintsNonUniformBackdrop(node: DesignNode): boolean {
  if (node.children.length > 0 || node.kind === 'text') return true
  if (node.strokes.some(stroke => stroke.visible && stroke.width > 0 && stroke.paint.visible && (stroke.paint.opacity ?? 1) > 0)) return true
  if (node.fills.some(fill => fill.visible && (fill.opacity ?? 1) > 0 && fill.kind !== 'solid')) return true
  if (node.effects.some(effect => effect.visible)) return true
  return false
}

function axisAligned(matrix: Matrix): boolean {
  return Math.abs(matrix[1]) < 1e-6 && Math.abs(matrix[2]) < 1e-6 && matrix[0] > 1e-6 && matrix[3] > 1e-6
}

function parentMap(document: DesignDocument): Map<string, string> {
  const parents = new Map<string, string>()
  const visit = (id: string) => {
    const node = document.nodes[id]
    if (!node) return
    for (const child of node.children) {
      if (parents.has(child)) continue
      parents.set(child, id)
      visit(child)
    }
  }
  for (const page of document.pages) for (const id of page.children) visit(id)
  return parents
}

function masksChild(document: DesignDocument, node: DesignNode): boolean {
  return !node.booleanOperation && node.children.some(id => {
    const child = document.nodes[id]
    return !!child?.visible && child.mask
  })
}

function ancestorMatrix(document: DesignDocument, id: string, parents: Map<string, string>): Matrix | null {
  const chain: Matrix[] = []
  let cursor: string | undefined = id
  for (let depth = 0; cursor && depth < 64; depth++) {
    const node = document.nodes[cursor]
    if (!node || node.transform.length !== 6 || !node.transform.every(Number.isFinite)) return null
    chain.push(node.transform)
    cursor = parents.get(cursor)
  }
  if (cursor) return null
  let world: Matrix = [1, 0, 0, 1, 0, 0]
  for (let index = chain.length - 1; index >= 0; index--) world = multiply(world, chain[index])
  return world
}

/** A childless layer can ride the pointer as a bitmap when the exact CPU
 * frame would otherwise repaint the whole viewport. Backdrop blur on an
 * ancestor stays behind the leaf. A later sibling that already overlaps the
 * leaf cannot be split out of the same pixels, so that drag keeps the exact
 * renderer. Non-overlapping later siblings are returned as fixed covers. */
export function cpuLeafTranslationPlan(
  document: DesignDocument,
  pageId: string,
  id: string,
  entries: readonly { id: string; bounds: Bounds }[],
): { box: Bounds; covers: Bounds[]; clip: Bounds | null } | null {
  const node = document.nodes[id]
  const page = document.pages.find(item => item.id === pageId)
  if (!node?.visible || !page || node.children.length > 0 || node.mask || node.booleanOperation ||
      node.connector || node.fixedToViewport || node.opacity !== 1 ||
      !['normal', 'pass-through'].includes(node.blend)) return null
  if (node.effects.some(effect => effect.visible && (
    backdropKinds.has(effect.kind) || effect.zoomBlur || effect.gradientBlur ||
    effect.kind === 'noise' || effect.kind === 'texture'))) return null
  const self = entries.find(entry => entry.id === id)
  if (!self || ![self.bounds.x, self.bounds.y, self.bounds.width, self.bounds.height].every(Number.isFinite) ||
      self.bounds.width <= 0 || self.bounds.height <= 0) return null
  const parents = parentMap(document)
  const world = ancestorMatrix(document, id, parents)
  if (!world) return null
  const worldScale = Math.max(Math.hypot(world[0], world[1]), Math.hypot(world[2], world[3]))
  if (!Number.isFinite(worldScale) || worldScale <= 0) return null
  let localPad = 0
  // Authored bounds exclude centered/outside strokes (a Sketch L path can
  // paint well beyond its 10x10 geometry box). Capture and clear that paint
  // too so the snapshot does not clip the stroke or leave shards behind.
  for (const stroke of node.strokes) {
    if (!stroke.visible) continue
    const sides = stroke.sideWeights ?? node.strokeWeights
    const width = sides ? Math.max(...sides) : stroke.width
    const extent = width * 2
    if (extent > localPad) localPad = extent
  }
  for (const effect of node.effects) {
    if (!effect.visible) continue
    localPad = Math.max(localPad, Math.abs(effect.radius) * 3 + Math.abs(effect.spread || 0) + Math.abs(effect.x || 0) + Math.abs(effect.y || 0))
  }
  const pad = localPad * worldScale
  if (!Number.isFinite(pad) || pad > 4096) return null
  const box = {
    x: self.bounds.x - pad, y: self.bounds.y - pad,
    width: self.bounds.width + pad * 2, height: self.bounds.height + pad * 2,
  }
  let clip: Bounds | null = null
  for (let at = parents.get(id); at; at = parents.get(at)) {
    const parent = document.nodes[at]
    if (!parent?.visible || parent.mask || parent.booleanOperation || parent.opacity !== 1 ||
        !['normal', 'pass-through'].includes(parent.blend) ||
        (parent.layout && parent.layout.mode !== 'none') || masksChild(document, parent)) return null
    if (parent.effects.some(effect => effect.visible && !backdropKinds.has(effect.kind))) return null
    if (!parent.clip) continue
    const entry = entries.find(item => item.id === at)
    const matrix = ancestorMatrix(document, at, parents)
    if (!entry || !matrix || !axisAligned(matrix)) return null
    const next = intersectBounds(clip || entry.bounds, entry.bounds)
    if (!next) return null
    clip = next
  }
  const hollowStroked = !node.fills.some(fill => fill.visible && (fill.opacity ?? 1) > 0) &&
    node.strokes.some(stroke => stroke.visible && stroke.width > 0 && stroke.paint.visible && (stroke.paint.opacity ?? 1) > 0)
  const covers: Bounds[] = []
  let cursor = id
  let container = parents.get(id)
  for (;;) {
    const siblings = container ? document.nodes[container]?.children : page.children
    if (!siblings) return null
    const index = siblings.indexOf(cursor)
    if (index < 0) return null
    // A hollow stroked leaf reveals earlier siblings through its transparent
    // interior; lifting a rectangular screen crop would carry those underlying
    // strokes or edges along with the drag and smear them across the hole.
    if (hollowStroked) {
      for (const siblingId of siblings.slice(0, index)) {
        const sibling = document.nodes[siblingId]
        if (!sibling?.visible) continue
        const siblingBounds = entries.find(entry => entry.id === siblingId)?.bounds
        if (!siblingBounds) return null
        if (!boundsOverlap(siblingBounds, box)) continue
        if (paintsNonUniformBackdrop(sibling) || !containsBounds(siblingBounds, box)) return null
      }
    }
    for (const siblingId of siblings.slice(index + 1)) {
      const sibling = document.nodes[siblingId]
      if (!sibling?.visible) continue
      const bounds = entries.find(entry => entry.id === siblingId)?.bounds
      if (!bounds) return null
      if (boundsOverlap(bounds, box)) return null
      covers.push(bounds)
      if (covers.length > 32) return null
    }
    if (!container) break
    cursor = container
    container = parents.get(container)
  }
  return { box, covers, clip }
}

function parseHexColor(raw: string): { r: number; g: number; b: number; a: number } | undefined {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(raw.trim())
  if (!m) return undefined
  const digits = m[1]
  const step = digits.length <= 4 ? 1 : 2
  const channel = (index: number) => {
    const part = digits.slice(index * step, index * step + step)
    return parseInt(step === 1 ? part + part : part, 16)
  }
  return {
    r: channel(0),
    g: channel(1),
    b: channel(2),
    a: digits.length === 4 || digits.length === 8 ? channel(3) / 255 : 1,
  }
}

function formatHexRgb(r: number, g: number, b: number): string {
  const hex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
  return `#${hex(r)}${hex(g)}${hex(b)}`
}

/** Fill the punched-out snapshot hole. Composite visible solid parent fills
 * from bottom to top with their effective alpha over the page color so semi-
 * transparent bottom fills never flash dark beneath an opaque top fill. */
export function gestureHoleColor(document: DesignDocument, pageId: string, parent: DesignNode | undefined): string {
  const page = document.pages.find(item => item.id === pageId)?.background || '#ffffff'
  const solidLayers: Array<{ r: number; g: number; b: number; a: number }> = []
  if (parent) {
    const parentOpacity = Math.max(0, Math.min(1, Number.isFinite(parent.opacity) ? parent.opacity : 1))
    for (const paint of parent.fills) {
      if (!paint.visible || paint.kind !== 'solid' || !(paint.opacity > 0)) continue
      const parsed = parseHexColor(paint.color)
      if (!parsed) continue
      const alpha = Math.max(0, Math.min(1, parsed.a * paint.opacity * parentOpacity))
      if (alpha > 0) solidLayers.push({ r: parsed.r, g: parsed.g, b: parsed.b, a: alpha })
    }
  }
  if (!solidLayers.length) return page
  const pageRgb = parseHexColor(page)
  let r: number
  let g: number
  let b: number
  let startIndex = 0
  if (pageRgb) {
    r = pageRgb.r * pageRgb.a + 255 * (1 - pageRgb.a)
    g = pageRgb.g * pageRgb.a + 255 * (1 - pageRgb.a)
    b = pageRgb.b * pageRgb.a + 255 * (1 - pageRgb.a)
  } else {
    let lastOpaque = -1
    for (let i = solidLayers.length - 1; i >= 0; i--) {
      if (solidLayers[i].a >= 0.999) { lastOpaque = i; break }
    }
    if (lastOpaque < 0) return page
    r = solidLayers[lastOpaque].r
    g = solidLayers[lastOpaque].g
    b = solidLayers[lastOpaque].b
    startIndex = lastOpaque + 1
  }
  for (let i = startIndex; i < solidLayers.length; i++) {
    const layer = solidLayers[i]
    const inv = 1 - layer.a
    r = layer.r * layer.a + r * inv
    g = layer.g * layer.a + g * inv
    b = layer.b * layer.a + b * inv
  }
  return formatHexRgb(r, g, b)
}

export type GestureFollowLayer = {
  readonly leaf?: boolean
  readonly ids?: readonly string[]
  readonly rotatable?: boolean
  readonly rotationSource?: boolean
  readonly drawsSelection?: boolean
  readonly view?: FollowCamera
  holding: boolean
  waiting?: DesignDocument
  canPlace?(worldDelta: Matrix, margin?: number): boolean
  place(worldDelta: Matrix, screen: Point, degrees?: number): void
  reconceal(host: HTMLElement): void
  holdForCommit(): void
  reclaim?(): void
  waitFor(document: DesignDocument): void
  releaseIfPresented(frame: { document: object; preview?: boolean } | null): void
  destroy(): void
}

/** Whether a held preview still carries exactly this selection's pixels. */
export function gestureFollowCoversIds(layer: GestureFollowLayer | null | undefined, ids: readonly string[]): boolean {
  return !!layer?.ids && layer.ids.length === ids.length && layer.ids.every((id, index) => id === ids[index])
}

/** Whether a mounted preview snapshot still matches the active camera. */
export function gestureFollowMatchesView(layer: GestureFollowLayer | null | undefined, view: FollowCamera): boolean {
  const captured = layer?.view
  return !captured || (captured.x === view.x && captured.y === view.y && captured.zoom === view.zoom)
}

/** Keep mounted gesture feedback aligned with selection and camera changes:
 * retire snapshots whose camera moved or whose held selection changed, and
 * reconceal active-drag chrome otherwise. */
export function syncGestureFollowChrome(
  layer: GestureFollowLayer | null,
  host: HTMLElement | null,
  selection: readonly string[],
  view: FollowCamera,
  drop: () => void,
): void {
  if (!layer || !host) return
  if (!gestureFollowMatchesView(layer, view) || (layer.holding && !gestureFollowCoversIds(layer, selection))) {
    drop()
    return
  }
  layer.reconceal(host)
}

/** Reuse a live or held rotatable follow layer when the same selection keeps
 * rotating at the same camera; fail closed when the next angle collides or a
 * non-rotatable held snapshot (e.g. group-drag) would cover the rotation. */
export function reclaimRotationFollowLayer(
  held: GestureFollowLayer | null,
  ids: readonly string[],
  view: FollowCamera,
  matrix: Matrix,
  screen: Point,
  degrees: number | undefined,
  drop: () => void,
  onSourceRotation: (active: boolean) => void,
): 'placed' | 'rejected' | 'none' {
  if (held && held.rotatable && gestureFollowCoversIds(held, ids) && gestureFollowMatchesView(held, view)) {
    if (held.canPlace && !held.canPlace(matrix)) { drop(); return 'rejected' }
    if (held.holding) held.reclaim?.()
    if (held.drawsSelection !== false) onSourceRotation(true)
    held.place(matrix, screen, degrees)
    return 'placed'
  }
  if (held?.holding) drop()
  return 'none'
}

// A later authored edit supersedes the exact frame awaited by a held
// snapshot. The pointer's own synchronous commit holds without a waiting
// document until editor.commit() returns.
export function gestureHoldSuperseded(layer: GestureFollowLayer | null | undefined,
  event: { documentId: string; revision: number }, current: { doc: DesignDocument; version: number }) {
  return Boolean(layer?.holding && layer.waiting && layer.waiting !== current.doc &&
    event.documentId === current.doc.id && event.revision === current.version)
}

/** Lift the current pixels of the selection and move them with the pointer.
 * The exact renderer keeps working underneath; this only covers it until the
 * committed picture is presented. A failed snapshot leaves the existing path. */
export function mountGestureFollow(host: HTMLElement, options: {
  box: Bounds
  view: FollowCamera
  corners: readonly Point[]
  hole: string | 'border'
  fixedCovers?: readonly Bounds[]
  clip?: Bounds | null
  leaf?: boolean
  holdMs?: number
  drawSelection: boolean
  frameTitleMode?: 'conceal' | 'move' | 'live'
  selectionColor?: string
  ids: readonly string[]
  onDestroy?: () => void
}): GestureFollowLayer | null {
  let captured: ReturnType<typeof captureBoardFrame>
  try { captured = captureBoardFrame(host, options.box, options.view) }
  catch { return null }
  if (!captured) return null
  const warp0 = screenWarp(options.view, [1, 0, 0, 1, 0, 0])
  if (!warp0) return null
  const root = document.createElement('div')
  root.dataset.testid = 'gesture-follow'
  if (options.leaf) root.dataset.leafFollow = 'true'
  root.setAttribute('aria-hidden', 'true')
  Object.assign(root.style, {
    position: 'absolute', inset: '0', zIndex: '2', pointerEvents: 'none', overflow: 'hidden',
  })
  const { background, foreground, crop, width, height, pixelRatio } = captured
  background.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px`
  foreground.style.cssText = `position:absolute;left:${crop.x}px;top:${crop.y}px;width:${crop.width}px;height:${crop.height}px;will-change:transform;transform-origin:0 0`
  const context = background.getContext('2d')
  const covers: HTMLCanvasElement[] = []
  if (context && options.hole === 'border') {
    try {
      context.setTransform(1, 0, 0, 1, 0, 0)
      const geometry = retainedCaptureGeometry(width, height, options.box, options.view, pixelRatio)
      if (!geometry) return null
      const image = context.getImageData(0, 0, background.width, background.height)
      fillHoleFromBorder(image.data, background.width, background.height, geometry.pixelCrop)
      context.putImageData(image, 0, 0)
    } catch { return null }
  } else if (context && options.hole !== 'border') {
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
    context.fillStyle = options.hole
    context.fillRect(crop.x, crop.y, crop.width, crop.height)
  }
  if (context && options.fixedCovers?.length) {
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
    for (const cover of options.fixedCovers) {
      const visible = visibleFollowBox(cover, options.view, width, height)
      const geometry = visible && retainedCaptureGeometry(width, height, visible, options.view, pixelRatio)
      if (!visible || !geometry) continue
      const layer = document.createElement('canvas')
      layer.width = geometry.pixelCrop.width
      layer.height = geometry.pixelCrop.height
      const layerContext = layer.getContext('2d')
      if (!layerContext) return null
      layerContext.drawImage(background, geometry.pixelCrop.x, geometry.pixelCrop.y, geometry.pixelCrop.width, geometry.pixelCrop.height,
        0, 0, geometry.pixelCrop.width, geometry.pixelCrop.height)
      layer.style.cssText = `position:absolute;left:${geometry.crop.x}px;top:${geometry.crop.y}px;width:${geometry.crop.width}px;height:${geometry.crop.height}px`
      context.clearRect(geometry.crop.x, geometry.crop.y, geometry.crop.width, geometry.crop.height)
      covers.push(layer)
    }
  }
  const sprite = document.createElement('div')
  if (options.clip) {
    const origin = apply(followCamera(options.view), { x: options.clip.x, y: options.clip.y })
    const far = apply(followCamera(options.view), { x: options.clip.x + options.clip.width, y: options.clip.y + options.clip.height })
    Object.assign(sprite.style, {
      position: 'absolute', overflow: 'hidden', pointerEvents: 'none',
      left: `${origin.x}px`, top: `${origin.y}px`, width: `${far.x - origin.x}px`, height: `${far.y - origin.y}px`,
    })
    foreground.style.left = `${crop.x - origin.x}px`
    foreground.style.top = `${crop.y - origin.y}px`
    sprite.append(foreground)
    root.append(background, sprite, ...covers)
  } else root.append(background, foreground, ...covers)
  const hidden = new Map<SVGElement, string>()
  const movedTitles = new Map<SVGElement, string>()
  const frameTitleMode = options.frameTitleMode ?? 'conceal'
  const concealOptions = frameTitleMode === 'conceal' ? undefined : { preserveFrameTitles: true }
  concealCanvasFeedback(host, options.ids, hidden, concealOptions)
  let polygon: SVGPolygonElement | undefined
  let hint: HTMLDivElement | undefined
  if (options.drawSelection && options.corners.length >= 3) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('width', String(width))
    svg.setAttribute('height', String(height))
    Object.assign(svg.style, { position: 'absolute', inset: '0', overflow: 'visible' })
    polygon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon')
    polygon.setAttribute('fill', 'none')
    polygon.setAttribute('stroke', options.selectionColor ?? SELECTION_BLUE)
    polygon.setAttribute('stroke-width', String(SELECTION_UNION_STROKE_PX))
    svg.append(polygon)
    root.append(svg)
  }
  hint = document.createElement('div')
  hint.className = 'canvas-rotation-hint'
  hint.dataset.testid = 'rotation-feedback'
  hint.style.left = '0'
  hint.style.top = '0'
  hint.style.display = 'none'
  root.append(hint)
  host.append(root)
  const capturedView: FollowCamera = { x: options.view.x, y: options.view.y, zoom: options.view.zoom }
  let destroyed = false
  let holding = false
  let reclaimed = false
  let waiting: DesignDocument | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let baseDelta: Matrix | undefined
  let lastDelta: Matrix | undefined
  // A commit hold must not conceal the live selection box and handles while
  // exact pixels arrive: the authored document already owns the correct new
  // geometry. When the active-drag polygon is replaced on hold, hide it so the
  // restored authored chrome is not drawn twice.
  const layer: GestureFollowLayer = {
    leaf: options.leaf === true, ids: options.ids, rotatable: true, drawsSelection: Boolean(polygon), view: capturedView,
    get holding() { return holding },
    get waiting() { return waiting },
    reconceal(target) {
      if (!destroyed && !holding && (!reclaimed || Boolean(polygon))) concealCanvasFeedback(target, options.ids, hidden, concealOptions)
    },
    place(worldDelta, screen, degrees) {
      if (destroyed) return
      const started = import.meta.env.DEV ? performance.now() : 0
      const effective = baseDelta ? multiply(worldDelta, baseDelta) : worldDelta
      const warp = screenWarp(capturedView, effective)
      if (!warp) return
      lastDelta = effective
      const matrix = elementMatrix(warp, crop)
      foreground.style.transform = `matrix(${matrix.join(',')})`
      if (frameTitleMode === 'move') {
        const isPureTranslation = worldDelta[0] === 1 && worldDelta[1] === 0 && worldDelta[2] === 0 && worldDelta[3] === 1
        moveFrameTitleFeedback(
          host,
          options.ids,
          isPureTranslation ? { x: worldDelta[4], y: worldDelta[5] } : { x: 0, y: 0, matrix: worldDelta },
          movedTitles,
        )
      }
      if (polygon) {
        const camera = followCamera(capturedView)
        polygon.setAttribute('points', options.corners.map(corner => {
          const at = apply(camera, apply(effective, corner))
          return `${at.x},${at.y}`
        }).join(' '))
      }
      if (degrees === undefined) hint.style.display = 'none'
      else {
        const clamped = clampRotationHintPosition(screen, { width, height })
        hint.style.display = 'block'
        hint.style.transform = `translate3d(${clamped.x}px, ${clamped.y}px, 0)`
        hint.textContent = formatRotationHint(degrees)
      }
      if (import.meta.env.DEV) {
        const samples = root.dataset.placeSamples ? JSON.parse(root.dataset.placeSamples) as number[] : []
        samples.push(performance.now() - started)
        if (samples.length > 120) samples.splice(0, samples.length - 120)
        root.dataset.placeSamples = JSON.stringify(samples)
      }
    },
    holdForCommit() {
      holding = true
      hint.style.display = 'none'
      baseDelta = lastDelta
      if (polygon) polygon.style.display = 'none'
      restoreCanvasFeedbackVisibility(hidden)
      restoreCanvasFeedbackTransforms(movedTitles)
    },
    reclaim() {
      clearTimeout(timer)
      timer = undefined
      waiting = undefined
      holding = false
      reclaimed = true
      if (polygon) {
        polygon.style.display = ''
        if (!destroyed) concealCanvasFeedback(host, options.ids, hidden, concealOptions)
      }
    },
    waitFor(document) {
      holding = true
      waiting = document
      if (polygon) polygon.style.display = 'none'
      restoreCanvasFeedbackVisibility(hidden)
      restoreCanvasFeedbackTransforms(movedTitles)
      clearTimeout(timer)
      // Exact pixels replace this preview. If they never arrive, uncover the
      // canvas anyway so a commit cannot stay hidden behind the snapshot.
      timer = setTimeout(() => layer.destroy(), options.holdMs ?? 1500)
    },
    releaseIfPresented(frame) {
      if (frame && waiting && frame.document === waiting && !frame.preview) layer.destroy()
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      holding = false
      waiting = undefined
      clearTimeout(timer)
      restoreCanvasFeedbackVisibility(hidden)
      restoreCanvasFeedbackTransforms(movedTitles)
      root.remove()
      options.onDestroy?.()
    },
  }
  return layer
}
