import type { Bounds, DesignDocument, DesignNode, Matrix, Point } from './model'
import { intersectBounds, intersects, unionBounds } from './geometry'
import { apply, multiply } from './commands/affine'
import { maximumStrokeWidth } from './stroke-profile'
import { retainedCaptureGeometry } from './retained-board-capture'
import { concealCanvasFeedback, moveFrameTitleFeedback, restoreCanvasFeedbackTransforms, restoreCanvasFeedbackVisibility } from './canvas-move-feedback'
import {
  followCamera, gestureFollowCoversIds, gestureFollowMatchesView, visibleFollowBox,
  type FollowCamera, type GestureFollowLayer,
} from './gesture-follow'
import { SELECTION_BLUE, SELECTION_UNION_STROKE_PX } from './selection-blue'

/** A scene row the drag already published. Bounds stay in world space. */
export type GroupDragEntry = {
  id: string
  parent: string
  bounds: Bounds
  hitBounds?: Bounds
  ancestors: readonly string[]
  matrix: Matrix
}

export type GroupDragSprite = { box: Bounds; clip: Bounds | null }
export type GroupDragPreviewPlan = { sprites: readonly GroupDragSprite[]; stationary: readonly Bounds[] }

const MAX_ROOTS = 32
const MAX_STATIONARY_SIBLINGS = 160

function finiteBox(box: Bounds): boolean {
  return [box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > 0 && box.height > 0
}

function axisAligned(matrix: Matrix): boolean {
  return matrix.length === 6 && matrix.every(Number.isFinite) &&
    Math.abs(matrix[1]) < 1e-6 && Math.abs(matrix[2]) < 1e-6 && matrix[0] > 1e-6 && matrix[3] > 1e-6
}

function flows(node: DesignNode | undefined): boolean {
  return !!node?.layout && node.layout.mode !== 'none'
}

function paintPad(node: DesignNode, matrix: Matrix): number {
  const scale = Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3]))
  if (!(scale > 0) || !Number.isFinite(scale)) return Number.NaN
  let pad = 0
  const nodeWeightMax = Array.isArray(node.strokeWeights) && node.strokeWeights.length
    ? Math.max(0, ...node.strokeWeights)
    : 0
  for (const stroke of node.strokes) {
    if (!stroke.visible) continue
    const sideMax = stroke.sideWeights?.length ? Math.max(0, ...stroke.sideWeights) : 0
    const width = Math.max(sideMax, nodeWeightMax, maximumStrokeWidth(stroke))
    if (!Number.isFinite(width) || width < 0) return Number.NaN
    const miterLimit = stroke.miterLimit ?? 4
    if (!Number.isFinite(miterLimit) || miterLimit < 0) return Number.NaN
    const miterFactor = stroke.join === 'miter'
      ? (stroke.align === 'outside' ? Math.max(4, miterLimit) : Math.max(4, miterLimit / 2))
      : 4
    const hasMarker =
      (!!stroke.startMarker && stroke.startMarker !== 'none') ||
      (!!stroke.endMarker && stroke.endMarker !== 'none')
    const extent = width * (hasMarker ? Math.max(miterFactor, 6) : miterFactor)
    if (!Number.isFinite(extent)) return Number.NaN
    if (extent > pad) pad = extent
  }
  for (const effect of node.effects) {
    if (!effect.visible) continue
    const extent = Math.abs(effect.radius) * 3 + Math.abs(effect.spread || 0) + Math.abs(effect.x || 0) + Math.abs(effect.y || 0)
    if (extent > pad) pad = extent
  }
  const extra = pad * scale
  return Number.isFinite(extra) && extra <= 4096 ? extra : Number.NaN
}

function paddedEntry(entry: GroupDragEntry, node: DesignNode | undefined): Bounds | null {
  const base = entry.hitBounds ?? entry.bounds
  if (!finiteBox(base) && !(base.width === 0 || base.height === 0)) return null
  if (!node) return finiteBox(base) ? base : null
  const extra = paintPad(node, entry.matrix)
  if (!Number.isFinite(extra)) return null
  const box = extra > 0
    ? { x: base.x - extra, y: base.y - extra, width: base.width + extra * 2, height: base.height + extra * 2 }
    : base
  return finiteBox(box) ? box : null
}

function contains(outer: Bounds, inner: Bounds) {
  return inner.x >= outer.x && inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height
}

function geometryIsLocal(node: DesignNode) {
  return !node.mask && !node.booleanOperation && !node.connector && !node.fixedToViewport &&
    !node.sketchFade && !node.repeat && !node.spatial && !node.board && !node.bindings &&
    !node.styleRefs && !node.instance && !node.textPath && !node.pathOffset &&
    !node.vectorBrush && !node.dynamicStroke && !node.codeLayer &&
    !node.effects.some(effect => effect.visible)
}

function flatPlate(node: DesignNode) {
  const paint = node.fills.filter(fill => fill.visible)
  return (node.kind === 'frame' || node.kind === 'rectangle') && paint.length === 1 &&
    paint[0].kind === 'solid' && paint[0].blend === 'normal' && paint[0].opacity === 1 &&
    /^#[\da-f]{6}$/i.test(paint[0].color) && node.radii.every(radius => radius === 0)
}

/** A lifted crop needs a uniform underlay and paint that stays local to it. */
export function groupDragPreviewPlan(
  document: DesignDocument,
  pageId: string,
  ids: readonly string[],
  entries: readonly GroupDragEntry[],
): GroupDragPreviewPlan | null {
  const page = document.pages.find(item => item.id === pageId)
  if (!page || ids.length < 1 || ids.length > MAX_ROOTS || new Set(ids).size !== ids.length) return null
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  const selected = new Set(ids)
  if (ids.some(id => !byId.has(id))) return null
  const roots = ids.filter(id => !byId.get(id)!.ancestors.some(ancestor => selected.has(ancestor)))
  if (!roots.length) return null
  if (roots.length === 1 && (document.nodes[roots[0]]?.children.length ?? 0) === 0) return null

  const subtree = new Map<string, Bounds>()
  const unresolved = new Set<string>()
  const add = (id: string, box: Bounds) => {
    const previous = subtree.get(id)
    subtree.set(id, previous ? unionBounds([previous, box]) : box)
  }
  for (const entry of entries) {
    const node = document.nodes[entry.id]
    if (node?.visible && (!geometryIsLocal(node) || !Number.isFinite(paintPad(node, entry.matrix)))) {
      unresolved.add(entry.id)
      for (const ancestor of entry.ancestors) unresolved.add(ancestor)
    }
    const box = paddedEntry(entry, node)
    if (!box) continue
    add(entry.id, box)
    for (const ancestor of entry.ancestors) add(ancestor, box)
  }

  const rootSet = new Set(roots)
  const moving = (id: string) => {
    if (rootSet.has(id)) return true
    const entry = byId.get(id)
    return !!entry && entry.ancestors.some(ancestor => rootSet.has(ancestor))
  }

  const sprites: GroupDragSprite[] = []
  for (const id of roots) {
    const node = document.nodes[id]
    const entry = byId.get(id)
    if (!node?.visible || !entry || unresolved.has(id) || node.opacity !== 1 ||
        !['normal', 'pass-through'].includes(node.blend) || flows(document.nodes[entry.parent])) return null
    let box = subtree.get(id)
    if (!box || !finiteBox(box)) return null
    let clip: Bounds | null = null
    for (const ancestorId of [...entry.ancestors].reverse()) {
      const ancestor = document.nodes[ancestorId]
      const ancestorEntry = byId.get(ancestorId)
      if (!ancestor || !ancestorEntry) return null
      if (!geometryIsLocal(ancestor) || flows(ancestor) || ancestor.opacity !== 1 ||
        !['normal', 'pass-through'].includes(ancestor.blend) || ancestor.strokes.some(stroke => stroke.visible)) return null
      const painted = ancestor.fills.some(fill => fill.visible)
      if (!painted && !ancestor.clip) continue
      if ((painted && !flatPlate(ancestor)) || ancestor.radii.some(radius => radius !== 0) ||
        !axisAligned(ancestorEntry.matrix)) return null
      const next = intersectBounds(clip ?? ancestorEntry.bounds, ancestorEntry.bounds)
      if (!next) return null
      clip = next
    }
    if (node.clip) {
      if (!axisAligned(entry.matrix)) return null
      const fitted = intersectBounds(box, entry.bounds)
      if (!fitted) return null
      box = fitted
    }
    if (clip && !contains(clip, box)) return null
    sprites.push({ box, clip })
  }
  for (let i = 0; i < sprites.length; i++) {
    for (let j = i + 1; j < sprites.length; j++) {
      if (intersects(sprites[i].box, sprites[j].box)) return null
    }
  }

  const stationary = new Map<string, Bounds>()
  for (const rootId of roots) {
    let cursor = rootId
    let parentId: string | undefined = byId.get(cursor)?.parent
    const guard = new Set<string>()
    while (parentId && !guard.has(cursor)) {
      guard.add(cursor)
      const siblings = parentId === pageId ? page.children : document.nodes[parentId]?.children
      if (!siblings) return null
      const index = siblings.indexOf(cursor)
      if (index < 0) return null
      for (const siblingId of siblings) {
        if (siblingId === cursor || moving(siblingId) || stationary.has(siblingId)) continue
        const sibling = document.nodes[siblingId]
        if (!sibling?.visible) continue
        const bounds = subtree.get(siblingId)
        if (!bounds || !finiteBox(bounds) || unresolved.has(siblingId)) return null
        if (sprites.some(sprite => intersects(sprite.box, bounds))) return null
        stationary.set(siblingId, bounds)
        if (stationary.size > MAX_STATIONARY_SIBLINGS) return null
      }
      if (parentId === pageId) break
      cursor = parentId
      parentId = byId.get(cursor)?.parent
    }
  }
  return { sprites, stationary: [...stationary.values()] }
}

function pureTranslation(matrix: Matrix): boolean {
  return matrix.length === 6 && matrix.every(Number.isFinite) &&
    matrix[0] === 1 && matrix[1] === 0 && matrix[2] === 0 && matrix[3] === 1
}

export function groupDragFits(plan: GroupDragPreviewPlan, translation: Matrix, margin: number) {
  if (!Number.isFinite(margin) || margin < 0 || !pureTranslation(translation)) return false
  return plan.sprites.every(({ box, clip }) => {
    if (!finiteBox(box)) return false
    const source = {
      x: box.x - margin, y: box.y - margin,
      width: box.width + margin * 2, height: box.height + margin * 2,
    }
    const target = { ...source, x: source.x + translation[4], y: source.y + translation[5] }
    if (!finiteBox(source) || !finiteBox(target)) return false
    return (!clip || (finiteBox(clip) && contains(clip, source) && contains(clip, target))) &&
      plan.stationary.every(bounds => finiteBox(bounds) && !intersects(source, bounds) && !intersects(target, bounds))
  })
}

/** Reusing an already sampled pixel is exact on the same device lattice. */
export function groupDragDeviceOffset(matrix: Matrix, zoom: number, dpr: number): Point | undefined {
  if (matrix[0] !== 1 || matrix[1] !== 0 || matrix[2] !== 0 || matrix[3] !== 1 ||
    !(dpr > 0) || !(zoom > 0)) return
  const x = matrix[4] * zoom * dpr, y = matrix[5] * zoom * dpr
  const dx = Math.round(x), dy = Math.round(y)
  if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy) ||
    Math.abs(dx - x) > 1e-7 || Math.abs(dy - y) > 1e-7) return
  return { x: dx / dpr, y: dy / dpr }
}

type PixelCrop = { x: number; y: number; width: number; height: number }

export function uniformCropColor(context: Pick<CanvasRenderingContext2D, 'getImageData'>, crop: PixelCrop) {
  const { x, y, width, height } = crop
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height) ||
    x < 1 || y < 1 || width <= 0 || height <= 0) return
  const top = context.getImageData(x - 1, y - 1, width + 2, 1).data
  const color = top.slice(0, 4)
  if (color[3] !== 255) return
  const border = [
    top, context.getImageData(x - 1, y + height, width + 2, 1).data,
    context.getImageData(x - 1, y, 1, height).data,
    context.getImageData(x + width, y, 1, height).data,
  ]
  if (!border.every(strip => strip.every((value, i) => value === color[i % 4]))) return
  return color
}

export type GroupDragLayer = GestureFollowLayer & {
  readonly group: true
  readonly plan: GroupDragPreviewPlan
  canPlace(translation: Matrix, margin?: number): boolean
}

export function isGroupDragLayer(layer: GestureFollowLayer): layer is GroupDragLayer {
  return (layer as GroupDragLayer).group === true
}

/** Reuse a held group-drag snapshot when the next translation covers the same
 * selection and camera safely; retire any incompatible held preview. */
export function reclaimGroupDragLayer(
  existing: GestureFollowLayer | null,
  ids: readonly string[],
  view: FollowCamera,
  matrix: Matrix,
  margin: number,
  drop: () => void,
): 'reclaimed' | 'none' | 'blocked' {
  if (!existing) return 'none'
  if (!isGroupDragLayer(existing)) {
    if (existing.holding) { drop(); return 'none' }
    return 'blocked'
  }
  if (!existing.holding) return 'blocked'
  if (gestureFollowCoversIds(existing, ids) && gestureFollowMatchesView(existing, view) && existing.canPlace(matrix, margin)) {
    existing.reclaim?.()
    return 'reclaimed'
  }
  drop()
  return 'blocked'
}

function snapshotPresentation(host: HTMLElement): { canvas: HTMLCanvasElement; width: number; height: number; pixelRatio: number } | null {
  const presentation = host.querySelector('.kernel-presentation[data-presentation-ready="true"]')
  if (!presentation) { host.dataset.boardCapture = 'not-ready'; return null }
  const hostBox = host.getBoundingClientRect()
  const pixelRatio = window.devicePixelRatio || 1
  if (!(pixelRatio > 0) || !(hostBox.width > 0) || !(hostBox.height > 0)) return null
  const pixelWidth = Math.ceil(hostBox.width * pixelRatio)
  const pixelHeight = Math.ceil(hostBox.height * pixelRatio)
  if (pixelWidth * pixelHeight > 8_388_608) { host.dataset.boardCapture = 'clipped-or-over-budget'; return null }
  const canvas = document.createElement('canvas')
  canvas.width = pixelWidth
  canvas.height = pixelHeight
  const context = canvas.getContext('2d')
  if (!context) return null
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
  const sources = Array.from(presentation.querySelectorAll('canvas')).filter(source => {
    const style = getComputedStyle(source)
    return source.width > 0 && source.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && source.getAttribute('aria-hidden') !== 'true'
  }).sort((a, b) => (Number(getComputedStyle(a).zIndex) || 0) - (Number(getComputedStyle(b).zIndex) || 0))
  if (!sources.length) { host.dataset.boardCapture = 'empty'; return null }
  for (const source of sources) {
    const rect = source.getBoundingClientRect()
    context.drawImage(source, rect.x - hostBox.x, rect.y - hostBox.y, rect.width, rect.height)
  }
  host.dataset.boardCapture = 'captured'
  return { canvas, width: pixelWidth / pixelRatio, height: pixelHeight / pixelRatio, pixelRatio }
}

function screenRect(box: Bounds, view: FollowCamera) {
  const origin = apply(followCamera(view), { x: box.x, y: box.y })
  const far = apply(followCamera(view), { x: box.x + box.width, y: box.y + box.height })
  if (![origin.x, origin.y, far.x, far.y].every(Number.isFinite) || !(far.x > origin.x) || !(far.y > origin.y)) return null
  return { x: origin.x, y: origin.y, width: far.x - origin.x, height: far.y - origin.y }
}

/** Lift the already presented pixels of a group or a multi-layer selection
 * and move those sprites with the pointer. The exact renderer replaces them
 * on release. A failed snapshot leaves the existing path. */
export function mountGroupDragPreview(host: HTMLElement, options: {
  plan: GroupDragPreviewPlan
  view: FollowCamera
  corners: readonly Point[]
  drawSelection: boolean
  selectionColor?: string
  ids: readonly string[]
  onDestroy?: () => void
}): GroupDragLayer | null {
  let shot: ReturnType<typeof snapshotPresentation>
  try { shot = snapshotPresentation(host) } catch { return null }
  if (!shot) return null
  const { canvas: background, width, height, pixelRatio } = shot
  const context = background.getContext('2d')
  if (!context) return null
  const placed: HTMLElement[] = []
  const layers: HTMLElement[] = []
  const erases: HTMLElement[] = []
  for (const sprite of options.plan.sprites) {
    let box = sprite.box
    if (sprite.clip) {
      const fitted = intersectBounds(box, sprite.clip)
      if (!fitted) return null
      box = fitted
    }
    const visible = visibleFollowBox(box, options.view, width, height)
    if (!visible || !contains(visible, box)) return null
    const geometry = retainedCaptureGeometry(width, height, box, options.view, pixelRatio)
    if (!geometry || geometry.pixelCrop.x < 1 || geometry.pixelCrop.y < 1 ||
      geometry.pixelCrop.x + geometry.pixelCrop.width >= background.width ||
      geometry.pixelCrop.y + geometry.pixelCrop.height >= background.height) return null
    let color: Uint8ClampedArray | undefined
    try { color = uniformCropColor(context, geometry.pixelCrop) }
    catch { return null }
    if (!color) return null
    const foreground = document.createElement('canvas')
    foreground.width = geometry.pixelCrop.width
    foreground.height = geometry.pixelCrop.height
    const foregroundContext = foreground.getContext('2d')
    if (!foregroundContext) return null
    foregroundContext.drawImage(background, geometry.pixelCrop.x, geometry.pixelCrop.y, geometry.pixelCrop.width, geometry.pixelCrop.height,
      0, 0, geometry.pixelCrop.width, geometry.pixelCrop.height)
    foreground.style.cssText = `position:absolute;left:${geometry.crop.x}px;top:${geometry.crop.y}px;width:${geometry.crop.width}px;height:${geometry.crop.height}px;will-change:transform;transform-origin:0 0`
    // Patch only the old source pixels. A duplicate full viewport would
    // composite stationary semitransparent layers twice.
    const erase = document.createElement('div')
    erase.dataset.groupDragErase = 'true'
    const { x, y, width: cropWidth, height: cropHeight } = geometry.crop
    Object.assign(erase.style, {
      position: 'absolute', left: `${x}px`, top: `${y}px`, width: `${cropWidth}px`, height: `${cropHeight}px`,
      backgroundColor: `rgb(${color[0]}, ${color[1]}, ${color[2]})`,
    })
    erases.push(erase)
    let layer: HTMLElement = foreground
    if (sprite.clip) {
      const clip = screenRect(sprite.clip, options.view)
      if (!clip) return null
      const frame = document.createElement('div')
      Object.assign(frame.style, {
        position: 'absolute', overflow: 'hidden', pointerEvents: 'none',
        left: `${clip.x}px`, top: `${clip.y}px`, width: `${clip.width}px`, height: `${clip.height}px`,
      })
      foreground.style.left = `${geometry.crop.x - clip.x}px`
      foreground.style.top = `${geometry.crop.y - clip.y}px`
      frame.append(foreground)
      layer = frame
    }
    layers.push(layer)
    placed.push(foreground)
  }
  if (!placed.length) return null
  const root = document.createElement('div')
  root.dataset.testid = 'group-drag-preview'
  root.dataset.groupFollow = 'true'
  root.dataset.spriteCount = String(placed.length)
  root.setAttribute('aria-hidden', 'true')
  Object.assign(root.style, {
    position: 'absolute', inset: '0', zIndex: '2', pointerEvents: 'none', overflow: 'hidden',
  })
  root.append(...erases, ...layers)
  const hidden = new Map<SVGElement, string>()
  const movedTitles = new Map<SVGElement, string>()
  concealCanvasFeedback(host, options.ids, hidden, { preserveFrameTitles: true })
  let polygon: SVGPolygonElement | undefined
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
  host.append(root)
  const capturedView: FollowCamera = { x: options.view.x, y: options.view.y, zoom: options.view.zoom }
  let destroyed = false
  let holding = false
  let waiting: DesignDocument | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let baseDelta: Matrix | undefined
  let lastDelta: Matrix | undefined
  const effectiveDelta = (delta: Matrix) => baseDelta ? multiply(delta, baseDelta) : delta
  const layer: GroupDragLayer = {
    group: true,
    plan: options.plan,
    ids: options.ids,
    drawsSelection: Boolean(polygon),
    view: capturedView,
    get holding() { return holding },
    get waiting() { return waiting },
    reconceal(next) { if (!destroyed && !holding) concealCanvasFeedback(next, options.ids, hidden, { preserveFrameTitles: true }) },
    canPlace(worldDelta, margin = 0) {
      const effective = effectiveDelta(worldDelta)
      return !destroyed && !!groupDragDeviceOffset(effective, capturedView.zoom, pixelRatio) &&
        groupDragFits(options.plan, effective, margin)
    },
    place(worldDelta, _screen) {
      if (destroyed) return
      const started = import.meta.env.DEV ? performance.now() : 0
      const effective = effectiveDelta(worldDelta)
      const offset = groupDragDeviceOffset(effective, capturedView.zoom, pixelRatio)
      if (!offset) return
      lastDelta = effective
      for (const sprite of placed) sprite.style.transform = `translate(${offset.x}px, ${offset.y}px)`
      moveFrameTitleFeedback(host, options.ids, { x: effective[4], y: effective[5] }, movedTitles)
      if (polygon) {
        const camera = followCamera(capturedView)
        polygon.setAttribute('points', options.corners.map(corner => {
          const at = apply(camera, apply(effective, corner))
          return `${at.x},${at.y}`
        }).join(' '))
      }
      if (import.meta.env.DEV) {
        const samples = root.dataset.placeSamples ? JSON.parse(root.dataset.placeSamples) as number[] : []
        samples.push(performance.now() - started)
        root.dataset.placeSamples = JSON.stringify(samples.slice(-120))
      }
    },
    holdForCommit() {
      holding = true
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
      if (polygon) polygon.style.display = ''
      if (!destroyed) concealCanvasFeedback(host, options.ids, hidden, { preserveFrameTitles: true })
    },
    waitFor(next) {
      holding = true
      waiting = next
      if (polygon) polygon.style.display = 'none'
      restoreCanvasFeedbackVisibility(hidden)
      restoreCanvasFeedbackTransforms(movedTitles)
      clearTimeout(timer)
      timer = setTimeout(() => layer.destroy(), 4000)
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
