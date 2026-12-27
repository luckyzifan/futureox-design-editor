import { prepareRadiusEdit } from './node-binding-cleanup'
import { apply, around, inverse, multiply, rotate, translate } from './commands/affine'
import { convertEncoded, formatUnit } from './color-field'
import { MAX_GRADIENT_STOPS, type DesignNode, type Effect, type Matrix, type Paint, type Point } from './model'
import { blurStopOffset } from './blur-settings'

/** Same object-bounding-box line as Renderer.gradientLine and the kernel angle projection. */
function gradientLine(angle: number) {
  const radians = (angle * Math.PI) / 180
  const x = Math.cos(radians)
  const y = Math.sin(radians)
  const half = (Math.abs(x) + Math.abs(y)) / 2
  return { x1: 0.5 - x * half, y1: 0.5 - y * half, x2: 0.5 + x * half, y2: 0.5 + y * half }
}

/** TL, TR, BR, BL. Matches FIG import and the kernel rectangle. */
export type CornerIndex = 0 | 1 | 2 | 3

/** Radius consumed by each corner before smoothing. Same limit as design-kernel `fitted_radii`. */
export function fittedCornerRadii(width: number, height: number, radii: readonly number[]): [number, number, number, number] {
  if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) return [0,0,0,0]
  const source = [0, 1, 2, 3].map((i) => {
    const value = radii[i] ?? 0
    return Number.isFinite(value) ? Math.max(0, value) : 0
  })
  return source.map((radius, index) => {
    if (radius === 0) return 0
    const horizontal = index === 0 ? 1 : index === 1 ? 0 : index === 2 ? 3 : 2
    const vertical = 3 - index
    const limit = Math.min(
      width * radius / (radius + source[horizontal]),
      height * radius / (radius + source[vertical]),
    )
    return Math.min(radius, limit)
  }) as [number, number, number, number]
}

export function rectangleCornerTarget(node: Pick<DesignNode, 'kind' | 'network' | 'vectorGeometry' | 'booleanOperation'>): boolean {
  if (node.booleanOperation) return true
  return (node.kind === 'rectangle' || node.kind === 'frame' || node.kind === 'section') && !node.network && !node.vectorGeometry
}

/** Boolean/combined shapes expose one result-wide outer-contour radius. */
export function uniformCornerTarget(node: Pick<DesignNode, 'booleanOperation'>): boolean {
  return !!node.booleanOperation
}

export function cornerDisplayRadii(node: Pick<DesignNode, 'radii' | 'booleanOperation'>): readonly number[] {
  return node.booleanOperation ? [node.radii[0] ?? 0, node.radii[0] ?? 0, node.radii[0] ?? 0, node.radii[0] ?? 0] : node.radii
}

export function cornerHandlePoint(width: number, height: number, radii: readonly number[], index: CornerIndex, minInset: number): Point {
  const fitted = fittedCornerRadii(width, height, radii)[index]
  const corner = [
    { x: 0, y: 0, ix: 1, iy: 1 },
    { x: width, y: 0, ix: -1, iy: 1 },
    { x: width, y: height, ix: -1, iy: -1 },
    { x: 0, y: height, ix: 1, iy: -1 },
  ][index]
  const limit = maxCornerRadius(width, height)
  const inset = Math.min(limit, Math.max(fitted, Math.max(0, minInset) / Math.SQRT2))
  return {
    x: Math.max(0, Math.min(width, corner.x + corner.ix * inset)),
    y: Math.max(0, Math.min(height, corner.y + corner.iy * inset)),
  }
}

/** A corner radius never exceeds half the shorter side, matching Figma and
 * Sketch. The authored maximum is independent of the fitted shared-edge limit. */
export function maxCornerRadius(width: number, height: number): number {
  if (!(width > 0) || !(height > 0)) return 0
  return Math.min(width, height) / 2
}

/** Authored radius from the pointer, before the kernel fits it against the neighbouring corners. */
export function cornerRadiusAtPointer(width: number, height: number, index: CornerIndex, local: Point): number {
  const inset = index === 0 ? Math.min(local.x, local.y)
    : index === 1 ? Math.min(width - local.x, local.y)
      : index === 2 ? Math.min(width - local.x, height - local.y)
        : Math.min(local.x, height - local.y)
  if (!Number.isFinite(inset)) return 0
  return Math.max(0, Math.min(inset, maxCornerRadius(width, height)))
}

export function cornerRadiiAfterDrag(
  width: number, height: number, radii: readonly number[], index: CornerIndex, local: Point, uniform: boolean, start?: Point,
): [number, number, number, number] {
  const limit = maxCornerRadius(width, height)
  let next = cornerRadiusAtPointer(width, height, index, local)
  if (start) {
    const dx = (local.x - start.x) * (index === 0 || index === 3 ? 1 : -1)
    const dy = (local.y - start.y) * (index < 2 ? 1 : -1)
    // Continuous projection along the inward corner bisector starting from the
    // visually clamped radius eliminates the 45° sign-flip cliff and shrunk-pill deadzone (#4972).
    const change = dx + dy
    const base = Math.max(0, Math.min(limit, radii[index] ?? 0))
    next = Number.isFinite(change) ? Math.max(0, Math.min(limit, base + change)) : base
  }
  if (uniform) return [next, next, next, next]
  const copy: [number, number, number, number] = [
    radii[0] ?? 0, radii[1] ?? 0, radii[2] ?? 0, radii[3] ?? 0,
  ]
  copy[index] = next
  return copy
}

/** Keep Max responsive to resizing through the existing fitted-radii rule.
 * This is the largest authored radius supported by the editor. */
export const MAX_SKETCH_RADIUS = 1e7

export function toggleSketchMaxRadius(n: DesignNode, index?: number) {
  prepareRadiusEdit(n,index)
  if (index === undefined) {
    const next = n.radii.every(r => r === MAX_SKETCH_RADIUS) ? 0 : MAX_SKETCH_RADIUS
    n.radii = [next, next, next, next]
  } else {
    n.radii[index] = n.radii[index] === MAX_SKETCH_RADIUS ? 0 : MAX_SKETCH_RADIUS
  }
}

export function sketchRadiiAfterDrag(
  n: DesignNode, index: CornerIndex, local: Point, start: Point, single: boolean, all: boolean,
): DesignNode['radii'] {
  const base = n.radii[index] === MAX_SKETCH_RADIUS ? fittedCornerRadii(n.width, n.height, n.radii) : n.radii
  const next = cornerRadiiAfterDrag(n.width, n.height, base, index, local, false, start)[index]
  return n.radii.map((r, i) =>
    i === index || (!single && (all || r === n.radii[index])) ? next : r) as DesignNode['radii']
}

/** Direction of the analytic glass light for an unrotated node. Angle 0 points down. */
export function glassLightDirection(angleDeg: number): Point {
  const angle = (angleDeg * Math.PI) / 180 + Math.PI / 2
  return { x: Math.cos(angle), y: Math.sin(angle) }
}

export function glassLightAngle(dx: number, dy: number, snap: boolean, fallback: number): number {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return fallback
  let angle = Math.atan2(-dx, dy) * 180 / Math.PI
  if (snap) angle = Math.round(angle / 15) * 15
  angle = ((angle + 180) % 360 + 360) % 360 - 180
  return angle === -180 ? 180 : angle
}

export function glassHandleLocal(width: number, height: number, angleDeg: number, reach: number): Point {
  const direction = glassLightDirection(angleDeg)
  return { x: width / 2 + direction.x * reach, y: height / 2 + direction.y * reach }
}

/** World-space glass light origin and handle, keeping light direction world-consistent
 * across layer rotations to match the Rust kernel (`optics.rs`). */
export function glassHandleWorld(
  matrix: Matrix, width: number, height: number, angleDeg: number, extraReachWorld: number,
): { origin: Point; handle: Point } {
  const origin = apply(matrix, { x: width / 2, y: height / 2 })
  const sx = Math.hypot(matrix[0], matrix[1]) || 1
  const sy = Math.hypot(matrix[2], matrix[3]) || 1
  const reach = Math.hypot(width * sx, height * sy) / 2 + extraReachWorld
  const direction = glassLightDirection(angleDeg)
  return {
    origin,
    handle: { x: origin.x + direction.x * reach, y: origin.y + direction.y * reach },
  }
}

export function firstGlass(node: Pick<DesignNode, 'effects'>): { index: number; angle: number } | null {
  for (let index = 0; index < node.effects.length; index++) {
    const effect = node.effects[index]
    // Sketch material glass uses an isotropic rim highlight; lightAngle has no
    // optical effect, so it must not expose a directional canvas handle.
    if (effect.visible && effect.kind === 'glass' && effect.glass && effect.glass.material === undefined)
      return { index, angle: effect.glass.lightAngle }
  }
  return null
}

const identityMatrix: Matrix = [1, 0, 0, 1, 0, 0]
const TAU = Math.PI * 2

function clampOffset(offset: number) {
  return Number.isFinite(offset) ? Math.max(0, Math.min(1, offset)) : 0
}
function gradientTransform(transform?: Matrix): Matrix {
  return transform ?? identityMatrix
}
function gradientTransformInverse(transform?: Matrix): Matrix | null {
  if (!transform) return identityMatrix
  try {
    const value = inverse(transform)
    return value.every(Number.isFinite) ? value : null
  } catch {
    return null
  }
}
function linearVector(m: Matrix, p: Point): Point {
  return { x: m[0] * p.x + m[2] * p.y, y: m[1] * p.x + m[3] * p.y }
}
function lerpPoint(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
}

/** Geometry of the kernel gradient parameterisation in local pixel space.
 * `start` is t=0 and `end` is t=1 along the editable axis; radial, diamond and
 * angular gradients start at the transformed gradient centre (0.5, 0.5)
 * rather than the object's left edge. */
export function gradientGeometry(
  width: number, height: number, angle: number, kind = 'linear', transform?: Matrix,
) {
  const finiteAngle = Number.isFinite(angle) ? angle : 0
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 1
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 1
  const matrix = gradientTransform(transform)
  const inverseMatrix = gradientTransformInverse(transform) ?? identityMatrix
  const toUv = (local: Point): Point => ({ x: local.x / safeWidth, y: local.y / safeHeight })
  const toLocal = (uv: Point): Point => ({ x: uv.x * safeWidth, y: uv.y * safeHeight })
  const mapGradient = (g: Point): Point => toLocal(apply(matrix, g))
  const sampleGradient = (local: Point): Point => apply(inverseMatrix, toUv(local))
  const radians = (finiteAngle * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)

  if (kind === 'radial') {
    const center = mapGradient({ x: 0.5, y: 0.5 })
    const { primary } = crossBasis(safeWidth, safeHeight, finiteAngle)
    // `reach` is measured in the paint's unit-gradient disk, where the radial
    // curve t=1 lies at radius .5 around (.5,.5). Map the requested local
    // direction into gradient space once, normalize it, then apply the paint
    // matrix once to return to local UV; multiplying the local step by the
    // matrix again would shrink a 0.5× transform to 0.25×.
    const mappedPrimary = linearVector(inverseMatrix, primary)
    const length = Math.hypot(mappedPrimary.x, mappedPrimary.y)
    const reach = 0.5
    const direction = length > 1e-12
      ? { x: mappedPrimary.x / length, y: mappedPrimary.y / length }
      : primary
    const end = toLocal(apply(matrix, {
      x: 0.5 + direction.x * reach,
      y: 0.5 + direction.y * reach,
    }))
    return {
      center, start: center, end,
      pointAt: (offset: number) => lerpPoint(center, end, clampOffset(offset)),
      offsetAt: (local: Point) => {
        const g = sampleGradient(local)
        return clampOffset(2 * Math.hypot(g.x - 0.5, g.y - 0.5))
      },
    }
  }
  if (kind === 'diamond') {
    const center = mapGradient({ x: 0.5, y: 0.5 })
    const end = mapGradient({ x: 0.5 + 0.5 * cos, y: 0.5 + 0.5 * sin })
    return {
      center, start: center, end,
      pointAt: (offset: number) => lerpPoint(center, end, clampOffset(offset)),
      offsetAt: (local: Point) => {
        const g = sampleGradient(local)
        const dx = g.x - 0.5, dy = g.y - 0.5
        return clampOffset(2 * (Math.abs(dx * cos + dy * sin) + Math.abs(-dx * sin + dy * cos)))
      },
    }
  }
  if (kind === 'angular') {
    const center = mapGradient({ x: 0.5, y: 0.5 })
    const end = mapGradient({ x: 0.5 + 0.5 * cos, y: 0.5 + 0.5 * sin })
    return {
      center, start: center, end,
      pointAt: (offset: number) => {
        const a = radians + TAU * clampOffset(offset)
        return mapGradient({ x: 0.5 + 0.5 * Math.cos(a), y: 0.5 + 0.5 * Math.sin(a) })
      },
      offsetAt: (local: Point) => {
        const g = sampleGradient(local)
        const dx = g.x - 0.5, dy = g.y - 0.5
        if (Math.hypot(dx, dy) <= 1e-9) return 0
        const raw = Math.atan2(dy, dx) - radians
        return clampOffset(((raw % TAU) + TAU) % TAU / TAU)
      },
    }
  }
  if (transform) {
    const start = mapGradient({ x: 0, y: 0.5 })
    const end = mapGradient({ x: 1, y: 0.5 })
    return {
      center: lerpPoint(start, end, 0.5), start, end,
      pointAt: (offset: number) => lerpPoint(start, end, clampOffset(offset)),
      offsetAt: (local: Point) => {
        const g = sampleGradient(local)
        return clampOffset(g.x)
      },
    }
  }
  const line = gradientLine(finiteAngle)
  const start = { x: line.x1 * safeWidth, y: line.y1 * safeHeight }
  const end = { x: line.x2 * safeWidth, y: line.y2 * safeHeight }
  const norm = Math.max(Math.abs(cos) + Math.abs(sin), 1e-12)
  return {
    center: lerpPoint(start, end, 0.5), start, end,
    pointAt: (offset: number) => lerpPoint(start, end, clampOffset(offset)),
    offsetAt: (local: Point) => {
      // The kernel linear angle parameterizes the normalized object box.
      const g = toUv(local)
      return clampOffset(((g.x - 0.5) * cos + (g.y - 0.5) * sin) / norm + 0.5)
    },
  }
}

export function gradientEndpoints(
  width: number, height: number, angle: number, kind = 'linear', transform?: Matrix,
): { start: Point; end: Point } {
  const { start, end } = gradientGeometry(width, height, angle, kind, transform)
  return { start, end }
}

export function gradientOffsetAtLocal(
  width: number, height: number, angle: number, kind: string, transform: Matrix | undefined, local: Point,
): number {
  return gradientGeometry(width, height, angle, kind, transform).offsetAt(local)
}

export function gradientCenterPoint(width: number, height: number, transform?: Matrix): Point {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 1
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 1
  const center = apply(gradientTransform(transform), { x: 0.5, y: 0.5 })
  return { x: center.x * safeWidth, y: center.y * safeHeight }
}

export function gradientAngleFromLocal(
  width: number, height: number, local: Point, snap: boolean, fallback: number,
  kind: Paint['kind'] = 'linear', transformed = false,
): number {
  const dx = local.x - width / 2
  const dy = local.y - height / 2
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return fallback
  // Radial handles and transformed axes rotate in the pixel metric. Untransformed
  // linear, diamond and angular handles parameterize the normalized object box.
  let angle: number
  if (kind === 'radial' || (transformed && (kind === 'linear' || kind === 'angular' || kind === 'diamond'))) {
    angle = Math.atan2(dy, dx) * 180 / Math.PI
  } else {
    const safeWidth = Number.isFinite(width) && width > 0 ? width : 1
    const safeHeight = Number.isFinite(height) && height > 0 ? height : 1
    angle = Math.atan2(dy / safeHeight, dx / safeWidth) * 180 / Math.PI
  }
  if (snap) angle = Math.round(angle / 15) * 15
  return angle
}

export function gradientAngleHandle(
  width: number, height: number, angle: number, extra: number, kind = 'linear', transform?: Matrix,
): Point {
  const ends = gradientEndpoints(width, height, angle, kind, transform)
  const dx = ends.end.x - ends.start.x
  const dy = ends.end.y - ends.start.y
  const length = Math.hypot(dx, dy) || 1
  return { x: ends.end.x + (dx / length) * extra, y: ends.end.y + (dy / length) * extra }
}

/** Apply one drag sample for progressive-blur endpoints, stops, aspect or
 * zoom focus. Mutates the provided cloned effects array and reports whether
 * the parameter was handled. */
export function dragBlurEffectParameter(
  effects: Effect[],
  originalEffects: readonly Effect[] | undefined,
  handle: number,
  parameter: 'blurEndpoint' | 'blurStop' | 'blurAspect' | 'zoomBlurCenter',
  values: { blurEndpoint?: 'start' | 'end'; blurStop?: number },
  size: { width: number; height: number },
  at: Point,
  dx: number,
  dy: number,
  shift: boolean,
): boolean {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(at.x) || !Number.isFinite(at.y)) return false
  const effect = effects[handle]
  const originalEffect = originalEffects?.[handle]
  const bound = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value))
  if (parameter === 'blurEndpoint' && values.blurEndpoint && effect?.gradientBlur) {
    const radialStart = effect.gradientBlur.sketch?.shape === 'radial' && values.blurEndpoint === 'start'
    if (radialStart) {
      const basis = originalEffect?.gradientBlur ?? effect.gradientBlur
      const [x, y] = basis.start
      const [endX, endY] = basis.end
      if (![x, y, endX, endY].every(Number.isFinite)) return false
      effect.gradientBlur.start = [bound(x + dx, 1e7), bound(y + dy, 1e7)]
      effect.gradientBlur.end = [bound(endX + dx, 1e7), bound(endY + dy, 1e7)]
    } else {
      const key = values.blurEndpoint
      const original = originalEffect?.gradientBlur?.[key] ?? effect.gradientBlur[key]
      if (!Number.isFinite(original[0]) || !Number.isFinite(original[1])) return false
      let target = { x: original[0] + dx, y: original[1] + dy }
      if (shift) {
        const anchorKey = key === 'end' ? 'start' : 'end'
        const anchor = originalEffect?.gradientBlur?.[anchorKey] ?? effect.gradientBlur[anchorKey]
        if (!Number.isFinite(anchor[0]) || !Number.isFinite(anchor[1])) return false
        target = lockVectorAngle({ x: anchor[0], y: anchor[1] }, target, 15)
      }
      if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) return false
      effect.gradientBlur[key] = [bound(target.x, 1e7), bound(target.y, 1e7)]
    }
    return true
  }
  if (parameter === 'blurAspect' && effect?.gradientBlur?.sketch) {
    if (effect.gradientBlur.sketch.shape === 'radial') {
      const ratio = blurAspectRatio(effect.gradientBlur, at)
      if (!Number.isFinite(ratio)) return false
      effect.gradientBlur.sketch.ellipse = ratio
    }
    return true
  }
  if (parameter === 'blurStop' && values.blurStop !== undefined && effect?.gradientBlur?.sketch) {
    const stops = effect.gradientBlur.sketch.stops
    const index = values.blurStop
    if (!stops[index]) return false
    const offset = blurStopOffset(effect.gradientBlur, at)
    if (!Number.isFinite(offset)) return false
    stops[index].offset = Math.max(stops[index - 1]?.offset ?? 0,
      Math.min(stops[index + 1]?.offset ?? 1, offset))
    return true
  }
  if (parameter === 'zoomBlurCenter' && effect?.zoomBlur) {
    if (!Number.isFinite(size.width) || !Number.isFinite(size.height)) return false
    const [x, y] = originalEffect?.zoomBlur?.center ?? effect.zoomBlur.center
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false
    const nx = size.width > 1e-6 ? bound(x + dx / size.width, 1e6) : x
    const ny = size.height > 1e-6 ? bound(y + dy / size.height, 1e6) : y
    effect.zoomBlur.center = [Number.isFinite(nx) ? nx : 0.5, Number.isFinite(ny) ? ny : 0.5]
    return true
  }
  return false
}

export type GradientHandle = 'start' | 'center' | 'end'

function linearTransformFromEndpoints(width: number, height: number, start: Point, end: Point, pixelOrthogonal: boolean): Matrix | undefined {
  if (!(width > 0) || !(height > 0) || ![start.x, start.y, end.x, end.y].every(Number.isFinite)) return undefined
  if ([start.x, start.y, end.x, end.y].some(value => Math.abs(value) > 1e7)) return undefined
  const sx = start.x / width, sy = start.y / height
  const ex = end.x / width, ey = end.y / height
  const dx = ex - sx, dy = ey - sy
  const magnitude = Math.hypot(dx, dy)
  if (magnitude <= 1e-9) return undefined
  // The perpendicular to an edited endpoint axis is defined in layer pixels,
  // not in the normalized UV rectangle. Keep the old UV cross-axis magnitude
  // (invisible to a linear ramp) so a horizontal identity remains an identity.
  let cx = -dy, cy = dx
  if (pixelOrthogonal) {
    const px = end.x - start.x, py = end.y - start.y
    const ux = -py / width, uy = px / height
    const length = Math.hypot(ux, uy)
    if (!(length > 0) || !Number.isFinite(length)) return undefined
    cx = ux / length * magnitude
    cy = uy / length * magnitude
  }
  const matrix: Matrix = [dx, dy, cx, cy, sx - cx * 0.5, sy - cy * 0.5]
  if (!matrix.every(Number.isFinite)) return undefined
  return nearMatrix(matrix, identityMatrix) ? undefined : matrix
}

const MIN_GRADIENT_UV = 1e-3

function linearTransformPixelAngle(transform: Matrix, size?: { width: number; height: number }): number | undefined {
  const w = size && Number.isFinite(size.width) && size.width > 0 ? size.width : 1
  const h = size && Number.isFinite(size.height) && size.height > 0 ? size.height : 1
  const vx = transform[0] * w, vy = transform[1] * h
  if (!Number.isFinite(vx) || !Number.isFinite(vy) || Math.hypot(vx, vy) <= 1e-12) return undefined
  return (Math.atan2(vy, vx) * 180) / Math.PI
}

function normalizeGradientDegrees(angle: number): number {
  const normalized = ((angle % 360) + 360) % 360
  return Math.abs(normalized - 360) <= 1e-9 || Math.abs(normalized) <= 1e-9 ? 0 : normalized
}

/** Transform a gradient paint for a canvas start/center/end handle drag.
 * Linear endpoints move independently; radial/angular/diamond centers translate
 * the whole gradient and the outer handle scales the radial field without
 * discarding its authored cross-axis aspect. `delta` is in local layer pixels. */
export function gradientHandleTransform(
  paint: Pick<Paint, 'kind' | 'angle' | 'transform'>,
  width: number,
  height: number,
  handle: GradientHandle,
  delta: Point,
): Matrix | undefined {
  if (!(width > 0) || !(height > 0) || !Number.isFinite(delta.x) || !Number.isFinite(delta.y)) return undefined
  const base = gradientTransform(paint.transform)
  const kind = paint.kind
  if (kind === 'linear') {
    if (delta.x === 0 && delta.y === 0) return paint.transform
    if (handle === 'center' && paint.transform) {
      const next = multiply(translate(delta.x / width, delta.y / height), base)
      return nearMatrix(next, identityMatrix) ? undefined : next
    }
    const ends = gradientEndpoints(width, height, paint.angle, 'linear', paint.transform)
    let start = ends.start
    let end = ends.end
    if (handle === 'start' || handle === 'center') start = { x: start.x + delta.x, y: start.y + delta.y }
    if (handle === 'end' || handle === 'center') end = { x: end.x + delta.x, y: end.y + delta.y }
    const uvLength = Math.hypot((end.x - start.x) / width, (end.y - start.y) / height)
    if (handle !== 'center' && uvLength < MIN_GRADIENT_UV) {
      const oldPx = ends.end.x - ends.start.x
      const oldPy = ends.end.y - ends.start.y
      const oldLen = Math.hypot(oldPx, oldPy)
      const fallbackRad = ((Number.isFinite(paint.angle) ? paint.angle : 0) * Math.PI) / 180
      const dirX = oldLen > 1e-9 ? oldPx / oldLen : Math.cos(fallbackRad)
      const dirY = oldLen > 1e-9 ? oldPy / oldLen : Math.sin(fallbackRad)
      const uvPerPx = Math.hypot(dirX / width, dirY / height)
      const minPx = uvPerPx > 0 ? MIN_GRADIENT_UV / uvPerPx : MIN_GRADIENT_UV * Math.min(width, height)
      if (handle === 'end') end = { x: start.x + dirX * minPx, y: start.y + dirY * minPx }
      else start = { x: end.x - dirX * minPx, y: end.y - dirY * minPx }
    }
    return linearTransformFromEndpoints(width, height, start, end, handle !== 'center')
  }
  const center = gradientCenterPoint(width, height, paint.transform)
  if (handle !== 'end') {
    const next = multiply(translate(delta.x / width, delta.y / height), base)
    return nearMatrix(next, identityMatrix) ? undefined : next
  }
  const ends = gradientEndpoints(width, height, paint.angle, kind, paint.transform)
  const oldVector = { x: ends.end.x - center.x, y: ends.end.y - center.y }
  const newVector = { x: oldVector.x + delta.x, y: oldVector.y + delta.y }
  const oldLength = Math.hypot(oldVector.x, oldVector.y)
  const newLength = Math.hypot(newVector.x, newVector.y)
  if (!(oldLength > 1e-9)) return paint.transform
  const factor = Math.max(0.001, Math.min(1000, newLength / oldLength))
  const deltaDeg = newLength > 1e-9
    ? ((Math.atan2(newVector.y, newVector.x) - Math.atan2(oldVector.y, oldVector.x)) * 180) / Math.PI
    : 0
  const centerUv = { x: center.x / width, y: center.y / height }
  const rot = Math.abs(deltaDeg) > 1e-9 ? uvRotation({ width, height }, deltaDeg, centerUv) : identityMatrix
  const scaled = around(centerUv, [factor, 0, 0, factor, 0, 0])
  const next = multiply(scaled, multiply(rot, base))
  if (!next.every(Number.isFinite)) return paint.transform
  const det = next[0] * next[3] - next[1] * next[2]
  if (!Number.isFinite(det) || Math.abs(det) < 1e-11) return paint.transform
  return nearMatrix(next, identityMatrix) ? undefined : next
}

/** Keep the pointer's distance from an endpoint's anchor while snapping the
 * vector direction to the requested angular increment. */
export function lockVectorAngle(anchor: Point, point: Point, increment = 15): Point {
  const dx = point.x - anchor.x, dy = point.y - anchor.y
  const length = Math.hypot(dx, dy)
  if (!(length > 1e-9) || !Number.isFinite(length) || !(increment > 0)) return point
  const step = (increment * Math.PI) / 180
  const angle = Math.round(Math.atan2(dy, dx) / step) * step
  return { x: anchor.x + Math.cos(angle) * length, y: anchor.y + Math.sin(angle) * length }
}

/** Sketch radial blur aspect ratio from the perpendicular drag handle. */
export function blurAspectRatio(
  gradient: { start: [number, number]; end: [number, number] }, local: Point,
): number {
  const ax = gradient.end[0] - gradient.start[0], ay = gradient.end[1] - gradient.start[1]
  const length = Math.hypot(ax, ay)
  if (!(length > 1e-9)) return 1
  const nx = -ay / length, ny = ax / length
  const along = (local.x - gradient.start[0]) * nx + (local.y - gradient.start[1]) * ny
  const distance = Math.abs(along)
  if (!(distance > 1e-9)) return 1e6
  return Math.max(0.0001, Math.min(1e6, length / distance))
}

export function gradientStopPoint(
  width: number, height: number, angle: number, offset: number, kind = 'linear', transform?: Matrix,
): Point {
  return gradientGeometry(width, height, angle, kind, transform).pointAt(offset)
}

export function gradientStopOffset(start: Point, end: Point, local: Point): number {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const length = dx * dx + dy * dy
  if (length <= 1e-12) return 0
  return Math.max(0, Math.min(1, ((local.x - start.x) * dx + (local.y - start.y) * dy) / length))
}

export function sketchGradientStopOffset(stops: Paint['stops'], index: number, key: string): number | undefined {
  if (!stops[index]) return
  const lower = stops[index - 1]?.offset, upper = stops[index + 1]?.offset
  if (key === '=') return lower !== undefined && upper !== undefined ? (lower + upper) / 2 : undefined
  if (!/^\d$/.test(key)) return
  return Math.max(lower ?? 0, Math.min(upper ?? 1, Number(key) / 10))
}

/** The topmost visible fill, when it is an untransformed gradient the kernel evaluates from `angle`. */
export function editableGradient(node: Pick<DesignNode, 'fills'>): { index: number; paint: Paint } | null {
  for (let index = node.fills.length - 1; index >= 0; index -= 1) {
    const paint = node.fills[index]
    if (!paint.visible) continue
    if (!['linear', 'radial', 'angular', 'diamond'].includes(paint.kind) || paint.transform || paint.stops.length < 2) return null
    return { index, paint }
  }
  return null
}

const lineGradientKinds = new Set(['linear', 'radial', 'angular', 'diamond'])

export function gradientSupportsCrossAxis(kind: string) {
  return kind === 'radial' || kind === 'angular' || kind === 'diamond'
}

/** Unit vectors in normalized object space. The kernel samples gradients there. */
function crossBasis(width: number, height: number, angle: number) {
  const radians = (angle * Math.PI) / 180
  const rawX = Math.cos(radians) / Math.max(width, 1e-6)
  const rawY = Math.sin(radians) / Math.max(height, 1e-6)
  const length = Math.hypot(rawX, rawY) || 1
  const primary = { x: rawX / length, y: rawY / length }
  return { primary, normal: { x: -primary.y, y: primary.x } }
}

/** UV length of the perpendicular radius. 0.5 is the kernel's untransformed circle. */
export function readGradientCrossRadius(width: number, height: number, angle: number, transform?: Matrix): number {
  if (!transform) return 0.5
  const { normal } = crossBasis(width, height, angle)
  let mapped: Point
  try {
    const center = apply(transform, { x: 0.5, y: 0.5 })
    mapped = apply(inverse(transform), { x: center.x + normal.x, y: center.y + normal.y })
  } catch { return 0.5 }
  const length = Math.hypot(mapped.x - 0.5, mapped.y - 0.5)
  if (!Number.isFinite(length) || length < 1e-6) return 0.5
  return Math.max(0.05, Math.min(3, 0.5 / length))
}

/** Paint transform that places t=1 on the cross-axis handle.
 * Without a base transform the default radius writes no transform, so existing
 * pixels stay on the angle path. With an imported base transform, preserve its
 * centre and tangent scale while only adjusting the dragged cross-axis radius. */
export function gradientEllipseTransform(
  width: number, height: number, angle: number, uvRadius: number, base?: Matrix,
): Matrix | undefined {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined
  if (!Number.isFinite(angle) || !Number.isFinite(uvRadius)) return undefined
  const radius = Math.max(0.05, Math.min(3, uvRadius))
  if (!base) {
    if (Math.abs(radius - 0.5) <= 1e-4) return undefined
    const { primary, normal } = crossBasis(width, height, angle)
    const basis: Matrix = [primary.x, primary.y, normal.x, normal.y, 0, 0]
    const scale: Matrix = [1, 0, 0, radius / 0.5, 0, 0]
    return around({ x: 0.5, y: 0.5 }, multiply(basis, multiply(scale, inverse(basis))))
  }
  const det = base[0] * base[3] - base[1] * base[2]
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    return gradientEllipseTransform(width, height, angle, radius)
  }
  const center = apply(base, { x: 0.5, y: 0.5 })
  const { normal } = crossBasis(width, height, angle)
  // Solve base linear part * v = normal so the dragged ray corresponds to the
  // unit-circle direction v; preserve the perpendicular tangent mapping.
  const ux = (base[3] * normal.x - base[2] * normal.y) / det
  const uy = (-base[1] * normal.x + base[0] * normal.y) / det
  const ulen = Math.hypot(ux, uy)
  if (!Number.isFinite(ulen) || ulen < 1e-12) {
    return gradientEllipseTransform(width, height, angle, radius)
  }
  const vx = ux / ulen, vy = uy / ulen
  const wx = -vy, wy = vx
  const awx = base[0] * wx + base[2] * wy
  const awy = base[1] * wx + base[3] * wy
  const avx = normal.x * (2 * radius), avy = normal.y * (2 * radius)
  const m0 = avx * vx + awx * wx
  const m1 = avy * vx + awy * wx
  const m2 = avx * vy + awx * wy
  const m3 = avy * vy + awy * wy
  const tx = center.x - (m0 * 0.5 + m2 * 0.5)
  const ty = center.y - (m1 * 0.5 + m3 * 0.5)
  const next: Matrix = [m0, m1, m2, m3, tx, ty]
  if (!next.every(Number.isFinite)) return undefined
  return nearMatrix(next, [1, 0, 0, 1, 0, 0]) ? undefined : next
}

export function gradientCrossHandle(width: number, height: number, angle: number, uvRadius = 0.5, transform?: Matrix): Point {
  const { normal } = crossBasis(width, height, angle)
  const radius = Number.isFinite(uvRadius) ? uvRadius : 0.5
  const center = transform ? apply(transform, { x: 0.5, y: 0.5 }) : { x: 0.5, y: 0.5 }
  return { x: width * (center.x + normal.x * radius), y: height * (center.y + normal.y * radius) }
}

export function gradientCrossRadiusFromLocal(width: number, height: number, angle: number, local: Point, transform?: Matrix): number {
  if (!(width > 0) || !(height > 0)) return 0.5
  const { normal } = crossBasis(width, height, angle)
  const center = transform ? apply(transform, { x: 0.5, y: 0.5 }) : { x: 0.5, y: 0.5 }
  const along = (local.x / width - center.x) * normal.x + (local.y / height - center.y) * normal.y
  return Math.max(0.05, Math.min(3, Math.abs(along)))
}

function nearMatrix(a: Matrix, b: Matrix) {
  return a.length === b.length && a.every((value, index) => Math.abs(value - b[index]) <= 1e-5)
}

export function ellipseTransformMatches(width: number, height: number, paint: Pick<Paint, 'kind' | 'angle' | 'transform'>): boolean {
  if (!paint.transform) return true
  if (!gradientSupportsCrossAxis(paint.kind)) return false
  const radius = readGradientCrossRadius(width, height, paint.angle, paint.transform)
  const rebuilt = gradientEllipseTransform(width, height, paint.angle, radius)
  return rebuilt ? nearMatrix(paint.transform, rebuilt) : nearMatrix(paint.transform, [1, 0, 0, 1, 0, 0])
}

/** Update a gradient paint's angle while keeping any `paint.transform` synchronized
 * so `.fig`/`.sketch` transformed linear/radial gradients rotate accurately and
 * canvas-authored ellipse transforms preserve their cross-axis handles. */
export function setGradientAngle(
  source: Paint, nextAngle: number, size?: { width: number; height: number },
): Paint {
  if (!Number.isFinite(nextAngle)) return source
  const oldAngle = Number.isFinite(source.angle) ? source.angle : 0
  if (!source.transform) {
    return nextAngle === source.angle ? source : { ...source, angle: nextAngle }
  }
  if (size && size.width > 0 && size.height > 0 && gradientSupportsCrossAxis(source.kind) &&
      ellipseTransformMatches(size.width, size.height, source)) {
    const radius = readGradientCrossRadius(size.width, size.height, oldAngle, source.transform)
    const transform = gradientEllipseTransform(size.width, size.height, nextAngle, radius)
    const next: Paint = { ...source, angle: nextAngle }
    if (transform) next.transform = transform
    else delete next.transform
    return next
  }
  // Linear transformed gradients encode their true axis angle in `transform`;
  // rotating from the matrix's actual angle prevents double-rotation after an
  // endpoint drag or `.fig` import (#6498).
  const baseAngle = source.kind === 'linear'
    ? (linearTransformPixelAngle(source.transform, size) ?? oldAngle)
    : oldAngle
  const delta = nextAngle - baseAngle
  if (Math.abs(delta) <= 1e-9) return { ...source, angle: nextAngle }
  const pivot = apply(source.transform, { x: 0.5, y: 0.5 })
  const rot = uvRotation(size, delta, pivot)
  const nextTransform = source.kind === 'angular' || source.kind === 'diamond'
    ? multiply(multiply(rot, source.transform), around({ x: 0.5, y: 0.5 }, rotate(-delta)))
    : multiply(rot, source.transform)
  return { ...source, angle: nextAngle, transform: nextTransform }
}

/** Conjugate a pixel-space rotation into the normalised [0,1]² paint UV
 * space around `pivot` (defaulting to the layer centre when unshifted).
 * Rotating directly in UV turns a 400×100 banner 45° into 14.04°. */
function uvRotation(
  size: { width: number; height: number } | undefined,
  deltaDeg: number,
  pivot: Point = { x: 0.5, y: 0.5 },
): Matrix {
  if (!size || !(size.width > 0) || !(size.height > 0) || !Number.isFinite(size.width) || !Number.isFinite(size.height)) {
    return around(pivot, rotate(deltaDeg))
  }
  const radians = (deltaDeg * Math.PI) / 180
  const c = Math.cos(radians), s = Math.sin(radians)
  const conjugated: Matrix = [
    c, (s * size.width) / size.height,
    (-s * size.height) / size.width, c,
    0, 0,
  ]
  return around(pivot, conjugated)
}

/** Rotate a gradient paint clockwise by `deltaDeg` (typically 90°), updating both
 * `angle` (normalized to `[0, 360)`) and any `paint.transform`. */
export function rotateGradientPaint(
  source: Paint, deltaDeg: number, size?: { width: number; height: number },
): Paint {
  if (!Number.isFinite(deltaDeg)) return source
  const stored = Number.isFinite(source.angle) ? source.angle : 0
  const base = source.kind === 'linear' && source.transform
    ? (linearTransformPixelAngle(source.transform, size) ?? stored)
    : stored
  const nextAngle = normalizeGradientDegrees(base + deltaDeg)
  if (!source.transform) return { ...source, angle: nextAngle }
  if (size && size.width > 0 && size.height > 0 && gradientSupportsCrossAxis(source.kind) &&
      ellipseTransformMatches(size.width, size.height, source)) {
    const radius = readGradientCrossRadius(size.width, size.height, stored, source.transform)
    const transform = gradientEllipseTransform(size.width, size.height, nextAngle, radius)
    const next: Paint = { ...source, angle: nextAngle }
    if (transform) next.transform = transform
    else delete next.transform
    return next
  }
  const pivot = apply(source.transform, { x: 0.5, y: 0.5 })
  const rot = uvRotation(size, deltaDeg, pivot)
  const nextTransform = source.kind === 'angular' || source.kind === 'diamond'
    ? multiply(multiply(rot, source.transform), around({ x: 0.5, y: 0.5 }, rotate(-deltaDeg)))
    : multiply(rot, source.transform)
  if (!nextTransform.every(Number.isFinite)) return source
  return { ...source, angle: nextAngle, transform: nextTransform }
}

/** Apply one canvas drag sample to a gradient endpoint, center, or angle handle,
 * keeping `paint.angle` and `paint.transform` synchronized (#6498). */
export function applyGradientHandleDrag(
  fill: Paint,
  width: number,
  height: number,
  parameter: 'gradientStart' | 'gradientCenter' | 'gradientEnd' | 'gradientAngle',
  local: Point,
  localStart: Point,
  shiftKey: boolean,
): void {
  if (parameter === 'gradientAngle') {
    const center = gradientCenterPoint(width, height, fill.transform)
    const relative = { x: width / 2 + (local.x - center.x), y: height / 2 + (local.y - center.y) }
    const nextAngle = gradientAngleFromLocal(width, height, relative, shiftKey, fill.angle, fill.kind, !!fill.transform)
    const next = setGradientAngle(fill, nextAngle, { width, height })
    fill.angle = next.angle
    if (next.transform) fill.transform = next.transform
    else delete fill.transform
    return
  }
  const delta = { x: local.x - localStart.x, y: local.y - localStart.y }
  const handle: GradientHandle = parameter === 'gradientStart' ? 'start' : parameter === 'gradientCenter' ? 'center' : 'end'
  const ends = handle !== 'center' ? gradientEndpoints(width, height, fill.angle, fill.kind, fill.transform) : undefined
  if (shiftKey && handle !== 'center' && ends) {
    const originalPoint = handle === 'end' ? ends.end : ends.start
    const anchor = handle === 'end' ? ends.start : ends.end
    const locked = lockVectorAngle(anchor, { x: originalPoint.x + delta.x, y: originalPoint.y + delta.y }, 15)
    delta.x = locked.x - originalPoint.x
    delta.y = locked.y - originalPoint.y
  }
  const transform = gradientHandleTransform(fill, width, height, handle, delta)
  if (fill.kind !== 'linear' && handle === 'end' && ends && width > 0 && height > 0) {
    const oldVec = { x: ends.end.x - ends.start.x, y: ends.end.y - ends.start.y }
    const newVec = { x: oldVec.x + delta.x, y: oldVec.y + delta.y }
    const oldLength = Math.hypot(oldVec.x, oldVec.y)
    const newLength = Math.hypot(newVec.x, newVec.y)
    const deltaDeg = oldLength > 1e-9 && newLength > 1e-9
      ? ((Math.atan2(newVec.y, newVec.x) - Math.atan2(oldVec.y, oldVec.x)) * 180) / Math.PI
      : 0
    if (fill.kind === 'radial') {
      if (newLength > 1e-9) {
        fill.angle = normalizeGradientDegrees((Math.atan2(newVec.y, newVec.x) * 180) / Math.PI)
      }
      if (transform) fill.transform = transform
      else delete fill.transform
      return
    }
    const oldAngle = Number.isFinite(fill.angle) ? fill.angle : 0
    fill.angle = normalizeGradientDegrees(oldAngle + deltaDeg)
    const compensated = Math.abs(deltaDeg) > 1e-9
      ? multiply(transform ?? identityMatrix, around({ x: 0.5, y: 0.5 }, rotate(-deltaDeg)))
      : transform
    if (compensated && !nearMatrix(compensated, identityMatrix)) fill.transform = compensated
    else delete fill.transform
    return
  }
  if (transform) {
    fill.transform = transform
    if (fill.kind === 'linear') {
      const actual = linearTransformPixelAngle(transform, { width, height })
      if (actual !== undefined) fill.angle = normalizeGradientDegrees(actual)
    }
  } else if (width > 0 && height > 0) {
    delete fill.transform
    if (fill.kind === 'linear') fill.angle = 0
  }
}

/** The fill or stroke paint currently being edited, including mesh and an ellipse transform this canvas authored. */
export function canvasGradientEdit(
  node: Pick<DesignNode, 'fills' | 'width' | 'height'> & Partial<Pick<DesignNode, 'strokes'>>, paintId: string,
): { index: number; paint: Paint; channel: 'fill' | 'stroke' } | null {
  const admit = (paint: Paint): boolean => {
    if (!paint.visible) return false
    if (paint.kind === 'mesh') return !!paint.mesh
    if (!lineGradientKinds.has(paint.kind) || paint.stops.length < 2) return false
    if (paint.transform) {
      // Transformed gradients keep canvas handles too; only a singular
      // transform cannot define editable endpoints.
      try {
        if (!inverse(paint.transform).every(Number.isFinite)) return false
      } catch { return false }
    }
    return true
  }
  const fillIndex = node.fills.findIndex(fill => fill.id === paintId)
  if (fillIndex >= 0) {
    const paint = node.fills[fillIndex]
    return admit(paint) ? { index: fillIndex, paint, channel: 'fill' } : null
  }
  const strokes = node.strokes ?? []
  const strokeIndex = strokes.findIndex(stroke => stroke.visible && stroke.paint.id === paintId)
  if (strokeIndex >= 0) {
    const paint = strokes[strokeIndex].paint
    return admit(paint) ? { index: strokeIndex, paint, channel: 'stroke' } : null
  }
  return null
}

function hexChannels(color: string): [number, number, number] | null {
  const match = /^#([\da-f]{6})$/i.exec(color.trim())
  if (!match) return null
  const value = match[1]
  return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)]
}

function extendedHexStop(color: string): StopColorValue | null {
  const match = /^#([\da-f]{3}|[\da-f]{4}|[\da-f]{8})$/i.exec(color.trim())
  if (!match) return null
  const raw = match[1]
  if (raw.length === 3) {
    const channels: [number, number, number] = [
      parseInt(raw[0] + raw[0], 16),
      parseInt(raw[1] + raw[1], 16),
      parseInt(raw[2] + raw[2], 16),
    ]
    return { space: 'srgb', rgb: channels.map(v => v / 255) as [number, number, number], alpha: 1, hasAlpha: false, hex: channels, untaggedHex: true }
  }
  const channels: [number, number, number] = raw.length === 4
    ? [
        parseInt(raw[0] + raw[0], 16),
        parseInt(raw[1] + raw[1], 16),
        parseInt(raw[2] + raw[2], 16),
      ]
    : [
        parseInt(raw.slice(0, 2), 16),
        parseInt(raw.slice(2, 4), 16),
        parseInt(raw.slice(4, 6), 16),
      ]
  const alphaByte = raw.length === 4
    ? parseInt(raw[3] + raw[3], 16)
    : parseInt(raw.slice(6, 8), 16)
  const rgb = channels.map(v => v / 255) as [number, number, number]
  if (alphaByte === 255) {
    return { space: 'srgb', rgb, alpha: 1, hasAlpha: false, hex: channels, untaggedHex: true }
  }
  return { space: 'srgb', rgb, alpha: alphaByte / 255, hasAlpha: true, untaggedHex: true }
}

const STOP_UNIT = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`
const STOP_COLOR = new RegExp(
  `^color\\(\\s*([a-z0-9-]+)\\s+(${STOP_UNIT})\\s+(${STOP_UNIT})\\s+(${STOP_UNIT})(?:\\s*\\/\\s*(${STOP_UNIT}))?\\s*\\)$`,
  'i',
)
type StopColorValue = {
  space: string
  rgb: [number, number, number]
  alpha: number
  hasAlpha: boolean
  hex?: [number, number, number]
  untaggedHex?: boolean
}
function parseStopColor(value: string): StopColorValue | null {
  const text = value.trim()
  const hex = hexChannels(text)
  if (hex) return { space: 'srgb', rgb: hex.map(v => v / 255) as [number, number, number], alpha: 1, hasAlpha: false, hex, untaggedHex: true }
  const extendedHex = extendedHexStop(text)
  if (extendedHex) return extendedHex
  const match = STOP_COLOR.exec(text)
  if (!match) return null
  const rgb = [Number(match[2]), Number(match[3]), Number(match[4])] as [number, number, number]
  const alpha = match[5] === undefined ? 1 : Number(match[5])
  if (rgb.some(v => !Number.isFinite(v)) || !Number.isFinite(alpha) || alpha < 0 || alpha > 1) return null
  return { space: match[1].toLowerCase(), rgb, alpha, hasAlpha: match[5] !== undefined }
}
function decodeStopChannel(value: number) {
  const sign = value < 0 ? -1 : 1
  const magnitude = Math.abs(value)
  return sign * (magnitude <= 0.04045 ? magnitude / 12.92 : ((magnitude + 0.055) / 1.055) ** 2.4)
}
function encodeStopChannel(value: number) {
  const sign = value < 0 ? -1 : 1
  const magnitude = Math.abs(value)
  return sign * (magnitude <= 0.0031308 ? 12.92 * magnitude : 1.055 * magnitude ** (1 / 2.4) - 0.055)
}
function encodedStopSpace(space: string): 'srgb' | 'display-p3' | null {
  if (space === 'srgb' || space === 'display-p3') return space
  if (space === 'srgb-linear') return 'srgb'
  if (space === 'display-p3-linear') return 'display-p3'
  return null
}
function convertStopColor(
  rgb: [number, number, number], from: string, to: string,
): [number, number, number] | null {
  if (from === to) return rgb
  const sourceSpace = encodedStopSpace(from)
  const targetSpace = encodedStopSpace(to)
  if (!sourceSpace || !targetSpace) return null
  const decoded = (from === 'srgb-linear' || from === 'display-p3-linear')
    ? rgb.map(encodeStopChannel) as [number, number, number]
    : rgb
  const converted = convertEncoded(decoded, sourceSpace, targetSpace)
  return (to === 'srgb-linear' || to === 'display-p3-linear')
    ? converted.map(decodeStopChannel) as [number, number, number]
    : converted
}
function formatStopColor(space: string, rgb: readonly number[], alpha: number, includeAlpha: boolean) {
  const channels = rgb.map(channel => formatUnit(channel)).join(' ')
  return `color(${space} ${channels}${includeAlpha ? ` / ${formatUnit(alpha)}` : ''})`
}

function effectiveStopSpace(value: StopColorValue, documentSpace?: string): string {
  if (value.untaggedHex) {
    return documentSpace && encodedStopSpace(documentSpace) ? documentSpace : 'srgb'
  }
  return value.space
}

function stopGamutRank(space: string): number {
  const encoded = encodedStopSpace(space)
  if (encoded === 'display-p3') return 2
  if (encoded === 'srgb') return 1
  return 0
}

function selectTargetStopSpace(
  startSpace: string,
  endSpace: string,
  startUntagged: boolean,
  endUntagged: boolean,
): string {
  if (startSpace === endSpace) return startSpace
  const startRank = stopGamutRank(startSpace)
  const endRank = stopGamutRank(endSpace)
  if (startRank > endRank) return startSpace
  if (endRank > startRank) return endSpace
  if (startUntagged && !endUntagged) return endSpace
  return startSpace
}

function canonicalizeExtendedHexStop(color: string, documentSpace?: string): string {
  const extended = extendedHexStop(color)
  if (!extended) return color
  if (extended.hex && !extended.hasAlpha) {
    return '#' + extended.hex.map(channel => channel.toString(16).padStart(2, '0')).join('')
  }
  return formatStopColor(effectiveStopSpace(extended, documentSpace), extended.rgb, extended.alpha, true)
}

function linearStopColor(value: StopColorValue, documentSpace?: string): [number, number, number] | null {
  return convertStopColor(value.rgb, effectiveStopSpace(value, documentSpace), 'srgb-linear')
}

function linearSrgbToOklab([r, g, b]: readonly [number, number, number]): [number, number, number] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ]
}

function oklabToLinearSrgb([light, a, b]: readonly [number, number, number]): [number, number, number] {
  const l = light + 0.3963377774 * a + 0.2158037573 * b
  const m = light - 0.1055613458 * a - 0.0638541728 * b
  const s = light - 0.0894841775 * a - 1.2914855480 * b
  const lc = l * l * l, mc = m * m * m, sc = s * s * s
  return [
    +4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc,
    -1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc,
    -0.0041960863 * lc - 0.7034186147 * mc + 1.7076147010 * sc,
  ]
}

/** Straight Oklab/Oklch ramp sampling matching design-kernel gradient_color.rs:
 * alpha interpolates separately, and Oklch uses the shortest hue arc while a
 * near-neutral endpoint borrows the chromatic endpoint's hue. */
function perceptualStopColor(
  start: StopColorValue, end: StopColorValue, t: number, polar: boolean, documentSpace?: string,
): { rgb: [number, number, number]; alpha: number } | null {
  const startLinear = linearStopColor(start, documentSpace)
  const endLinear = linearStopColor(end, documentSpace)
  if (!startLinear || !endLinear) return null
  const coordinates = (linear: [number, number, number]): [number, number, number] => {
    const [light, a, b] = linearSrgbToOklab(linear)
    return polar ? [light, Math.hypot(a, b), Math.atan2(b, a)] : [light, a, b]
  }
  const a = coordinates(startLinear)
  const b = coordinates(endLinear)
  if (polar) {
    if (a[1] < 0.000004) a[2] = b[2]
    if (b[1] < 0.000004) b[2] = a[2]
    if (b[2] - a[2] > Math.PI) b[2] -= Math.PI * 2
    else if (b[2] - a[2] < -Math.PI) b[2] += Math.PI * 2
  }
  const mixed: [number, number, number] = [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ]
  const lab: [number, number, number] = polar
    ? [mixed[0], mixed[1] * Math.cos(mixed[2]), mixed[1] * Math.sin(mixed[2])]
    : mixed
  const rgb = oklabToLinearSrgb(lab)
  if (rgb.some(channel => !Number.isFinite(channel))) return null
  return { rgb, alpha: start.alpha + (end.alpha - start.alpha) * t }
}

function printableHex(rgb: readonly number[]): string {
  return '#' + rgb.map(channel => Math.round(Math.max(0, Math.min(1, channel)) * 255).toString(16).padStart(2, '0')).join('')
}

export function gradientStopColor(
  stops: readonly { offset: number; color: string }[], offset: number,
  interpolation?: Paint['colorInterpolation'], documentSpace?: string,
): string {
  const ordered = [...stops].sort((a, b) => a.offset - b.offset)
  const next = ordered.findIndex(stop => stop.offset >= offset)
  const right = next < 0 ? ordered[ordered.length - 1] : ordered[next]
  const left = next <= 0 ? ordered[0] : ordered[next - 1]
  if (!left || !right) return '#000000'
  if (left === right || right.offset === left.offset) {
    return canonicalizeExtendedHexStop(left.color, documentSpace)
  }
  const t = (offset - left.offset) / (right.offset - left.offset)
  const start = parseStopColor(left.color)
  const end = parseStopColor(right.color)
  if (!start || !end) return t < 0.5 ? left.color : right.color
  const startHex = start.hex
  const endHex = end.hex
  const startSpace = effectiveStopSpace(start, documentSpace)
  const endSpace = effectiveStopSpace(end, documentSpace)
  const targetSpace = selectTargetStopSpace(
    startSpace,
    endSpace,
    Boolean(start.untaggedHex),
    Boolean(end.untaggedHex),
  )
  if (interpolation === 'oklab' || interpolation === 'oklch') {
    const sampled = perceptualStopColor(start, end, t, interpolation === 'oklch', documentSpace)
    if (sampled) {
      if (startHex && endHex) {
        const converted = convertStopColor(sampled.rgb, 'srgb-linear', targetSpace)
        if (converted) return printableHex(converted)
      } else {
        const converted = convertStopColor(sampled.rgb, 'srgb-linear', targetSpace)
        if (converted) {
          const channels = converted.map(channel => Math.max(0, Math.min(1, channel)))
          const includeAlpha = start.hasAlpha || end.hasAlpha || Math.abs(sampled.alpha - 1) > 1e-9
          return formatStopColor(targetSpace, channels, sampled.alpha, includeAlpha)
        }
      }
    }
  }
  // Preserve the historical byte-rounded hex interpolation for opaque hex pairs.
  if (startHex && endHex) {
    const mixed = startHex.map((channel, index) =>
      Math.max(0, Math.min(255, Math.round(channel + (endHex[index] - channel) * t))))
    return '#' + mixed.map(channel => channel.toString(16).padStart(2, '0')).join('')
  }
  const a = convertStopColor(start.rgb, startSpace, targetSpace)
  const b = convertStopColor(end.rgb, endSpace, targetSpace)
  if (!a || !b) return t < 0.5 ? left.color : right.color
  const mixed = a.map((channel, index) => channel + (b[index] - channel) * t) as [number, number, number]
  const alpha = start.alpha + (end.alpha - start.alpha) * t
  return formatStopColor(targetSpace, mixed, alpha, start.hasAlpha || end.hasAlpha || Math.abs(alpha - 1) > 1e-9)
}

export function insertGradientStop(
  stops: Paint['stops'], offset: number,
  interpolation?: Paint['colorInterpolation'], documentSpace?: string,
): Paint['stops'] | null {
  if (!Number.isFinite(offset) || stops.length >= MAX_GRADIENT_STOPS) return null
  const clamped = Math.max(0, Math.min(1, offset))
  if (stops.some(stop => Math.abs(stop.offset - clamped) <= 0.01)) return null
  const normalizedStops = stops.map(stop => {
    const canonical = canonicalizeExtendedHexStop(stop.color, documentSpace)
    return canonical === stop.color ? stop : { ...stop, color: canonical }
  })
  return [...normalizedStops, { offset: clamped, color: gradientStopColor(stops, clamped, interpolation, documentSpace) }].sort((a, b) => a.offset - b.offset)
}
