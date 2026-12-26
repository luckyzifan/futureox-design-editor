import { colorSpaces, type ColorSpace } from './color'
import { cloneValue } from './draft'
import { equalValue } from './document-patch'
import { current, isDraft, type Draft } from 'immer'
import {
  hasAnimatedLayoutSpacing,
  LAYOUT_SPACING_SCHEMA,
  uid,
  type DesignDocument,
  type DesignNode,
  type Matrix,
  type SpatialPose,
} from './model'
import { allParents } from './geometry'
import { owningPageId, isNodeOnProtectedPage } from './protected-page-guard'
import { isProtectedPage } from './fig-document'
import { isEffectivelyLocked } from './layer-lock'
import { supportsPathTrim, type MotionTracks } from './motion-tracks'
export type Easing =
  | { kind: 'linear' | 'hold' }
  | { kind: 'named'; name: NamedEasing }
  | { kind: 'cubic'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'spring'; mass: number; stiffness: number; damping: number; velocity: number }
export type NamedEasing = `ease-${'in' | 'out' | 'in-out'}-${'sine' | 'quad' | 'cubic' | 'quart' | 'quint' | 'expo' | 'circ'}`
export type AnimationPropertyChannel =
  | 'position'
  | 'size'
  | 'rotation'
  | 'opacity'
  | 'radii'
  | 'fills'
  | 'strokes'
  | 'effects'
export const ANIMATION_PROPERTY_CHANNELS: readonly AnimationPropertyChannel[] = [
  'position',
  'size',
  'rotation',
  'opacity',
  'radii',
  'fills',
  'strokes',
  'effects',
]
export type PropertyChannelValueMap = {
  position: { x: number; y: number }
  size: { width: number; height: number }
  rotation: number
  opacity: number
  radii: [number, number, number, number]
  fills: DesignNode['fills']
  strokes: DesignNode['strokes']
  effects: DesignNode['effects']
}
export type PropertyKeyframe<C extends AnimationPropertyChannel = AnimationPropertyChannel> = {
  timeMs: number
  value: PropertyChannelValueMap[C]
  easing: Easing
}
export type PropertyTrackMap = {
  [C in AnimationPropertyChannel]?: PropertyKeyframe<C>[]
}
export type Pose = Pick<
  DesignNode,
  | 'kind'
  | 'transform'
  | 'width'
  | 'height'
  | 'opacity'
  | 'radii'
  | 'smoothing'
  | 'fills'
  | 'strokes'
  | 'effects'
  | 'network'
  | 'vectorGeometry'
  | 'arc'
  | 'cornerRadius'
> & {
  layoutGap?: number
  /** Optional 3D spatial pose keyframed on the target node (`spatial.pose`). */
  spatial?: SpatialPose
}
export type MotionPathPoint = {
  x: number
  y: number
  inX?: number
  inY?: number
  outX?: number
  outY?: number
}
export type MotionPath = {
  points: MotionPathPoint[]
  orientToPath?: boolean
}
export type MotionBlur = {
  enabled: boolean
  /** Shutter angle in degrees (`0..360`). */
  shutterAngle: number
  /** Deterministic sub-frame sample count (`2..8`). */
  samples: number
}
export type Keyframe = {
  timeMs: number
  value: Pose
  easing: Easing
  /** Optional single-property or channel subset tag when recorded for specific channels. */
  property?: AnimationPropertyChannel
  properties?: AnimationPropertyChannel[]
  /** Internal marker for composite samples baked from overlapping per-property channels. */
  baked?: boolean
}
export type AnimationTrack = {
  nodeId: string
  keyframes: Keyframe[]
  /** Semantic authored whole-pose keyframes preserved while property channels bake composite frames into `keyframes`. */
  authoredKeyframes?: Keyframe[]
  rotationTurns: number
  /** Optional independent per-property keyframe channels (staggered times & per-segment easings). */
  properties?: PropertyTrackMap
  /** Optional cubic bezier spatial motion path overriding translation (and optionally tangent rotation). */
  motionPath?: MotionPath
}
export type AnimationClip = {
  id: string
  name: string
  pageId: string
  durationMs: number
  delayMs: number
  repeat: 'once' | 'loop' | 'alternate'
  tracks: AnimationTrack[]
  motion?: MotionTracks
  /** Optional velocity-driven motion blur settings for offline export & preview. */
  motionBlur?: MotionBlur
}
export type AnimationSample = { clipId: string; timeMs: number }
export const easeInOut: Easing = { kind: 'cubic', x1: 0.42, y1: 0, x2: 0.58, y2: 1 }
export const spring: Easing = { kind: 'spring', mass: 1, stiffness: 170, damping: 18, velocity: 0 }

export type CubicPreset = { id: string; label: string; x1: number; y1: number; x2: number; y2: number }
export const CUBIC_BEZIER_PRESETS: readonly CubicPreset[] = [
  { id: 'ease-in-out', label: 'Ease In-Out', x1: 0.42, y1: 0, x2: 0.58, y2: 1 },
  { id: 'ease-out', label: 'Ease Out', x1: 0, y1: 0, x2: 0.58, y2: 1 },
  { id: 'ease-in', label: 'Ease In', x1: 0.42, y1: 0, x2: 1, y2: 1 },
  { id: 'snappy', label: 'Snappy', x1: 0.2, y1: 0, x2: 0, y2: 1 },
  { id: 'overshoot', label: 'Overshoot', x1: 0.34, y1: 1.56, x2: 0.64, y2: 1 },
]

export type SpringPreset = { id: string; label: string; mass: number; stiffness: number; damping: number; velocity: number }
export const SPRING_PRESETS: readonly SpringPreset[] = [
  { id: 'gentle', label: 'Gentle', mass: 1, stiffness: 120, damping: 18, velocity: 0 },
  { id: 'bouncy', label: 'Bouncy', mass: 1, stiffness: 260, damping: 12, velocity: 0 },
  { id: 'snappy', label: 'Snappy', mass: 1, stiffness: 400, damping: 32, velocity: 0 },
]

/** Penner easing equations mirroring design-kernel/src/animation.rs. */
export function sampleNamedEasing(name: NamedEasing, t: number): number {
  switch (name) {
    case 'ease-in-sine': return 1 - Math.cos((t * Math.PI) / 2)
    case 'ease-out-sine': return Math.sin((t * Math.PI) / 2)
    case 'ease-in-out-sine': return -(Math.cos(t * Math.PI) - 1) / 2
    case 'ease-in-quad': return t * t
    case 'ease-out-quad': return 1 - (1 - t) * (1 - t)
    case 'ease-in-out-quad': return t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2
    case 'ease-in-cubic': return t * t * t
    case 'ease-out-cubic': return 1 - (1 - t) ** 3
    case 'ease-in-out-cubic': return t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2
    case 'ease-in-quart': return t ** 4
    case 'ease-out-quart': return 1 - (1 - t) ** 4
    case 'ease-in-out-quart': return t < 0.5 ? 8 * t ** 4 : 1 - ((-2 * t + 2) ** 4) / 2
    case 'ease-in-quint': return t ** 5
    case 'ease-out-quint': return 1 - (1 - t) ** 5
    case 'ease-in-out-quint': return t < 0.5 ? 16 * t ** 5 : 1 - ((-2 * t + 2) ** 5) / 2
    case 'ease-in-expo': return t === 0 ? 0 : 2 ** (10 * t - 10)
    case 'ease-out-expo': return t === 1 ? 1 : 1 - 2 ** (-10 * t)
    case 'ease-in-out-expo':
      if (t === 0) return 0
      if (t === 1) return 1
      return t < 0.5 ? (2 ** (20 * t - 10)) / 2 : (2 - 2 ** (-20 * t + 10)) / 2
    case 'ease-in-circ': return 1 - Math.sqrt(Math.max(0, 1 - t * t))
    case 'ease-out-circ': return Math.sqrt(Math.max(0, 1 - (t - 1) ** 2))
    case 'ease-in-out-circ':
      return t < 0.5
        ? (1 - Math.sqrt(Math.max(0, 1 - 4 * t * t))) / 2
        : (Math.sqrt(Math.max(0, 1 - (-2 * t + 2) ** 2)) + 1) / 2
  }
}

/** Structural equality for easing presets; avoids replacing state on scrub ticks. */
export function sameEasing(a: Easing, b: Easing): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'named') return a.name === (b as typeof a).name
  if (a.kind === 'cubic') {
    const other = b as typeof a
    return a.x1 === other.x1 && a.y1 === other.y1 && a.x2 === other.x2 && a.y2 === other.y2
  }
  if (a.kind === 'spring') {
    const other = b as typeof a
    return a.mass === other.mass && a.stiffness === other.stiffness &&
      a.damping === other.damping && a.velocity === other.velocity
  }
  return true
}

/** Last entry with `timeMs <= timeMs`, via binary search on a sorted track. */
export function lastKeyframeAtOrBefore<T extends { timeMs: number }>(keys: readonly T[], timeMs: number): T | undefined {
  let lo = 0
  let hi = keys.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (keys[mid].timeMs <= timeMs) lo = mid + 1
    else hi = mid
  }
  return lo > 0 ? keys[lo - 1] : undefined
}

/** Deterministic easing sampler matching design-kernel/src/animation.rs (exact analytical spring & 48-step cubic). */
function cubicEaseCurve(a: number, b: number, t: number) {
  const q = 1 - t
  return 3 * q * q * t * a + 3 * q * t * t * b + t * t * t
}
function springEaseCurve(omega: number, zeta: number, velocity: number, t: number) {
  let displacement: number
  if (Math.abs(zeta - 1) < 1e-7) {
    displacement = (-1 + (velocity - omega) * t) * Math.exp(-omega * t)
  } else if (zeta < 1) {
    const wd = omega * Math.sqrt(1 - zeta * zeta)
    displacement =
      Math.exp(-omega * zeta * t) *
      (-Math.cos(wd * t) + ((velocity - zeta * omega) / wd) * Math.sin(wd * t))
  } else {
    const q = Math.sqrt(zeta * zeta - 1)
    const r1 = -omega / (zeta + q)
    const r2 = -omega * (zeta + q)
    const a = (velocity + r2) / (r1 - r2)
    displacement = a * Math.exp(r1 * t) + (-1 - a) * Math.exp(r2 * t)
  }
  return 1 + displacement
}

export function sampleEasing(easing: Easing, progress: number, durationMs = 1000): number {
  if (!Number.isFinite(progress) || progress <= 0) return 0
  if (progress >= 1) return 1
  if (easing.kind === 'linear') return progress
  if (easing.kind === 'hold') return 0
  if (easing.kind === 'named') return sampleNamedEasing(easing.name, progress)
  if (easing.kind === 'cubic') {
    let lo = 0
    let hi = 1
    for (let i = 0; i < 48; i++) {
      const mid = (lo + hi) * 0.5
      if (cubicEaseCurve(easing.x1, easing.x2, mid) < progress) lo = mid
      else hi = mid
    }
    return cubicEaseCurve(easing.y1, easing.y2, (lo + hi) * 0.5)
  }
  if (easing.kind !== 'spring') return progress
  const mass = Number.isFinite(easing.mass) ? Math.max(0.0001, easing.mass) : 0.0001
  const stiffness = Number.isFinite(easing.stiffness) ? Math.max(0.01, easing.stiffness) : 0.01
  const damping = Number.isFinite(easing.damping) ? Math.max(0, easing.damping) : 0
  const velocity = Number.isFinite(easing.velocity) ? easing.velocity : 0
  const seconds = durationMs / 1000
  if (!(Number.isFinite(seconds) && seconds > 0)) return 1
  const omega = Math.sqrt(stiffness / mass)
  const zeta = damping / (2 * Math.sqrt(stiffness * mass))
  // Spring physics has not necessarily settled at the fixed segment end.
  // Add the missing end offset linearly so the curve stays continuous through
  // the final sample and still lands exactly on the target (mirrors Rust).
  const end = springEaseCurve(omega, zeta, velocity, seconds)
  return springEaseCurve(omega, zeta, velocity, progress * seconds) + progress * (1 - end)
}

/** Sample (t, y) curve points for SVG easing visualization and CSS linear() / Lottie baking. */
export function sampleEasingCurvePoints(
  easing: Easing,
  steps = 48,
  durationMs = 1000,
): Array<{ t: number; y: number }> {
  const count = Math.max(2, Math.min(256, Math.round(steps)))
  const points: Array<{ t: number; y: number }> = []
  for (let i = 0; i <= count; i++) {
    const t = i / count
    points.push({ t, y: sampleEasing(easing, t, durationMs) })
  }
  return points
}

export type DecomposedTransform2d = {
  tx: number
  ty: number
  sx: number
  sy: number
  rotationDeg: number
  skewX: number
}

export function decomposeTransform2d(m: Matrix): DecomposedTransform2d {
  const [a, b, c, d, tx, ty] = m
  const sx = Math.hypot(a, b) || 1
  const r00 = a / sx
  const r01 = b / sx
  let skewX = r00 * c + r01 * d
  const c1 = c - r00 * skewX
  const d1 = d - r01 * skewX
  let sy = Math.hypot(c1, d1) || 1
  if (r00 * (d1 / sy) - r01 * (c1 / sy) < 0) {
    sy = -sy
  }
  skewX /= sy
  const rotationDeg = (Math.atan2(r01, r00) * 180) / Math.PI
  return { tx, ty, sx, sy, rotationDeg, skewX }
}

export function composeTransform2d(parts: DecomposedTransform2d): Matrix {
  const rad = (parts.rotationDeg * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const a = cos * parts.sx
  const b = sin * parts.sx
  const c = (cos * parts.skewX - sin) * parts.sy
  const d = (sin * parts.skewX + cos) * parts.sy
  return [a, b, c, d, parts.tx, parts.ty]
}

export function extractPropertyValue<C extends AnimationPropertyChannel>(
  source: DesignNode | Pose,
  channel: C,
): PropertyChannelValueMap[C] {
  const raw = isDraft(source) ? (current(source) as DesignNode | Pose) : source
  switch (channel) {
    case 'position':
      return { x: raw.transform[4], y: raw.transform[5] } as PropertyChannelValueMap[C]
    case 'size':
      return { width: raw.width, height: raw.height } as PropertyChannelValueMap[C]
    case 'rotation':
      return decomposeTransform2d(raw.transform).rotationDeg as PropertyChannelValueMap[C]
    case 'opacity':
      return raw.opacity as PropertyChannelValueMap[C]
    case 'radii':
      return [...raw.radii] as [number, number, number, number] as PropertyChannelValueMap[C]
    case 'fills':
      return cloneValue(raw.fills) as PropertyChannelValueMap[C]
    case 'strokes':
      return cloneValue(raw.strokes) as PropertyChannelValueMap[C]
    case 'effects':
      return cloneValue(raw.effects) as PropertyChannelValueMap[C]
  }
}

export function applyPropertyValue<C extends AnimationPropertyChannel>(
  target: Pose,
  channel: C,
  value: PropertyChannelValueMap[C],
): Pose {
  switch (channel) {
    case 'position': {
      const pos = value as PropertyChannelValueMap['position']
      target.transform = [
        target.transform[0],
        target.transform[1],
        target.transform[2],
        target.transform[3],
        pos.x,
        pos.y,
      ]
      return target
    }
    case 'size': {
      const size = value as PropertyChannelValueMap['size']
      target.width = Math.max(0.01, size.width)
      target.height = Math.max(0.01, size.height)
      return target
    }
    case 'rotation': {
      const parts = decomposeTransform2d(target.transform)
      parts.rotationDeg = value as number
      target.transform = composeTransform2d(parts)
      return target
    }
    case 'opacity':
      target.opacity = Math.min(1, Math.max(0, value as number))
      return target
    case 'radii': {
      const radii = value as [number, number, number, number]
      target.radii = [
        Math.max(0, radii[0]),
        Math.max(0, radii[1]),
        Math.max(0, radii[2]),
        Math.max(0, radii[3]),
      ]
      return target
    }
    case 'fills':
      target.fills = cloneValue(value as DesignNode['fills'])
      return target
    case 'strokes':
      target.strokes = cloneValue(value as DesignNode['strokes'])
      return target
    case 'effects':
      target.effects = cloneValue(value as DesignNode['effects'])
      return target
  }
}

function lerpNumber(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function mixAngleDeg(a: number, b: number, t: number): number {
  let delta = ((((b - a + 180) % 360) + 360) % 360) - 180
  if (delta === -180 && b >= a) delta = 180
  return clampFinite(a + delta * t, -1e7, 1e7)
}

function parseHexRgba(color: string): [number, number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color.trim())
  if (!m) return null
  const hex = m[1]
  if (hex.length === 3 || hex.length === 4) {
    const r = parseInt(hex[0] + hex[0], 16)
    const g = parseInt(hex[1] + hex[1], 16)
    const b = parseInt(hex[2] + hex[2], 16)
    const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) : 255
    return [r, g, b, a]
  }
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255
  return [r, g, b, a]
}

type ParsedColorSpace = { space: ColorSpace; r: number; g: number; b: number; a: number; hasAlpha: boolean }

function parseColorSpaceFunction(color: string): ParsedColorSpace | null {
  const trimmed = color.trim()
  if (!trimmed.startsWith('color(') || !trimmed.endsWith(')')) return null
  const tokens = trimmed.slice(6, -1).replaceAll('/', ' / ').trim().split(/\s+/)
  if (tokens.length !== 4 && (tokens.length !== 6 || tokens[4] !== '/')) return null
  const space = tokens[0].toLowerCase() as ColorSpace
  if (!colorSpaces.includes(space)) return null
  const parseUnit = (raw: string) => raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw)
  const r = parseUnit(tokens[1]), g = parseUnit(tokens[2]), b = parseUnit(tokens[3])
  const hasAlpha = tokens.length === 6
  const a = hasAlpha ? parseUnit(tokens[5]) : 1
  if (![r, g, b, a].every(Number.isFinite)) return null
  return { space, r, g, b, a: clampFinite(a, 0, 1), hasAlpha }
}

function srgbToLinear(c: number): number {
  const abs = Math.abs(c)
  return abs <= 0.04045 ? c / 12.92 : Math.sign(c) * (((abs + 0.055) / 1.055) ** 2.4)
}

function linearToSrgb(c: number): number {
  const abs = Math.abs(c)
  return abs <= 0.0031308 ? 12.92 * c : Math.sign(c) * (1.055 * (abs ** (1 / 2.4)) - 0.055)
}

function srgbToDisplayP3(r: number, g: number, b: number): [number, number, number] {
  const lr = srgbToLinear(r), lg = srgbToLinear(g), lb = srgbToLinear(b)
  const pr = 0.822461969 * lr + 0.177538031 * lg
  const pg = 0.033194199 * lr + 0.966805801 * lg
  const pb = 0.017082631 * lr + 0.072397441 * lg + 0.910519928 * lb
  return [linearToSrgb(pr), linearToSrgb(pg), linearToSrgb(pb)]
}

function formatColorChannel(value: number): string {
  const rounded = Number(value.toFixed(6))
  return Object.is(rounded, -0) ? '0' : String(rounded)
}

function formatColorSpace(space: ColorSpace, r: number, g: number, b: number, a: number, hasAlpha: boolean): string {
  const lo = space === 'srgb' ? 0 : -65504
  const hi = space === 'srgb' ? 1 : 65504
  const cr = formatColorChannel(clampFinite(r, lo, hi))
  const cg = formatColorChannel(clampFinite(g, lo, hi))
  const cb = formatColorChannel(clampFinite(b, lo, hi))
  const ca = clampFinite(a, 0, 1)
  if (hasAlpha || ca < 1 - 1e-6) return `color(${space} ${cr} ${cg} ${cb} / ${formatColorChannel(ca)})`
  return `color(${space} ${cr} ${cg} ${cb})`
}

function lerpColor(a: string, b: string, t: number): string {
  const ha = parseHexRgba(a)
  const hb = parseHexRgba(b)
  if (ha && hb) {
    const ch = (i: number) =>
      Math.round(Math.min(255, Math.max(0, lerpNumber(ha[i], hb[i], t))))
        .toString(16)
        .padStart(2, '0')
    const alpha = Math.round(Math.min(255, Math.max(0, lerpNumber(ha[3], hb[3], t))))
    return alpha === 255 ? `#${ch(0)}${ch(1)}${ch(2)}` : `#${ch(0)}${ch(1)}${ch(2)}${alpha.toString(16).padStart(2, '0')}`
  }
  const fa = parseColorSpaceFunction(a) ?? (ha ? { space: 'srgb' as ColorSpace, r: ha[0] / 255, g: ha[1] / 255, b: ha[2] / 255, a: ha[3] / 255, hasAlpha: ha[3] < 255 } : null)
  const fb = parseColorSpaceFunction(b) ?? (hb ? { space: 'srgb' as ColorSpace, r: hb[0] / 255, g: hb[1] / 255, b: hb[2] / 255, a: hb[3] / 255, hasAlpha: hb[3] < 255 } : null)
  if (!fa || !fb) return t >= 0.5 ? b : a
  let ca = fa
  let cb = fb
  if (ca.space !== cb.space) {
    if (ca.space === 'display-p3' && cb.space === 'srgb') {
      const [pr, pg, pb] = srgbToDisplayP3(cb.r, cb.g, cb.b)
      cb = { ...cb, space: 'display-p3', r: pr, g: pg, b: pb }
    } else if (cb.space === 'display-p3' && ca.space === 'srgb') {
      const [pr, pg, pb] = srgbToDisplayP3(ca.r, ca.g, ca.b)
      ca = { ...ca, space: 'display-p3', r: pr, g: pg, b: pb }
    } else if (ca.space === 'srgb-linear' && cb.space === 'srgb') {
      cb = { ...cb, space: 'srgb-linear', r: srgbToLinear(cb.r), g: srgbToLinear(cb.g), b: srgbToLinear(cb.b) }
    } else if (cb.space === 'srgb-linear' && ca.space === 'srgb') {
      ca = { ...ca, space: 'srgb-linear', r: srgbToLinear(ca.r), g: srgbToLinear(ca.g), b: srgbToLinear(ca.b) }
    } else {
      return t >= 0.5 ? b : a
    }
  }
  return formatColorSpace(
    ca.space,
    lerpNumber(ca.r, cb.r, t),
    lerpNumber(ca.g, cb.g, t),
    lerpNumber(ca.b, cb.b, t),
    lerpNumber(ca.a, cb.a, t),
    ca.hasAlpha || cb.hasAlpha,
  )
}

function interpolateTransformMatrix(a: Matrix, b: Matrix, t: number): Matrix {
  const decompose = (m: Matrix): [number, number, number, number, number, number] => {
    const [m0, m1, m2, m3, x, y] = m
    const sx = Math.hypot(m0, m1)
    if (!(sx > 1e-12)) return [x, y, 0, 1, 1, 0]
    const sy = (m0 * m3 - m1 * m2) / sx
    if (Math.abs(sy) < 1e-12) return [x, y, Math.atan2(m1, m0), sx, sy >= 0 ? 1e-4 : -1e-4, 0]
    return [x, y, Math.atan2(m1, m0), sx, sy, (m0 * m2 + m1 * m3) / (sx * sy)]
  }
  const da = decompose(a)
  const db = decompose(b)
  const tau = Math.PI * 2
  const wrapDelta = (from: number, to: number) => {
    let d = ((((to - from + Math.PI) % tau) + tau) % tau) - Math.PI
    if (d === -Math.PI) d = Math.PI
    return d
  }
  let delta = wrapDelta(da[2], db[2])
  if ((da[4] < 0) !== (db[4] < 0)) {
    const altAngle = db[2] + Math.PI
    const altDelta = wrapDelta(da[2], altAngle)
    if (Math.abs(altDelta) < Math.abs(delta) || (Math.abs(Math.abs(altDelta) - Math.abs(delta)) <= 1e-12 && db[4] < 0)) {
      db[2] = altAngle
      db[3] = -db[3]
      db[4] = -db[4]
      delta = altDelta
    }
  }
  const angle = da[2] + delta * t
  const s = Math.sin(angle), c = Math.cos(angle)
  const interpScale = (av: number, bv: number) => {
    if (av > 0 && bv > 0) return clampFinite(lerpNumber(av, bv, t), 0.0001, 1e6)
    if (av < 0 && bv < 0) return clampFinite(lerpNumber(av, bv, t), -1e6, -0.0001)
    const raw = clampFinite(lerpNumber(av, bv, t), -1e6, 1e6)
    if (Math.abs(raw) < 0.0001) return (raw < 0 || (raw === 0 && av + bv < 0)) ? -0.0001 : 0.0001
    return raw
  }
  const sx = interpScale(da[3], db[3])
  const sy = interpScale(da[4], db[4])
  const shear = clampFinite(lerpNumber(da[5], db[5], t), -1e4, 1e4)
  return [
    clampFinite(c * sx, -1e7, 1e7),
    clampFinite(s * sx, -1e7, 1e7),
    clampFinite((c * shear - s) * sy, -1e7, 1e7),
    clampFinite((s * shear + c) * sy, -1e7, 1e7),
    clampFinite(lerpNumber(da[0], db[0], t), -1e7, 1e7),
    clampFinite(lerpNumber(da[1], db[1], t), -1e7, 1e7),
  ]
}

type PaintValue = DesignNode['fills'][number]
type StrokeValue = DesignNode['strokes'][number]
type EffectValue = DesignNode['effects'][number]

function clonePaintValue(paint: PaintValue): PaintValue {
  const out = { ...paint }
  if (paint.transform) out.transform = [...paint.transform] as typeof paint.transform
  if (paint.stops) out.stops = paint.stops.map((stop) => ({ ...stop }))
  if (paint.videoSettings) out.videoSettings = cloneValue(paint.videoSettings)
  if (paint.adjust) out.adjust = cloneValue(paint.adjust)
  if (paint.tile) out.tile = cloneValue(paint.tile)
  if (paint.mesh) out.mesh = cloneValue(paint.mesh)
  return out
}

function cloneStrokeValue(stroke: StrokeValue): StrokeValue {
  const out = { ...stroke, paint: clonePaintValue(stroke.paint) }
  if (stroke.sideWeights) out.sideWeights = [...stroke.sideWeights] as typeof stroke.sideWeights
  if (stroke.strokeSide) out.strokeSide = stroke.strokeSide
  if (stroke.widthProfile) out.widthProfile = stroke.widthProfile.map((point) => ({ ...point }))
  return out
}

function cloneEffectValue(effect: EffectValue): EffectValue {
  const out = { ...effect }
  if (effect.zoomBlur) out.zoomBlur = cloneValue(effect.zoomBlur)
  if (effect.motionZoomOrigin) out.motionZoomOrigin = [...effect.motionZoomOrigin] as typeof effect.motionZoomOrigin
  if (effect.colorControls) out.colorControls = { ...effect.colorControls }
  if (effect.glass) out.glass = { ...effect.glass }
  if (effect.texture) {
    out.texture = { ...effect.texture, noiseSize: [...effect.texture.noiseSize] as [number, number] }
  }
  if (effect.noise) {
    out.noise = { ...effect.noise, noiseSize: [...effect.noise.noiseSize] as [number, number] }
  }
  if (effect.gradientBlur) out.gradientBlur = cloneValue(effect.gradientBlur)
  if (effect.inactiveGradientBlur) out.inactiveGradientBlur = cloneValue(effect.inactiveGradientBlur)
  return out
}

function clonePaints(paints: DesignNode['fills']): DesignNode['fills'] {
  return paints.map(clonePaintValue)
}

function cloneStrokes(strokes: DesignNode['strokes']): DesignNode['strokes'] {
  return strokes.map(cloneStrokeValue)
}

function cloneEffects(effects: DesignNode['effects']): DesignNode['effects'] {
  return effects.map(cloneEffectValue)
}

function clonePoseValue(pose: Pose): Pose {
  const out: Pose = {
    ...pose,
    transform: [...pose.transform] as Matrix,
    radii: [...pose.radii] as [number, number, number, number],
    fills: clonePaints(pose.fills),
    strokes: cloneStrokes(pose.strokes),
    effects: cloneEffects(pose.effects),
  }
  if (pose.network) out.network = cloneValue(pose.network)
  if (pose.vectorGeometry) out.vectorGeometry = cloneValue(pose.vectorGeometry)
  if (pose.arc) out.arc = { ...pose.arc }
  if (pose.spatial) out.spatial = cloneValue(pose.spatial)
  return out
}

function interpolatePaints(a: DesignNode['fills'], b: DesignNode['fills'], t: number): DesignNode['fills'] {
  if (a.length !== b.length) return clonePaints(t < 0.5 ? a : b)
  const identityMatrix: Matrix = [1, 0, 0, 1, 0, 0]
  return a.map((pa, i) => {
    const pb = b[i]
    if (pa.kind !== pb.kind) return clonePaintValue(t < 0.5 ? pa : pb)
    const out = clonePaintValue(pa)
    out.visible = t >= 0.5 ? pb.visible : pa.visible
    out.color = lerpColor(pa.color, pb.color, t)
    out.opacity = clampFinite(lerpNumber(pa.opacity, pb.opacity, t), 0, 1)
    out.angle = mixAngleDeg(pa.angle, pb.angle, t)
    if (pa.shader !== pb.shader && t >= 0.5) out.shader = pb.shader ? cloneValue(pb.shader) : undefined
    if (pa.transform || pb.transform) {
      out.transform = interpolateTransformMatrix(pa.transform ?? identityMatrix, pb.transform ?? identityMatrix, t)
    }
    out.stops = pa.stops.length === pb.stops.length
      ? pa.stops.map((sa, si) => ({
          offset: clampFinite(lerpNumber(sa.offset, pb.stops[si].offset, t), 0, 1),
          color: lerpColor(sa.color, pb.stops[si].color, t),
        }))
      : (t < 0.5 ? pa.stops : pb.stops).map((stop) => ({ ...stop }))
    if (out.mesh && pa.mesh && pb.mesh && pa.mesh.points.length === pb.mesh.points.length) {
      out.mesh = {
        ...out.mesh,
        points: pa.mesh.points.map((ptA, pi) => {
          const ptB = pb.mesh ? pb.mesh.points[pi] : ptA
          return {
            ...ptA,
            x: clampFinite(lerpNumber(ptA.x, ptB.x, t), -2, 3),
            y: clampFinite(lerpNumber(ptA.y, ptB.y, t), -2, 3),
            color: lerpColor(ptA.color, ptB.color, t),
            opacity: clampFinite(lerpNumber(ptA.opacity, ptB.opacity, t), 0, 1),
          }
        }),
      }
    }
    return out
  })
}

function interpolateStrokes(a: DesignNode['strokes'], b: DesignNode['strokes'], t: number): DesignNode['strokes'] {
  if (a.length !== b.length) return cloneStrokes(t < 0.5 ? a : b)
  return a.map((sa, i) => {
    const sb = b[i]
    const out = cloneStrokeValue(sa)
    out.visible = t >= 0.5 ? sb.visible : sa.visible
    out.width = clampFinite(lerpNumber(sa.width, sb.width, t), 0, 4096)
    if (sa.dashOffset !== undefined || sb.dashOffset !== undefined) {
      out.dashOffset = clampFinite(lerpNumber(sa.dashOffset ?? 0, sb.dashOffset ?? 0, t), -1e7, 1e7)
    }
    if (sa.sideWeights || sb.sideWeights) {
      const left = sa.sideWeights ?? [sa.width, sa.width, sa.width, sa.width]
      const right = sb.sideWeights ?? [sb.width, sb.width, sb.width, sb.width]
      out.sideWeights = [0, 1, 2, 3].map((idx) =>
        clampFinite(lerpNumber(left[idx], right[idx], t), 0, 1e4),
      ) as [number, number, number, number]
      out.strokeSide = t >= 0.5 ? sb.strokeSide : sa.strokeSide
    }
    out.paint = interpolatePaints([sa.paint], [sb.paint], t)[0]
    return out
  })
}

function interpolateEffects(a: DesignNode['effects'], b: DesignNode['effects'], t: number): DesignNode['effects'] {
  if (a.length !== b.length) return cloneEffects(t < 0.5 ? a : b)
  return a.map((ea, i) => {
    const eb = b[i]
    if (ea.kind !== eb.kind) return cloneEffectValue(t < 0.5 ? ea : eb)
    const out = cloneEffectValue(ea)
    out.visible = t >= 0.5 ? eb.visible : ea.visible
    out.color = lerpColor(ea.color, eb.color, t)
    out.x = clampFinite(lerpNumber(ea.x, eb.x, t), -1e7, 1e7)
    out.y = clampFinite(lerpNumber(ea.y, eb.y, t), -1e7, 1e7)
    out.radius = clampFinite(lerpNumber(ea.radius, eb.radius, t), 0, 1000)
    out.spread = clampFinite(lerpNumber(ea.spread, eb.spread, t), -1e7, 1e7)
    out.opacity = clampFinite(lerpNumber(ea.opacity, eb.opacity, t), 0, 1)
    out.amount = ea.kind === 'glass'
      ? clampFinite(lerpNumber(ea.amount, eb.amount, t), 0, 1000)
      : clampFinite(lerpNumber(ea.amount, eb.amount, t), -1e7, 1e7)
    if (ea.motionAngle !== undefined || eb.motionAngle !== undefined) {
      out.motionAngle = mixAngleDeg(ea.motionAngle ?? 0, eb.motionAngle ?? 0, t)
    }
    if (ea.shader !== eb.shader && t >= 0.5) out.shader = eb.shader ? cloneValue(eb.shader) : undefined
    if (out.colorControls && ea.colorControls && eb.colorControls) {
      const left = ea.colorControls, right = eb.colorControls
      const tau = Math.PI * 2
      const hueDelta = ((((right.hue - left.hue + Math.PI) % tau) + tau) % tau) - Math.PI
      out.colorControls = {
        ...out.colorControls,
        brightness: clampFinite(lerpNumber(left.brightness, right.brightness, t), -1, 1),
        contrast: clampFinite(lerpNumber(left.contrast, right.contrast, t), 0, 4),
        saturation: clampFinite(lerpNumber(left.saturation, right.saturation, t), 0, 4),
        hue: clampFinite(left.hue + hueDelta * t, -1e7, 1e7),
      }
    }
    if (out.noise && ea.noise && eb.noise) {
      const left = ea.noise, right = eb.noise
      const nextNoise = {
        ...out.noise,
        density: clampFinite(lerpNumber(left.density, right.density, t), 0, 1),
        noiseSize: [
          clampFinite(lerpNumber(left.noiseSize[0], right.noiseSize[0], t), 0.001, 10000),
          clampFinite(lerpNumber(left.noiseSize[1], right.noiseSize[1], t), 0.001, 10000),
        ] as [number, number],
      }
      if (left.mode === right.mode) {
        if (left.secondaryColor !== undefined && right.secondaryColor !== undefined) {
          nextNoise.secondaryColor = lerpColor(left.secondaryColor, right.secondaryColor, t)
        } else if (t >= 0.5) {
          nextNoise.secondaryColor = right.secondaryColor
        } else {
          nextNoise.secondaryColor = left.secondaryColor
        }
      } else if (t >= 0.5) {
        nextNoise.mode = right.mode
        nextNoise.secondaryColor = right.secondaryColor
      }
      out.noise = nextNoise
    }
    if (out.texture && ea.texture && eb.texture) {
      out.texture = {
        ...out.texture,
        noiseSize: [
          clampFinite(lerpNumber(ea.texture.noiseSize[0], eb.texture.noiseSize[0], t), 0.001, 10000),
          clampFinite(lerpNumber(ea.texture.noiseSize[1], eb.texture.noiseSize[1], t), 0.001, 10000),
        ],
      }
    }
    if (out.zoomBlur && ea.zoomBlur && eb.zoomBlur) {
      out.zoomBlur = {
        ...out.zoomBlur,
        amount: clampFinite(lerpNumber(ea.zoomBlur.amount, eb.zoomBlur.amount, t), 0, 1000),
        center: [
          clampFinite(lerpNumber(ea.zoomBlur.center[0], eb.zoomBlur.center[0], t), -1e6, 1e6),
          clampFinite(lerpNumber(ea.zoomBlur.center[1], eb.zoomBlur.center[1], t), -1e6, 1e6),
        ],
      }
    }
    if (out.glass && ea.glass && eb.glass) {
      const la = ea.glass, lb = eb.glass
      const nextGlass = {
        ...out.glass,
        depth: clampFinite(lerpNumber(la.depth, lb.depth, t), 0, 1000),
        refraction: clampFinite(lerpNumber(la.refraction, lb.refraction, t), 0, 1),
        dispersion: clampFinite(lerpNumber(la.dispersion, lb.dispersion, t), 0, 1),
        lightIntensity: clampFinite(lerpNumber(la.lightIntensity, lb.lightIntensity, t), 0, 1),
        lightAngle: mixAngleDeg(la.lightAngle, lb.lightAngle, t),
        material: t >= 0.5 ? lb.material : la.material,
      }
      if (la.bevelSize !== undefined || lb.bevelSize !== undefined) {
        nextGlass.bevelSize = clampFinite(lerpNumber(la.bevelSize ?? 1, lb.bevelSize ?? 1, t), 0.001, 1000)
      }
      if (la.splay !== undefined || lb.splay !== undefined) {
        nextGlass.splay = clampFinite(lerpNumber(la.splay ?? 0, lb.splay ?? 0, t), 0, 1)
      }
      if (la.tintColor !== undefined && lb.tintColor !== undefined) {
        nextGlass.tintColor = lerpColor(la.tintColor, lb.tintColor, t)
      } else {
        nextGlass.tintColor = t >= 0.5 ? lb.tintColor : la.tintColor
      }
      out.glass = nextGlass
    }
    if (out.gradientBlur && ea.gradientBlur && eb.gradientBlur) {
      const la = ea.gradientBlur, lb = eb.gradientBlur
      const nextGrad = {
        ...out.gradientBlur,
        start: [
          clampFinite(lerpNumber(la.start[0], lb.start[0], t), -1e7, 1e7),
          clampFinite(lerpNumber(la.start[1], lb.start[1], t), -1e7, 1e7),
        ] as [number, number],
        end: [
          clampFinite(lerpNumber(la.end[0], lb.end[0], t), -1e7, 1e7),
          clampFinite(lerpNumber(la.end[1], lb.end[1], t), -1e7, 1e7),
        ] as [number, number],
        startCount: clampFinite(lerpNumber(la.startCount, lb.startCount, t), 0, 64),
        endCount: clampFinite(lerpNumber(la.endCount, lb.endCount, t), 0, 64),
      }
      if (la.sketch && lb.sketch && la.sketch.shape === lb.sketch.shape && la.sketch.stops.length === lb.sketch.stops.length) {
        let prevOffset = 0
        nextGrad.sketch = {
          ...la.sketch,
          ellipse: clampFinite(lerpNumber(la.sketch.ellipse, lb.sketch.ellipse, t), 0, 1e6),
          stops: la.sketch.stops.map((ls, si) => {
            const rs = lb.sketch ? lb.sketch.stops[si] : ls
            const offset = clampFinite(lerpNumber(ls.offset, rs.offset, t), prevOffset, 1)
            prevOffset = offset
            return {
              offset,
              strength: clampFinite(lerpNumber(ls.strength, rs.strength, t), 0, 1),
            }
          }),
        }
      } else if (t >= 0.5) {
        nextGrad.sketch = lb.sketch ? cloneValue(lb.sketch) : undefined
      }
      out.gradientBlur = nextGrad
    }
    return out
  })
}

function interpolatePropertyValue<C extends AnimationPropertyChannel>(
  channel: C,
  a: PropertyChannelValueMap[C],
  b: PropertyChannelValueMap[C],
  t: number,
): PropertyChannelValueMap[C] {
  switch (channel) {
    case 'position': {
      const pa = a as PropertyChannelValueMap['position']
      const pb = b as PropertyChannelValueMap['position']
      return { x: lerpNumber(pa.x, pb.x, t), y: lerpNumber(pa.y, pb.y, t) } as PropertyChannelValueMap[C]
    }
    case 'size': {
      const sa = a as PropertyChannelValueMap['size']
      const sb = b as PropertyChannelValueMap['size']
      return {
        width: Math.max(0.01, lerpNumber(sa.width, sb.width, t)),
        height: Math.max(0.01, lerpNumber(sa.height, sb.height, t)),
      } as PropertyChannelValueMap[C]
    }
    case 'rotation':
      return lerpNumber(a as number, b as number, t) as PropertyChannelValueMap[C]
    case 'opacity':
      return Math.min(1, Math.max(0, lerpNumber(a as number, b as number, t))) as PropertyChannelValueMap[C]
    case 'radii': {
      const ra = a as [number, number, number, number]
      const rb = b as [number, number, number, number]
      return [0, 1, 2, 3].map((i) => Math.max(0, lerpNumber(ra[i], rb[i], t))) as [
        number,
        number,
        number,
        number,
      ] as PropertyChannelValueMap[C]
    }
    case 'fills':
      return interpolatePaints(
        a as DesignNode['fills'],
        b as DesignNode['fills'],
        t,
      ) as PropertyChannelValueMap[C]
    case 'strokes':
      return interpolateStrokes(
        a as DesignNode['strokes'],
        b as DesignNode['strokes'],
        t,
      ) as PropertyChannelValueMap[C]
    case 'effects':
      return interpolateEffects(
        a as DesignNode['effects'],
        b as DesignNode['effects'],
        t,
      ) as PropertyChannelValueMap[C]
  }
}

// First keyframe ending at or after `timeMs`, minus one. Callers only reach
// this when keys[0].timeMs < timeMs < keys[last].timeMs, so the result is a
// valid segment index [0, keys.length - 2] and matches the old forward scan
// (earliest segment whose end is >= timeMs) without an O(keyframes) walk.
function keyframeSegmentIndex<T extends { timeMs: number }>(
  keys: readonly T[],
  timeMs: number,
): number {
  let lo = 1
  let hi = keys.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (keys[mid].timeMs >= timeMs) hi = mid
    else lo = mid + 1
  }
  return lo - 1
}

export function samplePropertyChannel<C extends AnimationPropertyChannel>(
  keyframes: readonly PropertyKeyframe<C>[],
  channel: C,
  timeMs: number,
): PropertyChannelValueMap[C] | undefined {
  if (!keyframes.length) return undefined
  if (keyframes.length === 1 || timeMs <= keyframes[0].timeMs) return cloneValue(keyframes[0].value)
  const last = keyframes[keyframes.length - 1]
  if (timeMs >= last.timeMs) return cloneValue(last.value)
  const i = keyframeSegmentIndex(keyframes, timeMs)
  const a = keyframes[i]
  const b = keyframes[i + 1]
  const span = b.timeMs - a.timeMs
  if (span <= 0) return cloneValue(a.value)
  const progress = (timeMs - a.timeMs) / span
  const eased = sampleEasing(a.easing, progress, span)
  return interpolatePropertyValue(channel, a.value, b.value, eased)
}

function clampFinite(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return value < 0 ? lo : hi
  return Math.min(hi, Math.max(lo, value))
}

export function validateSpatialPose(sp: SpatialPose): boolean {
  return (
    Number.isFinite(sp.rotateX) && Math.abs(sp.rotateX) <= 36_000 &&
    Number.isFinite(sp.rotateY) && Math.abs(sp.rotateY) <= 36_000 &&
    Number.isFinite(sp.rotateZ) && Math.abs(sp.rotateZ) <= 36_000 &&
    Number.isFinite(sp.depth) && Math.abs(sp.depth) <= 1e6 &&
    Array.isArray(sp.origin) && sp.origin.length === 2 &&
    Number.isFinite(sp.origin[0]) && sp.origin[0] >= 0 && sp.origin[0] <= 1 &&
    Number.isFinite(sp.origin[1]) && sp.origin[1] >= 0 && sp.origin[1] <= 1 &&
    typeof sp.backfaceVisible === 'boolean' &&
    typeof sp.visible === 'boolean'
  )
}

export function validateMotionPath(path: MotionPath): boolean {
  if (!path || !Array.isArray(path.points) || path.points.length < 2 || path.points.length > 256) return false
  const validCoord = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e7
  for (const pt of path.points) {
    if (!pt || !validCoord(pt.x) || !validCoord(pt.y)) return false
    if (pt.inX !== undefined && !validCoord(pt.inX)) return false
    if (pt.inY !== undefined && !validCoord(pt.inY)) return false
    if (pt.outX !== undefined && !validCoord(pt.outX)) return false
    if (pt.outY !== undefined && !validCoord(pt.outY)) return false
  }
  return true
}

const MOTION_PATH_STEPS_PER_SEG = 32
type MotionPathArcTable = { segCount: number; lengths: number[]; acc: number }
const motionPathArcTables = new WeakMap<MotionPath, MotionPathArcTable>()

function evalMotionPathCubic(path: MotionPath, seg: number, t: number) {
  const p0 = path.points[seg]
  const p3 = path.points[seg + 1]
  const x0 = p0.x
  const y0 = p0.y
  const x1 = p0.outX ?? x0
  const y1 = p0.outY ?? y0
  const x3 = p3.x
  const y3 = p3.y
  const x2 = p3.inX ?? x3
  const y2 = p3.inY ?? y3
  const mt = 1 - t
  const mt2 = mt * mt
  const t2 = t * t
  const x = mt2 * mt * x0 + 3 * mt2 * t * x1 + 3 * mt * t2 * x2 + t2 * t * x3
  const y = mt2 * mt * y0 + 3 * mt2 * t * y1 + 3 * mt * t2 * y2 + t2 * t * y3
  let dx = 3 * mt2 * (x1 - x0) + 6 * mt * t * (x2 - x1) + 3 * t2 * (x3 - x2)
  let dy = 3 * mt2 * (y1 - y0) + 6 * mt * t * (y2 - y1) + 3 * t2 * (y3 - y2)
  if (Math.hypot(dx, dy) < 1e-8) {
    const eps = t < 0.5 ? 1e-4 : -1e-4
    const ta = Math.min(1, Math.max(0, t + eps))
    const mta = 1 - ta
    const xa = mta ** 3 * x0 + 3 * mta * mta * ta * x1 + 3 * mta * ta * ta * x2 + ta ** 3 * x3
    const ya = mta ** 3 * y0 + 3 * mta * mta * ta * y1 + 3 * mta * ta * ta * y2 + ta ** 3 * y3
    const sign = eps > 0 ? 1 : -1
    dx = (xa - x) * sign
    dy = (ya - y) * sign
    if (Math.hypot(dx, dy) < 1e-8) {
      dx = x3 - x0
      dy = y3 - y0
    }
  }
  return { x, y, dx, dy }
}

function motionPathArcTable(path: MotionPath): MotionPathArcTable {
  const cached = motionPathArcTables.get(path)
  if (cached) return cached
  const segCount = path.points.length - 1
  const lengths: number[] = [0]
  let prevX = path.points[0].x
  let prevY = path.points[0].y
  let acc = 0
  for (let seg = 0; seg < segCount; seg++) {
    for (let step = 1; step <= MOTION_PATH_STEPS_PER_SEG; step++) {
      const pt = evalMotionPathCubic(path, seg, step / MOTION_PATH_STEPS_PER_SEG)
      acc += Math.hypot(pt.x - prevX, pt.y - prevY)
      lengths.push(acc)
      prevX = pt.x
      prevY = pt.y
    }
  }
  const table = { segCount, lengths, acc }
  // Motion paths are immutable values in the document snapshot model; edits
  // replace the path object, so identity remains a sound cache key.
  motionPathArcTables.set(path, table)
  return table
}

/** Arc-length parameterized cubic bezier motion path evaluator matching design-kernel/src/animation.rs. */
export function sampleMotionPath(
  path: MotionPath,
  u: number,
): { x: number; y: number; tangentRad: number; tangentDeg: number } | null {
  if (!path || typeof path !== 'object' || !validateMotionPath(path)) return null
  const clampedU = Number.isFinite(u) ? Math.min(1, Math.max(0, u)) : 0
  const { segCount, lengths, acc } = motionPathArcTable(path)
  if (acc <= 1e-9) {
    const pt = evalMotionPathCubic(path, 0, 0)
    const tangentRad = Math.atan2(pt.dy, pt.dx)
    return { x: pt.x, y: pt.y, tangentRad, tangentDeg: (tangentRad * 180) / Math.PI }
  }

  const target = clampedU * acc
  let lo = 0
  let hi = lengths.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (lengths[mid] < target) lo = mid + 1
    else hi = mid
  }
  let seg = 0
  let localT = 0
  if (lo === 0) {
    seg = 0
    localT = 0
  } else if (lo >= lengths.length) {
    seg = segCount - 1
    localT = 1
  } else {
    const l0 = lengths[lo - 1]
    const l1 = lengths[lo]
    const frac = l1 > l0 ? (target - l0) / (l1 - l0) : 0
    const globalStep = lo - 1 + frac
    seg = Math.min(segCount - 1, Math.floor(globalStep / MOTION_PATH_STEPS_PER_SEG))
    localT = Math.min(1, Math.max(0, (globalStep - seg * MOTION_PATH_STEPS_PER_SEG) / MOTION_PATH_STEPS_PER_SEG))
  }
  const sampled = evalMotionPathCubic(path, seg, localT)
  const tangentRad = Math.atan2(sampled.dy, sampled.dx)
  return {
    x: clampFinite(sampled.x, -1e7, 1e7),
    y: clampFinite(sampled.y, -1e7, 1e7),
    tangentRad,
    tangentDeg: (tangentRad * 180) / Math.PI,
  }
}

export function clampMotionBlur(blur: Partial<MotionBlur> | undefined): MotionBlur {
  const enabled = Boolean(blur?.enabled)
  const shutterAngle = clampFinite(blur?.shutterAngle ?? 180, 0, 360)
  const samples = Math.round(clampFinite(blur?.samples ?? 4, 2, 8))
  return { enabled, shutterAngle, samples }
}

export function validateMotionBlur(blur: MotionBlur): boolean {
  return (
    typeof blur.enabled === 'boolean' &&
    Number.isFinite(blur.shutterAngle) && blur.shutterAngle >= 0 && blur.shutterAngle <= 360 &&
    Number.isInteger(blur.samples) && blur.samples >= 2 && blur.samples <= 8
  )
}

/** Deterministic centered sub-frame timestamps for velocity-driven motion blur accumulation. */
export function motionBlurSubframeTimes(
  timeMs: number,
  fps: number,
  blur?: MotionBlur,
  bounds?: { minMs?: number; maxMs?: number },
): number[] {
  const minMs = bounds?.minMs ?? 0
  const maxMs = bounds?.maxMs ?? Infinity
  const clampTime = (t: number) => Math.min(maxMs, Math.max(minMs, t))
  if (!blur || !blur.enabled || !Number.isFinite(blur.shutterAngle) || blur.shutterAngle <= 0 || !Number.isFinite(fps) || fps <= 0) {
    return [clampTime(timeMs)]
  }
  const safe = clampMotionBlur(blur)
  const frameMs = 1000 / fps
  const shutterMs = frameMs * (safe.shutterAngle / 360)
  const half = shutterMs * 0.5
  const out: number[] = []
  for (let i = 0; i < safe.samples; i++) {
    const offset = -half + shutterMs * (i / (safe.samples - 1))
    out.push(clampTime(timeMs + offset))
  }
  return out
}

/** Deterministic premultiplied-alpha RGBA accumulator for sub-frame motion blur blending. */
export function accumulateRgbaFrames(
  frames: readonly Uint8Array[],
  width: number,
  height: number,
): Uint8Array {
  const byteLength = width * height * 4
  if (!frames.length) return new Uint8Array(byteLength)
  if (frames.length === 1) return new Uint8Array(frames[0])
  const count = frames.length
  const out = new Uint8Array(byteLength)
  for (let i = 0; i < byteLength; i += 4) {
    let rAcc = 0
    let gAcc = 0
    let bAcc = 0
    let aAcc = 0
    for (let f = 0; f < count; f++) {
      const buf = frames[f]
      const a = buf[i + 3] / 255
      rAcc += buf[i] * a
      gAcc += buf[i + 1] * a
      bAcc += buf[i + 2] * a
      aAcc += a
    }
    const avgAlpha = aAcc / count
    if (avgAlpha <= 1e-6) {
      out[i] = 0
      out[i + 1] = 0
      out[i + 2] = 0
      out[i + 3] = 0
    } else {
      out[i] = Math.min(255, Math.max(0, Math.round(rAcc / aAcc)))
      out[i + 1] = Math.min(255, Math.max(0, Math.round(gAcc / aAcc)))
      out[i + 2] = Math.min(255, Math.max(0, Math.round(bAcc / aAcc)))
      out[i + 3] = Math.min(255, Math.max(0, Math.round(avgAlpha * 255)))
    }
  }
  return out
}

/** Applies a sampled animation Pose (including optional 3D spatial pose) onto a DesignNode copy. */
export function applySampledPoseToNode(node: DesignNode, sampled: Pose): DesignNode {
  const next: DesignNode = {
    ...node,
    transform: [...sampled.transform] as Matrix,
    width: sampled.width,
    height: sampled.height,
    opacity: sampled.opacity,
    radii: [...sampled.radii] as [number, number, number, number],
    smoothing: sampled.smoothing,
    fills: clonePaints(sampled.fills),
    strokes: cloneStrokes(sampled.strokes),
    effects: cloneEffects(sampled.effects),
    ...(sampled.network ? { network: cloneValue(sampled.network) } : {}),
    ...(sampled.vectorGeometry ? { vectorGeometry: cloneValue(sampled.vectorGeometry) } : {}),
    ...(sampled.arc ? { arc: cloneValue(sampled.arc) } : {}),
    ...(sampled.cornerRadius !== undefined ? { cornerRadius: sampled.cornerRadius } : {}),
  }
  if (sampled.layoutGap !== undefined && next.layout && next.layout.mode !== 'none') {
    next.layout = { ...next.layout, gap: sampled.layoutGap }
  }
  if (sampled.spatial) {
    next.spatial = {
      ...(next.spatial ?? {}),
      pose: cloneValue(sampled.spatial),
    }
  }
  return next
}

function interpolatePose(a: Pose, b: Pose, t: number, rotationTurns = 0): Pose {
  // Canonicalize reflections like design-kernel/src/animation.rs
  // (`transform_around_pivot`): keep the vertical scale positive and carry the
  // mirror sign in sx, then clamp a reflection's collapsed axis away from zero.
  // Sampling this straight between sx=1 and sy=-1 would hit a singular matrix
  // (det=0) at the midpoint, which the kernel rejects as an invalid pose.
  const canonical = (d: DecomposedTransform2d): DecomposedTransform2d =>
    d.sy < 0
      ? { ...d, sx: -d.sx, sy: -d.sy, rotationDeg: d.rotationDeg + 180 }
      : d
  const pa = canonical(decomposeTransform2d(a.transform))
  const pb = canonical(decomposeTransform2d(b.transform))
  let deltaRot = pb.rotationDeg - pa.rotationDeg
  while (deltaRot > 180) deltaRot -= 360
  while (deltaRot < -180) deltaRot += 360
  deltaRot += rotationTurns * 360
  const sxRaw = lerpNumber(pa.sx, pb.sx, t)
  let sx = Number.isFinite(sxRaw) ? sxRaw : pa.sx
  if (Math.abs(sx) < 0.0001) {
    sx = pa.sx + pb.sx >= 0 ? 0.0001 : -0.0001
  }
  const syRaw = lerpNumber(pa.sy, pb.sy, t)
  const sy = Math.min(1e6, Math.max(0.0001, Number.isFinite(syRaw) ? syRaw : pa.sy))
  const skewRaw = lerpNumber(pa.skewX, pb.skewX, t)
  const skewX = Number.isFinite(skewRaw) ? Math.min(1e4, Math.max(-1e4, skewRaw)) : pa.skewX
  const transform: Matrix =
    t === 0
      ? ([...a.transform] as Matrix)
      : t === 1
        ? ([...b.transform] as Matrix)
        : composeTransform2d({
            tx: lerpNumber(pa.tx, pb.tx, t),
            ty: lerpNumber(pa.ty, pb.ty, t),
            sx,
            sy,
            rotationDeg: pa.rotationDeg + deltaRot * t,
            skewX,
          })
  const source = t < 0.5 ? a : b
  const base: Pose = {
    ...source,
    transform,
    width: Math.max(0.01, lerpNumber(a.width, b.width, t)),
    height: Math.max(0.01, lerpNumber(a.height, b.height, t)),
    opacity: Math.min(1, Math.max(0, lerpNumber(a.opacity, b.opacity, t))),
    radii: [0, 1, 2, 3].map((i) => Math.max(0, lerpNumber(a.radii[i], b.radii[i], t))) as [
      number,
      number,
      number,
      number,
    ],
    smoothing: Math.min(1, Math.max(0, lerpNumber(a.smoothing, b.smoothing, t))),
    fills: interpolatePaints(a.fills, b.fills, t),
    strokes: interpolateStrokes(a.strokes, b.strokes, t),
    effects: interpolateEffects(a.effects, b.effects, t),
  }
  if (a.network && b.network && a.network.vertices.length === b.network.vertices.length && a.network.edges.length === b.network.edges.length) {
    const outNet = cloneValue(a.network)
    for (let i = 0; i < outNet.vertices.length; i++) {
      outNet.vertices[i].x = clampFinite(lerpNumber(a.network.vertices[i].x, b.network.vertices[i].x, t), -1e7, 1e7)
      outNet.vertices[i].y = clampFinite(lerpNumber(a.network.vertices[i].y, b.network.vertices[i].y, t), -1e7, 1e7)
    }
    for (let i = 0; i < outNet.edges.length; i++) {
      const ea = a.network.edges[i], eb = b.network.edges[i]
      if (ea.c1 && eb.c1) {
        outNet.edges[i].c1 = {
          x: clampFinite(lerpNumber(ea.c1.x, eb.c1.x, t), -1e7, 1e7),
          y: clampFinite(lerpNumber(ea.c1.y, eb.c1.y, t), -1e7, 1e7),
        }
      }
      if (ea.c2 && eb.c2) {
        outNet.edges[i].c2 = {
          x: clampFinite(lerpNumber(ea.c2.x, eb.c2.x, t), -1e7, 1e7),
          y: clampFinite(lerpNumber(ea.c2.y, eb.c2.y, t), -1e7, 1e7),
        }
      }
    }
    base.network = outNet
  } else if (source.network) base.network = cloneValue(source.network)
  if (source.vectorGeometry) base.vectorGeometry = cloneValue(source.vectorGeometry)
  if (a.arc || b.arc) {
    const full = { startAngle: 0, sweepAngle: Math.PI * 2, innerRadius: 0 }
    const aa = a.arc ?? full, bb = b.arc ?? full
    base.arc = {
      startAngle: clampFinite(lerpNumber(aa.startAngle, bb.startAngle, t), -1e7, 1e7),
      sweepAngle: clampFinite(lerpNumber(aa.sweepAngle, bb.sweepAngle, t), -Math.PI * 2, Math.PI * 2),
      innerRadius: clampFinite(lerpNumber(aa.innerRadius, bb.innerRadius, t), 0, 1),
    }
  }
  if (a.cornerRadius !== undefined || b.cornerRadius !== undefined) {
    base.cornerRadius = clampFinite(lerpNumber(a.cornerRadius ?? 0, b.cornerRadius ?? 0, t), 0, 1e7)
  }
  if (a.layoutGap !== undefined && b.layoutGap !== undefined) {
    base.layoutGap = lerpNumber(a.layoutGap, b.layoutGap, t)
  }
  if (a.spatial || b.spatial) {
    const neutral: SpatialPose = {
      rotateX: 0,
      rotateY: 0,
      rotateZ: 0,
      depth: 0,
      origin: [0.5, 0.5],
      backfaceVisible: true,
      visible: true,
    }
    const sa = a.spatial ?? neutral
    const sb = b.spatial ?? neutral
    const step = t < 0.5 ? sa : sb
    base.spatial = {
      rotateX: clampFinite(lerpNumber(sa.rotateX, sb.rotateX, t), -36_000, 36_000),
      rotateY: clampFinite(lerpNumber(sa.rotateY, sb.rotateY, t), -36_000, 36_000),
      rotateZ: clampFinite(lerpNumber(sa.rotateZ, sb.rotateZ, t), -36_000, 36_000),
      depth: clampFinite(lerpNumber(sa.depth, sb.depth, t), -1e6, 1e6),
      origin: [
        clampFinite(lerpNumber(sa.origin[0], sb.origin[0], t), 0, 1),
        clampFinite(lerpNumber(sa.origin[1], sb.origin[1], t), 0, 1),
      ],
      backfaceVisible: step.backfaceVisible,
      visible: step.visible,
      ...(step.extrusion ? { extrusion: cloneValue(step.extrusion) } : {}),
    }
  }
  return base
}

function sampleKeyframesPoseWithProgress(
  keyframes: readonly Keyframe[],
  timeMs: number,
  rotationTurns = 0,
): { pose: Pose; pathProgress: number } {
  if (!keyframes.length) throw new Error('动画轨道缺少关键帧')
  if (keyframes.length === 1 || timeMs <= keyframes[0].timeMs) {
    return { pose: clonePoseValue(keyframes[0].value), pathProgress: 0 }
  }
  const last = keyframes[keyframes.length - 1]
  if (timeMs >= last.timeMs) {
    return { pose: clonePoseValue(last.value), pathProgress: 1 }
  }
  const firstMs = keyframes[0].timeMs
  const totalSpan = last.timeMs - firstMs
  const i = keyframeSegmentIndex(keyframes, timeMs)
  const a = keyframes[i]
  const b = keyframes[i + 1]
  const span = b.timeMs - a.timeMs
  if (span <= 0) return { pose: clonePoseValue(a.value), pathProgress: totalSpan > 0 ? (a.timeMs - firstMs) / totalSpan : 0 }
  const progress = (timeMs - a.timeMs) / span
  const eased = sampleEasing(a.easing, progress, span)
  const pathProgress = totalSpan > 0 ? clampFinite(((a.timeMs + eased * span) - firstMs) / totalSpan, 0, 1) : 0
  return { pose: interpolatePose(a.value, b.value, eased, rotationTurns), pathProgress }
}

function copySemanticKeyframe(key: Keyframe): Keyframe {
  const copy: Keyframe = {
    timeMs: key.timeMs,
    value: cloneValue(key.value),
    easing: cloneValue(key.easing),
  }
  if (key.property) copy.property = key.property
  if (key.properties) copy.properties = [...key.properties]
  return copy
}

function hasActivePropertyChannels(track: AnimationTrack): boolean {
  return ANIMATION_PROPERTY_CHANNELS.some((ch) => (track.properties?.[ch]?.length ?? 0) > 0)
}

const semanticKeyframeCache = new WeakMap<readonly Keyframe[], Keyframe[]>()

/** Returns the authored whole-pose keyframes, excluding synthetic baked composite samples. */
export function semanticTrackKeyframes(track: AnimationTrack): Keyframe[] {
  if (track.authoredKeyframes !== undefined) return track.authoredKeyframes
  const cached = semanticKeyframeCache.get(track.keyframes)
  if (cached) return cached
  const authored = track.keyframes.some((k) => k.baked)
    ? track.keyframes.filter((k) => !k.baked)
    : track.keyframes
  const result = authored.length ? authored : track.keyframes
  semanticKeyframeCache.set(track.keyframes, result)
  return result
}

function ensureAuthoredKeyframes(track: AnimationTrack): Keyframe[] {
  if (track.authoredKeyframes === undefined) {
    const authored = track.keyframes.filter((k) => !k.baked)
    const base = authored.length ? authored : track.keyframes.slice(0, 1)
    track.authoredKeyframes = base.map(copySemanticKeyframe)
  }
  return track.authoredKeyframes
}

/**
 * Evaluates a track's effective Pose at `timeMs`, evaluating each independent
 * property channel in `track.properties` using its own keyframe times and
 * per-segment easings without clobbering unrelated properties.
 */
export function sampleTrackPose(track: AnimationTrack, timeMs: number): Pose {
  const baseKeys = semanticTrackKeyframes(track)
  const { pose: result, pathProgress } = sampleKeyframesPoseWithProgress(baseKeys, timeMs, track.rotationTurns)
  if (track.properties) {
    for (const channel of ANIMATION_PROPERTY_CHANNELS) {
      const keys = track.properties[channel]
      if (!keys?.length) continue
      const sampled = samplePropertyChannel(keys, channel, timeMs)
      if (sampled !== undefined) applyPropertyValue(result, channel, sampled as never)
    }
  }
  if (track.motionPath) {
    const pathSample = sampleMotionPath(track.motionPath, pathProgress)
    if (pathSample) {
      if (track.motionPath.orientToPath) {
        const parts = decomposeTransform2d(result.transform)
        parts.tx = pathSample.x
        parts.ty = pathSample.y
        parts.rotationDeg = pathSample.tangentDeg
        result.transform = composeTransform2d(parts)
      } else {
        result.transform = [
          result.transform[0],
          result.transform[1],
          result.transform[2],
          result.transform[3],
          pathSample.x,
          pathSample.y,
        ]
      }
    }
  }
  return result
}

const MAX_COMPOSITE_KEYFRAMES = 240
const MAX_TRACK_KEYFRAMES = 256

function compactSortedTimestamps(sorted: readonly number[], limit: number): number[] {
  if (sorted.length <= limit) return [...sorted]
  if (limit <= 1) return sorted.length ? [sorted[0]] : []
  const last = sorted.length - 1
  const picked = new Set<number>([0, last])
  const step = last / (limit - 1)
  for (let i = 1; i < limit - 1; i++) {
    picked.add(Math.min(last - 1, Math.max(1, Math.round(i * step))))
  }
  for (let idx = 1; idx < last && picked.size < limit; idx++) picked.add(idx)
  return [...picked].sort((a, b) => a - b).map((idx) => sorted[idx])
}

/**
 * Rebuilds `track.keyframes` from authored whole-Pose keyframes + independent
 * `track.properties` channels so the Rust kernel renderer reproduces staggered
 * per-property channels and mixed easings (e.g. spring position + linear opacity)
 * while respecting Rust's unique-increasing-time and <=256-keyframe invariants.
 */
export function syncTrackCompositeKeyframes(track: AnimationTrack, durationMs: number) {
  const activeChannels = ANIMATION_PROPERTY_CHANNELS.filter(
    (ch) => (track.properties?.[ch]?.length ?? 0) > 0,
  )
  if (!activeChannels.length) {
    delete track.properties
    if (track.authoredKeyframes) {
      track.keyframes = track.authoredKeyframes.map(copySemanticKeyframe)
      delete track.authoredKeyframes
    } else if (track.keyframes.some((k) => k.baked)) {
      const cleaned = track.keyframes.filter((k) => !k.baked).map(copySemanticKeyframe)
      if (cleaned.length) track.keyframes = cleaned
    }
    return
  }
  const baseKeys = ensureAuthoredKeyframes(track)
  if (!baseKeys.length) {
    track.keyframes = []
    return
  }
  const authoredByTime = new Map<number, Keyframe>()
  for (const k of baseKeys) authoredByTime.set(k.timeMs, k)

  const anchorSet = new Set<number>()
  for (const k of baseKeys) anchorSet.add(Math.min(Math.max(k.timeMs, 0), durationMs))
  for (const ch of activeChannels) {
    const keys = track.properties?.[ch]
    if (!keys) continue
    for (const pk of keys) {
      anchorSet.add(Math.min(Math.max(pk.timeMs, 0), durationMs))
    }
  }
  const anchors = [...anchorSet].sort((a, b) => a - b)

  // Determine which intervals require intermediate linear baking (overlapping
  // staggered channels or a non-linear channel split by another channel's anchor).
  const bakedTimes = new Set<number>(anchors)
  const segmentEasings = new Map<number, { endMs: number; easing: Easing }>()
  // Anchors are sorted, so each channel's keyframe cursor advances at most once
  // through the whole sweep instead of rescanning from index 0 per interval.
  const channelLists = activeChannels.flatMap((ch) => {
    const list = track.properties?.[ch]
    return list ? [{ ch, list, cursor: 0 }] : []
  })
  let authoredCursor = 0
  for (let i = 0; i < anchors.length - 1; i++) {
    const t0 = anchors[i]
    const t1 = anchors[i + 1]
    const span = t1 - t0
    if (span <= 0) continue
    const spanningChannels: Array<{ ch: AnimationPropertyChannel; easing: Easing; exact: boolean }> = []
    for (const channel of channelLists) {
      const { ch, list } = channel
      if (list.length < 2) continue
      while (channel.cursor + 1 < list.length && list[channel.cursor + 1].timeMs <= t0) channel.cursor++
      const j = channel.cursor
      if (j + 1 < list.length && list[j].timeMs <= t0 && list[j + 1].timeMs >= t1) {
        spanningChannels.push({
          ch,
          easing: list[j].easing,
          exact: list[j].timeMs === t0 && list[j + 1].timeMs === t1,
        })
      }
    }
    while (authoredCursor + 1 < baseKeys.length && baseKeys[authoredCursor + 1].timeMs <= t0) authoredCursor++
    const authoredSpan =
      authoredCursor + 1 < baseKeys.length &&
      baseKeys[authoredCursor].timeMs <= t0 &&
      baseKeys[authoredCursor + 1].timeMs >= t1
        ? baseKeys[authoredCursor]
        : undefined
    const authoredEnd = authoredSpan ? baseKeys[authoredCursor + 1] : undefined
    const authoredExact = Boolean(authoredSpan && authoredEnd && authoredSpan.timeMs === t0 && authoredEnd.timeMs === t1)
    const authoredVaries = Boolean(
      authoredSpan &&
      authoredEnd &&
      (Boolean(track.motionPath) || track.rotationTurns !== 0 || !equalValue(authoredSpan.value, authoredEnd.value)),
    )
    const exactSingle =
      spanningChannels.length === 1 &&
      spanningChannels[0].exact &&
      (!authoredVaries || (authoredExact && Boolean(authoredSpan && equalValue(authoredSpan.easing, spanningChannels[0].easing))))
    if (exactSingle) {
      segmentEasings.set(t0, { endMs: t1, easing: cloneValue(spanningChannels[0].easing) })
    } else if (spanningChannels.length === 0 && authoredExact && authoredSpan) {
      segmentEasings.set(t0, { endMs: t1, easing: cloneValue(authoredSpan.easing) })
    } else {
      // Multiple overlapping channels, mixed authored+channel curves, or split
      // non-linear curve: bake smooth linear substeps.
      const hasSpring =
        spanningChannels.some((s) => s.easing.kind === 'spring') ||
        (authoredVaries && authoredSpan?.easing.kind === 'spring')
      const allLinear =
        spanningChannels.every((s) => s.easing.kind === 'linear') &&
        (!authoredVaries || !authoredSpan || authoredSpan.easing.kind === 'linear')
      const needsSubsteps = !allLinear || Boolean(track.motionPath) || track.rotationTurns !== 0
      const maxSubsteps = hasSpring ? 24 : 12
      const substeps = needsSubsteps ? Math.min(maxSubsteps, Math.max(2, Math.round(span / 25))) : 1
      segmentEasings.set(t0, { endMs: t1, easing: { kind: 'linear' } })
      if (substeps > 1) {
        for (let s = 1; s < substeps; s++) {
          const sampleT = Math.round(((t0 + (span * s) / substeps) * 1000)) / 1000
          if (sampleT > t0 && sampleT < t1) bakedTimes.add(sampleT)
        }
      }
    }
  }

  let times = [...bakedTimes].sort((a, b) => a - b)
  if (anchors.length > MAX_TRACK_KEYFRAMES) {
    // Keep exact first/last anchors and uniformly compact interior anchors so
    // the baked track always satisfies Rust's <=256-keyframe track invariant.
    times = compactSortedTimestamps(anchors, MAX_TRACK_KEYFRAMES)
  } else if (times.length > MAX_COMPOSITE_KEYFRAMES) {
    // Keep all anchors first, then thin baked intermediate samples to stay within Rust's 256 limit.
    const anchorLookup = new Set(anchors)
    const extra = times.filter((t) => !anchorLookup.has(t))
    const budget = Math.max(0, MAX_COMPOSITE_KEYFRAMES - anchors.length)
    const keptExtra: number[] = []
    if (budget > 0 && extra.length > 0) {
      const stride = extra.length / budget
      for (let i = 0; i < budget; i++) keptExtra.push(extra[Math.floor(i * stride)])
    }
    times = [...new Set([...anchors, ...keptExtra])].sort((a, b) => a - b)
  }

  const next: Keyframe[] = times.map((t, idx) => {
    const poseAtT = sampleTrackPose(track, t)
    const authoredMatch = authoredByTime.get(t)
    const nextTime = times[idx + 1]
    const seg = segmentEasings.get(t)
    const easing =
      seg && nextTime !== undefined && seg.endMs === nextTime
        ? seg.easing
        : nextTime !== undefined
          ? { kind: 'linear' as const }
          : (authoredMatch?.easing ?? { kind: 'linear' as const })
    const key: Keyframe = {
      timeMs: t,
      value: poseAtT,
      easing: cloneValue(easing),
      ...(authoredMatch ? {} : { baked: true }),
    }
    return key
  })
  track.keyframes = next
}
export function pose(n: DesignNode): Pose {
  // recordKeyframe runs inside editor.change and receives an immer draft;
  // unwrap it first because structuredClone cannot clone draft proxies.
  const source = isDraft(n) ? (current(n) as DesignNode) : n
  const {
    kind,
    transform,
    width,
    height,
    opacity,
    radii,
    smoothing,
    fills,
    strokes,
    effects,
    network,
  } = source
  const layoutGap = source.layout && source.layout.mode !== 'none' ? source.layout.gap : undefined
  return cloneValue({
    kind,
    transform,
    width,
    height,
    opacity,
    radii,
    smoothing,
    fills,
    strokes,
    effects,
    ...(network ? { network } : {}),
    ...(source.vectorGeometry?{vectorGeometry:source.vectorGeometry}:{}),
    ...(source.arc ? { arc: source.arc } : {}),
    ...(source.cornerRadius ? { cornerRadius: source.cornerRadius } : {}),
    ...(layoutGap !== undefined ? { layoutGap } : {}),
    ...(source.spatial?.pose ? { spatial: source.spatial.pose } : {}),
  })
}
export function promoteLayoutSpacingSchema(doc: DesignDocument) {
  if (doc.schemaVersion < LAYOUT_SPACING_SCHEMA && hasAnimatedLayoutSpacing(doc))
    doc.schemaVersion = LAYOUT_SPACING_SCHEMA
}
function subtree(doc: DesignDocument, pageId: string, roots: string[], descendants = true) {
  if (isProtectedPage(doc, pageId)) throw new Error('受保护的页面不能编辑动画')
  const seen = new Set<string>(),
    pending = [...roots], parents = allParents(doc)
  while (pending.length) {
    const id = pending.pop()!
    if (seen.has(id)) continue
    const n = doc.nodes[id]
    if (!n || owningPageId(doc, id, parents) !== pageId) throw new Error('动画图层不存在或不在当前页面')
    if (isEffectivelyLocked(doc, id, parents)) throw new Error('动画图层已锁定，请先解锁')
    seen.add(id)
    if (descendants) pending.push(...n.children)
  }
  if (!seen.size || seen.size > 1024) throw new Error('动画最多支持 1024 条轨道；整体移动画板时可关闭“包含子图层轨道”')
  return [...seen]
}
export function createClip(
  doc: DesignDocument,
  pageId: string,
  selection: string[],
  descendants = true,
  locale?: 'zh-CN' | 'en',
): AnimationClip {
  return {
    id: uid(),
    name: `${locale === 'en' ? 'Animation' : '动画'} ${(doc.animations?.length || 0) + 1}`,
    pageId,
    durationMs: 1000,
    delayMs: 0,
    repeat: 'once',
    tracks: subtree(doc, pageId, selection, descendants).map((nodeId) => ({
      nodeId,
      rotationTurns: 0,
      keyframes: [0, 1000].map((timeMs) => ({
        timeMs,
        value: pose(doc.nodes[nodeId]),
        easing: cloneValue(easeInOut),
      })),
    })),
  }
}
export function recordKeyframe(
  doc: DesignDocument,
  clip: AnimationClip,
  selection: string[],
  timeMs: number,
  easing: Easing,
  descendants = true,
) {
  if (!Number.isFinite(timeMs) || timeMs < 0 || timeMs > clip.durationMs)
    throw new Error('关键帧时间超出动画长度')
  for (const nodeId of subtree(doc, clip.pageId, selection, descendants)) {
    let track = clip.tracks.find((t) => t.nodeId === nodeId)
    if (!track) {
      track = {
        nodeId,
        rotationTurns: 0,
        keyframes: [{ timeMs: 0, value: pose(doc.nodes[nodeId]), easing: cloneValue(easing) }],
      }
      clip.tracks.push(track)
    }
    const key: Keyframe = { timeMs, value: pose(doc.nodes[nodeId]), easing: cloneValue(easing) }
    const propertiesActive = hasActivePropertyChannels(track)
    const list = propertiesActive ? ensureAuthoredKeyframes(track) : track.keyframes
    const at = list.findIndex((k) => k.timeMs === timeMs)
    if (at < 0) list.push(key)
    else list[at] = key
    list.sort((a, b) => a.timeMs - b.timeMs)
    if (propertiesActive || track.properties) syncTrackCompositeKeyframes(track, clip.durationMs)
  }
  promoteLayoutSpacingSchema(doc)
}

/**
 * Records a keyframe for one independent property channel without clobbering
 * unrelated properties or other channels on the same node track.
 */
export function recordPropertyKeyframe<C extends AnimationPropertyChannel>(
  doc: DesignDocument,
  clip: AnimationClip,
  selection: string[],
  channel: C,
  timeMs: number,
  easing: Easing,
  descendants = false,
) {
  if (!Number.isFinite(timeMs) || timeMs < 0 || timeMs > clip.durationMs)
    throw new Error('关键帧时间超出动画长度')
  for (const nodeId of subtree(doc, clip.pageId, selection, descendants)) {
    let track = clip.tracks.find((t) => t.nodeId === nodeId)
    if (!track) {
      track = {
        nodeId,
        rotationTurns: 0,
        keyframes: [{ timeMs: 0, value: pose(doc.nodes[nodeId]), easing: cloneValue(easing) }],
      }
      clip.tracks.push(track)
    }
    const props = (track.properties ??= {})
    const list = (props[channel] ??= []) as PropertyKeyframe<C>[]
    const value = extractPropertyValue(doc.nodes[nodeId], channel)
    const entry: PropertyKeyframe<C> = { timeMs, value, easing: cloneValue(easing) }
    const at = list.findIndex((k) => k.timeMs === timeMs)
    if (at < 0) list.push(entry)
    else list[at] = entry
    list.sort((a, b) => a.timeMs - b.timeMs)
    syncTrackCompositeKeyframes(track, clip.durationMs)
  }
  promoteLayoutSpacingSchema(doc)
}

function assertTrackUnlocked(doc: DesignDocument | undefined, nodeId: string) {
  if (!doc) return
  const parents = allParents(doc)
  if (isEffectivelyLocked(doc, nodeId, parents)) throw new Error('动画图层已锁定，请先解锁')
  if (isNodeOnProtectedPage(doc,nodeId,parents)) throw new Error('受保护的页面不能编辑动画')
}

export function movePropertyKeyframeTime<C extends AnimationPropertyChannel>(
  track: AnimationTrack,
  channel: C,
  index: number,
  timeMs: number,
  durationMs: number,
  doc?: DesignDocument,
): boolean {
  if (!Number.isSafeInteger(index) || !Number.isFinite(durationMs) || !Number.isFinite(timeMs) ||
      timeMs < 0 || timeMs > durationMs) return false
  assertTrackUnlocked(doc, track.nodeId)
  const list = track.properties?.[channel] as PropertyKeyframe<C>[] | undefined
  if (!list || index < 0 || index >= list.length) return false
  if (list.some((k, i) => i !== index && k.timeMs === timeMs)) return false
  const moved = list
    .map((k, i) => (i === index ? { ...k, timeMs } : k))
    .map((k, i) => ({ k, i }))
    .sort((a, b) => a.k.timeMs - b.k.timeMs || a.i - b.i)
    .map(({ k }) => k)
  if (track.properties) track.properties[channel] = moved as PropertyTrackMap[C]
  syncTrackCompositeKeyframes(track, durationMs)
  return true
}

export function removePropertyKeyframeAt<C extends AnimationPropertyChannel>(
  track: AnimationTrack,
  channel: C,
  index: number,
  durationMs: number,
  doc?: DesignDocument,
): boolean {
  assertTrackUnlocked(doc, track.nodeId)
  const list = track.properties?.[channel] as PropertyKeyframe<C>[] | undefined
  if (!list || index < 0 || index >= list.length) return false
  const remaining = list.filter((_, i) => i !== index)
  if (track.properties) {
    if (remaining.length) track.properties[channel] = remaining as PropertyTrackMap[C]
    else delete track.properties[channel]
  }
  syncTrackCompositeKeyframes(track, durationMs)
  return true
}

/** Moves a semantic whole-pose keyframe while preserving any active property channels. */
export function moveTrackKeyframeTime(
  track: AnimationTrack,
  index: number,
  timeMs: number,
  durationMs: number,
  doc?: DesignDocument,
): boolean {
  if (!Number.isSafeInteger(index) || !Number.isFinite(durationMs) || !Number.isFinite(timeMs) ||
      timeMs < 0 || timeMs > durationMs) return false
  assertTrackUnlocked(doc, track.nodeId)
  const propertiesActive = hasActivePropertyChannels(track)
  const list = propertiesActive ? ensureAuthoredKeyframes(track) : track.keyframes
  if (index < 0 || index >= list.length) return false
  if (list.some((k, i) => i !== index && k.timeMs === timeMs)) return false
  const moved = moveKeyframeTime(list, index, timeMs)
  if (moved === list) return false
  if (propertiesActive) {
    track.authoredKeyframes = moved
    syncTrackCompositeKeyframes(track, durationMs)
  } else {
    track.keyframes = moved
    if (track.properties) syncTrackCompositeKeyframes(track, durationMs)
  }
  return true
}

/** Removes a semantic whole-pose keyframe while preserving any active property channels. */
export function removeTrackKeyframeAt(
  track: AnimationTrack,
  index: number,
  durationMs: number,
  doc?: DesignDocument,
): boolean {
  assertTrackUnlocked(doc, track.nodeId)
  const propertiesActive = hasActivePropertyChannels(track)
  const list = propertiesActive ? ensureAuthoredKeyframes(track) : track.keyframes
  if (index < 0 || index >= list.length) return false
  if (list.length === 1) {
    // An attached track is removed as a unit. Keep the detached value
    // sampleable for readers of the preceding snapshot.
    const owner = doc?.animations?.find(clip => clip.tracks.includes(track))
    if (owner) {
      owner.tracks = owner.tracks.filter(row => row !== track)
      return true
    }
    if (!propertiesActive) return false
  }
  const remaining = removeKeyframeAt(list, index)
  if (propertiesActive) {
    track.authoredKeyframes = remaining
    syncTrackCompositeKeyframes(track, durationMs)
  } else {
    track.keyframes = remaining
    if (track.properties) syncTrackCompositeKeyframes(track, durationMs)
  }
  return true
}

/**
 * Updates easing on ONLY the single selected keyframe segment (either a
 * whole-Pose keyframe or a specific property-channel keyframe).
 */
export function setKeyframeEasing(
  clip: AnimationClip,
  nodeId: string,
  timeMs: number,
  easing: Easing,
  channel?: AnimationPropertyChannel,
  doc?: DesignDocument,
): boolean {
  assertTrackUnlocked(doc, nodeId)
  const track = clip.tracks.find((t) => t.nodeId === nodeId)
  if (!track) return false
  if (channel) {
    const list = track.properties?.[channel]
    const target = list?.find((k) => k.timeMs === timeMs)
    if (!target) return false
    target.easing = cloneValue(easing)
    syncTrackCompositeKeyframes(track, clip.durationMs)
    return true
  }
  const propertiesActive = hasActivePropertyChannels(track)
  const list = propertiesActive ? ensureAuthoredKeyframes(track) : track.keyframes
  const target = list.find((k) => k.timeMs === timeMs && !k.baked) ??
    list.find((k) => k.timeMs === timeMs)
  if (!target) return false
  target.easing = cloneValue(easing)
  if (propertiesActive || track.properties) syncTrackCompositeKeyframes(track, clip.durationMs)
  return true
}

/** Explicitly applies an easing curve to ALL keyframes on the target track(s) or channel. */
export function setTrackEasing(
  clip: AnimationClip,
  nodeIds: readonly string[],
  easing: Easing,
  channel?: AnimationPropertyChannel,
  doc?: DesignDocument,
): number {
  let updated = 0
  const ids = new Set(nodeIds)
  if (doc) {
    const parents = allParents(doc)
    for (const track of clip.tracks) {
      if (ids.has(track.nodeId) && isEffectivelyLocked(doc, track.nodeId, parents))
        throw new Error('动画图层已锁定，请先解锁')
    }
  }
  for (const track of clip.tracks) {
    if (!ids.has(track.nodeId)) continue
    if (channel) {
      const list = track.properties?.[channel]
      if (!list?.length) continue
      for (const k of list) {
        k.easing = cloneValue(easing)
        updated += 1
      }
      syncTrackCompositeKeyframes(track, clip.durationMs)
      continue
    }
    const propertiesActive = hasActivePropertyChannels(track)
    const list = propertiesActive ? ensureAuthoredKeyframes(track) : track.keyframes
    for (const k of list) {
      if (k.baked) continue
      k.easing = cloneValue(easing)
      updated += 1
    }
    if (propertiesActive || track.properties) syncTrackCompositeKeyframes(track, clip.durationMs)
  }
  return updated
}

/** Scales every keyframe (including per-property channels) proportionally to a new clip duration. */
function visitClipTargets(clip: AnimationClip, visit: (id: string) => void) {
  for (const track of clip.tracks) visit(track.nodeId)
  for (const trim of clip.motion?.pathTrims ?? []) visit(trim.nodeId)
  for (const text of clip.motion?.textAnimations ?? []) visit(text.nodeId)
}

export function scaleClipDuration(clip: AnimationClip, nextDurationMs: number, doc?: DesignDocument) {
  if (!Number.isFinite(clip.durationMs) || clip.durationMs < 1 || nextDurationMs === clip.durationMs) return
  if (!Number.isFinite(nextDurationMs) || nextDurationMs < 1 || nextDurationMs > 600000) return
  if (doc) {
    const parents = allParents(doc)
    if (isProtectedPage(doc,clip.pageId)) throw new Error('受保护的页面不能编辑动画')
    visitClipTargets(clip, id => {
      if (owningPageId(doc,id,parents) !== clip.pageId || isEffectivelyLocked(doc,id,parents)) throw new Error('动画图层已锁定，请先解锁')
    })
  }
  const ratio = nextDurationMs / clip.durationMs
  const scaleTime = (value: number) => value === clip.durationMs ? nextDurationMs : value * ratio
  for (const trim of clip.motion?.pathTrims ?? []) {
    for (const key of trim.start ?? []) key.timeMs = scaleTime(key.timeMs)
    for (const key of trim.end ?? []) key.timeMs = scaleTime(key.timeMs)
  }
  for (const audio of clip.motion?.audio ?? []) {
    audio.startMs = Math.min(nextDurationMs - 1, scaleTime(audio.startMs))
    audio.durationMs = Math.min(audio.durationMs, nextDurationMs - audio.startMs)
  }
  for (const track of clip.tracks) {
    if (track.authoredKeyframes) for (const k of track.authoredKeyframes) k.timeMs = scaleTime(k.timeMs)
    for (const k of track.keyframes) k.timeMs = scaleTime(k.timeMs)
    if (track.properties) {
      for (const ch of ANIMATION_PROPERTY_CHANNELS) {
        const list = track.properties[ch]
        if (!list) continue
        for (const pk of list) pk.timeMs = scaleTime(pk.timeMs)
      }
      syncTrackCompositeKeyframes(track, nextDurationMs)
    }
  }
  clip.durationMs = nextDurationMs
}

// --- Timeline helpers (pure; shared between the panel UI and tests) ---
/** Snap granularity for keyframe drags and timeline clicks, in milliseconds. */
export const TIMELINE_SNAP_MS = 10
export const TIMELINE_MIN_ZOOM = 0.25
export const TIMELINE_MAX_ZOOM = 4
export function clampTimelineZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1
  return Math.round(Math.min(TIMELINE_MAX_ZOOM, Math.max(TIMELINE_MIN_ZOOM, zoom)) * 100) / 100
}
/** Maps a keyframe time to its 0–1 ratio on the timeline lane, clamped. */
export function timelineRatio(timeMs: number, durationMs: number): number {
  if (!Number.isFinite(timeMs) || !(durationMs > 0)) return 0
  return Math.min(Math.max(timeMs, 0), durationMs) / durationMs
}
/** Converts a lane pixel offset into a clamped keyframe time snapped to 10ms. */
export function timelineTimeAt(
  offsetPx: number,
  laneWidthPx: number,
  durationMs: number,
): number {
  if (!(laneWidthPx > 0) || !(durationMs > 0)) return 0
  const raw = (offsetPx / laneWidthPx) * durationMs
  const clamped = Math.min(Math.max(Number.isFinite(raw) ? raw : 0, 0), durationMs)
  return Math.min(durationMs, Math.round(clamped / TIMELINE_SNAP_MS) * TIMELINE_SNAP_MS)
}
/**
 * Moves one keyframe to a new time and keeps the array sorted. The kernel
 * validator requires strictly increasing keyframe times, so a move landing
 * exactly on a neighbor's time is rejected (input returned unchanged); ties
 * therefore stay out of the document and any pre-existing equal times keep
 * their original order (stable sort with an index tie-break).
 */
export function moveKeyframeTime<K extends { timeMs: number }>(
  keyframes: K[],
  index: number,
  timeMs: number,
): K[] {
  if (!Number.isSafeInteger(index) || index < 0 || index >= keyframes.length || !Number.isFinite(timeMs) || timeMs < 0) return keyframes
  if (keyframes.some((k, i) => i !== index && k.timeMs === timeMs)) return keyframes
  return keyframes
    .map((k, i) => (i === index ? { ...k, timeMs } : k))
    .map((k, i) => ({ k, i }))
    .sort((a, b) => a.k.timeMs - b.k.timeMs || a.i - b.i)
    .map(({ k }) => k)
}
/**
 * Clamps a drag target between the neighboring keyframes (preferring one snap
 * slot away when room permits) so the moved time stays non-negative and
 * strictly inside `(previous, next)`, preserving the kernel's unique strictly
 * increasing timestamp contract even when adjacent keyframes are <20ms apart.
 */
export function clampKeyframeTime(
  keyframes: ReadonlyArray<{ timeMs: number }>,
  index: number,
  timeMs: number,
  durationMs?: number,
): number {
  const previous = keyframes[index - 1]?.timeMs
  const next = keyframes[index + 1]?.timeMs
  const current = keyframes[index]?.timeMs
  const maxBound = durationMs !== undefined && Number.isFinite(durationMs) ? Math.max(0, durationMs) : Infinity
  const raw = Number.isFinite(timeMs) ? timeMs : (current ?? 0)
  let lo: number
  let hi: number
  if (previous !== undefined && next !== undefined) {
    const span = next - previous
    if (span <= 0) return Math.max(0, Math.min(maxBound, current ?? Math.max(0, previous)))
    if (span >= TIMELINE_SNAP_MS * 2) {
      lo = previous + TIMELINE_SNAP_MS
      hi = next - TIMELINE_SNAP_MS
    } else if (span >= 2) {
      lo = previous + 1
      hi = next - 1
    } else {
      const margin = span * 0.25
      lo = previous + margin
      hi = next - margin
    }
    lo = Math.max(0, lo)
    hi = Math.min(maxBound, hi)
    if (lo > hi) {
      const mid = (previous + next) * 0.5
      return Math.max(0, Math.min(maxBound, current !== undefined && current > previous && current < next ? current : mid))
    }
    return Math.min(Math.max(raw, lo), hi)
  }
  if (previous !== undefined) {
    hi = maxBound
    const span = hi - previous
    if (span <= 0) return Math.max(0, Math.min(maxBound, current ?? previous))
    if (span >= TIMELINE_SNAP_MS) lo = previous + TIMELINE_SNAP_MS
    else if (span >= 1) lo = previous + 1
    else lo = previous + span * 0.5
    lo = Math.max(0, lo)
    return Math.min(Math.max(raw, lo), hi)
  }
  if (next !== undefined) {
    lo = 0
    if (next <= 0) return 0
    if (next >= TIMELINE_SNAP_MS) hi = next - TIMELINE_SNAP_MS
    else if (next >= 1) hi = next - 1
    else hi = next * 0.5
    hi = Math.max(0, Math.min(maxBound, hi))
    return Math.min(Math.max(raw, lo), hi)
  }
  return Math.min(Math.max(raw, 0), maxBound)
}
/** Removes one keyframe by index, returning the remaining sorted array. */
export function removeKeyframeAt<K>(keyframes: K[], index: number): K[] {
  if (index < 0 || index >= keyframes.length) return keyframes
  return keyframes.filter((_, i) => i !== index)
}

/** Duplicates a keyframe to a nearby free timestamp while preserving unique strictly increasing times. */
export function duplicateKeyframeAt(
  track: AnimationTrack,
  index: number,
  durationMs: number,
  channel?: AnimationPropertyChannel,
  doc?: DesignDocument,
  requestedTime?: number,
): number | null {
  assertTrackUnlocked(doc, track.nodeId)
  const propertiesActive = !channel && hasActivePropertyChannels(track)
  const list = channel
    ? (track.properties?.[channel] as Array<{ timeMs: number; value: unknown; easing: Easing }> | undefined)
    : propertiesActive
      ? ensureAuthoredKeyframes(track)
      : track.keyframes
  if (!list || index < 0 || index >= list.length || durationMs <= 0) return null
  const source = list[index]
  const occupied = new Set(list.map((k) => k.timeMs))
  const free = (t: number) =>
    Number.isFinite(t) && t >= 0 && t <= durationMs && !occupied.has(t) ? t : undefined
  const step = Math.min(100, Math.max(TIMELINE_SNAP_MS, Math.round(durationMs * 0.1 / TIMELINE_SNAP_MS) * TIMELINE_SNAP_MS))
  if (requestedTime !== undefined && free(requestedTime) === undefined) return null
  let targetTime = requestedTime ?? free(source.timeMs + step) ?? free(source.timeMs - step)
  const next = list[index + 1]
  if (targetTime === undefined && next && next.timeMs - source.timeMs >= 2) {
    targetTime = free(Math.round((source.timeMs + next.timeMs) / 2))
  }
  const prev = list[index - 1]
  if (targetTime === undefined && prev && source.timeMs - prev.timeMs >= 2) {
    targetTime = free(Math.round((prev.timeMs + source.timeMs) / 2))
  }
  for (let delta = TIMELINE_SNAP_MS; targetTime === undefined && delta <= durationMs; delta += TIMELINE_SNAP_MS) {
    targetTime = free(source.timeMs + delta) ?? free(source.timeMs - delta)
  }
  if (targetTime === undefined) return null
  const copy = { ...cloneValue(source), timeMs: targetTime }
  if (channel && track.properties?.[channel]) {
    const nextList = [...(track.properties[channel] as Array<{ timeMs: number; value: unknown; easing: Easing }>), copy]
      .sort((a, b) => a.timeMs - b.timeMs)
    ;(track.properties as Record<string, unknown>)[channel] = nextList
    syncTrackCompositeKeyframes(track, durationMs)
  } else if (propertiesActive) {
    track.authoredKeyframes = [...ensureAuthoredKeyframes(track), copy as Keyframe].sort((a, b) => a.timeMs - b.timeMs)
    syncTrackCompositeKeyframes(track, durationMs)
  } else {
    track.keyframes = [...track.keyframes, copy as Keyframe].sort((a, b) => a.timeMs - b.timeMs)
    if (track.properties) syncTrackCompositeKeyframes(track, durationMs)
  }
  return targetTime
}

export type NumericGraphChannel =
  | 'positionX'
  | 'positionY'
  | 'width'
  | 'height'
  | 'rotation'
  | 'opacity'
  | 'rotateX'
  | 'rotateY'
  | 'rotateZ'
  | 'depth'

export type TrackGraphSample = {
  timeMs: number
  value: number
  /** Instantaneous rate of change (`dp/dt`, units per second). */
  speed: number
}

export type TrackGraphData = {
  channel: NumericGraphChannel
  points: TrackGraphSample[]
  keyframes: Array<{ timeMs: number; value: number; easing: Easing }>
  minValue: number
  maxValue: number
  maxSpeed: number
}

function readNumericGraphValue(poseValue: Pose, channel: NumericGraphChannel): number {
  switch (channel) {
    case 'positionX': return poseValue.transform[4]
    case 'positionY': return poseValue.transform[5]
    case 'width': return poseValue.width
    case 'height': return poseValue.height
    case 'rotation': return decomposeTransform2d(poseValue.transform).rotationDeg
    case 'opacity': return poseValue.opacity * 100
    case 'rotateX': return poseValue.spatial?.rotateX ?? 0
    case 'rotateY': return poseValue.spatial?.rotateY ?? 0
    case 'rotateZ': return poseValue.spatial?.rotateZ ?? 0
    case 'depth': return poseValue.spatial?.depth ?? 0
  }
}

/** Continuously samples numeric property value & velocity (`dp/dt`) across all keyframes for Value/Speed Graph UI. */
export function sampleTrackNumericGraph(
  track: AnimationTrack,
  channel: NumericGraphChannel,
  durationMs: number,
  sampleCount = 72,
): TrackGraphData {
  const count = Math.max(8, Math.min(240, Math.round(sampleCount)))
  const span = Math.max(1, durationMs)
  const dt = Math.max(0.5, span / (count * 4))
  const points: TrackGraphSample[] = []
  let minValue = Infinity
  let maxValue = -Infinity
  let maxSpeed = 0

  for (let i = 0; i <= count; i++) {
    const t = (span * i) / count
    const v = readNumericGraphValue(sampleTrackPose(track, t), channel)
    const t0 = Math.max(0, t - dt)
    const t1 = Math.min(span, t + dt)
    const v0 = readNumericGraphValue(sampleTrackPose(track, t0), channel)
    const v1 = readNumericGraphValue(sampleTrackPose(track, t1), channel)
    const speed = t1 > t0 ? Math.abs(((v1 - v0) / (t1 - t0)) * 1000) : 0
    points.push({ timeMs: t, value: v, speed })
    if (v < minValue) minValue = v
    if (v > maxValue) maxValue = v
    if (speed > maxSpeed) maxSpeed = speed
  }

  const propChannel: AnimationPropertyChannel | undefined =
    channel === 'positionX' || channel === 'positionY' ? 'position'
      : channel === 'width' || channel === 'height' ? 'size'
      : channel === 'rotation' ? 'rotation'
      : channel === 'opacity' ? 'opacity'
      : undefined
  const propKeys = propChannel ? track.properties?.[propChannel] : undefined
  const rawKeys = propKeys?.length
    ? propKeys.map((pk) => ({ timeMs: pk.timeMs, easing: pk.easing }))
    : semanticTrackKeyframes(track).map((k) => ({ timeMs: k.timeMs, easing: k.easing }))
  const keyframes = rawKeys.map((k) => ({
    timeMs: k.timeMs,
    value: readNumericGraphValue(sampleTrackPose(track, k.timeMs), channel),
    easing: k.easing,
  }))
  for (const kf of keyframes) {
    if (kf.value < minValue) minValue = kf.value
    if (kf.value > maxValue) maxValue = kf.value
  }
  if (!Number.isFinite(minValue) || !Number.isFinite(maxValue)) {
    minValue = 0
    maxValue = 1
  }
  return { channel, points, keyframes, minValue, maxValue, maxSpeed }
}
/**
 * Ruler step for the timeline: one mark per second whenever the clip is long
 * enough, subdivided for short clips (and higher zoom) and grown for long ones
 * so the visible ruler always stays readable and precise.
 */
export function timelineTickStepMs(durationMs: number, zoom = 1): number {
  if (!(durationMs > 0)) return 1000
  const effectiveDuration = durationMs / clampTimelineZoom(zoom)
  for (const s of [1000, 2000, 5000, 10000, 15000, 30000, 60000])
    if (effectiveDuration / s >= 3 && effectiveDuration / s <= 12) return s
  for (const s of [500, 250, 100, 50]) if (effectiveDuration / s >= 3) return s
  return 50
}
/** Formats a ruler tick label, in seconds with trailing zeros trimmed. */
export function timelineTickLabel(ms: number, stepMs: number): string {
  if (stepMs >= 1000) return `${ms / 1000}s`
  const digits = stepMs === 250 || stepMs === 50 ? 2 : 1
  return `${(ms / 1000).toFixed(digits).replace(/\.?0+$/, '')}s`
}
/** Reject transaction edits that mutate, add, or drop animation tracks belonging to effectively locked layers. */
export function assertUnlockedAnimationEdits(before: DesignDocument, after: DesignDocument) {
  if (before.animations === after.animations) return
  const beforeList = before.animations ?? []
  const afterList = after.animations ?? []
  const beforeClips = new Map(beforeList.map((clip) => [clip.id, clip]))
  let beforeParents: Map<string, string> | undefined
  let afterParents: Map<string, string> | undefined
  const unwrap = <T>(value: T): T => (isDraft(value) ? current<T>(value as Draft<T>) : value)
  const checkNode = (nodeId: string) => {
    if (!before.nodes[nodeId] || !after.nodes[nodeId]) return
    beforeParents ??= allParents(before)
    afterParents ??= allParents(after)
    if (isEffectivelyLocked(before, nodeId, beforeParents) && isEffectivelyLocked(after, nodeId, afterParents)) {
      throw new Error('动画图层已锁定，请先解锁')
    }
  }
  const checkList = <T extends { nodeId: string }>(prevItems: readonly T[], nextItems: readonly T[]) => {
    if (prevItems === nextItems) return
    const prevByNode = new Map(prevItems.map((item) => [item.nodeId, item]))
    const nextNodes = new Set<string>()
    for (const nextItem of nextItems) {
      const nodeId = nextItem.nodeId
      nextNodes.add(nodeId)
      const prevItem = prevByNode.get(nodeId)
      if (!prevItem) {
        checkNode(nodeId)
        continue
      }
      const nextRaw = unwrap(nextItem)
      if (prevItem !== nextRaw && !equalValue(prevItem, nextRaw)) checkNode(nodeId)
    }
    for (const prevItem of prevItems) {
      if (!nextNodes.has(prevItem.nodeId)) checkNode(prevItem.nodeId)
    }
  }
  for (const afterClip of afterList) {
    const beforeClip = beforeClips.get(afterClip.id)
    beforeClips.delete(afterClip.id)
    if (!beforeClip) {
      for (const track of afterClip.tracks) checkNode(track.nodeId)
      for (const trim of afterClip.motion?.pathTrims ?? []) checkNode(trim.nodeId)
      for (const textAnim of afterClip.motion?.textAnimations ?? []) checkNode(textAnim.nodeId)
      continue
    }
    if (unwrap(afterClip) === beforeClip) continue
    if (beforeClip.pageId !== afterClip.pageId || beforeClip.durationMs !== afterClip.durationMs ||
        beforeClip.delayMs !== afterClip.delayMs || beforeClip.repeat !== afterClip.repeat ||
        !equalValue(beforeClip.motionBlur, afterClip.motionBlur)) visitClipTargets(beforeClip,checkNode)
    checkList(beforeClip.tracks, afterClip.tracks)
    checkList(beforeClip.motion?.pathTrims ?? [], afterClip.motion?.pathTrims ?? [])
    checkList(beforeClip.motion?.textAnimations ?? [], afterClip.motion?.textAnimations ?? [])
  }
  for (const removed of beforeClips.values()) visitClipTargets(removed, checkNode)
}

export function pruneAnimations(doc: DesignDocument) {
  if (!doc.animations) return
  doc.animations = doc.animations.filter((clip) => {
    const page = doc.pages.find((p) => p.id === clip.pageId)
    if (!page) return false
    const allowed = new Set<string>(),
      pending = [...page.children]
    while (pending.length) {
      const id = pending.pop()!
      if (allowed.has(id)) continue
      allowed.add(id)
      pending.push(...(doc.nodes[id]?.children || []))
    }
    clip.tracks = clip.tracks.filter(
      (t) =>
        allowed.has(t.nodeId) &&
        doc.nodes[t.nodeId] &&
        t.keyframes.length > 0 && semanticTrackKeyframes(t).length > 0 &&
        t.keyframes.every((k) => k.value.kind === doc.nodes[t.nodeId].kind),
    )
    if (clip.motion?.pathTrims) {
      clip.motion.pathTrims = clip.motion.pathTrims.filter(
        (track) =>
          allowed.has(track.nodeId) &&
          supportsPathTrim(doc.nodes[track.nodeId], clip.tracks.find((t) => t.nodeId === track.nodeId)) &&
          ((track.start?.length ?? 0) > 0 || (track.end?.length ?? 0) > 0),
      )
      if (!clip.motion.pathTrims.length) delete clip.motion.pathTrims
    }
    if (clip.motion?.textAnimations) {
      clip.motion.textAnimations = clip.motion.textAnimations.filter(
        (track) =>
          allowed.has(track.nodeId) &&
          doc.nodes[track.nodeId]?.kind === 'text' &&
          track.effects.length > 0,
      )
      if (!clip.motion.textAnimations.length) delete clip.motion.textAnimations
    }
    if (clip.motion) {
      if (!clip.motion.audio?.length) {
        delete clip.motion.audio
        delete clip.motion.audioAssets
      }
      if (!clip.motion.pathTrims?.length && !clip.motion.textAnimations?.length && !clip.motion.audio?.length) {
        delete clip.motion
      }
    }
    const hasMotion = !!(
      clip.motion?.pathTrims?.length ||
      clip.motion?.textAnimations?.length ||
      clip.motion?.audio?.length
    )
    return clip.tracks.length > 0 || hasMotion
  })
}
// Playback uses elapsed time, never accumulated frame deltas. Hidden tabs pause
// at their current position; rendering coalesces frames independently.
export class PlaybackClock {
  private anchor = 0
  private offset = 0
  private running = false
  private rate = 1
  value(now: number) {
    return this.offset + (this.running ? (now - this.anchor) * this.rate : 0)
  }
  play(now: number) {
    if (!this.running) {
      this.anchor = now
      this.running = true
    }
  }
  pause(now: number) {
    this.offset = this.value(now)
    this.running = false
  }
  seek(time: number, now: number) {
    if (!Number.isFinite(time) || time < 0) throw new Error('Invalid playback time')
    this.offset = time
    this.anchor = now
  }
  speed(rate: number, now: number) {
    if (!Number.isFinite(rate) || rate <= 0 || rate > 4) throw new Error('Invalid playback speed')
    this.seek(this.value(now), now)
    this.rate = rate
  }
}
