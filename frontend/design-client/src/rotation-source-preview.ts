import type { Bounds, DesignDocument, DesignNode, Matrix, Point } from './model'
import type { ColorSpace } from './color'
import { isIdentityImageAdjust } from './model'
import { apply, bounds, boxPoints } from './commands/affine'
import { intersects, unionBounds } from './geometry'
import { color_fully_opaque, rotation_source_preview_allowed } from './generated/design-kernel/design_kernel'
import { concealCanvasFeedback, restoreCanvasFeedbackVisibility } from './canvas-move-feedback'
import { selectionChromeChipWidth } from './canvas-measurements'
import { clampRotationHintPosition, elementMatrix, followCamera, formatRotationHint, gestureHoleColor, screenWarp, type FollowCamera, type GestureFollowLayer } from './gesture-follow'
import { uniformCropColor } from './group-drag-preview'
import { retainedCaptureGeometry } from './retained-board-capture'
import { SELECTION_BLUE, SELECTION_MEMBER_STROKE_PX, SELECTION_UNION_STROKE_PX, SIZE_PILL_TEXT } from './selection-blue'
import { selectionSizePillLayout } from './selection-size-label'
import { sourceBitmap } from './source-bitmap'
import { flatRects } from './canvas-smart-guides'

/** Redraw one node's own paint. There is no crop: a viewport slice cannot
 * supply pixels that rotate in from outside the screen, and a framebuffer
 * crop of encoded alpha already contains the background. */
export type RotationBackdropPatch = { box: Bounds; color: string }

export type RotationSourcePlan = {
  box: Bounds
  /** Partition of the visible original footprint. Each patch is a color that
   * is actually behind that rectangle. This is not the immediate parent fill
   * stretched across the whole child. */
  holes: readonly RotationBackdropPatch[]
  /** Axis-aligned ancestor clip in world space. Paint stays the full source
   * rectangle; the clip only hides pixels the ancestors themselves hide. */
  clip?: Bounds
  paint: { kind: 'solid'; color: string } | { kind: 'image'; src: string; fit: 'cover' | 'contain' | 'fill' }
}

export type RotationAncestor = { node: DesignNode; matrix: Matrix }

export type RotationSourceInput = {
  node: DesignNode
  world: Matrix
  others: readonly Bounds[] | Float64Array
  center: Point
  degrees: number
  pageBackground: string
  documentSpace: ColorSpace
  parent: DesignNode | null
  /** Outermost first. Required when `parent` is set. */
  ancestors?: readonly RotationAncestor[]
  /** Document nodes, so a mask under an ancestor can be rejected. */
  nodes?: Readonly<Record<string, DesignNode>>
  grid: boolean
  checkerboard: boolean
  pixelPreview: boolean
}

const AREA_EPS = 1e-6

/** The browser paints this URL once. `?samples=1` is the desktop texel
 * protocol, not a second image; GET of the same path is the PNG. */
export function rotationImageAddress(uri: string): string | null {
  if (/^(?:data:|blob:|https?:|\/)/.test(uri)) return uri
  if (!sourceBitmap(uri)) return null
  const query = uri.indexOf('?')
  return query < 0 ? uri : uri.slice(0, query)
}

function axisAlignedBox(node: DesignNode, world: Matrix): Bounds | null {
  const [a, b, c, d, e, f] = world
  if (![a, b, c, d, e, f, node.width, node.height].every(Number.isFinite)) return null
  if (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6 || a <= 1e-6 || d <= 1e-6) return null
  const width = node.width * a
  const height = node.height * d
  if (!(width > AREA_EPS) || !(height > AREA_EPS)) return null
  return { x: e, y: f, width, height }
}

function intersectArea(a: Bounds, b: Bounds): Bounds | null {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (right - x <= AREA_EPS || bottom - y <= AREA_EPS) return null
  return { x, y, width: right - x, height: bottom - y }
}

/** `subject` minus `cover`, as up to four rectangles. A cover that contains
 * `subject` leaves nothing. */
function subtractArea(subject: Bounds, cover: Bounds): Bounds[] {
  const inside = intersectArea(subject, cover)
  if (!inside) return [subject]
  const subjectRight = subject.x + subject.width
  const subjectBottom = subject.y + subject.height
  const insideRight = inside.x + inside.width
  const insideBottom = inside.y + inside.height
  if (inside.x - subject.x <= AREA_EPS && inside.y - subject.y <= AREA_EPS &&
      subjectRight - insideRight <= AREA_EPS && subjectBottom - insideBottom <= AREA_EPS) return []
  const pieces: Bounds[] = []
  if (inside.x - subject.x > AREA_EPS) pieces.push({ x: subject.x, y: subject.y, width: inside.x - subject.x, height: subject.height })
  if (subjectRight - insideRight > AREA_EPS) pieces.push({ x: insideRight, y: subject.y, width: subjectRight - insideRight, height: subject.height })
  if (inside.y - subject.y > AREA_EPS) pieces.push({ x: inside.x, y: subject.y, width: inside.width, height: inside.y - subject.y })
  if (subjectBottom - insideBottom > AREA_EPS) pieces.push({ x: inside.x, y: insideBottom, width: inside.width, height: subjectBottom - insideBottom })
  return pieces
}

function opaquePageColor(pageBackground: string): string | null {
  if (!color_fully_opaque(pageBackground, 1)) return null
  return pageBackground.slice(0, 7).toLowerCase()
}

/** Page color behind a top-level object. An ancestor fill is not this color:
 * it covers only that ancestor's own rectangle, and only where outer clips
 * still show it. */
export function rotationBackdropColor(pageBackground: string, parent: DesignNode | null): string | null {
  if (parent) return null
  return opaquePageColor(pageBackground)
}

function rectangularShape(node: DesignNode): boolean {
  return (node.kind === 'rectangle' || node.kind === 'frame' || node.kind === 'section' || node.kind === 'group')
    && !node.network && !node.vectorGeometry && !node.booleanOperation && !node.arc && !node.textPath && node.pathOffset == null
}

function ancestorAllowsBackdrop(node: DesignNode, matrix: Matrix, nodes: RotationSourceInput['nodes']): boolean {
  if (!node.visible || !(node.opacity >= 1 - 1e-9)) return false
  if (node.blend !== 'normal' && node.blend !== 'pass-through') return false
  if (node.mask || node.repeat || node.booleanOperation) return false
  // A Stack/auto-layout ancestor reflows siblings while a child rotates; a
  // boolean operand changes its parent's CSG. Neither can use a static sprite
  // or own-paint preview that skips the live document preview.
  if (node.layout && node.layout.mode !== 'none') return false
  if (!rectangularShape(node)) return false
  if ((node.cornerRadius ?? 0) > 1e-6 || node.radii.some(radius => radius > 1e-6) || node.smoothing > 1e-6) return false
  if (node.effects.some(effect => effect.visible)) return false
  if (node.strokes.some(stroke => stroke.visible && stroke.width > 0)) return false
  if (!axisAlignedBox(node, matrix)) return false
  if (node.children.some(id => !nodes?.[id])) return false
  return !node.children.some(id => {
    const child = nodes?.[id]
    return !!child?.visible && !!child.mask
  })
}

type Coverage = { kind: 'clear' } | { kind: 'paint'; box: Bounds; color: string } | { kind: 'unknown'; box: Bounds }

function ancestorCoverage(node: DesignNode, matrix: Matrix, outerClip: Bounds | null): Coverage | null {
  const box = axisAlignedBox(node, matrix)
  if (!box) return null
  const shape = outerClip ? intersectArea(box, outerClip) : box
  if (!shape) return { kind: 'clear' }
  const fills = node.fills.filter(paint => paint.visible && paint.opacity > 0)
  if (!fills.length) return { kind: 'clear' }
  const front = fills[fills.length - 1]
  if (front.kind === 'solid' && front.blend === 'normal' && color_fully_opaque(front.color, front.opacity)) {
    return { kind: 'paint', box: shape, color: front.color.slice(0, 7).toLowerCase() }
  }
  return { kind: 'unknown', box: shape }
}

function overlapsAny(box: Bounds, rects: readonly Bounds[]): boolean {
  return rects.some(rect => intersectArea(box, rect) !== null)
}

/** Visible footprint of `child`, clipped by every ancestor that clips, then
 * split into the front-most opaque color that actually covers each piece.
 * A parent fill that only crosses part of the footprint does not become the
 * color of the rest. */
function proveRotationBackdrop(
  input: RotationSourceInput,
  child: Bounds,
  chain: readonly RotationAncestor[],
): { holes: RotationBackdropPatch[]; clip?: Bounds } | null {
  for (const ancestor of chain) {
    if (!ancestorAllowsBackdrop(ancestor.node, ancestor.matrix, input.nodes)) return null
  }
  let clip: Bounds | undefined
  const outerClips: (Bounds | null)[] = []
  for (const ancestor of chain) {
    // Coverage for this ancestor is restricted by clips above it.
    // Intersect in the original outermost-first order once per prefix.
    outerClips.push(clip ?? null)
    if (!ancestor.node.clip) continue
    const box = axisAlignedBox(ancestor.node, ancestor.matrix)
    if (!box) return null
    const next = clip ? intersectArea(clip, box) : box
    if (!next) return null
    clip = next
  }
  const visible = clip ? intersectArea(child, clip) : child
  if (!visible) return null
  let uncovered = [visible]
  const holes: RotationBackdropPatch[] = []
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const coverage = ancestorCoverage(chain[index].node, chain[index].matrix, outerClips[index])
    if (!coverage) return null
    if (coverage.kind === 'clear') continue
    if (coverage.kind === 'unknown') {
      if (overlapsAny(coverage.box, uncovered)) return null
      continue
    }
    const next: Bounds[] = []
    for (const rect of uncovered) {
      const hit = intersectArea(rect, coverage.box)
      if (!hit) {
        next.push(rect)
        continue
      }
      holes.push({ box: hit, color: coverage.color })
      next.push(...subtractArea(rect, coverage.box))
      if (holes.length > 16 || next.length > 16) return null
    }
    uncovered = next
  }
  if (uncovered.length) {
    const page = opaquePageColor(input.pageBackground)
    if (!page) return null
    for (const rect of uncovered) holes.push({ box: rect, color: page })
  }
  if (!holes.length || holes.length > 16) return null
  return clip ? { holes, clip } : { holes }
}

/** Fast static check before scanning sibling bounds on 40k-node pages. */
export function rotationSourceCandidateBox(
  node: DesignNode | undefined,
  world: Matrix | undefined,
  documentSpace: ColorSpace,
  grid: boolean,
  checkerboard: boolean,
  pixelPreview: boolean,
): Bounds | null {
  if (!node || !world || documentSpace !== 'srgb' || grid || checkerboard || pixelPreview) return null
  if (!node.visible || !(node.opacity >= 1 - 1e-9) || (node.blend !== 'normal' && node.blend !== 'pass-through')) return null
  if (node.kind !== 'rectangle' && node.kind !== 'frame') return null
  if (node.children.length || node.mask || node.repeat || node.network || node.vectorGeometry || node.booleanOperation || node.arc || node.textPath || node.pathOffset != null) return null
  if ((node.cornerRadius ?? 0) > 1e-6 || node.radii.some(radius => radius > 1e-6) || node.smoothing > 1e-6) return null
  const fills = node.fills.filter(paint => paint.visible && paint.opacity > 0)
  if (fills.length !== 1 || fills[0].blend !== 'normal') return null
  if (fills[0].kind !== 'solid' && !(fills[0].kind === 'image' && fills[0].image)) return null
  return axisAlignedBox(node, world)
}

export function rotationSourcePlan(input: RotationSourceInput): RotationSourcePlan | null {
  const { node } = input
  // CSS paint has sRGB semantics. A parent is allowed only when the backdrop
  // under the visible footprint is a proven partition of opaque rectangles.
  if (input.documentSpace !== 'srgb') return null
  if (input.grid || input.checkerboard || input.pixelPreview) return null
  const chain = input.ancestors ?? []
  if (input.parent) {
    if (!chain.length || chain[chain.length - 1].node !== input.parent) return null
  } else if (chain.length) return null
  if (!node.visible || !(node.opacity >= 1 - 1e-9) || (node.blend !== 'normal' && node.blend !== 'pass-through')) return null
  if (node.kind !== 'rectangle' && node.kind !== 'frame') return null
  if (node.children.length || node.mask || node.repeat || node.network || node.vectorGeometry || node.booleanOperation || node.arc || node.textPath || node.pathOffset != null) return null
  if ((node.cornerRadius ?? 0) > 1e-6 || node.radii.some(radius => radius > 1e-6) || node.smoothing > 1e-6) return null
  const box = axisAlignedBox(node, input.world)
  if (!box || !Number.isFinite(input.degrees) || !Number.isFinite(input.center.x) || !Number.isFinite(input.center.y)) return null
  const proven = proveRotationBackdrop(input, box, chain)
  if (!proven) return null
  const fills = node.fills.filter(paint => paint.visible && paint.opacity > 0)
  if (fills.length !== 1) return null
  const fill = fills[0]
  if (fill.blend !== 'normal') return null
  const backdrop = node.effects.some(effect => effect.visible && (effect.kind === 'background-blur' || effect.kind === 'glass'))
  const effects = node.effects.some(effect => effect.visible)
  const strokes = node.strokes.some(stroke => stroke.visible)
  let image = false
  let paint: RotationSourcePlan['paint']
  if (fill.kind === 'solid') {
    paint = { kind: 'solid', color: fill.color.slice(0, 7) }
  } else if (fill.kind === 'image' && fill.image) {
    const src = rotationImageAddress(fill.image)
    if (!src) return null
    if (fill.transform || (fill.adjust && !isIdentityImageAdjust(fill.adjust)) || (fill.tile && fill.tile.mode !== 'none')) return null
    image = true
    paint = { kind: 'image', src, fit: fill.fit === 'stretch' ? 'fill' : fill.fit }
  } else {
    return null
  }
  const others = ArrayBuffer.isView(input.others) ? input.others : flatRects(input.others)
  if (!rotation_source_preview_allowed(
    fill.color, fill.opacity, image, backdrop, effects, strokes,
    box.x, box.y, box.width, box.height, input.center.x, input.center.y, input.degrees, others,
  )) return null
  return proven.clip ? { box, holes: proven.holes, clip: proven.clip, paint } : { box, holes: proven.holes, paint }
}

function pointInConvex(point: Point, corners: readonly Point[]): boolean {
  let sign = 0
  for (let index = 0; index < corners.length; index++) {
    const a = corners[index]
    const b = corners[(index + 1) % corners.length]
    const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x)
    if (Math.abs(cross) <= 1e-6) continue
    const next = Math.sign(cross)
    if (sign && next !== sign) return false
    sign = next
  }
  return sign !== 0
}

/** Screen point covered by the full source rectangle after `delta`. */
export function rotationSourceCoversScreen(box: Bounds, view: FollowCamera, delta: Matrix, screen: Point): boolean {
  const camera = followCamera(view)
  return pointInConvex(screen, boxPoints(box).map(corner => apply(camera, apply(delta, corner))))
}

function screenRect(box: Bounds, view: FollowCamera) {
  return {
    x: view.x + box.x * view.zoom,
    y: view.y + box.y * view.zoom,
    width: box.width * view.zoom,
    height: box.height * view.zoom,
  }
}

/** Place the node's own paint on top of the stationary page. Each hole is a
 * proven backdrop rectangle. Incoming pixels come from the full source
 * rectangle, not from a captured viewport slice. */
export function mountRotationSource(host: HTMLElement, options: {
  plan: RotationSourcePlan
  view: FollowCamera
  viewport: { width: number; height: number }
  corners: readonly Point[]
  drawSelection: boolean
  selectionColor?: string
  sizeLabel?: string
  sizePillFill?: string
  ids: readonly string[]
  onRotationHint?: (screen: Point, degrees: number) => void
  onDestroy?: () => void
  onPaintError?: () => void
}): GestureFollowLayer | null {
  const { plan, view } = options
  if (!(view.zoom > 0) || !(options.viewport.width > 0) || !(options.viewport.height > 0)) return null
  const warp0 = screenWarp(view, [1, 0, 0, 1, 0, 0])
  if (!warp0) return null
  const rect = screenRect(plan.box, view)
  const root = document.createElement('div')
  root.dataset.testid = 'rotation-source-preview'
  root.setAttribute('aria-hidden', 'true')
  Object.assign(root.style, {
    position: 'absolute', inset: '0', zIndex: '2', pointerEvents: 'none', overflow: 'hidden',
  })
  const worldView = {
    x: -view.x / view.zoom, y: -view.y / view.zoom,
    width: options.viewport.width / view.zoom, height: options.viewport.height / view.zoom,
  }
  const patches: HTMLElement[] = []
  for (const hole of plan.holes) {
    const visible = intersectArea(hole.box, worldView)
    if (!visible) continue
    const holeScreen = screenRect(visible, view)
    const patch = document.createElement('div')
    patch.dataset.testid = 'rotation-source-hole'
    patch.dataset.holeColor = hole.color
    Object.assign(patch.style, {
      position: 'absolute', left: `${holeScreen.x}px`, top: `${holeScreen.y}px`,
      width: `${holeScreen.width}px`, height: `${holeScreen.height}px`, background: hole.color,
    })
    root.append(patch)
    patches.push(patch)
  }
  const clipScreen = plan.clip ? screenRect(plan.clip, view) : null
  const paintHost = document.createElement('div')
  if (clipScreen) {
    paintHost.dataset.testid = 'rotation-source-clip'
    Object.assign(paintHost.style, {
      position: 'absolute', overflow: 'hidden',
      left: `${clipScreen.x}px`, top: `${clipScreen.y}px`,
      width: `${clipScreen.width}px`, height: `${clipScreen.height}px`,
    })
  } else Object.assign(paintHost.style, { position: 'absolute', inset: '0', overflow: 'visible' })
  const source = document.createElement('div')
  source.dataset.testid = 'rotation-source-paint'
  source.dataset.sourceBox = `${plan.box.x},${plan.box.y},${plan.box.width},${plan.box.height}`
  Object.assign(source.style, {
    position: 'absolute', left: `${rect.x - (clipScreen?.x ?? 0)}px`, top: `${rect.y - (clipScreen?.y ?? 0)}px`,
    width: `${rect.width}px`, height: `${rect.height}px`,
    transformOrigin: '0 0', willChange: 'transform',
  })
  let paintFailed = false
  let destroyed = false
  let destroyPaint: (() => void) | undefined
  let cleanupImageListeners: (() => void) | undefined
  if (plan.paint.kind === 'solid') source.style.background = plan.paint.color
  else {
    source.style.visibility = 'hidden'
    for (const patch of patches) patch.style.visibility = 'hidden'
    const image = document.createElement('img')
    image.alt = ''
    image.draggable = false
    const reveal = () => {
      if (destroyed) return
      source.style.visibility = ''
      for (const patch of patches) patch.style.visibility = ''
    }
    const onError = () => {
      if (destroyed) return
      paintFailed = true
      options.onPaintError?.()
      destroyPaint?.()
    }
    cleanupImageListeners = () => {
      image.removeEventListener('load', reveal)
      image.removeEventListener('error', onError)
      image.src = ''
    }
    image.addEventListener('load', reveal)
    image.addEventListener('error', onError)
    image.src = plan.paint.src
    if (image.complete && image.naturalWidth > 0) reveal()
    Object.assign(image.style, { width: '100%', height: '100%', objectFit: plan.paint.fit, display: 'block' })
    source.append(image)
  }
  paintHost.append(source)
  root.append(paintHost)
  const hidden = new Map<SVGElement, string>()
  concealCanvasFeedback(host, options.ids, hidden)
  let polygon: SVGPolygonElement | undefined
  let pillGroup: SVGGElement | undefined
  let pillRect: SVGRectElement | undefined
  let pillText: SVGTextElement | undefined
  if (options.drawSelection && options.corners.length >= 3) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('width', String(options.viewport.width))
    svg.setAttribute('height', String(options.viewport.height))
    Object.assign(svg.style, { position: 'absolute', inset: '0', overflow: 'visible' })
    polygon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon')
    polygon.setAttribute('fill', 'none')
    polygon.setAttribute('stroke', options.selectionColor ?? SELECTION_BLUE)
    polygon.setAttribute('stroke-width', String(SELECTION_UNION_STROKE_PX))
    svg.append(polygon)
    if (options.sizeLabel) {
      pillGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g')
      pillGroup.dataset.testid = 'rotation-source-size'
      pillRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
      pillRect.setAttribute('class', 'selection-chrome-frame selection-size-pill')
      pillRect.setAttribute('rx', '4')
      pillRect.setAttribute('fill', options.sizePillFill ?? options.selectionColor ?? SELECTION_BLUE)
      pillText = document.createElementNS('http://www.w3.org/2000/svg', 'text')
      pillText.setAttribute('text-anchor', 'middle')
      pillText.setAttribute('font-size', '10')
      pillText.setAttribute('fill', SIZE_PILL_TEXT)
      pillText.textContent = options.sizeLabel
      pillGroup.append(pillRect, pillText)
      svg.append(pillGroup)
    }
    root.append(svg)
  }
  let ownedHint: HTMLDivElement | undefined
  if (!options.onRotationHint) {
    ownedHint = document.createElement('div')
    ownedHint.className = 'canvas-rotation-hint'
    ownedHint.dataset.testid = 'rotation-feedback'
    ownedHint.setAttribute('role', 'status')
    ownedHint.style.left = '0'
    ownedHint.style.top = '0'
    ownedHint.style.display = 'none'
    root.append(ownedHint)
  }
  host.append(root)
  let holding = false
  let waiting: import('./model').DesignDocument | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const layer: GestureFollowLayer = {
    get holding() { return holding },
    get waiting() { return waiting },
    reconceal(next) { if (!destroyed) concealCanvasFeedback(next, options.ids, hidden) },
    place(worldDelta, screen, degrees) {
      if (destroyed) return
      const warp = screenWarp(view, worldDelta)
      if (!warp) return
      source.style.transform = `matrix(${elementMatrix(warp, rect).join(',')})`
      if (polygon) {
        const camera = followCamera(view)
        const rotatedWorld = options.corners.map(corner => apply(worldDelta, corner))
        polygon.setAttribute('points', rotatedWorld.map(corner => {
          const at = apply(camera, corner)
          return `${at.x},${at.y}`
        }).join(' '))
        if (pillGroup && pillRect && pillText && options.sizeLabel) {
          const layout = selectionSizePillLayout(rotatedWorld, bounds(rotatedWorld))
          const screenAnchor = apply(camera, layout.anchor)
          const boxW = selectionChromeChipWidth(options.sizeLabel, 10) + 12
          const boxH = 18
          const textY = screenAnchor.y + layout.offsetY
          pillRect.setAttribute('x', String(screenAnchor.x - boxW / 2))
          pillRect.setAttribute('y', String(textY - 13))
          pillRect.setAttribute('width', String(boxW))
          pillRect.setAttribute('height', String(boxH))
          pillText.setAttribute('x', String(screenAnchor.x))
          pillText.setAttribute('y', String(textY))
          const roundedAngle = Math.abs(layout.angle) >= 1e-4 ? Math.round(layout.angle * 100) / 100 : 0
          if (roundedAngle !== 0) {
            pillGroup.setAttribute('transform', `rotate(${layout.angle} ${screenAnchor.x} ${screenAnchor.y})`)
            pillGroup.dataset.pillAngle = String(roundedAngle)
          } else {
            pillGroup.removeAttribute('transform')
            delete pillGroup.dataset.pillAngle
          }
        }
      }
      if (degrees !== undefined) {
        if (options.onRotationHint) options.onRotationHint(screen, degrees)
        else if (ownedHint) {
          const clamped = clampRotationHintPosition(screen, options.viewport)
          ownedHint.style.display = 'block'
          ownedHint.style.transform = `translate3d(${clamped.x}px, ${clamped.y}px, 0)`
          ownedHint.textContent = formatRotationHint(degrees)
        }
      } else if (ownedHint) {
        ownedHint.style.display = 'none'
      }
    },
    holdForCommit() {
      holding = true
      if (ownedHint) ownedHint.style.display = 'none'
    },
    waitFor(next) {
      holding = true
      waiting = next
      clearTimeout(timer)
      timer = setTimeout(() => layer.destroy(), 1500)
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
      cleanupImageListeners?.()
      cleanupImageListeners = undefined
      restoreCanvasFeedbackVisibility(hidden)
      root.remove()
      options.onDestroy?.()
    },
  }
  destroyPaint = () => layer.destroy()
  if (paintFailed) queueMicrotask(() => { if (!destroyed) layer.destroy() })
  return layer
}

/** Scene entry metadata used to plan live captured-layer composited rotation
 * for general single layers (ellipse, text, vector, group, rounded rect,
 * strokes, effects, opacity < 1, wide-gamut) and multi-selection. */
export type RotationCompositeEntry = {
  id: string
  parent: string
  bounds: Bounds
  hitBounds?: Bounds
  ancestors: readonly string[]
  matrix: Matrix
}

export type RotationCompositeSprite = {
  /** World-space padded capture footprint for one selected root or merged cluster. */
  box: Bounds
  /** Optional stationary axis-aligned ancestor clip in world space. */
  clip?: Bounds
  /** Exact proven opaque ancestor/page backdrop rectangles when available. */
  holes?: readonly RotationBackdropPatch[]
  /** Fallback solid fill color if border sampling is unavailable. */
  fallbackHoleColor: string
}

export type RotationCompositePlan = {
  sprites: readonly RotationCompositeSprite[]
  ids: readonly string[]
}

export type RotationCompositeLayer = GestureFollowLayer & {
  readonly composite: true
  readonly spriteCount: number
}

export function isRotationCompositeLayer(layer: GestureFollowLayer | null | undefined): layer is RotationCompositeLayer {
  return !!layer && (layer as RotationCompositeLayer).composite === true
}

const MAX_COMPOSITE_ROOTS = 64

function finiteCompositeBox(box: Bounds): boolean {
  return [box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > AREA_EPS && box.height > AREA_EPS
}

function zoomBlurPad(node: DesignNode, effect: DesignNode['effects'][number]): number {
  const amount = effect.zoomBlur?.amount ?? effect.radius
  if (!(amount > 0)) return 0
  const near = Math.max(1e-6, Math.min(Math.pow(0.98, amount), Math.exp(-amount / 50)))
  const factor = Math.min(16, 1 / near - 1)
  const cx = (effect.zoomBlur?.center?.[0] ?? 0.5) * node.width
  const cy = (effect.zoomBlur?.center?.[1] ?? 0.5) * node.height
  const maxDist = Math.max(
    Math.hypot(0 - cx, 0 - cy),
    Math.hypot(node.width - cx, 0 - cy),
    Math.hypot(0 - cx, node.height - cy),
    Math.hypot(node.width - cx, node.height - cy),
  )
  return Math.max(Math.min(2048, maxDist * factor), 3 * amount) + 2
}

function rotationPaintPad(node: DesignNode, matrix: Matrix): number {
  const scale = Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3]))
  if (!(scale > 0) || !Number.isFinite(scale)) return Number.NaN
  let pad = 0
  for (const stroke of node.strokes) {
    if (!stroke.visible) continue
    const width = stroke.sideWeights ? Math.max(...stroke.sideWeights) : stroke.width
    const extra = width * 2
    if (extra > pad) pad = extra
  }
  for (const effect of node.effects) {
    if (!effect.visible) continue
    let extent = Math.abs(effect.radius) * 3 + Math.abs(effect.spread || 0) + Math.abs(effect.x || 0) + Math.abs(effect.y || 0)
    if (effect.kind === 'zoom-blur') extent = Math.max(extent, zoomBlurPad(node, effect))
    if (extent > pad) pad = extent
  }
  const scaled = pad * scale
  return Number.isFinite(scaled) && scaled <= 4096 ? scaled : Number.NaN
}

function paddedCompositeBounds(entry: RotationCompositeEntry, node: DesignNode | undefined): Bounds | null {
  const base = entry.hitBounds ?? entry.bounds
  if (![base.x, base.y, base.width, base.height].every(Number.isFinite) || base.width < 0 || base.height < 0) return null
  const extra = node ? rotationPaintPad(node, entry.matrix) : 0
  if (!Number.isFinite(extra)) return null
  const padded = extra > 0
    ? { x: base.x - extra, y: base.y - extra, width: base.width + extra * 2, height: base.height + extra * 2 }
    : base
  if (padded.width <= AREA_EPS && padded.height <= AREA_EPS) return null
  // Lines and zero-thickness strokes still need a small non-degenerate capture box.
  const minSpan = 2
  const x = padded.width < minSpan ? padded.x - (minSpan - padded.width) / 2 : padded.x
  const y = padded.height < minSpan ? padded.y - (minSpan - padded.height) / 2 : padded.y
  const width = Math.max(minSpan, padded.width)
  const height = Math.max(minSpan, padded.height)
  return finiteCompositeBox({ x, y, width, height }) ? { x, y, width, height } : null
}

function subtreeHasBackdropEffect(document: DesignDocument, rootId: string): boolean {
  const stack = [rootId]
  const seen = new Set<string>()
  while (stack.length) {
    const id = stack.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    const item = document.nodes[id]
    if (!item || !item.visible) continue
    if (item.effects.some(effect => effect.visible && (effect.kind === 'background-blur' || effect.kind === 'glass'))) {
      return true
    }
    for (const child of item.children) stack.push(child)
  }
  return false
}

function sameOptionalBounds(a: Bounds | undefined, b: Bounds | undefined): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return Math.abs(a.x - b.x) <= AREA_EPS && Math.abs(a.y - b.y) <= AREA_EPS &&
    Math.abs(a.width - b.width) <= AREA_EPS && Math.abs(a.height - b.height) <= AREA_EPS
}

/** Plan live captured-bitmap rotation for any general single layer (ellipse,
 * text, vector, group, frame with children, rounded rect, strokes, drop/inner
 * shadow, layer blur, opacity < 1, wide-gamut, Figma/Sketch) or multi-selection.
 * Rejects optical backdrop-sampling effects (background-blur/glass) and cases
 * where a stationary sibling already overlaps the initial capture footprint. */
export function rotationCompositePlan(input: {
  document: DesignDocument
  pageId: string
  ids: readonly string[]
  entries: readonly RotationCompositeEntry[]
}): RotationCompositePlan | null {
  const { document, pageId, ids, entries } = input
  const page = document.pages.find(item => item.id === pageId)
  if (!page || ids.length < 1 || ids.length > MAX_COMPOSITE_ROOTS || new Set(ids).size !== ids.length) return null
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  const selected = new Set(ids)
  if (ids.some(id => !byId.has(id) || !document.nodes[id]?.visible)) return null
  const roots = ids.filter(id => !byId.get(id)!.ancestors.some(ancestor => selected.has(ancestor)))
  if (!roots.length) return null
  for (const rootId of roots) {
    if (subtreeHasBackdropEffect(document, rootId)) return null
    for (const ancestorId of byId.get(rootId)!.ancestors) {
      const ancestor = document.nodes[ancestorId]
      if (ancestor?.booleanOperation || (ancestor?.layout && ancestor.layout.mode !== 'none')) return null
    }
  }

  const subtreeBounds = new Map<string, Bounds>()
  const addBounds = (id: string, box: Bounds) => {
    const previous = subtreeBounds.get(id)
    subtreeBounds.set(id, previous ? unionBounds([previous, box]) : box)
  }
  for (const entry of entries) {
    const node = document.nodes[entry.id]
    if (!node?.visible) continue
    const box = paddedCompositeBounds(entry, node)
    if (!box) continue
    addBounds(entry.id, box)
    for (const ancestor of entry.ancestors) addBounds(ancestor, box)
  }

  const rootSet = new Set(roots)
  const ancestorIds = new Set<string>()
  for (const rootId of roots) {
    for (const ancestorId of byId.get(rootId)!.ancestors) ancestorIds.add(ancestorId)
  }

  const rawSprites: RotationCompositeSprite[] = []
  for (const rootId of roots) {
    const node = document.nodes[rootId]
    const entry = byId.get(rootId)!
    let box = subtreeBounds.get(rootId)
    if (!box || !finiteCompositeBox(box)) return null
    const ownBox = paddedCompositeBounds(entry, node)
    if (!ownBox || !finiteCompositeBox(ownBox)) return null

    let clip: Bounds | undefined
    const ancestors: RotationAncestor[] = []
    for (const ancestorId of entry.ancestors) {
      const ancestorNode = document.nodes[ancestorId]
      const ancestorEntry = byId.get(ancestorId)
      if (!ancestorNode || !ancestorEntry) return null
      ancestors.push({ node: ancestorNode, matrix: ancestorEntry.matrix })
      if (ancestorNode.clip) {
        const ancestorBox = axisAlignedBox(ancestorNode, ancestorEntry.matrix)
        if (!ancestorBox) return null
        const next = clip ? intersectArea(clip, ancestorBox) : ancestorBox
        if (!next) return null
        clip = next
      }
    }
    if (node.clip) {
      // The node's own clip clips its descendants, not its own paint, shadow,
      // blur or stroke outside the box. Preserve those effect margins while
      // clipping children to the authored frame.
      const ownClip = axisAlignedBox(node, entry.matrix)
      if (ownClip) {
        const content = intersectArea(box, ownClip)
        box = content ? unionBounds([ownBox, content]) : ownBox
      } else box = unionBounds([box, ownBox])
    } else {
      box = unionBounds([box, ownBox])
    }
    if (clip) {
      const clipped = intersectArea(box, clip)
      if (!clipped) return null
      box = clipped
    }

    const parentId = entry.ancestors.at(-1)
    const parentNode = parentId ? document.nodes[parentId] : undefined
    const proven = proveRotationBackdrop({
      node, world: entry.matrix, others: [], center: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      degrees: 0, pageBackground: page.background,
      documentSpace: document.colorManagement?.documentSpace ?? 'srgb',
      parent: parentNode ?? null, ancestors, nodes: document.nodes,
      grid: false, checkerboard: false, pixelPreview: false,
    }, box, ancestors)
    // Lifting a rectangular crop rotates every background pixel inside it.
    // Accept the capture only when the proven backdrop behind the entire
    // padded box is one opaque color; otherwise an artboard/page boundary or
    // gradient would be baked into the sprite and swept across the document.
    if (!proven?.holes.length) return null
    const holeColor = proven.holes[0].color
    if (proven.holes.some(hole => hole.color !== holeColor)) return null
    rawSprites.push({
      box,
      ...(clip ? { clip } : {}),
      holes: proven.holes,
      fallbackHoleColor: gestureHoleColor(document, pageId, parentNode),
    })
  }

  // Merge selected sprites whose initial boxes overlap and share the same clip
  // so two selected overlapping siblings are captured once without erasing each other.
  const merged: RotationCompositeSprite[] = []
  for (const candidate of rawSprites) {
    let current = candidate
    let didMerge = true
    while (didMerge) {
      didMerge = false
      for (let index = merged.length - 1; index >= 0; index -= 1) {
        const existing = merged[index]
        if (!intersects(existing.box, current.box)) continue
        if (!sameOptionalBounds(existing.clip, current.clip)) return null
        const existingColor = existing.holes?.[0]?.color
        const currentColor = current.holes?.[0]?.color
        if (!existing.holes || !current.holes || existingColor !== currentColor) return null
        current = {
          box: unionBounds([existing.box, current.box]),
          ...(existing.clip ? { clip: existing.clip } : {}),
          holes: [...existing.holes, ...current.holes],
          fallbackHoleColor: existing.fallbackHoleColor,
        }
        merged.splice(index, 1)
        didMerge = true
      }
    }
    merged.push(current)
  }

  // Never capture pixels belonging to a stationary unselected sibling sitting
  // inside any sprite's initial bounding box.
  for (const entry of entries) {
    if (rootSet.has(entry.id) || ancestorIds.has(entry.id)) continue
    if (entry.ancestors.some(ancestor => rootSet.has(ancestor))) continue
    const stationary = document.nodes[entry.id]
    if (!stationary?.visible) continue
    const bounds = paddedCompositeBounds(entry, stationary)
    if (!bounds) continue
    if (merged.some(sprite => intersects(sprite.box, bounds))) return null
  }

  return { sprites: merged, ids: [...roots] }
}

export type CapturedPresentationSnapshot = {
  canvas: HTMLCanvasElement
  width: number
  height: number
  pixelRatio: number
}

function snapshotRotationPresentation(host: HTMLElement): CapturedPresentationSnapshot | null {
  const presentation = host.querySelector('.kernel-presentation[data-presentation-ready="true"]')
  if (!presentation) return null
  const hostBox = host.getBoundingClientRect()
  const pixelRatio = window.devicePixelRatio || 1
  if (!(pixelRatio > 0) || !(hostBox.width > 0) || !(hostBox.height > 0)) return null
  const pixelWidth = Math.ceil(hostBox.width * pixelRatio)
  const pixelHeight = Math.ceil(hostBox.height * pixelRatio)
  if (pixelWidth * pixelHeight > 8_388_608) return null
  const canvas = document.createElement('canvas')
  canvas.width = pixelWidth
  canvas.height = pixelHeight
  const context = canvas.getContext('2d')
  if (!context) return null
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
  const computed = (host.ownerDocument.defaultView ?? window).getComputedStyle
  const sources = Array.from(presentation.querySelectorAll('canvas')).filter(source => {
    const style = computed(source)
    return source.width > 0 && source.height > 0 && style.visibility !== 'hidden' &&
      style.display !== 'none' && source.getAttribute('aria-hidden') !== 'true'
  }).sort((a, b) => (Number(computed(a).zIndex) || 0) - (Number(computed(b).zIndex) || 0))
  if (!sources.length) return null
  for (const source of sources) {
    const rect = source.getBoundingClientRect()
    context.drawImage(source, rect.x - hostBox.x, rect.y - hostBox.y, rect.width, rect.height)
  }
  return { canvas, width: pixelWidth / pixelRatio, height: pixelHeight / pixelRatio, pixelRatio }
}

/** Lift the rendered pixels of single or multi-selected layers and rotate them
 * smoothly around the exact world rotation pivot at display refresh rate.
 * On release, exact kernel/WebGPU rendering replaces this transient layer. */
export function mountRotationComposite(host: HTMLElement, options: {
  plan: RotationCompositePlan
  view: FollowCamera
  viewport: { width: number; height: number }
  corners: readonly Point[]
  memberCorners?: readonly (readonly Point[])[]
  drawSelection: boolean
  selectionColor?: string
  sizeLabel?: string
  sizePillFill?: string
  ids: readonly string[]
  capturePresentation?: (host: HTMLElement) => CapturedPresentationSnapshot | null
  onRotationHint?: (screen: Point, degrees: number) => void
  onDestroy?: () => void
}): RotationCompositeLayer | null {
  const { plan, view } = options
  if (!(view.zoom > 0) || !(options.viewport.width > 0) || !(options.viewport.height > 0) || !plan.sprites.length) return null
  const warp0 = screenWarp(view, [1, 0, 0, 1, 0, 0])
  if (!warp0) return null
  let shot: CapturedPresentationSnapshot | null = null
  try { shot = (options.capturePresentation ?? snapshotRotationPresentation)(host) }
  catch { return null }
  if (!shot) return null
  const { canvas: background, width, height, pixelRatio } = shot
  const backgroundContext = background.getContext('2d')
  if (!backgroundContext) return null

  const worldView = {
    x: -view.x / view.zoom, y: -view.y / view.zoom,
    width: options.viewport.width / view.zoom, height: options.viewport.height / view.zoom,
  }
  const erases: HTMLElement[] = []
  const layers: HTMLElement[] = []
  const placed: Array<{ element: HTMLElement; origin: Point }> = []

  for (const sprite of plan.sprites) {
    const geometry = retainedCaptureGeometry(width, height, sprite.box, view, pixelRatio)
    if (!geometry) return null
    const foreground = document.createElement('canvas')
    foreground.width = geometry.pixelCrop.width
    foreground.height = geometry.pixelCrop.height
    const foregroundContext = foreground.getContext('2d')
    if (!foregroundContext) return null
    foregroundContext.drawImage(
      background,
      geometry.pixelCrop.x, geometry.pixelCrop.y, geometry.pixelCrop.width, geometry.pixelCrop.height,
      0, 0, geometry.pixelCrop.width, geometry.pixelCrop.height,
    )
    foreground.dataset.testid = 'rotation-composite-sprite'
    foreground.dataset.sourceBox = `${sprite.box.x},${sprite.box.y},${sprite.box.width},${sprite.box.height}`

    if (sprite.holes?.length) {
      for (const hole of sprite.holes) {
        const visible = intersectArea(hole.box, worldView)
        if (!visible) continue
        const holeScreen = screenRect(visible, view)
        const patch = document.createElement('div')
        patch.dataset.testid = 'rotation-composite-hole'
        patch.dataset.holeColor = hole.color
        Object.assign(patch.style, {
          position: 'absolute', left: `${holeScreen.x}px`, top: `${holeScreen.y}px`,
          width: `${holeScreen.width}px`, height: `${holeScreen.height}px`, background: hole.color,
        })
        erases.push(patch)
      }
    } else {
      let eraseColor = sprite.fallbackHoleColor
      if (geometry.pixelCrop.x >= 1 && geometry.pixelCrop.y >= 1 &&
          geometry.pixelCrop.x + geometry.pixelCrop.width < background.width &&
          geometry.pixelCrop.y + geometry.pixelCrop.height < background.height) {
        try {
          const sampled = uniformCropColor(backgroundContext, geometry.pixelCrop)
          if (sampled) eraseColor = `rgb(${sampled[0]}, ${sampled[1]}, ${sampled[2]})`
        } catch { /* Fall back to documented page/parent fill color. */ }
      }
      const patch = document.createElement('div')
      patch.dataset.testid = 'rotation-composite-hole'
      patch.dataset.holeColor = eraseColor
      Object.assign(patch.style, {
        position: 'absolute', left: `${geometry.crop.x}px`, top: `${geometry.crop.y}px`,
        width: `${geometry.crop.width}px`, height: `${geometry.crop.height}px`, background: eraseColor,
      })
      erases.push(patch)
    }

    const clipScreen = sprite.clip ? screenRect(sprite.clip, view) : null
    Object.assign(foreground.style, {
      position: 'absolute',
      left: `${geometry.crop.x - (clipScreen?.x ?? 0)}px`,
      top: `${geometry.crop.y - (clipScreen?.y ?? 0)}px`,
      width: `${geometry.crop.width}px`,
      height: `${geometry.crop.height}px`,
      transformOrigin: '0 0',
      willChange: 'transform',
    })
    if (clipScreen) {
      const clipHost = document.createElement('div')
      clipHost.dataset.testid = 'rotation-composite-clip'
      Object.assign(clipHost.style, {
        position: 'absolute', overflow: 'hidden', pointerEvents: 'none',
        left: `${clipScreen.x}px`, top: `${clipScreen.y}px`,
        width: `${clipScreen.width}px`, height: `${clipScreen.height}px`,
      })
      clipHost.append(foreground)
      layers.push(clipHost)
    } else {
      layers.push(foreground)
    }
    placed.push({ element: foreground, origin: { x: geometry.crop.x, y: geometry.crop.y } })
  }

  const root = document.createElement('div')
  root.dataset.testid = 'rotation-composite-preview'
  root.dataset.spriteCount = String(placed.length)
  root.setAttribute('aria-hidden', 'true')
  Object.assign(root.style, {
    position: 'absolute', inset: '0', zIndex: '2', pointerEvents: 'none', overflow: 'hidden',
  })
  root.append(...erases, ...layers)

  const hidden = new Map<SVGElement, string>()
  concealCanvasFeedback(host, options.ids, hidden)

  let polygon: SVGPolygonElement | undefined
  let pillGroup: SVGGElement | undefined
  let pillRect: SVGRectElement | undefined
  let pillText: SVGTextElement | undefined
  const memberPolygons: Array<{ element: SVGPolygonElement; corners: readonly Point[] }> = []
  if (options.drawSelection && options.corners.length >= 3) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('width', String(options.viewport.width))
    svg.setAttribute('height', String(options.viewport.height))
    Object.assign(svg.style, { position: 'absolute', inset: '0', overflow: 'visible' })
    const strokeColor = options.selectionColor ?? SELECTION_BLUE
    if (options.memberCorners && options.memberCorners.length > 1) {
      for (const corners of options.memberCorners) {
        if (corners.length < 3) continue
        const member = document.createElementNS('http://www.w3.org/2000/svg', 'polygon')
        member.dataset.testid = 'rotation-composite-member'
        member.setAttribute('fill', 'none')
        member.setAttribute('stroke', strokeColor)
        member.setAttribute('stroke-width', String(SELECTION_MEMBER_STROKE_PX))
        svg.append(member)
        memberPolygons.push({ element: member, corners })
      }
    }
    polygon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon')
    polygon.dataset.testid = 'rotation-composite-outline'
    polygon.setAttribute('fill', 'none')
    polygon.setAttribute('stroke', strokeColor)
    polygon.setAttribute('stroke-width', String(SELECTION_UNION_STROKE_PX))
    svg.append(polygon)
    if (options.sizeLabel) {
      pillGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g')
      pillGroup.dataset.testid = 'rotation-source-size'
      pillRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
      pillRect.setAttribute('class', 'selection-chrome-frame selection-size-pill')
      pillRect.setAttribute('rx', '4')
      pillRect.setAttribute('fill', options.sizePillFill ?? strokeColor)
      pillText = document.createElementNS('http://www.w3.org/2000/svg', 'text')
      pillText.setAttribute('text-anchor', 'middle')
      pillText.setAttribute('font-size', '10')
      pillText.setAttribute('fill', SIZE_PILL_TEXT)
      pillText.textContent = options.sizeLabel
      pillGroup.append(pillRect, pillText)
      svg.append(pillGroup)
    }
    root.append(svg)
  }

  let ownedHint: HTMLDivElement | undefined
  if (!options.onRotationHint) {
    ownedHint = document.createElement('div')
    ownedHint.className = 'canvas-rotation-hint'
    ownedHint.dataset.testid = 'rotation-feedback'
    ownedHint.setAttribute('role', 'status')
    ownedHint.style.left = '0'
    ownedHint.style.top = '0'
    ownedHint.style.display = 'none'
    root.append(ownedHint)
  }
  host.append(root)
  let destroyed = false
  let holding = false
  let waiting: DesignDocument | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const layer: RotationCompositeLayer = {
    composite: true,
    spriteCount: placed.length,
    get holding() { return holding },
    get waiting() { return waiting },
    reconceal(next) { if (!destroyed) concealCanvasFeedback(next, options.ids, hidden) },
    place(worldDelta, screen, degrees) {
      if (destroyed) return
      const warp = screenWarp(view, worldDelta)
      if (!warp) return
      for (const sprite of placed) {
        sprite.element.style.transform = `matrix(${elementMatrix(warp, sprite.origin).join(',')})`
      }
      const camera = followCamera(view)
      if (polygon) {
        const rotatedWorld = options.corners.map(corner => apply(worldDelta, corner))
        polygon.setAttribute('points', rotatedWorld.map(corner => {
          const at = apply(camera, corner)
          return `${at.x},${at.y}`
        }).join(' '))
        if (pillGroup && pillRect && pillText && options.sizeLabel) {
          const layout = selectionSizePillLayout(rotatedWorld, bounds(rotatedWorld))
          const screenAnchor = apply(camera, layout.anchor)
          const boxW = selectionChromeChipWidth(options.sizeLabel, 10) + 12
          const boxH = 18
          const textY = screenAnchor.y + layout.offsetY
          pillRect.setAttribute('x', String(screenAnchor.x - boxW / 2))
          pillRect.setAttribute('y', String(textY - 13))
          pillRect.setAttribute('width', String(boxW))
          pillRect.setAttribute('height', String(boxH))
          pillText.setAttribute('x', String(screenAnchor.x))
          pillText.setAttribute('y', String(textY))
          const roundedAngle = Math.abs(layout.angle) >= 1e-4 ? Math.round(layout.angle * 100) / 100 : 0
          if (roundedAngle !== 0) {
            pillGroup.setAttribute('transform', `rotate(${layout.angle} ${screenAnchor.x} ${screenAnchor.y})`)
            pillGroup.dataset.pillAngle = String(roundedAngle)
          } else {
            pillGroup.removeAttribute('transform')
            delete pillGroup.dataset.pillAngle
          }
        }
      }
      for (const member of memberPolygons) {
        member.element.setAttribute('points', member.corners.map(corner => {
          const at = apply(camera, apply(worldDelta, corner))
          return `${at.x},${at.y}`
        }).join(' '))
      }
      if (degrees !== undefined) {
        if (options.onRotationHint) options.onRotationHint(screen, degrees)
        else if (ownedHint) {
          const clamped = clampRotationHintPosition(screen, options.viewport)
          ownedHint.style.display = 'block'
          ownedHint.style.transform = `translate3d(${clamped.x}px, ${clamped.y}px, 0)`
          ownedHint.textContent = formatRotationHint(degrees)
        }
      } else if (ownedHint) {
        ownedHint.style.display = 'none'
      }
    },
    holdForCommit() {
      holding = true
      if (ownedHint) ownedHint.style.display = 'none'
    },
    waitFor(next) {
      holding = true
      waiting = next
      clearTimeout(timer)
      timer = setTimeout(() => layer.destroy(), 1500)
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
      root.remove()
      options.onDestroy?.()
    },
  }
  return layer
}
