import { PNG_SIG, readAnimationPng } from './animation-png-frame'
import { unzlibSync, zipSync, zlibSync } from 'fflate'
import {
  ANIMATION_PROPERTY_CHANNELS,
  decomposeTransform2d,
  sampleEasing,
  sampleEasingCurvePoints,
  sampleTrackPose,
  semanticTrackKeyframes,
  syncTrackCompositeKeyframes,
  validateMotionPath,
  type AnimationClip,
  type AnimationTrack,
  type Easing,
  type MotionPath,
  type NamedEasing,
  type Pose,
  type PropertyKeyframe,
} from './animation'
import { apply, inverse, multiply } from './commands/affine'
import { allParents, boxPoints, regularShapePoints } from './geometry'
import {
  buildLottieTextOpacityStops,
  clampedRectRadii,
  collectMotionTrackWarnings,
  collectSmilPaintWarnings,
  ellipseArcCurveCommands,
  hasNonTrivialArc,
  hasUniformRadii,
  isFullDonutArc,
  regularShapeCornerCommands,
  renderSmilTextElement,
  roundedRectCurveCommands,
  unwrappedTrackRotationAt,
} from './animation-export-shapes'
import type { CurveCommand, DesignDocument, Matrix, Network, Paint, VectorGeometry } from './model'
import { crc32 } from './shared/checksums'
import { xmlSafeText } from './svg-xml'

export type AnimationCssExport = {
  css: string
  warnings: string[]
  keyframesCount: number
}

export type LottieKeyframe = {
  t: number
  s: number[]
  h?: 1
  o?: { x: number[]; y: number[] }
  i?: { x: number[]; y: number[] }
}

export type LottieAnimatedProperty =
  | { a: 0; k: number | number[] }
  | { a: 1; k: LottieKeyframe[] }

export type LottieShapeLayer = {
  ddd: 0
  ind: number
  ty: 4
  nm: string
  sr: 1
  ks: {
    o: LottieAnimatedProperty
    r: LottieAnimatedProperty
    p: LottieAnimatedProperty
    a: { a: 0; k: [number, number, number] }
    s: LottieAnimatedProperty
  }
  ao: 0 | 1
  shapes: Record<string, unknown>[]
  ip: number
  op: number
  st: 0
  bm: 0
}

export type LottieTextLayer = {
  ddd: 0
  ind: number
  ty: 5
  nm: string
  sr: 1
  ks: {
    o: LottieAnimatedProperty
    r: LottieAnimatedProperty
    p: LottieAnimatedProperty
    a: { a: 0; k: [number, number, number] }
    s: LottieAnimatedProperty
  }
  ao: 0 | 1
  t: {
    d: {
      k: Array<{
        s: {
          s: number
          f: string
          t: string
          j: number
          tr: number
          lh: number
          ls: number
          fc: [number, number, number]
        }
        t: number
      }>
    }
    p: Record<string, never>
    m: { g: 1; a: { a: 0; k: [number, number] } }
    a: unknown[]
  }
  ip: number
  op: number
  st: 0
  bm: 0
}

export type LottieLayer = LottieShapeLayer | LottieTextLayer

export type LottieAnimation = {
  v: '5.7.4'
  fr: number
  ip: number
  op: number
  w: number
  h: number
  nm: string
  ddd: 0
  assets: unknown[]
  fonts?: {
    list: Array<{ fName: string; fFamily: string; fStyle: string; ascent: number }>
  }
  layers: LottieLayer[]
}

export type AnimationLottieExport = {
  lottie: LottieAnimation
  json: string
  warnings: string[]
}

const NAMED_CUBIC: Record<NamedEasing, [number, number, number, number]> = {
  'ease-in-sine': [0.12, 0, 0.39, 0],
  'ease-out-sine': [0.61, 1, 0.88, 1],
  'ease-in-out-sine': [0.37, 0, 0.63, 1],
  'ease-in-quad': [0.11, 0, 0.5, 0],
  'ease-out-quad': [0.5, 1, 0.89, 1],
  'ease-in-out-quad': [0.45, 0, 0.55, 1],
  'ease-in-cubic': [0.32, 0, 0.67, 0],
  'ease-out-cubic': [0.33, 1, 0.68, 1],
  'ease-in-out-cubic': [0.65, 0, 0.35, 1],
  'ease-in-quart': [0.5, 0, 0.75, 0],
  'ease-out-quart': [0.25, 1, 0.5, 1],
  'ease-in-out-quart': [0.76, 0, 0.24, 1],
  'ease-in-quint': [0.64, 0, 0.78, 0],
  'ease-out-quint': [0.22, 1, 0.36, 1],
  'ease-in-out-quint': [0.83, 0, 0.17, 1],
  'ease-in-expo': [0.7, 0, 0.84, 0],
  'ease-out-expo': [0.16, 1, 0.3, 1],
  'ease-in-out-expo': [0.87, 0, 0.13, 1],
  'ease-in-circ': [0.55, 0, 1, 0.45],
  'ease-out-circ': [0, 0.55, 0.45, 1],
  'ease-in-out-circ': [0.85, 0, 0.15, 1],
}

function fmt(n: number, digits = 3): string {
  if (!Number.isFinite(n)) return '0'
  const rounded = Number(n.toFixed(digits))
  return Object.is(rounded, -0) ? '0' : String(rounded)
}

function safeIdent(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  if (!cleaned) return fallback
  return /^[a-z_]/.test(cleaned) ? cleaned : `${fallback}-${cleaned}`
}

function parseHexColor(input: string): [number, number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(input.trim())
  if (!m) return null
  const hex = m[1]
  if (hex.length === 3 || hex.length === 4) {
    const r = parseInt(hex[0] + hex[0], 16) / 255
    const g = parseInt(hex[1] + hex[1], 16) / 255
    const b = parseInt(hex[2] + hex[2], 16) / 255
    const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1
    return [r, g, b, a]
  }
  const r = parseInt(hex.slice(0, 2), 16) / 255
  const g = parseInt(hex.slice(2, 4), 16) / 255
  const b = parseInt(hex.slice(4, 6), 16) / 255
  const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
  return [r, g, b, a]
}

const CSS_COLOR_UNIT = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`
const CSS_COLOR_FUNCTION = new RegExp(
  `^color\\(\\s*(srgb|display-p3)\\s+(${CSS_COLOR_UNIT})\\s+(${CSS_COLOR_UNIT})\\s+(${CSS_COLOR_UNIT})(?:\\s*/\\s*(${CSS_COLOR_UNIT}))?\\s*\\)$`,
  'i',
)

type ColorMatrix3 = [[number, number, number], [number, number, number], [number, number, number]]
// CSS Color 4 matrices shared with the kernel's color management.
const SRGB_TO_XYZ: ColorMatrix3 = [
  [0.4123907992659595, 0.357584339383878, 0.1804807884018343],
  [0.2126390058715104, 0.715168678767756, 0.0721923153607337],
  [0.0193308187155919, 0.119194779794626, 0.9505321522496607],
]
const P3_TO_XYZ: ColorMatrix3 = [
  [0.4865709486482162, 0.2656676931690931, 0.1982172852343625],
  [0.2289745640697488, 0.6917385218365064, 0.079286914093745],
  [0, 0.0451133818589026, 1.043944368900976],
]

function multiplyColorMatrix(matrix: ColorMatrix3, value: readonly [number, number, number]): [number, number, number] {
  return matrix.map((row) => row[0] * value[0] + row[1] * value[1] + row[2] * value[2]) as [number, number, number]
}

function invertColorMatrix(matrix: ColorMatrix3): ColorMatrix3 {
  const [[a, b, c], [d, e, f], [g, h, i]] = matrix
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  const cofactor: ColorMatrix3 = [
    [e * i - f * h, c * h - b * i, b * f - c * e],
    [f * g - d * i, a * i - c * g, c * d - a * f],
    [d * h - e * g, b * g - a * h, a * e - b * d],
  ]
  return cofactor.map((row) => row.map((value) => value / det)) as ColorMatrix3
}

const XYZ_TO_SRGB = invertColorMatrix(SRGB_TO_XYZ)

function signedChannel(value: number): number {
  return value < 0 || Object.is(value, -0) ? -1 : 1
}

function decodeSrgbChannel(value: number): number {
  const magnitude = Math.abs(value)
  return signedChannel(value) * (magnitude <= 0.04045 ? magnitude / 12.92 : ((magnitude + 0.055) / 1.055) ** 2.4)
}

function encodeSrgbChannel(value: number): number {
  const magnitude = Math.abs(value)
  return signedChannel(value) * (magnitude <= 0.0031308 ? 12.92 * magnitude : 1.055 * magnitude ** (1 / 2.4) - 0.055)
}

function displayP3EncodedToSrgb(rgb: readonly [number, number, number]): [number, number, number] {
  const linear = rgb.map(decodeSrgbChannel) as [number, number, number]
  const xyz = multiplyColorMatrix(P3_TO_XYZ, linear)
  return multiplyColorMatrix(XYZ_TO_SRGB, xyz).map(encodeSrgbChannel) as [number, number, number]
}

function parseLottieColorValue(input: string): { rgba: [number, number, number, number]; clipped: boolean } | null {
  const trimmed = input.trim()
  const hex = parseHexColor(trimmed)
  if (hex) return { rgba: hex, clipped: false }
  const match = CSS_COLOR_FUNCTION.exec(trimmed)
  if (!match) return null
  const channels: [number, number, number] = [Number(match[2]), Number(match[3]), Number(match[4])]
  const alpha = match[5] === undefined ? 1 : Number(match[5])
  if (
    !channels.every((value) => Number.isFinite(value) && Math.abs(value) <= 65504) ||
    !Number.isFinite(alpha) ||
    alpha < 0 ||
    alpha > 1
  ) {
    return null
  }
  const srgb = (match[1] ?? '').toLowerCase() === 'display-p3' ? displayP3EncodedToSrgb(channels) : channels
  if (!srgb.every(Number.isFinite)) return null
  const clamped = srgb.map((value) => Math.min(1, Math.max(0, value))) as [number, number, number]
  const clipped = srgb.some((value) => value < 0 || value > 1)
  return { rgba: [clamped[0], clamped[1], clamped[2], alpha], clipped }
}

function lottieColorRgba(
  input: string,
  fallback: [number, number, number, number],
  warnings: Set<string>,
  context: string,
): [number, number, number, number] {
  const parsed = parseLottieColorValue(input)
  if (!parsed) {
    warnings.add(`Color "${input}" on "${context}" is not supported in Lottie JSON export and was replaced by a fallback.`)
    return fallback
  }
  if (parsed.clipped) {
    warnings.add(`Color "${input}" on "${context}" exceeds the sRGB gamut and was clipped for Lottie JSON export.`)
  }
  return parsed.rgba
}

function namedControlPoints(name: NamedEasing) {
  if (!Object.hasOwn(NAMED_CUBIC,name)) throw new Error('Invalid named animation easing')
  return NAMED_CUBIC[name]
}

function cssEasingString(easing: Easing, durationMs: number, warnings: Set<string>): string {
  if (easing.kind === 'linear') return 'linear'
  if (easing.kind === 'hold') return 'steps(1, end)'
  if (easing.kind === 'cubic') {
    return `cubic-bezier(${fmt(easing.x1)}, ${fmt(easing.y1)}, ${fmt(easing.x2)}, ${fmt(easing.y2)})`
  }
  if (easing.kind === 'named') {
    const [x1, y1, x2, y2] = namedControlPoints(easing.name)
    return `cubic-bezier(${fmt(x1)}, ${fmt(y1)}, ${fmt(x2)}, ${fmt(y2)})`
  }
  warnings.add(
    'Spring easing is exported with CSS linear() sampling (CSS Easing Level 2); older browsers without linear() support fall back to linear timing.',
  )
  const pts = sampleEasingCurvePoints(easing, 16, durationMs)
  return `linear(${pts.map((p) => fmt(p.y, 4)).join(', ')})`
}

const CSS_COLOR4_FN = new RegExp(
  `^color\\(\\s*([a-z][a-z0-9-]*)\\s+(${CSS_COLOR_UNIT}%?)\\s+(${CSS_COLOR_UNIT}%?)\\s+(${CSS_COLOR_UNIT}%?)(?:\\s*\\/\\s*(${CSS_COLOR_UNIT}%?))?\\s*\\)$`,
  'i',
)
const CSS_RGB_COMMA_FN = new RegExp(
  `^rgba?\\(\\s*(${CSS_COLOR_UNIT}%?)\\s*,\\s*(${CSS_COLOR_UNIT}%?)\\s*,\\s*(${CSS_COLOR_UNIT}%?)(?:\\s*,\\s*(${CSS_COLOR_UNIT}%?))?\\s*\\)$`,
  'i',
)
const CSS_CHANNEL = `(?:none|${CSS_COLOR_UNIT}(?:%|deg|rad|grad|turn)?)`
const CSS_MODERN_SPACE_FN = new RegExp(
  `^(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\\(\\s*(${CSS_CHANNEL}\\s+${CSS_CHANNEL}\\s+${CSS_CHANNEL})(?:\\s*\\/\\s*(${CSS_COLOR_UNIT}%?))?\\s*\\)$`,
  'i',
)
const CSS_HSL_COMMA_FN = new RegExp(
  `^(hsla?)\\(\\s*(${CSS_CHANNEL})\\s*,\\s*(${CSS_CHANNEL})\\s*,\\s*(${CSS_CHANNEL})(?:\\s*,\\s*(${CSS_COLOR_UNIT}%?))?\\s*\\)$`,
  'i',
)

function parseCssAlphaToken(raw: string | undefined): number | null {
  if (raw === undefined) return 1
  const trimmed = raw.trim()
  const value = trimmed.endsWith('%') ? Number(trimmed.slice(0, -1)) / 100 : Number(trimmed)
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null
}

function cssRgbaColor(input: string, opacity = 1): string | null {
  const trimmed = input.trim()
  if (trimmed.toLowerCase() === 'transparent') return 'rgba(0, 0, 0, 0)'
  const mult = Number.isFinite(opacity) ? Math.min(1, Math.max(0, opacity)) : 1
  const parsed = parseHexColor(trimmed)
  if (parsed) {
    const alpha = Math.min(1, Math.max(0, parsed[3] * mult))
    const r = Math.round(parsed[0] * 255)
    const g = Math.round(parsed[1] * 255)
    const b = Math.round(parsed[2] * 255)
    return alpha >= 0.999 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${fmt(alpha)})`
  }
  const color4 = CSS_COLOR4_FN.exec(trimmed)
  if (color4) {
    const baseAlpha = parseCssAlphaToken(color4[5])
    if (baseAlpha === null) return null
    const alpha = Math.min(1, Math.max(0, baseAlpha * mult))
    const space = color4[1].toLowerCase()
    const channels = `${color4[2]} ${color4[3]} ${color4[4]}`
    return alpha >= 0.9999 ? `color(${space} ${channels})` : `color(${space} ${channels} / ${fmt(alpha)})`
  }
  const rgbComma = CSS_RGB_COMMA_FN.exec(trimmed)
  if (rgbComma) {
    const baseAlpha = parseCssAlphaToken(rgbComma[4])
    if (baseAlpha === null) return null
    const alpha = Math.min(1, Math.max(0, baseAlpha * mult))
    const channels = `${rgbComma[1]}, ${rgbComma[2]}, ${rgbComma[3]}`
    return alpha >= 0.9999 ? `rgb(${channels})` : `rgba(${channels}, ${fmt(alpha)})`
  }
  const hslComma = CSS_HSL_COMMA_FN.exec(trimmed)
  if (hslComma) {
    const baseAlpha = parseCssAlphaToken(hslComma[5])
    if (baseAlpha === null) return null
    const alpha = Math.min(1, Math.max(0, baseAlpha * mult))
    const channels = `${hslComma[2]}, ${hslComma[3]}, ${hslComma[4]}`
    return alpha >= 0.9999 ? `hsl(${channels})` : `hsla(${channels}, ${fmt(alpha)})`
  }
  const modernFn = CSS_MODERN_SPACE_FN.exec(trimmed)
  if (modernFn) {
    const baseAlpha = parseCssAlphaToken(modernFn[3])
    if (baseAlpha === null) return null
    const alpha = Math.min(1, Math.max(0, baseAlpha * mult))
    const fnName = modernFn[1].toLowerCase()
    const body = modernFn[2].trim().replace(/\s+/g, ' ')
    return alpha >= 0.9999 ? `${fnName}(${body})` : `${fnName}(${body} / ${fmt(alpha)})`
  }
  return null
}

function poseHasActiveSpatial3d(pose: Pose): boolean {
  const sp = pose.spatial
  if (!sp || !sp.visible) return false
  return (
    Math.abs(sp.rotateX) > 1e-4 ||
    Math.abs(sp.rotateY) > 1e-4 ||
    Math.abs(sp.rotateZ) > 1e-4 ||
    Math.abs(sp.depth) > 1e-4
  )
}

function poseCssDeclarations(pose: Pose, warnings: Set<string>): string[] {
  const decls: string[] = []
  const t = decomposeTransform2d(pose.transform)
  const transformParts: string[] = [
    `translate(${fmt(t.tx)}px, ${fmt(t.ty)}px)`,
  ]
  if (Math.abs(t.rotationDeg) > 1e-4) transformParts.push(`rotate(${fmt(t.rotationDeg)}deg)`)
  if (Math.abs(t.sx - 1) > 1e-4 || Math.abs(t.sy - 1) > 1e-4) {
    transformParts.push(`scale(${fmt(t.sx)}, ${fmt(t.sy)})`)
  }
  if (Math.abs(t.skewX) > 1e-4) {
    transformParts.push(`skewX(${fmt((Math.atan(t.skewX) * 180) / Math.PI)}deg)`)
  }
  const spatialPose = pose.spatial?.visible ? pose.spatial : undefined
  if (spatialPose) {
    const poseParts: string[] = []
    if (Math.abs(spatialPose.depth) > 1e-4) poseParts.push(`translateZ(${fmt(spatialPose.depth)}px)`)
    if (Math.abs(spatialPose.rotateX) > 1e-4) poseParts.push(`rotateX(${fmt(spatialPose.rotateX)}deg)`)
    if (Math.abs(spatialPose.rotateY) > 1e-4) poseParts.push(`rotateY(${fmt(spatialPose.rotateY)}deg)`)
    if (Math.abs(spatialPose.rotateZ) > 1e-4) poseParts.push(`rotateZ(${fmt(spatialPose.rotateZ)}deg)`)
    if (poseParts.length) {
      const originX = (spatialPose.origin?.[0] ?? 0.5) * pose.width
      const originY = (spatialPose.origin?.[1] ?? 0.5) * pose.height
      if (Math.abs(originX) > 1e-4 || Math.abs(originY) > 1e-4) {
        transformParts.push(
          `translate(${fmt(originX)}px, ${fmt(originY)}px)`,
          ...poseParts,
          `translate(${fmt(-originX)}px, ${fmt(-originY)}px)`,
        )
      } else {
        transformParts.push(...poseParts)
      }
    }
    if (spatialPose.extrusion && spatialPose.extrusion.depth > 0) {
      warnings.add('3D spatial extrusion is not representable in portable CSS @keyframes and was omitted.')
    }
  }
  decls.push(`transform: ${transformParts.join(' ')}`)
  decls.push('transform-origin: 0 0')
  if (spatialPose && spatialPose.backfaceVisible === false) {
    decls.push('backface-visibility: hidden')
  }
  decls.push(`width: ${fmt(pose.width)}px`)
  decls.push(`height: ${fmt(pose.height)}px`)
  decls.push(`opacity: ${fmt(pose.opacity)}`)
  if (pose.kind === 'ellipse') {
    decls.push('border-radius: 50%')
  } else if (pose.radii.some((r) => r > 0)) {
    const same = pose.radii.every((r) => Math.abs(r - pose.radii[0]) < 1e-4)
    decls.push(
      same
        ? `border-radius: ${fmt(pose.radii[0])}px`
        : `border-radius: ${pose.radii.map((r) => `${fmt(r)}px`).join(' ')}`,
    )
  }
  const visibleFills = pose.fills.filter((f) => f.visible)
  if (visibleFills.length) {
    const top = visibleFills[visibleFills.length - 1]
    if (top.kind === 'solid') {
      const color = cssRgbaColor(top.color, top.opacity)
      if (color) decls.push(pose.kind === 'text' ? `color: ${color}` : `background-color: ${color}`)
      else warnings.add('Unsupported or invalid fill color was omitted from CSS @keyframes.')
    } else {
      warnings.add(`Non-solid fill (${top.kind}) is omitted from CSS @keyframes; export video or PNG for full fill fidelity.`)
    }
    if (visibleFills.length > 1) {
      warnings.add('Multiple stacked fills are simplified to the top-most visible fill in CSS @keyframes.')
    }
  }
  const visibleStrokes = pose.strokes.filter((s) => s.visible && s.paint.visible)
  if (visibleStrokes.length) {
    const top = visibleStrokes[visibleStrokes.length - 1]
    if (top.paint.kind === 'solid') {
      const color = cssRgbaColor(top.paint.color, top.paint.opacity)
      if (!color) {
        warnings.add('Unsupported or invalid stroke color was omitted from CSS @keyframes.')
      } else if (pose.kind === 'text') {
        decls.push(`-webkit-text-stroke: ${fmt(top.width)}px ${color}`)
        if (top.dash?.trim()) {
          warnings.add('Dashed text strokes are approximated as solid -webkit-text-stroke in CSS @keyframes.')
        }
      } else {
        const isDashed = Boolean(top.dash?.trim())
        decls.push(`border: ${fmt(top.width)}px ${isDashed ? 'dashed' : 'solid'} ${color}`)
        if (isDashed) {
          warnings.add('Custom stroke dash pattern is approximated with CSS border-style: dashed in CSS @keyframes.')
        }
      }
    } else {
      warnings.add('Non-solid strokes are omitted from CSS @keyframes border declarations.')
    }
  }
  const shadows: string[] = []
  const textShadows: string[] = []
  const filters: string[] = []
  for (const fx of pose.effects.filter((e) => e.visible)) {
    if (fx.kind === 'shadow' || fx.kind === 'inner-shadow') {
      const color = cssRgbaColor(fx.color, fx.opacity)
      if (!color) {
        warnings.add('Unsupported or invalid shadow color was omitted from CSS @keyframes.')
        continue
      }
      if (pose.kind === 'text') {
        if (fx.kind === 'inner-shadow') {
          warnings.add('Effect "inner-shadow" on text layers is not representable with CSS text-shadow and was omitted.')
        } else {
          if (Math.abs(fx.spread) > 1e-4) {
            warnings.add('Text shadow spread radius is not supported by CSS text-shadow and was omitted.')
          }
          textShadows.push(`${fmt(fx.x)}px ${fmt(fx.y)}px ${fmt(fx.radius)}px ${color}`)
        }
      } else {
        shadows.push(`${fx.kind === 'inner-shadow' ? 'inset ' : ''}${fmt(fx.x)}px ${fmt(fx.y)}px ${fmt(fx.radius)}px ${fmt(fx.spread)}px ${color}`)
      }
    } else if (fx.kind === 'blur' || fx.kind === 'gaussian-blur') {
      filters.push(`blur(${fmt(fx.radius)}px)`)
    } else {
      warnings.add(`Effect "${fx.kind}" is not representable in portable CSS @keyframes and was omitted.`)
    }
  }
  if (textShadows.length) decls.push(`text-shadow: ${textShadows.join(', ')}`)
  if (shadows.length) decls.push(`box-shadow: ${shadows.join(', ')}`)
  if (filters.length) decls.push(`filter: ${filters.join(' ')}`)
  if (pose.network || pose.vectorGeometry) {
    warnings.add('Vector path morphing is not exported to CSS @keyframes; use native playback or video export for vector geometry morphs.')
  }
  if (pose.layoutGap !== undefined) {
    warnings.add('Animated auto-layout spacing (layoutGap) is omitted from CSS @keyframes; export video for layout reflow animations.')
  }
  return decls
}

/**
 * Deterministically exports an AnimationClip to CSS `@keyframes` + helper classes.
 * Unsupported kernel features are never silently faked; they are recorded explicitly in `warnings`.
 */
function sortDedupStops<T extends { timeMs: number }>(items: readonly T[]): T[] {
  const ordered = items.map((item, idx) => ({ item, idx })).filter(({ item }) => Number.isFinite(item.timeMs))
    .sort((a, b) => a.item.timeMs - b.item.timeMs || a.idx - b.idx)
  const out: T[] = []
  for (const { item } of ordered) {
    if (out.length && out[out.length - 1].timeMs === item.timeMs) out[out.length - 1] = item
    else out.push(item)
  }
  return out
}

export function exportAnimationCss(doc: DesignDocument, clip: AnimationClip): AnimationCssExport {
  if (!Number.isFinite(clip.durationMs) || clip.durationMs < 0) throw new Error('CSS clip durationMs must be a finite non-negative number')
  if (!Number.isFinite(clip.delayMs)) throw new Error('CSS clip delayMs must be a finite number')
  const warnings = new Set<string>()
  const blocks: string[] = []
  const clipSlug = safeIdent(clip.name, 'clip')
  const iter = clip.repeat === 'once' ? '1' : 'infinite'
  const dir = clip.repeat === 'alternate' ? 'alternate' : 'normal'
  let keyframesCount = 0

  clip.tracks.forEach((track, trackIndex) => {
    const nodeName = doc.nodes[track.nodeId]?.name || `layer-${trackIndex + 1}`
    const animName = `${clipSlug}-${safeIdent(nodeName, `track-${trackIndex + 1}`)}-${trackIndex + 1}`
    if (track.rotationTurns !== 0) {
      warnings.add('Multi-turn rotationTurns is approximated by decomposed rotation angles in CSS @keyframes.')
    }
    if (track.motionPath && validateMotionPath(track.motionPath)) {
      warnings.add(`Motion path (motionPath) on "${nodeName}" is omitted from CSS @keyframes; use SVG SMIL or video export for path-following motion.`)
    }
    let keys = track.keyframes
    if (track.properties && ANIMATION_PROPERTY_CHANNELS.some((ch) => (track.properties?.[ch]?.length ?? 0) > 0)) {
      const merged = structuredClone(track)
      syncTrackCompositeKeyframes(merged, clip.durationMs)
      if (merged.keyframes.length) keys = merged.keyframes
    }
    if (!keys.length) return
    if (keys.some(k => !Number.isFinite(k.timeMs) || k.timeMs < 0 || k.timeMs > clip.durationMs))
      throw new Error('CSS keyframe is outside the clip')
    const stops: Array<{ timeMs: number; value: Pose; easing: Easing }> = sortDedupStops(
      keys.map((key) => ({ timeMs: key.timeMs, value: key.value, easing: key.easing })),
    )
    if (clip.durationMs > 0 && stops[0].timeMs > 0) {
      stops.unshift({ timeMs: 0, value: sampleTrackPose(track, 0), easing: {kind:'linear'} })
    }
    const frames: string[] = []
    for (let i = 0; i < stops.length; i++) {
      const kf = stops[i]
      const pct = clip.durationMs > 0 ? (kf.timeMs / clip.durationMs) * 100 : 0
      const decls = poseCssDeclarations(kf.value, warnings)
      if (i < stops.length - 1) {
        const segDuration = Math.max(1, stops[i + 1].timeMs - kf.timeMs)
        decls.push(`animation-timing-function: ${cssEasingString(kf.easing, segDuration, warnings)}`)
      }
      frames.push(`  ${fmt(pct, 2)}% {\n${decls.map((d) => `    ${d};`).join('\n')}\n  }`)
      keyframesCount += 1
    }
    blocks.push(`@keyframes ${animName} {\n${frames.join('\n')}\n}`)
    const delayPart = clip.delayMs !== 0 ? ` ${fmt(clip.delayMs, 0)}ms` : ''
    const classDecls = [
      `  animation: ${animName} ${fmt(clip.durationMs, 0)}ms${delayPart} ${iter} ${dir} both;`,
    ]
    const nodeSpatial = doc.nodes[track.nodeId]?.spatial
    if (nodeSpatial?.perspective?.visible) {
      classDecls.push(`  perspective: ${fmt(nodeSpatial.perspective.distance)}px;`)
      if (nodeSpatial.perspective.origin) {
        const [ox, oy] = nodeSpatial.perspective.origin
        if (Math.abs(ox - 0.5) > 1e-4 || Math.abs(oy - 0.5) > 1e-4) {
          classDecls.push(`  perspective-origin: ${fmt(ox * 100)}% ${fmt(oy * 100)}%;`)
        }
      }
    }
    if (nodeSpatial?.preserve3d) {
      classDecls.push('  transform-style: preserve-3d;')
    }
    blocks.push(`.anim-${animName} {\n${classDecls.join('\n')}\n}`)
  })

  if (clip.tracks.some((t) => t.properties && Object.keys(t.properties).length > 0)) {
    warnings.add(
      'Staggered per-property tracks were merged into composite CSS @keyframes stops to preserve independent channel timing.',
    )
  }
  collectMotionTrackWarnings(clip, 'css', warnings)

  return {
    css: blocks.join('\n\n') + (blocks.length ? '\n' : ''),
    warnings: [...warnings],
    keyframesCount,
  }
}

function lottieBezierHandles(easing: Easing): {
  o: { x: number[]; y: number[] }
  i: { x: number[]; y: number[] }
  hold?: boolean
  needsBake?: boolean
} {
  if (easing.kind === 'hold') {
    return { o: { x: [0], y: [0] }, i: { x: [1], y: [1] }, hold: true }
  }
  if (easing.kind === 'linear') {
    return { o: { x: [0.167], y: [0.167] }, i: { x: [0.833], y: [0.833] } }
  }
  if (easing.kind === 'cubic') {
    const x1 = Math.min(1, Math.max(0, easing.x1))
    const x2 = Math.min(1, Math.max(0, easing.x2))
    return { o: { x: [x1], y: [easing.y1] }, i: { x: [x2], y: [easing.y2] } }
  }
  if (easing.kind === 'named') {
    const [x1, y1, x2, y2] = namedControlPoints(easing.name)
    return { o: { x: [x1], y: [y1] }, i: { x: [x2], y: [y2] } }
  }
  return { o: { x: [0.167], y: [0.167] }, i: { x: [0.833], y: [0.833] }, needsBake: true }
}

function buildLottieProperty(
  stops: Array<{ timeMs: number; value: number[]; easing: Easing }>,
  fps: number,
  warnings: Set<string>,
  offsetMs = 0,
): LottieAnimatedProperty {
  stops = sortDedupStops(stops)
  if (!stops.length) return { a: 0, k: [0] }
  const constant = stops.every((s) =>
    s.value.every((v, idx) => Math.abs(v - stops[0].value[idx]) < 1e-4),
  )
  if (constant || stops.length === 1) {
    return { a: 0, k: stops[0].value.length === 1 ? stops[0].value[0] : stops[0].value }
  }
  const safeOffset = Number.isFinite(offsetMs) ? offsetMs : 0
  const frameOf = (timeMs: number) => Math.round(((timeMs + safeOffset) / 1000) * fps * 1000) / 1000
  const keyframes: LottieKeyframe[] = []
  for (let idx = 0; idx < stops.length; idx++) {
    const cur = stops[idx]
    const frame = frameOf(cur.timeMs)
    if (idx === stops.length - 1) {
      keyframes.push({ t: frame, s: cur.value })
      break
    }
    const next = stops[idx + 1]
    const handles = lottieBezierHandles(cur.easing)
    if (handles.needsBake) {
      warnings.add(
        'Spring easing is baked into dense linear keyframes in Lottie JSON because Lottie bezier handles cannot encode analytical spring physics directly.',
      )
      const span = Math.max(1, next.timeMs - cur.timeMs)
      const steps = Math.min(20, Math.max(6, Math.round((span / 1000) * fps / 2)))
      const dims = cur.value.length
      for (let s = 0; s < steps; s++) {
        const p = s / steps
        const tMs = cur.timeMs + span * p
        const eased = sampleEasing(cur.easing, p, span)
        const val = cur.value.map((v, vi) => v + (next.value[vi] - v) * eased)
        keyframes.push({
          t: frameOf(tMs),
          s: val.map((v) => Number(v.toFixed(4))),
          o: { x: Array.from({ length: dims }, () => 0.167), y: Array.from({ length: dims }, () => 0.167) },
          i: { x: Array.from({ length: dims }, () => 0.833), y: Array.from({ length: dims }, () => 0.833) },
        })
      }
      continue
    }
    const kf: LottieKeyframe = {
      t: frame,
      s: cur.value.map((v) => Number(v.toFixed(4))),
    }
    if (handles.hold) {
      kf.h = 1
    } else {
      const dims = cur.value.length
      kf.o = {
        x: Array.from({ length: dims }, () => handles.o.x[0]),
        y: Array.from({ length: dims }, () => handles.o.y[0]),
      }
      kf.i = {
        x: Array.from({ length: dims }, () => handles.i.x[0]),
        y: Array.from({ length: dims }, () => handles.i.y[0]),
      }
    }
    keyframes.push(kf)
  }
  return { a: 1, k: keyframes }
}

function trackChannelStops<T>(
  track: AnimationTrack,
  channel: 'position' | 'size' | 'rotation' | 'opacity',
  extractFromPose: (pose: Pose) => T,
  toArray: (v: T) => number[],
): Array<{ timeMs: number; value: number[]; easing: Easing }> {
  const propKeys = track.properties?.[channel] as PropertyKeyframe<typeof channel>[] | undefined
  if (propKeys?.length) {
    return propKeys.map((pk) => ({
      timeMs: pk.timeMs,
      value: toArray(pk.value as unknown as T),
      easing: pk.easing,
    }))
  }
  const source = semanticTrackKeyframes(track)
  return source.map((k) => ({
    timeMs: k.timeMs,
    value: toArray(extractFromPose(k.value)),
    easing: k.easing,
  }))
}

function motionPathHasCurvature(path: MotionPath): boolean {
  const pts = path.points
  if (pts.length < 2) return false
  for (const pt of pts) {
    if (pt.inX !== undefined && Math.abs(pt.inX - pt.x) > 1e-6) return true
    if (pt.inY !== undefined && Math.abs(pt.inY - pt.y) > 1e-6) return true
    if (pt.outX !== undefined && Math.abs(pt.outX - pt.x) > 1e-6) return true
    if (pt.outY !== undefined && Math.abs(pt.outY - pt.y) > 1e-6) return true
  }
  if (pts.length > 2) {
    const first = pts[0]
    const last = pts[pts.length - 1]
    const dx = last.x - first.x
    const dy = last.y - first.y
    const scale = Math.max(1, Math.hypot(dx, dy))
    for (let index = 1; index < pts.length - 1; index++) {
      const pt = pts[index]
      if (Math.abs(dx * (pt.y - first.y) - dy * (pt.x - first.x)) > 1e-6 * scale) return true
    }
  }
  return false
}

function densifyMotionPathStops(
  baseStops: ReadonlyArray<{ timeMs: number }>,
  fps: number,
  sampleValue: (timeMs: number) => number[],
): Array<{ timeMs: number; value: number[]; easing: Easing }> {
  const stops: Array<{ timeMs: number; value: number[]; easing: Easing }> = []
  if (!baseStops.length) return stops
  for (let index = 0; index < baseStops.length; index++) {
    const current = baseStops[index]
    if (index === baseStops.length - 1) {
      stops.push({ timeMs: current.timeMs, value: sampleValue(current.timeMs), easing: { kind: 'linear' } })
      break
    }
    const next = baseStops[index + 1]
    const span = next.timeMs - current.timeMs
    if (!(span > 0)) {
      stops.push({ timeMs: current.timeMs, value: sampleValue(current.timeMs), easing: { kind: 'linear' } })
      continue
    }
    const frameSpan = (span / 1000) * fps
    const substeps = frameSpan >= 1
      ? Math.min(240, Math.max(8, Math.ceil(frameSpan)))
      : Math.max(1, Math.ceil(frameSpan * 8))
    for (let step = 0; step < substeps; step++) {
      const timeMs = step === 0 ? current.timeMs : current.timeMs + (span * step) / substeps
      stops.push({ timeMs, value: sampleValue(timeMs), easing: { kind: 'linear' } })
    }
  }
  return stops
}

type LottieBezierShape = {
  c: boolean
  v: Array<[number, number]>
  i: Array<[number, number]>
  o: Array<[number, number]>
}

function round3(n: number): number {
  const v = Number(n.toFixed(3))
  return Object.is(v, -0) ? 0 : v
}

function round4(n: number): number {
  const v = Number(n.toFixed(4))
  return Object.is(v, -0) ? 0 : v
}

function lottieShapesFromCurveCommands(
  commands: readonly CurveCommand[],
  cx: number,
  cy: number,
): LottieBezierShape[] {
  const shapes: LottieBezierShape[] = []
  let v: Array<[number, number]> = []
  let iTan: Array<[number, number]> = []
  let oTan: Array<[number, number]> = []
  let cur: [number, number] = [0, 0]
  let closed = false

  const flush = () => {
    if (v.length >= 2) {
      shapes.push({ c: closed, v, i: iTan, o: oTan })
    }
    v = []
    iTan = []
    oTan = []
    closed = false
  }

  for (const cmd of commands) {
    if (cmd === 'close') {
      if (v.length >= 2) {
        const first = v[0]
        const last = v[v.length - 1]
        if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-3 && v.length > 2) {
          iTan[0] = iTan[v.length - 1]
          v.pop()
          iTan.pop()
          oTan.pop()
        }
        closed = true
      }
      flush()
      continue
    }
    if ('move' in cmd) {
      flush()
      cur = [round3(cmd.move[0] - cx), round3(cmd.move[1] - cy)]
      v.push(cur)
      iTan.push([0, 0])
      oTan.push([0, 0])
      continue
    }
    if (!v.length) {
      v.push([0, 0])
      iTan.push([0, 0])
      oTan.push([0, 0])
      cur = [0, 0]
    }
    if ('line' in cmd) {
      const next: [number, number] = [round3(cmd.line[0] - cx), round3(cmd.line[1] - cy)]
      oTan[oTan.length - 1] = [0, 0]
      v.push(next)
      iTan.push([0, 0])
      oTan.push([0, 0])
      cur = next
    } else if ('quad' in cmd) {
      const [qxRaw, qyRaw, nxRaw, nyRaw] = cmd.quad
      const qx = qxRaw - cx
      const qy = qyRaw - cy
      const nx = round3(nxRaw - cx)
      const ny = round3(nyRaw - cy)
      const c1x = cur[0] + (2 / 3) * (qx - cur[0])
      const c1y = cur[1] + (2 / 3) * (qy - cur[1])
      const c2x = nx + (2 / 3) * (qx - nx)
      const c2y = ny + (2 / 3) * (qy - ny)
      oTan[oTan.length - 1] = [round3(c1x - cur[0]), round3(c1y - cur[1])]
      v.push([nx, ny])
      iTan.push([round3(c2x - nx), round3(c2y - ny)])
      oTan.push([0, 0])
      cur = [nx, ny]
    } else if ('cubic' in cmd) {
      const [c1xRaw, c1yRaw, c2xRaw, c2yRaw, nxRaw, nyRaw] = cmd.cubic
      const nx = round3(nxRaw - cx)
      const ny = round3(nyRaw - cy)
      oTan[oTan.length - 1] = [round3(c1xRaw - cx - cur[0]), round3(c1yRaw - cy - cur[1])]
      v.push([nx, ny])
      iTan.push([round3(c2xRaw - cx - nx), round3(c2yRaw - cy - ny)])
      oTan.push([0, 0])
      cur = [nx, ny]
    }
  }
  flush()
  return shapes
}

function lottieShapesFromNetwork(network: Network, cx: number, cy: number): LottieBezierShape[] {
  const byId = new Map(network.vertices.map((vt) => [vt.id, vt]))
  const used = new Set<number>()
  const shapes: LottieBezierShape[] = []
  // Sorted incident lists (from before to at equal index) replace the
  // per-step full edge scan while preserving its exact chain-walk order.
  const incident = new Map<string, Array<{ idx: number; reversed: boolean }>>()
  for (let idx = 0; idx < network.edges.length; idx++) {
    const edge = network.edges[idx]
    const fromList = incident.get(edge.from)
    if (fromList) fromList.push({ idx, reversed: false })
    else incident.set(edge.from, [{ idx, reversed: false }])
    const toList = incident.get(edge.to)
    if (toList) toList.push({ idx, reversed: true })
    else incident.set(edge.to, [{ idx, reversed: true }])
  }
  const cursors = new Map<string, number>()

  const buildChain = (startIdx: number) => {
    const startEdge = network.edges[startIdx]
    const vStart = byId.get(startEdge.from)
    const vNext = byId.get(startEdge.to)
    if (!vStart || !vNext) return
    used.add(startIdx)

    const v: Array<[number, number]> = [[round3(vStart.x - cx), round3(vStart.y - cy)]]
    const iTan: Array<[number, number]> = [[0, 0]]
    const oTan: Array<[number, number]> = [[0, 0]]
    let curId = startEdge.to
    let prevPt = vStart

    const appendEdge = (fromId: string, toId: string, c1?: { x: number; y: number }, c2?: { x: number; y: number }) => {
      const a = byId.get(fromId)
      const b = byId.get(toId)
      if (!a || !b) return
      const outRel: [number, number] = c1 ? [round3(c1.x - a.x), round3(c1.y - a.y)] : [0, 0]
      const inRel: [number, number] = c2 ? [round3(c2.x - b.x), round3(c2.y - b.y)] : [0, 0]
      oTan[oTan.length - 1] = outRel
      if (toId === startEdge.from) {
        iTan[0] = inRel
        return true
      }
      v.push([round3(b.x - cx), round3(b.y - cy)])
      iTan.push(inRel)
      oTan.push([0, 0])
      prevPt = b
      return false
    }

    let closed = Boolean(appendEdge(startEdge.from, startEdge.to, startEdge.c1, startEdge.c2))
    while (!closed) {
      const list = incident.get(curId)
      let pick: { idx: number; reversed: boolean } | undefined
      if (list) {
        let at = cursors.get(curId) ?? 0
        while (at < list.length && used.has(list[at].idx)) at++
        cursors.set(curId, at)
        pick = list[at]
      }
      if (!pick) break
      const { idx: foundIdx, reversed } = pick
      used.add(foundIdx)
      const ed = network.edges[foundIdx]
      const fromId = reversed ? ed.to : ed.from
      const toId = reversed ? ed.from : ed.to
      const c1 = reversed ? ed.c2 : ed.c1
      const c2 = reversed ? ed.c1 : ed.c2
      closed = Boolean(appendEdge(fromId, toId, c1, c2))
      curId = toId
    }
    void prevPt
    if (v.length >= 2) {
      shapes.push({ c: closed, v, i: iTan, o: oTan })
    }
  }

  for (let idx = 0; idx < network.edges.length; idx++) {
    if (!used.has(idx)) buildChain(idx)
  }
  return shapes
}

function buildLottieGradientFill(
  paint: Paint,
  width: number,
  height: number,
  name: string,
  warnings: Set<string>,
  context: string,
): Record<string, unknown> {
  const isRadial = paint.kind === 'radial'
  const stops = paint.stops.length >= 2
    ? [...paint.stops].sort((a, b) => a.offset - b.offset)
    : [
        { offset: 0, color: paint.color || '#000000' },
        { offset: 1, color: paint.color || '#ffffff' },
      ]
  const colorFloats: number[] = []
  const alphaFloats: number[] = []
  let hasAlpha = false
  for (const st of stops) {
    const rgba = lottieColorRgba(st.color, [0.5, 0.5, 0.5, 1], warnings, `${context} gradient stop`)
    const off = round4(Math.min(1, Math.max(0, st.offset)))
    colorFloats.push(off, round4(rgba[0]), round4(rgba[1]), round4(rgba[2]))
    if (rgba[3] < 0.999) hasAlpha = true
    alphaFloats.push(off, round4(rgba[3]))
  }
  const rad = ((paint.angle ?? 0) * Math.PI) / 180
  const halfW = width * 0.5
  const halfH = height * 0.5
  const dx = Math.cos(rad) * halfW
  const dy = Math.sin(rad) * halfH
  let startPt: [number, number] = isRadial ? [0, 0] : [round3(-dx), round3(-dy)]
  let endPt: [number, number] = isRadial ? [round3(Math.max(halfW, halfH)), 0] : [round3(dx), round3(dy)]
  if (paint.transform) {
    const toLottie = (uv: { x: number; y: number }): [number, number] => [
      (uv.x - 0.5) * width,
      (uv.y - 0.5) * height,
    ]
    const centerUv = apply(paint.transform, { x: 0.5, y: 0.5 })
    const centerPt = toLottie(centerUv)
    if (isRadial) {
      const edge1Pt = toLottie(apply(paint.transform, { x: 1, y: 0.5 }))
      const edge2Pt = toLottie(apply(paint.transform, { x: 0.5, y: 1 }))
      const r1 = Math.hypot(edge1Pt[0] - centerPt[0], edge1Pt[1] - centerPt[1])
      const r2 = Math.hypot(edge2Pt[0] - centerPt[0], edge2Pt[1] - centerPt[1])
      const majorEdge = r1 >= r2 ? edge1Pt : edge2Pt
      if (Math.max(r1, r2) > 1e-4 && Math.abs(r1 - r2) > 1e-2 * Math.max(r1, r2)) {
        warnings.add(`Elliptical radial gradient on "${context}" is approximated by a circular radial gradient in Lottie JSON.`)
      }
      startPt = [round3(centerPt[0]), round3(centerPt[1])]
      endPt = [round3(majorEdge[0]), round3(majorEdge[1])]
    } else {
      let linearResolved = false
      const [a, b, c, d] = paint.transform
      const det = a * d - b * c
      if (Number.isFinite(det) && Math.abs(det) >= 1e-12) {
        const inv = inverse(paint.transform)
        const gx = inv[0] / Math.max(1e-6, width)
        const gy = inv[2] / Math.max(1e-6, height)
        const g2 = gx * gx + gy * gy
        if (Number.isFinite(g2) && g2 > 1e-18) {
          const spanX = gx / g2
          const spanY = gy / g2
          startPt = [round3(centerPt[0] - 0.5 * spanX), round3(centerPt[1] - 0.5 * spanY)]
          endPt = [round3(centerPt[0] + 0.5 * spanX), round3(centerPt[1] + 0.5 * spanY)]
          linearResolved = true
        }
      }
      if (!linearResolved) {
        const sPt = toLottie(apply(paint.transform, { x: 0, y: 0.5 }))
        const ePt = toLottie(apply(paint.transform, { x: 1, y: 0.5 }))
        startPt = [round3(sPt[0]), round3(sPt[1])]
        endPt = [round3(ePt[0]), round3(ePt[1])]
      }
    }
  }

  return {
    ty: 'gf',
    o: { a: 0, k: Number((paint.opacity * 100).toFixed(2)) },
    r: 1,
    bm: 0,
    g: {
      p: stops.length,
      k: { a: 0, k: hasAlpha ? [...colorFloats, ...alphaFloats] : colorFloats },
    },
    s: { a: 0, k: startPt },
    e: { a: 0, k: endPt },
    t: isRadial ? 2 : 1,
    ...(isRadial ? { h: { a: 0, k: 0 }, a: { a: 0, k: 0 } } : {}),
    nm: name,
  }
}

function lottieTextAlignCode(align: string | undefined): number {
  if (align === 'end') return 1
  if (align === 'center') return 2
  return 0
}

function lottiePoseCenter(pose: Pose): { x: number; y: number } {
  const [a, b, c, d, tx, ty] = pose.transform
  const cx = pose.width * 0.5
  const cy = pose.height * 0.5
  return { x: a * cx + c * cy + tx, y: b * cx + d * cy + ty }
}

/**
 * Deterministically exports an AnimationClip to a valid Lottie v5.7.4 JSON schema.
 * Emits real vector bezier paths (`sh`), Path Trim operators (`tm`), linear/radial
 * gradient fills (`gf`), and native Lottie Text layers (`ty: 5`), while reporting
 * unsupported effects (shadows/blurs/glass) and spring baking explicitly in `warnings`.
 */
export function exportAnimationLottieJson(
  doc: DesignDocument,
  clip: AnimationClip,
  options: { fps?: number } = {},
): AnimationLottieExport {
  const warnings = new Set<string>()
  const requestedFps = options.fps ?? 60
  const fps = Number.isFinite(requestedFps) ? Math.min(120, Math.max(1, Math.round(requestedFps))) : 60
  if (!Number.isFinite(requestedFps)) {
    warnings.add('Invalid fps was replaced with the default 60 FPS in Lottie JSON export.')
  }
  const durationMs = Number.isFinite(clip.durationMs) && clip.durationMs >= 0 ? clip.durationMs : 0
  if (!Number.isFinite(clip.durationMs) || clip.durationMs < 0) warnings.add('Invalid clip durationMs was replaced with 0 in Lottie JSON export.')
  const delayMs = Number.isFinite(clip.delayMs) && clip.delayMs >= 0 ? clip.delayMs : 0
  if (!Number.isFinite(clip.delayMs) || clip.delayMs < 0) warnings.add('Invalid clip delayMs was replaced with 0 in Lottie JSON export.')
  const totalFrames = Math.max(1, Math.round(((delayMs + durationMs) / 1000) * fps))
  if (clip.repeat === 'alternate') {
    warnings.add('Alternate (ping-pong) repeat mode must be configured on the Lottie player runtime.')
  }

  const parents = new Map<string, string>()
  for (const page of doc.pages) for (const child of page.children) parents.set(child, page.id)
  for (const node of Object.values(doc.nodes)) for (const child of node.children) parents.set(child, node.id)
  const trackByNode = new Map<string, AnimationTrack>()
  for (const track of clip.tracks) if (!trackByNode.has(track.nodeId)) trackByNode.set(track.nodeId, track)
  const localTransformAt = (nodeId: string, timeMs: number): Matrix => {
    const track = trackByNode.get(nodeId)
    if (track) return sampleTrackPose(track, timeMs).transform
    return doc.nodes[nodeId]?.transform ?? [1, 0, 0, 1, 0, 0]
  }
  const worldCache = new Map<string, Matrix>()
  const worldMatrixAt = (nodeId: string, timeMs: number, depth = 0): Matrix => {
    const cacheKey = `${nodeId}:${timeMs}`
    const cached = worldCache.get(cacheKey)
    if (cached) return cached
    const local = localTransformAt(nodeId, timeMs)
    const parent = parents.get(nodeId)
    const world =
      depth < 64 && parent && doc.nodes[parent]
        ? multiply(worldMatrixAt(parent, timeMs, depth + 1), local)
        : local
    worldCache.set(cacheKey, world)
    return world
  }

  const clampTime = (timeMs: number) => Math.min(Math.max(Number.isFinite(timeMs) ? timeMs : 0, 0), durationMs)
  const envelopeTimes = new Set<number>([0, durationMs])
  for (const track of clip.tracks) {
    for (const key of semanticTrackKeyframes(track)) envelopeTimes.add(clampTime(key.timeMs))
    if (track.properties) {
      for (const channel of ANIMATION_PROPERTY_CHANNELS) {
        for (const key of track.properties[channel] ?? []) envelopeTimes.add(clampTime(key.timeMs))
      }
    }
  }
  const envelopeStride = Math.max(1, Math.ceil(totalFrames / 240))
  for (let frame = 0; frame <= totalFrames; frame += envelopeStride) {
    envelopeTimes.add(clampTime((frame / fps) * 1000))
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const initialPoses = clip.tracks.map((track) => sampleTrackPose(track, 0))
  for (const timeMs of envelopeTimes) {
    for (let i = 0; i < clip.tracks.length; i++) {
      const track = clip.tracks[i]
      const pose = timeMs === 0 ? initialPoses[i] : sampleTrackPose(track, timeMs)
      const world = worldMatrixAt(track.nodeId, timeMs)
      const corners = [
        { x: 0, y: 0 },
        { x: pose.width, y: 0 },
        { x: pose.width, y: pose.height },
        { x: 0, y: pose.height },
      ]
      for (const corner of corners) {
        const point = apply(world, corner)
        minX = Math.min(minX, point.x)
        minY = Math.min(minY, point.y)
        maxX = Math.max(maxX, point.x)
        maxY = Math.max(maxY, point.y)
      }
    }
  }
  const hasEnvelope = clip.tracks.length > 0 && Number.isFinite(minX) && Number.isFinite(minY) && Number.isFinite(maxX) && Number.isFinite(maxY)
  const offsetX = hasEnvelope && minX < 0 ? -minX : 0
  const offsetY = hasEnvelope && minY < 0 ? -minY : 0
  const width = hasEnvelope && maxX > minX ? Math.max(1, Math.ceil(maxX + offsetX)) : 800
  const height = hasEnvelope && maxY > minY ? Math.max(1, Math.ceil(maxY + offsetY)) : 600

  const fontFamilies = new Map<string, { fName: string; fFamily: string; fStyle: string; ascent: number }>()
  const layers: LottieLayer[] = []
  const exportedLottieTrimNodeIds = new Set<string>()
  clip.tracks.forEach((track, index) => {
    const node = doc.nodes[track.nodeId]
    const initial = initialPoses[index]
    const name = node?.name || `Layer ${index + 1}`

    if (initial.effects.some((e) => e.visible)) {
      warnings.add(`Layer effects on "${name}" (shadows/blurs/glass) are omitted from Lottie JSON export.`)
    }
    if (initial.layoutGap !== undefined) {
      warnings.add(`Animated auto-layout spacing on "${name}" is omitted from Lottie JSON export.`)
    }

    const sampledWorld = (timeMs: number) => {
      const pose = sampleTrackPose(track, timeMs)
      const world = worldMatrixAt(track.nodeId, timeMs)
      return {
        pose,
        decomposed: decomposeTransform2d(world),
        center: apply(world, { x: pose.width * 0.5, y: pose.height * 0.5 }),
      }
    }
    const validMotionPath = track.motionPath && validateMotionPath(track.motionPath) ? track.motionPath : undefined
    const animatedAncestors: AnimationTrack[] = []
    {
      let anc = parents.get(track.nodeId)
      let depth = 0
      while (anc && doc.nodes[anc] && depth < 64) {
        const ancTrack = trackByNode.get(anc)
        if (ancTrack) animatedAncestors.push(ancTrack)
        anc = parents.get(anc)
        depth++
      }
    }
    const ancestorTrackTimes = () => {
      const times = new Set<number>()
      for (const ancTrack of animatedAncestors) {
        for (const key of semanticTrackKeyframes(ancTrack)) times.add(clampTime(key.timeMs))
        if (ancTrack.properties) {
          for (const ch of ['position', 'size', 'rotation','opacity'] as const) {
            for (const key of ancTrack.properties[ch] ?? []) times.add(clampTime(key.timeMs))
          }
        }
      }
      return times
    }
    const easingAtStopTime = (
      stops: ReadonlyArray<{ timeMs: number; easing: Easing }>,
      timeMs: number,
    ): Easing => {
      let active: Easing = { kind: 'linear' }
      for (const stop of stops) {
        if (stop.timeMs <= timeMs + 1e-6) active = stop.easing
        else break
      }
      return active
    }
    const sameEasing = (a: Easing, b: Easing): boolean => JSON.stringify(a) === JSON.stringify(b)
    const mergeAncestorStops = (
      ownStops: Array<{ timeMs: number; value: number[]; easing: Easing }>,
      channel: 'position' | 'size' | 'rotation' | 'opacity',
      sampleValue: (timeMs: number) => number[],
    ): Array<{ timeMs: number; value: number[]; easing: Easing }> => {
      if (!animatedAncestors.length) {
        return ownStops.map((stop) => ({ ...stop, value: sampleValue(stop.timeMs) }))
      }
      const timeSet = ancestorTrackTimes()
      for (const stop of ownStops) timeSet.add(clampTime(stop.timeMs))
      const sortedTimes = [...timeSet].sort((a, b) => a - b)
      const ancChannelStops = animatedAncestors.map((ancTrack) => ({
        track: ancTrack,
        stops: trackChannelStops(
          ancTrack,
          channel,
          (p) => (channel === 'rotation' ? [decomposeTransform2d(p.transform).rotationDeg] : [0]),
          () => [0],
        ),
        hasCurvedPath: Boolean(ancTrack.motionPath && validateMotionPath(ancTrack.motionPath) && motionPathHasCurvature(ancTrack.motionPath)),
      }))
      const out: Array<{ timeMs: number; value: number[]; easing: Easing }> = []
      for (let i = 0; i < sortedTimes.length; i++) {
        const t0 = sortedTimes[i]
        if (i === sortedTimes.length - 1) {
          out.push({ timeMs: t0, value: sampleValue(t0), easing: { kind: 'linear' } })
          break
        }
        const t1 = sortedTimes[i + 1]
        const span = t1 - t0
        const selfEasing = easingAtStopTime(ownStops, t0)
        const activeEasings: Easing[] = []
        const selfMoved = sampleTrackPose(track, t0).transform.some((v, idx) => Math.abs(v - sampleTrackPose(track, t1).transform[idx]) > 1e-4) ||
          Math.abs(sampleTrackPose(track, t0).width - sampleTrackPose(track, t1).width) > 1e-4 ||
          Math.abs(sampleTrackPose(track, t0).height - sampleTrackPose(track, t1).height) > 1e-4
        if (selfMoved) activeEasings.push(selfEasing)
        let needsDense = channel === 'opacity' && animatedAncestors.some(anc =>
          sampleTrackPose(anc,t0).opacity !== sampleTrackPose(anc,t1).opacity)
        for (const anc of ancChannelStops) {
          const p0 = sampleTrackPose(anc.track, t0)
          const p1 = sampleTrackPose(anc.track, t1)
          const ancMoved = p0.transform.some((v, idx) => Math.abs(v - p1.transform[idx]) > 1e-4)
          if (!ancMoved) continue
          const ancEasing = easingAtStopTime(anc.stops, t0)
          activeEasings.push(ancEasing)
          if (anc.hasCurvedPath || ancEasing.kind === 'spring' ||
              Math.abs(decomposeTransform2d(p0.transform).rotationDeg - decomposeTransform2d(p1.transform).rotationDeg) > 1e-3) {
            needsDense = true
          }
        }
        if (!needsDense && activeEasings.length > 1 && activeEasings.some((e) => !sameEasing(e, activeEasings[0]))) {
          needsDense = true
        }
        if (needsDense && span > 0) {
          const frameSpan = (span / 1000) * fps
          const substeps = frameSpan >= 1
            ? Math.min(240, Math.max(8, Math.ceil(frameSpan)))
            : Math.max(1, Math.ceil(frameSpan * 8))
          for (let step = 0; step < substeps; step++) {
            const tm = step === 0 ? t0 : t0 + (span * step) / substeps
            out.push({ timeMs: tm, value: sampleValue(tm), easing: { kind: 'linear' } })
          }
        } else {
          out.push({ timeMs: t0, value: sampleValue(t0), easing: activeEasings[0] ?? selfEasing })
        }
      }
      return out
    }
    const rawPosStops = trackChannelStops(
      track,
      'position',
      (p) => lottiePoseCenter(p),
      (v) => [v.x, v.y, 0],
    )
    const positionValueAt = (timeMs: number) => {
      const { center } = sampledWorld(timeMs)
      return [center.x + offsetX, center.y + offsetY, 0]
    }
    let posStops = mergeAncestorStops(rawPosStops, 'position', positionValueAt)
    if (validMotionPath && motionPathHasCurvature(validMotionPath)) {
      warnings.add(`Curved motionPath on "${name}" is baked into dense linear position keyframes in Lottie JSON.`)
      posStops = densifyMotionPathStops(posStops, fps, positionValueAt)
    }

    const rawScaleStops = trackChannelStops(
      track,
      'size',
      (p) => {
        const d = decomposeTransform2d(p.transform)
        return {
          width: (p.width / Math.max(0.01, initial.width)) * d.sx * 100,
          height: (p.height / Math.max(0.01, initial.height)) * d.sy * 100,
        }
      },
      (v) =>
        track.properties?.size?.length
          ? [
              (v.width / Math.max(0.01, initial.width)) * 100,
              (v.height / Math.max(0.01, initial.height)) * 100,
              100,
            ]
          : [v.width, v.height, 100],
    )
    const scaleStops = mergeAncestorStops(rawScaleStops, 'size', (timeMs) => {
      const { pose, decomposed } = sampledWorld(timeMs)
      return [
        (pose.width / Math.max(0.01, initial.width)) * decomposed.sx * 100,
        (pose.height / Math.max(0.01, initial.height)) * decomposed.sy * 100,
        100,
      ]
    })

    const rawRotStops = trackChannelStops(
      track,
      'rotation',
      (p) => decomposeTransform2d(p.transform).rotationDeg,
      (v) => [v],
    )
    const rotStops = mergeAncestorStops(rawRotStops, 'rotation', (timeMs) => [sampledWorld(timeMs).decomposed.rotationDeg])
    if (track.rotationTurns !== 0 && rotStops.length >= 2) {
      const firstTime = rotStops[0].timeMs
      const totalSpan = rotStops[rotStops.length - 1].timeMs - firstTime
      for (let i = 0; i < rotStops.length; i++) {
        const progress = totalSpan > 0
          ? (rotStops[i].timeMs - firstTime) / totalSpan
          : i / (rotStops.length - 1)
        rotStops[i] = {
          ...rotStops[i],
          value: [round4(rotStops[i].value[0] + progress * track.rotationTurns * 360)],
        }
      }
    }

    const opacityAt = (time: number) => animatedAncestors.reduce(
      (opacity, anc) => opacity * sampleTrackPose(anc,time).opacity, sampleTrackPose(track,time).opacity * 100)
    const opacityStops = mergeAncestorStops(
      trackChannelStops(track,'opacity',p => p.opacity,v => [v*100]), 'opacity', time => [opacityAt(time)])

    const autoOrient = validMotionPath?.orientToPath ? 1 : 0
    const ks = {
      o: buildLottieProperty(opacityStops, fps, warnings, delayMs),
      r: buildLottieProperty(rotStops, fps, warnings, delayMs),
      p: buildLottieProperty(posStops, fps, warnings, delayMs),
      a: { a: 0 as const, k: [0, 0, 0] as [number, number, number] },
      s: buildLottieProperty(scaleStops, fps, warnings, delayMs),
    }

    // Native Lottie Text Layer (`ty: 5`) for text nodes.
    if (initial.kind === 'text') {
      const fontSize = Math.max(1, node?.fontSize ?? 16)
      const style = node?.textStyle
      const fontFamily = (style?.fontId && doc.fonts?.[style.fontId]?.family) || style?.fontId || 'Inter'
      const weight = style?.weight ?? 400
      const fStyle = `${weight >= 700 ? 'Bold' : weight >= 600 ? 'SemiBold' : weight >= 500 ? 'Medium' : 'Regular'}${style?.italic ? ' Italic' : ''}`
      const fName = `${fontFamily}-${fStyle.replace(/\s+/g, '')}`
      if (!fontFamilies.has(fName)) {
        fontFamilies.set(fName, { fName, fFamily: fontFamily, fStyle, ascent: 75 })
      }
      const textVisibleFills = initial.fills.filter((f) => f.visible)
      if (textVisibleFills.length > 1) {
        warnings.add(`Multiple visible fills (${textVisibleFills.length}) on text layer "${name}" are collapsed to the topmost solid fill in Lottie JSON export.`)
      }
      for (const f of textVisibleFills) {
        if (f.kind !== 'solid') {
          warnings.add(`Non-solid fill (${f.kind}) on "${name}" is omitted from Lottie JSON export.`)
        }
      }
      const solidFill = [...textVisibleFills].reverse().find((f) => f.kind === 'solid')
      const rgba = lottieColorRgba(solidFill?.color ?? '#000000', [0, 0, 0, 1], warnings, `${name} text fill`)
      const textFillAlphaAt = (timeMs: number) => {
        const p = sampleTrackPose(track, timeMs)
        const f = [...p.fills].reverse().find((item) => item.visible && item.kind === 'solid')
        if (!f) return 1
        const c = lottieColorRgba(f.color, [0, 0, 0, 1], warnings, `${name} text fill`)
        return Math.min(1, Math.max(0, c[3] * (Number.isFinite(f.opacity) ? f.opacity : 1)))
      }
      const textOpacityStops = buildLottieTextOpacityStops(
        track,
        opacityStops,
        clampTime,
        opacityAt,
        textFillAlphaAt,
      )
      const textFillRgbAt = (timeMs: number): string | undefined => {
        const p = sampleTrackPose(track, timeMs)
        const f = [...p.fills].reverse().find((item) => item.visible && item.kind === 'solid')
        if (!f) return undefined
        const c = lottieColorRgba(f.color, [0, 0, 0, 1], warnings, `${name} text fill`)
        return `${round4(c[0])},${round4(c[1])},${round4(c[2])}`
      }
      const firstRgb = textOpacityStops.length ? textFillRgbAt(textOpacityStops[0].timeMs) : undefined
      if (textOpacityStops.some((stop) => textFillRgbAt(stop.timeMs) !== firstRgb)) {
        warnings.add(`Animated text fill color on "${name}" is exported as its initial color in Lottie JSON.`)
      }
      if (initial.strokes.some((s) => s.visible && s.paint.visible) || (track.properties?.strokes?.length ?? 0) > 0) {
        warnings.add(`Text strokes on "${name}" are omitted from Lottie JSON text layer export.`)
      }
      if (clip.motion?.pathTrims?.some((pt) => pt.nodeId === track.nodeId)) {
        warnings.add(`Path trim track on text layer "${name}" is omitted from Lottie JSON export.`)
      }
      const lh = style?.lineHeightPixels ?? fontSize * (style?.lineHeight || 1.2)
      const align = style?.align
      const anchorX = align === 'center' ? 0 : align === 'end' ? -initial.width * 0.5 : initial.width * 0.5
      const lineCount = Math.max(1, (node?.text ?? '').split(/\r?\n/).length)
      const textBlockHeight = lineCount * lh
      const verticalPad = style?.verticalAlign === 'center'
        ? Math.max(0, (initial.height - textBlockHeight) * 0.5)
        : style?.verticalAlign === 'bottom'
          ? Math.max(0, initial.height - textBlockHeight)
          : 0
      const baselineOffset = verticalPad + fontSize * 0.75
      const textAnchor: [number, number, number] = [
        round3(anchorX),
        round3(initial.height * 0.5 - baselineOffset),
        0,
      ]
      layers.push({
        ddd: 0,
        ind: index + 1,
        ty: 5,
        nm: name,
        sr: 1,
        ks: {
          ...ks,
          o: buildLottieProperty(textOpacityStops, fps, warnings, delayMs),
          a: { a: 0 as const, k: textAnchor },
        },
        ao: autoOrient,
        t: {
          d: {
            k: [
              {
                s: {
                  s: round3(fontSize),
                  f: fName,
                  t: node?.text ?? '',
                  j: lottieTextAlignCode(style?.align),
                  tr: round3((style?.letterSpacing ?? 0) * 1000 / Math.max(1, fontSize)),
                  lh: round3(lh),
                  ls: 0,
                  fc: [round4(rgba[0]), round4(rgba[1]), round4(rgba[2])],
                },
                t: 0,
              },
            ],
          },
          p: {},
          m: { g: 1, a: { a: 0, k: [0, 0] } },
          a: [],
        },
        ip: 0,
        op: totalFrames,
        st: 0,
        bm: 0,
      })
      return
    }

    const shapeItems: Record<string, unknown>[] = []
    const cx = initial.width * 0.5
    const cy = initial.height * 0.5
    const vectorGeom: VectorGeometry | undefined = initial.vectorGeometry ?? node?.vectorGeometry
    const vectorNet: Network | undefined = initial.network ?? node?.network
    const initialArc = initial.arc ?? node?.arc
    let useEvenOddFillRule = vectorGeom?.fillRule === 'evenodd' || vectorNet?.fillRule === 'evenodd'

    if (vectorGeom && (vectorGeom.fill.length > 0 || (vectorGeom.stroke?.length ?? 0) > 0)) {
      const sourceCommands = vectorGeom.fill.length > 0 ? vectorGeom.fill : (vectorGeom.stroke ?? [])
      const beziers = lottieShapesFromCurveCommands(sourceCommands, cx, cy)
      beziers.forEach((bz, bIdx) => {
        shapeItems.push({
          ty: 'sh',
          d: 1,
          ind: bIdx,
          ks: { a: 0, k: bz },
          nm: `Path ${bIdx + 1}`,
        })
      })
    } else if (vectorNet && vectorNet.edges.length > 0) {
      const beziers = lottieShapesFromNetwork(vectorNet, cx, cy)
      beziers.forEach((bz, bIdx) => {
        shapeItems.push({
          ty: 'sh',
          d: 1,
          ind: bIdx,
          ks: { a: 0, k: bz },
          nm: `Path ${bIdx + 1}`,
        })
      })
    } else if (initial.kind === 'line') {
      shapeItems.push({
        ty: 'sh',
        d: 1,
        ind: 0,
        ks: {
          a: 0,
          k: {
            c: false,
            v: [[round3(-cx), 0], [round3(cx), 0]],
            i: [[0, 0], [0, 0]],
            o: [[0, 0], [0, 0]],
          },
        },
        nm: 'Line',
      })
    } else if (initial.kind === 'polygon' || initial.kind === 'star') {
      const poly = regularShapeCornerCommands(
        initial.kind,
        initial.width,
        initial.height,
        node?.points,
        node?.innerRadius,
        initial.cornerRadius ?? node?.cornerRadius ?? 0,
        initial.smoothing,
        regularShapePoints,
      )
      lottieShapesFromCurveCommands(poly.commands, cx, cy).forEach((bz, bIdx) => {
        shapeItems.push({ ty: 'sh', d: 1, ind: bIdx, ks: { a: 0, k: bz }, nm: initial.kind === 'star' ? 'Star' : 'Polygon' })
      })
    } else if (initial.kind === 'ellipse') {
      if (hasNonTrivialArc(initialArc)) {
        if ((initial.cornerRadius ?? node?.cornerRadius ?? 0) > 1e-6) {
          warnings.add(`Arc corner radius on "${name}" is approximated without corner fillets in Lottie JSON export.`)
        }
        if (isFullDonutArc(initialArc)) useEvenOddFillRule = true
        const beziers = lottieShapesFromCurveCommands(ellipseArcCurveCommands(initial.width, initial.height, initialArc), cx, cy)
        beziers.forEach((bz, bIdx) => {
          shapeItems.push({ ty: 'sh', d: 1, ind: bIdx, ks: { a: 0, k: bz }, nm: beziers.length > 1 ? `Arc Path ${bIdx + 1}` : 'Arc' })
        })
      } else {
        shapeItems.push({
          ty: 'el',
          d: 1,
          p: { a: 0, k: [0, 0] },
          s: { a: 0, k: [Number(initial.width.toFixed(3)), Number(initial.height.toFixed(3))] },
          nm: 'Ellipse',
        })
      }
    } else {
      const clamped = clampedRectRadii(initial.width, initial.height, initial.radii)
      if (!hasUniformRadii(clamped)) {
        lottieShapesFromCurveCommands(roundedRectCurveCommands(initial.width, initial.height, clamped), cx, cy).forEach((bz, bIdx) => {
          shapeItems.push({ ty: 'sh', d: 1, ind: bIdx, ks: { a: 0, k: bz }, nm: 'Rounded Rectangle' })
        })
      } else {
        shapeItems.push({
          ty: 'rc',
          d: 1,
          p: { a: 0, k: [0, 0] },
          s: { a: 0, k: [Number(initial.width.toFixed(3)), Number(initial.height.toFixed(3))] },
          r: { a: 0, k: Number((clamped[0] || 0).toFixed(3)) },
          nm: 'Rectangle',
        })
      }
    }

    // Path Trim operator (`ty: 'tm'`) when clip.motion.pathTrims targets this node.
    const trimTrack = clip.motion?.pathTrims?.find((pt) => pt.nodeId === track.nodeId)
    if (trimTrack && ((trimTrack.start?.length ?? 0) > 0 || (trimTrack.end?.length ?? 0) > 0)) {
      exportedLottieTrimNodeIds.add(track.nodeId)
      const startStops = (trimTrack.start ?? []).map((k) => ({
        timeMs: k.timeMs,
        value: [Math.min(100, Math.max(0, k.value * 100))],
        easing: k.easing,
      }))
      const endStops = (trimTrack.end ?? []).map((k) => ({
        timeMs: k.timeMs,
        value: [Math.min(100, Math.max(0, k.value * 100))],
        easing: k.easing,
      }))
      shapeItems.push({
        ty: 'tm',
        s: startStops.length ? buildLottieProperty(startStops, fps, warnings, delayMs) : { a: 0, k: 0 },
        e: endStops.length ? buildLottieProperty(endStops, fps, warnings, delayMs) : { a: 0, k: 100 },
        o: { a: 0, k: 0 },
        m: 1,
        nm: 'Trim Paths',
      })
    }

    const lottieFillRule = useEvenOddFillRule ? 2 : 1
    // Lottie shape groups paint items from back to front of `it`, so emit
    // visible fills and strokes top-to-bottom (topmost layer first).
    const visibleFills = initial.fills.filter((f) => f.visible)
    ;[...visibleFills].reverse().forEach((f, fillIdx) => {
      if (f.kind === 'solid') {
        const rgba = lottieColorRgba(f.color, [0.5, 0.5, 0.5, 1], warnings, `${name} fill`)
        shapeItems.push({
          ty: 'fl',
          c: { a: 0, k: [Number(rgba[0].toFixed(4)), Number(rgba[1].toFixed(4)), Number(rgba[2].toFixed(4)), 1] },
          o: { a: 0, k: Number((rgba[3] * f.opacity * 100).toFixed(2)) },
          r: lottieFillRule,
          bm: 0,
          nm: visibleFills.length > 1 ? `Fill ${fillIdx + 1}` : 'Fill',
        })
      } else if (f.kind === 'linear' || f.kind === 'radial') {
        const gf = buildLottieGradientFill(
          f,
          initial.width,
          initial.height,
          visibleFills.length > 1 ? `Gradient Fill ${fillIdx + 1}` : 'Gradient Fill',
          warnings,
          name,
        )
        gf.r = lottieFillRule
        shapeItems.push(gf)
      } else {
        warnings.add(`Non-solid fill (${f.kind}) on "${name}" is omitted from Lottie JSON export.`)
      }
    })

    const visibleStrokes = initial.strokes.filter((s) => s.visible && s.paint.visible)
    ;[...visibleStrokes].reverse().forEach((st, strokeIdx) => {
      if (st.paint.kind === 'solid') {
        const rgba = lottieColorRgba(st.paint.color, [0, 0, 0, 1], warnings, `${name} stroke`)
        shapeItems.push({
          ty: 'st',
          c: { a: 0, k: [Number(rgba[0].toFixed(4)), Number(rgba[1].toFixed(4)), Number(rgba[2].toFixed(4)), 1] },
          o: { a: 0, k: Number((rgba[3] * st.paint.opacity * 100).toFixed(2)) },
          w: { a: 0, k: Number(st.width.toFixed(3)) },
          lc: st.cap === 'round' ? 2 : st.cap === 'square' ? 3 : 1,
          lj: st.join === 'round' ? 2 : st.join === 'bevel' ? 3 : 1,
          bm: 0,
          nm: visibleStrokes.length > 1 ? `Stroke ${strokeIdx + 1}` : 'Stroke',
        })
      } else {
        warnings.add(`Non-solid stroke (${st.paint.kind}) on "${name}" is omitted from Lottie JSON export.`)
      }
    })

    shapeItems.push({
      ty: 'tr',
      p: { a: 0, k: [0, 0] },
      a: { a: 0, k: [0, 0] },
      s: { a: 0, k: [100, 100] },
      r: { a: 0, k: 0 },
      o: { a: 0, k: 100 },
      sk: { a: 0, k: 0 },
      sa: { a: 0, k: 0 },
      nm: 'Transform',
    })

    for (const ch of ANIMATION_PROPERTY_CHANNELS) {
      if ((ch === 'fills' || ch === 'strokes' || ch === 'effects' || ch === 'radii') && (track.properties?.[ch]?.length ?? 0) > 1) {
        warnings.add(`Animated "${ch}" property channel on "${name}" is exported as its initial value in Lottie JSON.`)
      }
    }

    layers.push({
      ddd: 0,
      ind: index + 1,
      ty: 4,
      nm: name,
      sr: 1,
      ks,
      ao: autoOrient,
      shapes: [
        {
          ty: 'gr',
          it: shapeItems,
          nm: `${name} Group`,
          bm: 0,
        },
      ],
      ip: 0,
      op: totalFrames,
      st: 0,
      bm: 0,
    })
  })

  collectMotionTrackWarnings(clip, 'lottie', warnings, exportedLottieTrimNodeIds)

  const lottie: LottieAnimation = {
    v: '5.7.4',
    fr: fps,
    ip: 0,
    op: totalFrames,
    w: width,
    h: height,
    nm: clip.name,
    ddd: 0,
    assets: [],
    ...(fontFamilies.size > 0 ? { fonts: { list: [...fontFamilies.values()] } } : {}),
    layers: [...layers].reverse(),
  }

  return {
    lottie,
    json: JSON.stringify(lottie, null, 2),
    warnings: [...warnings],
  }
}

// ---------------------------------------------------------------------------
// SVG SMIL Animated Export
// ---------------------------------------------------------------------------

export type AnimationSvgSmilExport = {
  svg: string
  warnings: string[]
}

function xmlEscape(text: string): string {
  return xmlSafeText(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function svgPathFromMotionPath(mp: MotionPath): string {
  const pts = mp.points
  if (pts.length < 2) return ''
  const cmds: string[] = [`M ${fmt(pts[0].x)} ${fmt(pts[0].y)}`]
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]
    const b = pts[i + 1]
    const c1x = a.outX ?? a.x
    const c1y = a.outY ?? a.y
    const c2x = b.inX ?? b.x
    const c2y = b.inY ?? b.y
    cmds.push(`C ${fmt(c1x)} ${fmt(c1y)}, ${fmt(c2x)} ${fmt(c2y)}, ${fmt(b.x)} ${fmt(b.y)}`)
  }
  return cmds.join(' ')
}

function svgPathFromCurveCommands(commands: readonly CurveCommand[]): string {
  const out: string[] = []
  for (const cmd of commands) {
    if (cmd === 'close') out.push('Z')
    else if ('move' in cmd) out.push(`M ${fmt(cmd.move[0])} ${fmt(cmd.move[1])}`)
    else if ('line' in cmd) out.push(`L ${fmt(cmd.line[0])} ${fmt(cmd.line[1])}`)
    else if ('quad' in cmd) out.push(`Q ${fmt(cmd.quad[0])} ${fmt(cmd.quad[1])}, ${fmt(cmd.quad[2])} ${fmt(cmd.quad[3])}`)
    else if ('cubic' in cmd) out.push(`C ${fmt(cmd.cubic[0])} ${fmt(cmd.cubic[1])}, ${fmt(cmd.cubic[2])} ${fmt(cmd.cubic[3])}, ${fmt(cmd.cubic[4])} ${fmt(cmd.cubic[5])}`)
  }
  return out.join(' ')
}

function svgPathFromNetwork(network: Network): string {
  return lottieShapesFromNetwork(network, 0, 0)
    .map((shape) => {
      const parts: string[] = [`M ${fmt(shape.v[0][0])} ${fmt(shape.v[0][1])}`]
      const segmentCount = shape.c ? shape.v.length : shape.v.length - 1
      for (let i = 0; i < segmentCount; i++) {
        const next = (i + 1) % shape.v.length
        const a = shape.v[i]
        const b = shape.v[next]
        const out = shape.o[i]
        const incoming = shape.i[next]
        const straight = out[0] === 0 && out[1] === 0 && incoming[0] === 0 && incoming[1] === 0
        if (straight && shape.c && i === segmentCount - 1) continue
        if (!straight) {
          parts.push(
            `C ${fmt(a[0] + out[0])} ${fmt(a[1] + out[1])}, ${fmt(b[0] + incoming[0])} ${fmt(b[1] + incoming[1])}, ${fmt(b[0])} ${fmt(b[1])}`,
          )
        } else {
          parts.push(`L ${fmt(b[0])} ${fmt(b[1])}`)
        }
      }
      if (shape.c) parts.push('Z')
      return parts.join(' ')
    })
    .join(' ')
}

function easingHasOvershoot(easing: Easing): boolean {
  if (easing.kind === 'cubic') {
    return easing.y1 < 0 || easing.y1 > 1 || easing.y2 < 0 || easing.y2 > 1
  }
  if (easing.kind === 'named') {
    const [, y1, , y2] = namedControlPoints(easing.name)
    return y1 < 0 || y1 > 1 || y2 < 0 || y2 > 1
  }
  return false
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return value < 0 ? 0 : 1
  return Math.min(1, Math.max(0, value))
}

function smilSplineForEasing(easing: Easing, reverse = false, warnings?: Set<string>): string {
  let values: [number, number, number, number] | null = null
  if (easing.kind === 'cubic') {
    values = [easing.x1, easing.y1, easing.x2, easing.y2]
  } else if (easing.kind === 'named') {
    values = namedControlPoints(easing.name)
  }
  if (!values) return '0 0 1 1'
  if (reverse) values = [1 - values[2], 1 - values[3], 1 - values[0], 1 - values[1]]
  const raw = values
  const clamped: [number, number, number, number] = [
    clampUnit(raw[0]),
    clampUnit(raw[1]),
    clampUnit(raw[2]),
    clampUnit(raw[3]),
  ]
  if (warnings && clamped.some((v, i) => Math.abs(v - raw[i]) > 1e-9)) {
    warnings.add('SMIL cubic-bezier keySplines are clamped to [0, 1]; overshoot easing is flattened in SVG SMIL export.')
  }
  return clamped.map((v) => fmt(v)).join(' ')
}

function smilTrackStops(track: AnimationTrack, durationMs: number): Array<{ timeMs: number; easing: Easing }> {
  const base = semanticTrackKeyframes(track)
  const source = base.length >= 2 ? base : track.keyframes
  const byTime = new Map<number, Easing>()
  const add = (timeMs: number, easing: Easing, overwrite = false) => {
    const clamped = Math.min(Math.max(Number.isFinite(timeMs) ? timeMs : 0, 0), durationMs)
    if (overwrite || !byTime.has(clamped)) byTime.set(clamped, easing)
  }
  for (const key of source) add(key.timeMs, key.easing, true)
  if (track.properties) {
    for (const channel of ANIMATION_PROPERTY_CHANNELS) {
      const list = track.properties[channel]
      if (!list) continue
      for (const key of list) add(key.timeMs, key.easing)
    }
  }
  const sorted = [...byTime.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([timeMs, easing]) => ({ timeMs, easing }))
  if (!sorted.length) return sorted
  if (durationMs > 0 && sorted.length >= 2) {
    if (sorted[0].timeMs > 0) {
      sorted.unshift({ timeMs: 0, easing: { kind: 'linear' } })
    }
    const last = sorted[sorted.length - 1]
    if (last.timeMs < durationMs) {
      // The final authored keyframe has no outgoing authored segment; the
      // padded tail holds its value, so its easing must not make the whole
      // track discrete/sampled.
      sorted[sorted.length - 1] = { ...last, easing: { kind: 'linear' } }
      sorted.push({ timeMs: durationMs, easing: { kind: 'linear' } })
    }
  }
  // A track's last keyframe easing never controls an outgoing segment.
  sorted[sorted.length - 1] = { ...sorted[sorted.length - 1], easing: { kind: 'linear' } }
  return sorted
}

function svgPathFromMotionPathReversed(mp: MotionPath): string {
  const pts = mp.points
  if (pts.length < 2) return ''
  const cmds: string[] = [`M ${fmt(pts[pts.length - 1].x)} ${fmt(pts[pts.length - 1].y)}`]
  for (let i = pts.length - 1; i > 0; i--) {
    const a = pts[i]
    const b = pts[i - 1]
    const c1x = a.inX ?? a.x
    const c1y = a.inY ?? a.y
    const c2x = b.outX ?? b.x
    const c2y = b.outY ?? b.y
    cmds.push(`C ${fmt(c1x)} ${fmt(c1y)}, ${fmt(c2x)} ${fmt(c2y)}, ${fmt(b.x)} ${fmt(b.y)}`)
  }
  return cmds.join(' ')
}

function transformMotionPath(mp: MotionPath, m: Matrix): MotionPath {
  return {
    ...mp,
    points: mp.points.map((pt) => {
      const p = apply(m, { x: pt.x, y: pt.y })
      const inPt = pt.inX !== undefined && pt.inY !== undefined ? apply(m, { x: pt.inX, y: pt.inY }) : undefined
      const outPt = pt.outX !== undefined && pt.outY !== undefined ? apply(m, { x: pt.outX, y: pt.outY }) : undefined
      return {
        x: p.x,
        y: p.y,
        ...(inPt ? { inX: inPt.x, inY: inPt.y } : {}),
        ...(outPt ? { outX: outPt.x, outY: outPt.y } : {}),
      }
    }),
  }
}

function translateMotionPath(mp: MotionPath, dx: number, dy: number): MotionPath {
  return {
    ...mp,
    points: mp.points.map((pt) => ({
      x: pt.x + dx,
      y: pt.y + dy,
      ...(pt.inX !== undefined && pt.inY !== undefined ? { inX: pt.inX + dx, inY: pt.inY + dy } : {}),
      ...(pt.outX !== undefined && pt.outY !== undefined ? { outX: pt.outX + dx, outY: pt.outY + dy } : {}),
    })),
  }
}

/**
 * Emits a self-contained animated `<svg>` using SVG SMIL `<animate>`,
 * `<animateTransform>`, and `<animateMotion>` for position, scale, rotation,
 * opacity, and solid fill color.
 */
export function exportAnimationSvgSmil(doc: DesignDocument, clip: AnimationClip): AnimationSvgSmilExport {
  const warnings = new Set<string>()
  const parents = allParents(doc)
  const trackByNode = new Map(clip.tracks.map((t) => [t.nodeId, t]))
  const ancestorNodeIds = (nodeId: string): string[] => {
    const chain: string[] = []
    const seen = new Set<string>([nodeId])
    let cur = parents.get(nodeId)
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      if (doc.nodes[cur]) chain.push(cur)
      cur = parents.get(cur)
    }
    return chain.reverse()
  }
  const parentWorldMatrixAt = (nodeId: string, timeMs: number): Matrix => {
    let acc: Matrix = [1, 0, 0, 1, 0, 0]
    for (const ancId of ancestorNodeIds(nodeId)) {
      const ancTrack = trackByNode.get(ancId)
      const local = ancTrack ? sampleTrackPose(ancTrack, timeMs).transform : doc.nodes[ancId]?.transform
      if (local) acc = multiply(acc, local)
    }
    return acc
  }
  const worldMatrixAt = (track: AnimationTrack, timeMs: number, localTransform: Matrix): Matrix =>
    multiply(parentWorldMatrixAt(track.nodeId, timeMs), localTransform)

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const expandWorldBox = (world: Matrix, width: number, height: number) => {
    for (const corner of boxPoints({ x: 0, y: 0, width, height })) {
      const pt = apply(world, corner)
      minX = Math.min(minX, pt.x)
      minY = Math.min(minY, pt.y)
      maxX = Math.max(maxX, pt.x)
      maxY = Math.max(maxY, pt.y)
    }
  }
  for (const track of clip.tracks) {
    for (const kf of track.keyframes) {
      expandWorldBox(worldMatrixAt(track, kf.timeMs, kf.value.transform), kf.value.width, kf.value.height)
    }
    if (track.motionPath && validateMotionPath(track.motionPath)) {
      const initial = sampleTrackPose(track, 0)
      const worldPath = transformMotionPath(track.motionPath, parentWorldMatrixAt(track.nodeId, 0))
      for (const pt of worldPath.points) {
        minX = Math.min(minX, pt.x)
        minY = Math.min(minY, pt.y)
        maxX = Math.max(maxX, pt.x + initial.width)
        maxY = Math.max(maxY, pt.y + initial.height)
      }
    }
  }
  const vx = Number.isFinite(minX) ? Math.min(0, Math.floor(minX)) : 0
  const vy = Number.isFinite(minY) ? Math.min(0, Math.floor(minY)) : 0
  const vw = Number.isFinite(maxX) && maxX > vx ? Math.max(1, Math.ceil(maxX - vx)) : 800
  const vh = Number.isFinite(maxY) && maxY > vy ? Math.max(1, Math.ceil(maxY - vy)) : 600
  const alternate = clip.repeat === 'alternate'
  const clipDurationMs = Number.isFinite(clip.durationMs) && clip.durationMs >= 0 ? clip.durationMs : 0
  const clipDelayMs = Number.isFinite(clip.delayMs) && clip.delayMs >= 0 ? clip.delayMs : 0
  const dur = `${fmt((Math.max(1, clipDurationMs) * (alternate ? 2 : 1)) / 1000, 3)}s`
  const begin = clipDelayMs > 0 ? ` begin="${fmt(clipDelayMs / 1000, 3)}s"` : ''
  const repeatCount = clip.repeat === 'once' ? '1' : 'indefinite'
  if (clip.repeat === 'alternate') {
    warnings.add('SMIL alternate ping-pong repeats by concatenating mirrored keyframes.')
  }

  const elements: string[] = []
  const usedIds = new Set<string>()
  const safeSmilColor = (raw: string): string => {
    const trimmed = raw.trim()
    if (trimmed === 'none') return 'none'
    if (parseHexColor(trimmed)) return trimmed
    const normalized = cssRgbaColor(trimmed, 1)
    if (normalized) return normalized
    if (/^[a-z]{3,20}$/i.test(trimmed)) return trimmed.toLowerCase()
    warnings.add('Unsupported or invalid SMIL color value was replaced with none.')
    return 'none'
  }
  clip.tracks.forEach((track, idx) => {
    const node = doc.nodes[track.nodeId]
    const name = node?.name || `Layer ${idx + 1}`
    const initial = sampleTrackPose(track, 0)
    const initialWorld = worldMatrixAt(track, 0, initial.transform)
    const initialDecomp = decomposeTransform2d(initialWorld)
    const stops = smilTrackStops(track, clipDurationMs)
    const easingStops = stops.slice(0, -1)
    const hasSpring = easingStops.some((k) => k.easing.kind === 'spring')
    const hasOvershoot = easingStops.some((k) => easingHasOvershoot(k.easing))
    const hasHold = easingStops.some((k) => k.easing.kind === 'hold')
    if (hasSpring) warnings.add(`Spring easing on "${name}" is sampled into dense linear SMIL keyframes.`)
    if (hasOvershoot) warnings.add(`Overshoot easing on "${name}" is sampled into dense linear SMIL keyframes because SMIL keySplines restrict control points to [0, 1].`)
    const mixedHold = hasHold && easingStops.some(k => k.easing.kind !== 'hold')
    if (mixedHold) warnings.add('Mixed hold segments are sampled with a short step at the transition in SMIL.')
    const stopFracs = stops.map((k) => (clipDurationMs > 0 ? Math.min(1, Math.max(0, k.timeMs / clipDurationMs)) : 0))
    const animatedAncestors = ancestorNodeIds(track.nodeId).filter((ancId) => trackByNode.has(ancId))
    const denseSampling = hasSpring || hasOvershoot || mixedHold || animatedAncestors.length > 0
    const mergedStopFracs = animatedAncestors.length > 0 && clipDurationMs > 0
      ? [...new Set([
          ...stopFracs,
          ...animatedAncestors.flatMap((ancId) => {
            const ancTrack = trackByNode.get(ancId)
            return ancTrack ? smilTrackStops(ancTrack, clipDurationMs).map((k) => Math.min(1, Math.max(0, k.timeMs / clipDurationMs))) : []
          }),
        ])].sort((a, b) => a - b)
      : stopFracs
    if (denseSampling) for (let i=0;i<easingStops.length;i++) {
      if (easingStops[i].easing.kind === 'hold' && stopFracs[i+1] - stopFracs[i] > .0002)
        mergedStopFracs.push(stopFracs[i+1] - .0002)
    }
    const baseFracs = denseSampling
      ? [...new Set([...Array.from({ length: 25 }, (_, i) => i / 24), ...mergedStopFracs])].sort((a, b) => a - b)
      : mergedStopFracs
    const hasMirror = alternate && baseFracs.length >= 2
    const sourceFracs = hasMirror
      ? [...baseFracs, ...baseFracs.slice(0, -1).reverse()]
      : baseFracs
    const sampleFracs = hasMirror
      ? [...baseFracs.map((f) => f / 2), ...baseFracs.slice(0, -1).reverse().map((f) => 1 - f / 2)]
      : baseFracs
    const keyTimesAttr = sampleFracs.map((f) => fmt(f, 4)).join(';')
    const canSpline = !denseSampling && animatedAncestors.length === 0
    const calcMode = !canSpline ? 'linear' : hasHold ? 'discrete' : easingStops.some((k) => k.easing.kind === 'cubic' || k.easing.kind === 'named') ? 'spline' : 'linear'
    const forwardSplines = calcMode === 'spline'
      ? easingStops.map((k) => smilSplineForEasing(k.easing, false, warnings))
      : []
    const reverseSplines = calcMode === 'spline'
      ? easingStops.slice().reverse().map((k) => smilSplineForEasing(k.easing, true, warnings))
      : []
    const keySplinesAttr = calcMode === 'spline'
      ? ` keySplines="${(hasMirror ? [...forwardSplines, ...reverseSplines] : forwardSplines).join(';')}"`
      : ''

    const sampledPoses = sourceFracs.map((f) => sampleTrackPose(track, f * clipDurationMs))
    const decomp = sampledPoses.map((p, i) =>
      decomposeTransform2d(worldMatrixAt(track, sourceFracs[i] * clipDurationMs, p.transform)),
    )
    const ancTracks = animatedAncestors.flatMap((ancId) => {
      const ancTrack = trackByNode.get(ancId)
      return ancTrack ? [ancTrack] : []
    })
    const opacities = sampledPoses.map((p,i) => ancTracks.reduce(
      (alpha,anc) => alpha * sampleTrackPose(anc,sourceFracs[i] * clipDurationMs).opacity,p.opacity))
    const sumUnwrappedRot = (timeMs: number) =>
      unwrappedTrackRotationAt(track, timeMs) + ancTracks.reduce((acc, anc) => acc + unwrappedTrackRotationAt(anc, timeMs), 0)
    const rotBaseOffset = initialDecomp.rotationDeg - sumUnwrappedRot(0)
    const rotDegs = sourceFracs.map((f) => rotBaseOffset + sumUnwrappedRot(f * clipDurationMs))

    const solidFill = (p: Pose) => {
      const f = [...p.fills].reverse().find((item) => item.visible && item.kind === 'solid')
      if (!f) return { color: 'none', opacity: 1 }
      const op = Number.isFinite(f.opacity) ? Math.min(1, Math.max(0, f.opacity)) : 1
      return { color: safeSmilColor(f.color), opacity: op }
    }
    const solidStroke = (p: Pose) => {
      const s = [...p.strokes].reverse().find((item) => item.visible && item.paint.visible && item.paint.kind === 'solid')
      if (!s) return null
      const op = Number.isFinite(s.paint.opacity) ? Math.min(1, Math.max(0, s.paint.opacity)) : 1
      return { color: safeSmilColor(s.paint.color), width: s.width, opacity: op, stroke: s }
    }
    collectSmilPaintWarnings(name, initial.fills, initial.strokes, warnings)
    const initialFill = solidFill(initial)
    const initialStroke = solidStroke(initial)
    if (sampledPoses.some(poseHasActiveSpatial3d)) {
      warnings.add(`3D spatial transform on "${name}" is not representable in 2D SVG SMIL export and was omitted.`)
    }
    if (sampledPoses.some((p) => p.effects.some((e) => e.visible))) {
      warnings.add(`Layer effects on "${name}" (shadows/blurs/glass) are omitted from SVG SMIL export.`)
    }
    if (sampledPoses.length >= 2 && sampledPoses.some((p) => p.radii.some((r, ri) => Math.abs(r - initial.radii[ri]) > 1e-3))) {
      warnings.add(`Animated corner radii on "${name}" are exported as their initial value in SVG SMIL export.`)
    }

    const anims: string[] = []
    let fillOpacityAnimates = false
    let strokeOpacityAnimates = false
    const motionPathValid = Boolean(track.motionPath && validateMotionPath(track.motionPath))
    const autoRotateAlongPath = motionPathValid && Boolean(track.motionPath?.orientToPath)
    const baseTransformParts: string[] = []
    if (motionPathValid && track.motionPath) {
      const worldPath = transformMotionPath(track.motionPath, parentWorldMatrixAt(track.nodeId, 0))
      const startPt = worldPath.points[0]
      const emitPath = clipDelayMs > 0
        ? translateMotionPath(worldPath, -startPt.x, -startPt.y)
        : worldPath
      if (clipDelayMs > 0 && (Math.abs(startPt.x) > 1e-3 || Math.abs(startPt.y) > 1e-3)) {
        baseTransformParts.push(`translate(${fmt(startPt.x)} ${fmt(startPt.y)})`)
      }
      if (Math.abs(initialDecomp.rotationDeg)>1e-3) baseTransformParts.push(`rotate(${fmt(initialDecomp.rotationDeg)} 0 0)`)
      if (Math.abs(initialDecomp.sx-1)>1e-3 || Math.abs(initialDecomp.sy-1)>1e-3)
        baseTransformParts.push(`scale(${fmt(initialDecomp.sx)} ${fmt(initialDecomp.sy)})`)
      const forward = svgPathFromMotionPath(emitPath)
      const d = alternate ? `${forward} ${svgPathFromMotionPathReversed(emitPath)}` : forward
      const rot = track.motionPath.orientToPath ? ' rotate="auto"' : ''
      anims.push(`    <animateMotion dur="${dur}"${begin} repeatCount="${repeatCount}" fill="freeze" path="${xmlEscape(d)}"${rot} />`)
    } else {
      if (Math.abs(initialDecomp.tx) > 1e-3 || Math.abs(initialDecomp.ty) > 1e-3) {
        baseTransformParts.push(`translate(${fmt(initialDecomp.tx)} ${fmt(initialDecomp.ty)})`)
      }
      if (Math.abs(initialDecomp.rotationDeg) > 1e-3) {
        baseTransformParts.push(`rotate(${fmt(initialDecomp.rotationDeg)} 0 0)`)
      }
      if (Math.abs(initialDecomp.sx - 1) > 1e-3 || Math.abs(initialDecomp.sy - 1) > 1e-3) {
        baseTransformParts.push(`scale(${fmt(initialDecomp.sx)} ${fmt(initialDecomp.sy)})`)
      }
      if (sampledPoses.length >= 2) {
        const txValues = decomp.map((d) => `${fmt(d.tx)} ${fmt(d.ty)}`).join(';')
        // Replace the static initial base transform once playback begins so
        // pre-delay frames hold the initial pose without doubling translation.
        anims.push(
          `    <animateTransform attributeName="transform" type="translate" additive="replace" dur="${dur}"${begin} repeatCount="${repeatCount}" fill="freeze" calcMode="${calcMode}" keyTimes="${keyTimesAttr}"${keySplinesAttr} values="${txValues}" />`,
        )
      }
    }

    if (sampledPoses.length >= 2) {
      const rotValues = rotDegs.map((deg) => `${fmt(deg)} 0 0`).join(';')
      if (!autoRotateAlongPath && rotDegs.some((deg) => Math.abs(deg - rotDegs[0]) > 1e-3 || Math.abs(deg) > 1e-3)) {
        anims.push(
          `    <animateTransform attributeName="transform" type="rotate" additive="sum" dur="${dur}"${begin} repeatCount="${repeatCount}" fill="freeze" calcMode="${calcMode}" keyTimes="${keyTimesAttr}"${keySplinesAttr} values="${rotValues}" />`,
        )
      }
      const scaleValues = sampledPoses.map((p, i) => {
        const sx = (p.width / Math.max(0.01, initial.width)) * decomp[i].sx
        const sy = (p.height / Math.max(0.01, initial.height)) * decomp[i].sy
        return `${fmt(sx)} ${fmt(sy)}`
      }).join(';')
      if (sampledPoses.some((p, i) => Math.abs(p.width - initial.width) > 1e-2 || Math.abs(p.height - initial.height) > 1e-2 || Math.abs(decomp[i].sx - 1) > 1e-3 || Math.abs(decomp[i].sy - 1) > 1e-3)) {
        anims.push(
          `    <animateTransform attributeName="transform" type="scale" additive="sum" dur="${dur}"${begin} repeatCount="${repeatCount}" fill="freeze" calcMode="${calcMode}" keyTimes="${keyTimesAttr}"${keySplinesAttr} values="${scaleValues}" />`,
        )
      }
      const opValues = opacities.map(alpha => fmt(alpha)).join(';')
      if (opacities.some(alpha => Math.abs(alpha - opacities[0]) > 1e-3)) {
        anims.push(
          `    <animate attributeName="opacity" dur="${dur}"${begin} repeatCount="${repeatCount}" fill="freeze" calcMode="${calcMode}" keyTimes="${keyTimesAttr}"${keySplinesAttr} values="${opValues}" />`,
        )
      }
      const fillSamples = sampledPoses.map(solidFill)
      const fills = fillSamples.map((s) => s.color)
      if (fills.some((c) => c !== fills[0])) {
        anims.push(
          `    <animate attributeName="fill" dur="${dur}"${begin} repeatCount="${repeatCount}" fill="freeze" calcMode="${calcMode}" keyTimes="${keyTimesAttr}"${keySplinesAttr} values="${fills.map(xmlEscape).join(';')}" />`,
        )
      }
      const fillOpacities = fillSamples.map((s) => s.opacity)
      if (initial.kind !== 'line' && fillSamples.some((s) => s.color !== 'none') && fillOpacities.some((v) => Math.abs(v - fillOpacities[0]) > 1e-3)) {
        fillOpacityAnimates = true
        anims.push(
          `    <animate attributeName="fill-opacity" dur="${dur}"${begin} repeatCount="${repeatCount}" fill="freeze" calcMode="${calcMode}" keyTimes="${keyTimesAttr}"${keySplinesAttr} values="${fillOpacities.map((v) => fmt(v)).join(';')}" />`,
        )
      }
      const strokeSamples = sampledPoses.map(solidStroke)
      if (strokeSamples.some((s) => s !== null)) {
        const strokeColors = strokeSamples.map((s) => s?.color ?? 'none')
        if (strokeColors.some((c) => c !== strokeColors[0])) {
          anims.push(
            `    <animate attributeName="stroke" dur="${dur}"${begin} repeatCount="${repeatCount}" fill="freeze" calcMode="${calcMode}" keyTimes="${keyTimesAttr}"${keySplinesAttr} values="${strokeColors.map(xmlEscape).join(';')}" />`,
          )
        }
        const strokeOpacities = strokeSamples.map((s) => s?.opacity ?? 0)
        if (strokeOpacities.some((v) => Math.abs(v - strokeOpacities[0]) > 1e-3)) {
          strokeOpacityAnimates = true
          anims.push(
            `    <animate attributeName="stroke-opacity" dur="${dur}"${begin} repeatCount="${repeatCount}" fill="freeze" calcMode="${calcMode}" keyTimes="${keyTimesAttr}"${keySplinesAttr} values="${strokeOpacities.map((v) => fmt(v)).join(';')}" />`,
          )
        }
        const strokeWidths = strokeSamples.map((s) => s?.width ?? 0)
        if (strokeWidths.some((w) => Math.abs(w - strokeWidths[0]) > 1e-3)) {
          anims.push(
            `    <animate attributeName="stroke-width" dur="${dur}"${begin} repeatCount="${repeatCount}" fill="freeze" calcMode="${calcMode}" keyTimes="${keyTimesAttr}"${keySplinesAttr} values="${strokeWidths.map((w) => fmt(w)).join(';')}" />`,
          )
        }
      }
    }

    const baseFill = xmlEscape(initialFill.color)
    const fillOpacityAttr =
      initial.kind !== 'line' && initialFill.color !== 'none' && (initialFill.opacity < 0.9999 || fillOpacityAnimates)
        ? ` fill-opacity="${fmt(initialFill.opacity)}"`
        : ''
    const strokeOpacityAttr =
      initialStroke && (initialStroke.opacity < 0.9999 || strokeOpacityAnimates)
        ? ` stroke-opacity="${fmt(initialStroke.opacity)}"`
        : ''
    const strokeAttrs = (() => {
      if (!initialStroke) return ''
      const info = initialStroke.stroke
      const parts = [
        ` stroke="${xmlEscape(initialStroke.color)}"`,
        ` stroke-width="${fmt(initialStroke.width)}"`,
      ]
      if (strokeOpacityAttr) parts.push(strokeOpacityAttr)
      if (info.cap) parts.push(` stroke-linecap="${xmlEscape(info.cap)}"`)
      if (info.join) parts.push(` stroke-linejoin="${xmlEscape(info.join)}"`)
      if (info.miterLimit !== undefined && info.join === 'miter' && Math.abs(info.miterLimit - 4) > 1e-4) {
        parts.push(` stroke-miterlimit="${fmt(info.miterLimit)}"`)
      }
      const dash = info.dash?.trim()
      if (dash) parts.push(` stroke-dasharray="${xmlEscape(dash)}"`)
      if (info.dashOffset !== undefined && Number.isFinite(info.dashOffset) && Math.abs(info.dashOffset) > 1e-6) {
        parts.push(` stroke-dashoffset="${fmt(info.dashOffset)}"`)
      }
      return parts.join('')
    })()
    const baseOpacity = fmt(opacities[0] ?? initial.opacity)
    const shapeAnims = anims.length ? `${anims.join('\n')}\n` : ''
    const baseId = safeIdent(name, `layer-${idx + 1}`)
    let uniqueId = baseId
    for (let n = 2; usedIds.has(uniqueId); n++) uniqueId = `${baseId}-${n}`
    usedIds.add(uniqueId)
    const idAttr = `id="${xmlEscape(uniqueId)}"`
    const baseTransformAttr = baseTransformParts.length ? ` transform="${baseTransformParts.join(' ')}"` : ''

    if (initial.kind === 'ellipse') {
      const initialArc = initial.arc ?? node?.arc
      if (hasNonTrivialArc(initialArc)) {
        const arcCorner = initial.cornerRadius ?? node?.cornerRadius ?? 0
        if (arcCorner > 1e-6) {
          warnings.add(`Arc corner radius on "${name}" is approximated without corner fillets in SVG SMIL export.`)
        }
        const d = svgPathFromCurveCommands(ellipseArcCurveCommands(initial.width, initial.height, initialArc))
        const fillRuleAttr = isFullDonutArc(initialArc) ? ' fill-rule="evenodd"' : ''
        elements.push(
          `  <g ${idAttr}${baseTransformAttr} opacity="${baseOpacity}" fill="${baseFill}"${fillOpacityAttr}${strokeAttrs}>\n` +
          `    <path d="${xmlEscape(d)}"${fillRuleAttr} />\n` +
          `${shapeAnims}  </g>`,
        )
      } else {
        elements.push(
          `  <g ${idAttr}${baseTransformAttr} opacity="${baseOpacity}" fill="${baseFill}"${fillOpacityAttr}${strokeAttrs}>\n` +
          `    <ellipse cx="${fmt(initial.width * 0.5)}" cy="${fmt(initial.height * 0.5)}" rx="${fmt(initial.width * 0.5)}" ry="${fmt(initial.height * 0.5)}" />\n` +
          `${shapeAnims}  </g>`,
        )
      }
    } else if (initial.kind === 'text') {
      const textEl = renderSmilTextElement(node, initial, doc, fmt, xmlEscape)
      elements.push(
        `  <g ${idAttr}${baseTransformAttr} opacity="${baseOpacity}" fill="${baseFill}"${fillOpacityAttr}${strokeAttrs}>\n` +
        `    ${textEl}\n` +
        `${shapeAnims}  </g>`,
      )
    } else {
      const geom = initial.vectorGeometry ?? node?.vectorGeometry
      const net = initial.network ?? node?.network
      const geomCommands = geom ? (geom.fill.length > 0 ? geom.fill : (geom.stroke ?? [])) : []
      if (geomCommands.length > 0) {
        const d = svgPathFromCurveCommands(geomCommands)
        elements.push(
          `  <g ${idAttr}${baseTransformAttr} opacity="${baseOpacity}" fill="${baseFill}"${fillOpacityAttr}${strokeAttrs}>\n` +
          `    <path d="${xmlEscape(d)}" />\n` +
          `${shapeAnims}  </g>`,
        )
      } else if (net && net.edges.length > 0) {
        const d = svgPathFromNetwork(net)
        elements.push(
          `  <g ${idAttr}${baseTransformAttr} opacity="${baseOpacity}" fill="${baseFill}"${fillOpacityAttr}${strokeAttrs}>\n` +
          `    <path d="${xmlEscape(d)}" />\n` +
          `${shapeAnims}  </g>`,
        )
      } else if (initial.kind === 'star' || initial.kind === 'polygon') {
        const poly = regularShapeCornerCommands(
          initial.kind,
          initial.width,
          initial.height,
          node?.points,
          node?.innerRadius,
          initial.cornerRadius ?? node?.cornerRadius ?? 0,
          initial.smoothing,
          regularShapePoints,
        )
        const geomTag = poly.hasCorner
          ? `<path d="${xmlEscape(svgPathFromCurveCommands(poly.commands))}" />`
          : `<polygon points="${poly.points.map((pt) => `${fmt(pt.x)},${fmt(pt.y)}`).join(' ')}" />`
        elements.push(
          `  <g ${idAttr}${baseTransformAttr} opacity="${baseOpacity}" fill="${baseFill}"${fillOpacityAttr}${strokeAttrs}>\n` +
          `    ${geomTag}\n` +
          `${shapeAnims}  </g>`,
        )
      } else if (initial.kind === 'line') {
        elements.push(
          `  <g ${idAttr}${baseTransformAttr} opacity="${baseOpacity}" fill="none"${strokeAttrs}>\n` +
          `    <line x1="0" y1="0" x2="${fmt(initial.width)}" y2="${fmt(initial.height)}" />\n` +
          `${shapeAnims}  </g>`,
        )
      } else {
        const clamped = clampedRectRadii(initial.width, initial.height, initial.radii)
        if (!hasUniformRadii(clamped)) {
          const d = svgPathFromCurveCommands(roundedRectCurveCommands(initial.width, initial.height, clamped))
          elements.push(
            `  <g ${idAttr}${baseTransformAttr} opacity="${baseOpacity}" fill="${baseFill}"${fillOpacityAttr}${strokeAttrs}>\n` +
            `    <path d="${xmlEscape(d)}" />\n` +
            `${shapeAnims}  </g>`,
          )
        } else {
          const rx = clamped[0] > 0 ? ` rx="${fmt(clamped[0])}"` : ''
          elements.push(
            `  <g ${idAttr}${baseTransformAttr} opacity="${baseOpacity}" fill="${baseFill}"${fillOpacityAttr}${strokeAttrs}>\n` +
            `    <rect x="0" y="0" width="${fmt(initial.width)}" height="${fmt(initial.height)}"${rx} />\n` +
            `${shapeAnims}  </g>`,
          )
        }
      }
    }
  })

  collectMotionTrackWarnings(clip, 'smil', warnings)
  const svg =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}" height="${vh}">\n` +
    `  <title>${xmlEscape(clip.name)}</title>\n` +
    `${elements.join('\n')}\n` +
    `</svg>\n`

  return { svg, warnings: [...warnings] }
}

// ---------------------------------------------------------------------------
// PNG / APNG Binary Codec (Full 32-bit RGBA + CRC32 + fflate zlib)
// ---------------------------------------------------------------------------


function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0
  for (const p of parts) total += p.byteLength
  const out = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.byteLength
  }
  return out
}

function writePngUint32(out: Uint8Array, offset: number, value: number): void {
  out[offset] = (value >>> 24) & 0xff
  out[offset + 1] = (value >>> 16) & 0xff
  out[offset + 2] = (value >>> 8) & 0xff
  out[offset + 3] = value & 0xff
}

function writePngUint16(out: Uint8Array, offset: number, value: number): void {
  out[offset] = (value >>> 8) & 0xff
  out[offset + 1] = value & 0xff
}

/** Writes the length and type of a PNG chunk and returns the start of its data. */
function beginPngChunk(out: Uint8Array, offset: number, type: string, dataLength: number): number {
  writePngUint32(out, offset, dataLength)
  out[offset + 4] = type.charCodeAt(0)
  out[offset + 5] = type.charCodeAt(1)
  out[offset + 6] = type.charCodeAt(2)
  out[offset + 7] = type.charCodeAt(3)
  return offset + 8
}

/** Computes the chunk CRC over the contiguous type+data bytes already in `out`. */
function endPngChunk(out: Uint8Array, offset: number, dataLength: number): number {
  const dataEnd = offset + 8 + dataLength
  writePngUint32(out, dataEnd, crc32(out.subarray(offset + 4, dataEnd)))
  return dataEnd + 4
}

function compressRgbaScanlines(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 4
  const raw = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  }
  return zlibSync(raw, { level: 6 })
}

/** Encodes a single 32-bit RGBA buffer into a valid PNG byte array. */
export function encodePngFromRgba(rgba: Uint8Array, width: number, height: number): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 4096 || height > 4096) {
    throw new Error('Invalid PNG dimensions')
  }
  if (rgba.byteLength !== width * height * 4) {
    throw new Error('RGBA buffer length does not match PNG dimensions')
  }
  const idat = compressRgbaScanlines(rgba, width, height)
  const out = new Uint8Array(PNG_SIG.byteLength + 25 + 12 + idat.byteLength + 12)
  out.set(PNG_SIG, 0)
  let offset = PNG_SIG.byteLength
  let dataStart = beginPngChunk(out, offset, 'IHDR', 13)
  writePngUint32(out, dataStart, width)
  writePngUint32(out, dataStart + 4, height)
  out[dataStart + 8] = 8
  out[dataStart + 9] = 6
  offset = endPngChunk(out, offset, 13)
  dataStart = beginPngChunk(out, offset, 'IDAT', idat.byteLength)
  out.set(idat, dataStart)
  offset = endPngChunk(out, offset, idat.byteLength)
  beginPngChunk(out, offset, 'IEND', 0)
  endPngChunk(out, offset, 0)
  return out
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

/** Decodes a standard 8-bit non-interlaced RGB or RGBA PNG into raw RGBA bytes. */
export function decodePngRgba(png: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  const {width,height,colorType,idatChunks} = readAnimationPng(png)
  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp
  const inflated = unzlibSync(idatChunks.length === 1 ? idatChunks[0] : concatBytes(idatChunks))
  if (inflated.byteLength < height * (stride + 1)) throw new Error('Truncated PNG scanlines')

  const recon = new Uint8Array(height * stride)
  for (let y = 0; y < height; y++) {
    const rowIn = y * (stride + 1)
    const filter = inflated[rowIn]
    const rowOut = y * stride
    for (let x = 0; x < stride; x++) {
      const raw = inflated[rowIn + 1 + x]
      const left = x >= bpp ? recon[rowOut + x - bpp] : 0
      const up = y > 0 ? recon[rowOut - stride + x] : 0
      const upLeft = x >= bpp && y > 0 ? recon[rowOut - stride + x - bpp] : 0
      let val = raw
      if (filter === 1) val = (raw + left) & 0xff
      else if (filter === 2) val = (raw + up) & 0xff
      else if (filter === 3) val = (raw + ((left + up) >> 1)) & 0xff
      else if (filter === 4) val = (raw + paethPredictor(left, up, upLeft)) & 0xff
      else if (filter !== 0) throw new Error(`Unsupported PNG filter ${filter}`)
      recon[rowOut + x] = val
    }
  }
  if (bpp === 4) return { width, height, rgba: recon }
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0, j = 0; i < recon.byteLength; i += 3, j += 4) {
    rgba[j] = recon[i]
    rgba[j + 1] = recon[i + 1]
    rgba[j + 2] = recon[i + 2]
    rgba[j + 3] = 255
  }
  return { width, height, rgba }
}

export type RasterAnimationFrame = {
  rgba: Uint8Array
  delayMs: number
}

/**
 * Pure offline spec-compliant APNG encoder (`IHDR` + `acTL` + `fcTL` + `IDAT`/`fdAT` + `IEND`)
 * preserving full 32-bit RGBA alpha with zero external dependencies beyond `fflate`.
 */
export function encodeAnimatedPng(input: {
  width: number
  height: number
  frames: readonly RasterAnimationFrame[]
  plays?: number
}): Uint8Array {
  const { width, height, frames } = input
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 4096 || height > 4096) {
    throw new Error('Invalid APNG dimensions')
  }
  if (!frames.length || frames.length > 1800) {
    throw new Error('APNG frame count must be between 1 and 1800')
  }
  const expectedLen = width * height * 4
  const rawPlays = input.plays ?? 0
  if (!Number.isInteger(rawPlays) || rawPlays < 0 || rawPlays > 0x7fffffff) {
    throw new Error('Invalid APNG play count')
  }
  const plays = rawPlays

  const delayNums = new Int32Array(frames.length)
  let totalLength = PNG_SIG.byteLength + 25 + 20 + 12
  for (let index = 0; index < frames.length; index++) {
    const frame = frames[index]
    if (frame.rgba.byteLength !== expectedLen) {
      throw new Error(`APNG frame ${index + 1} byte length mismatch`)
    }
    delayNums[index] = Math.max(1, Math.min(65535, Math.round(Number.isFinite(frame.delayMs) ? frame.delayMs : 42)))
  }
  const compressedFrames: Uint8Array[] = []
  for (let index = 0; index < frames.length; index++) {
    const compressed = compressRgbaScanlines(frames[index].rgba, width, height)
    compressedFrames.push(compressed)
    totalLength += 38 + (index === 0 ? 12 + compressed.byteLength : 16 + compressed.byteLength)
  }
  const out = new Uint8Array(totalLength)
  out.set(PNG_SIG, 0)
  let offset = PNG_SIG.byteLength
  let dataStart = beginPngChunk(out, offset, 'IHDR', 13)
  writePngUint32(out, dataStart, width)
  writePngUint32(out, dataStart + 4, height)
  out[dataStart + 8] = 8
  out[dataStart + 9] = 6
  offset = endPngChunk(out, offset, 13)
  dataStart = beginPngChunk(out, offset, 'acTL', 8)
  writePngUint32(out, dataStart, frames.length)
  writePngUint32(out, dataStart + 4, plays)
  offset = endPngChunk(out, offset, 8)

  let seq = 0
  for (let index = 0; index < frames.length; index++) {
    dataStart = beginPngChunk(out, offset, 'fcTL', 26)
    writePngUint32(out, dataStart, seq++)
    writePngUint32(out, dataStart + 4, width)
    writePngUint32(out, dataStart + 8, height)
    // x_offset, y_offset remain zero.
    writePngUint16(out, dataStart + 20, delayNums[index])
    writePngUint16(out, dataStart + 22, 1000)
    out[dataStart + 24] = 1 // dispose_op=1 (BACKGROUND)
    out[dataStart + 25] = 0 // blend_op=0 (SOURCE)
    offset = endPngChunk(out, offset, 26)
    const compressed = compressedFrames[index]
    if (index === 0) {
      dataStart = beginPngChunk(out, offset, 'IDAT', compressed.byteLength)
      out.set(compressed, dataStart)
      offset = endPngChunk(out, offset, compressed.byteLength)
    } else {
      dataStart = beginPngChunk(out, offset, 'fdAT', 4 + compressed.byteLength)
      writePngUint32(out, dataStart, seq++)
      out.set(compressed, dataStart + 4)
      offset = endPngChunk(out, offset, 4 + compressed.byteLength)
    }
  }
  beginPngChunk(out, offset, 'IEND', 0)
  endPngChunk(out, offset, 0)
  return out
}

// ---------------------------------------------------------------------------
// Pure Offline Animated GIF (GIF89a) Encoder (Median-Cut 256-Color + LZW)
// ---------------------------------------------------------------------------

function quantizeRgbaPalette(frames: readonly RasterAnimationFrame[]): {
  palette: Uint8Array
  hasTransparency: boolean
} {
  // Collect deterministic subsampled opaque RGB histogram (5-bit per channel bucket -> 32768 max bins).
  const counts = new Uint32Array(32768)
  const rSum = new Float64Array(32768)
  const gSum = new Float64Array(32768)
  const bSum = new Float64Array(32768)
  let hasTransparency = false

  let totalPixels = 0
  for (const f of frames) totalPixels += f.rgba.byteLength >> 2
  const stride = Math.max(1, Math.floor(totalPixels / 65536))

  let cursor = 0
  for (const f of frames) {
    const buf = f.rgba
    for (let i = 0; i < buf.byteLength; i += 4) {
      if (buf[i + 3] < 128) {
        hasTransparency = true
        continue
      }
      if ((cursor++ % stride) !== 0) continue
      const r = buf[i]
      const g = buf[i + 1]
      const b = buf[i + 2]
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
      counts[key] += 1
      rSum[key] += r
      gSum[key] += g
      bSum[key] += b
    }
  }

  type BucketEntry = { r: number; g: number; b: number; w: number }
  const entries: BucketEntry[] = []
  for (let key = 0; key < 32768; key++) {
    const w = counts[key]
    if (!w) continue
    entries.push({ r: rSum[key] / w, g: gSum[key] / w, b: bSum[key] / w, w })
  }

  const maxColors = hasTransparency ? 255 : 256
  type Box = { items: BucketEntry[]; weight: number; span: number; axis: 'r' | 'g' | 'b' }
  const makeBox = (items: BucketEntry[]): Box => {
    let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0, weight = 0
    for (const e of items) {
      if (e.r < minR) minR = e.r
      if (e.r > maxR) maxR = e.r
      if (e.g < minG) minG = e.g
      if (e.g > maxG) maxG = e.g
      if (e.b < minB) minB = e.b
      if (e.b > maxB) maxB = e.b
      weight += e.w
    }
    const dr = maxR - minR
    const dg = maxG - minG
    const db = maxB - minB
    const axis = dg >= dr && dg >= db ? 'g' : dr >= db ? 'r' : 'b'
    return { items, weight, span: Math.max(dr, dg, db), axis }
  }

  const boxes: Box[] = entries.length ? [makeBox(entries)] : []
  while (boxes.length < maxColors) {
    let splitIdx = -1
    let bestScore = -1
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i]
      if (box.items.length < 2 || box.span <= 0) continue
      const score = box.span * Math.log2(box.weight + 1)
      if (score > bestScore) {
        bestScore = score
        splitIdx = i
      }
    }
    if (splitIdx === -1) break
    const box = boxes.splice(splitIdx, 1)[0]
    const axis = box.axis
    box.items.sort((a, b) => a[axis] - b[axis] || a.r - b.r || a.g - b.g || a.b - b.b)
    let half = box.weight * 0.5
    let cut = 1
    let acc = box.items[0].w
    while (cut < box.items.length - 1 && acc < half) {
      acc += box.items[cut].w
      cut++
    }
    boxes.push(makeBox(box.items.slice(0, cut)), makeBox(box.items.slice(cut)))
  }

  const palette = new Uint8Array(256 * 3)
  boxes.forEach((box, idx) => {
    let rw = 0, gw = 0, bw = 0, tw = 0
    for (const e of box.items) {
      rw += e.r * e.w
      gw += e.g * e.w
      bw += e.b * e.w
      tw += e.w
    }
    palette[idx * 3] = Math.round(rw / Math.max(1, tw))
    palette[idx * 3 + 1] = Math.round(gw / Math.max(1, tw))
    palette[idx * 3 + 2] = Math.round(bw / Math.max(1, tw))
  })
  return { palette, hasTransparency }
}

type PaletteLookup = {
  nearest: Int16Array
  touchedKeys: Int32Array
  touchedCount: number
}

function createPaletteLookup(): PaletteLookup {
  return {
    nearest: new Int16Array(32768).fill(-1),
    touchedKeys: new Int32Array(32768),
    touchedCount: 0,
  }
}

// The LUT is keyed by 5-bit buckets but the cached answer comes from the full
// 8-bit channels of the first pixel in that bucket, so every frame must clear
// only the keys it touched before reusing the shared table.
function resetPaletteLookup(lookup: PaletteLookup): void {
  for (let i = 0; i < lookup.touchedCount; i++) {
    lookup.nearest[lookup.touchedKeys[i]] = -1
  }
  lookup.touchedCount = 0
}

function mapFrameToPalette(
  rgba: Uint8Array,
  palette: Uint8Array,
  opaqueCount: number,
  transparentIndex: number,
  hasTransparency: boolean,
  lookup: PaletteLookup,
): Uint8Array {
  const pixelCount = rgba.byteLength >> 2
  const indices = new Uint8Array(pixelCount)
  const lut = lookup.nearest

  for (let p = 0, i = 0; p < pixelCount; p++, i += 4) {
    if (hasTransparency && rgba[i + 3] < 128) {
      indices[p] = transparentIndex
      continue
    }
    const r = rgba[i]
    const g = rgba[i + 1]
    const b = rgba[i + 2]
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
    let nearest = lut[key]
    if (nearest === -1) {
      let bestDist = Infinity
      nearest = 0
      for (let c = 0; c < opaqueCount; c++) {
        const dr = r - palette[c * 3]
        const dg = g - palette[c * 3 + 1]
        const db = b - palette[c * 3 + 2]
        const d = dr * dr + dg * dg + db * db
        if (d < bestDist) {
          bestDist = d
          nearest = c
          if (d === 0) break
        }
      }
      lut[key] = nearest
      lookup.touchedKeys[lookup.touchedCount++] = key
    }
    indices[p] = nearest
  }
  return indices
}

class GrowableByteWriter {
  private data: Uint8Array
  private count = 0

  constructor(initialCapacity = 1024) {
    this.data = new Uint8Array(initialCapacity)
  }

  get length(): number {
    return this.count
  }

  push(byte: number): void {
    if (this.count === this.data.length) {
      const next = new Uint8Array(this.data.length * 2)
      next.set(this.data)
      this.data = next
    }
    this.data[this.count++] = byte & 0xff
  }

  set(index: number, byte: number): void {
    this.data[index] = byte & 0xff
  }

  toUint8Array(): Uint8Array {
    return this.data.slice(0, this.count)
  }
}

function encodeGifLzw(indices: Uint8Array, minCodeSize = 8): Uint8Array {
  const clearCode = 1 << minCodeSize
  const eoiCode = clearCode + 1
  const writer = new GrowableByteWriter()
  writer.push(minCodeSize)
  let blockStart = -1
  let blockLength = 0

  const writeStreamByte = (byte: number) => {
    if (blockLength === 0) {
      blockStart = writer.length
      writer.push(0)
    }
    writer.push(byte)
    blockLength++
    if (blockLength === 255) {
      writer.set(blockStart, 255)
      blockLength = 0
    }
  }

  let bitBuf = 0
  let bitCount = 0

  const emitCode = (code: number, width: number) => {
    bitBuf |= code << bitCount
    bitCount += width
    while (bitCount >= 8) {
      writeStreamByte(bitBuf & 0xff)
      bitBuf >>>= 8
      bitCount -= 8
    }
  }

  let codeSize = minCodeSize + 1
  let nextCode = eoiCode + 1
  let table = new Map<number, number>()
  emitCode(clearCode, codeSize)

  if (indices.length > 0) {
    let prefix = indices[0]
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i]
      const key = (prefix << 8) | k
      const found = table.get(key)
      if (found !== undefined) {
        prefix = found
      } else {
        emitCode(prefix, codeSize)
        if (nextCode < 4096) {
          table.set(key, nextCode++)
          if (nextCode > (1 << codeSize) && codeSize < 12) {
            codeSize++
          }
        } else {
          emitCode(clearCode, codeSize)
          table = new Map<number, number>()
          codeSize = minCodeSize + 1
          nextCode = eoiCode + 1
        }
        prefix = k
      }
    }
    emitCode(prefix, codeSize)
  }
  emitCode(eoiCode, codeSize)
  if (bitCount > 0) writeStreamByte(bitBuf & 0xff)

  if (blockLength > 0) writer.set(blockStart, blockLength)
  writer.push(0x00)
  return writer.toUint8Array()
}

/**
 * Pure offline Animated GIF (GIF89a) encoder using deterministic 256-color
 * median-cut quantization + variable-width LZW compression. Works identically
 * on macOS, Windows, and Linux with zero external binaries.
 */
export function encodeAnimatedGif(input: {
  width: number
  height: number
  frames: readonly RasterAnimationFrame[]
  repeat?: number
}): Uint8Array {
  const { width, height, frames } = input
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 4096 || height > 4096) {
    throw new Error('Invalid GIF dimensions')
  }
  if (!frames.length || frames.length > 1800) {
    throw new Error('GIF frame count must be between 1 and 1800')
  }
  const expectedLen = width * height * 4
  for (let i = 0; i < frames.length; i++) {
    if (frames[i].rgba.byteLength !== expectedLen) {
      throw new Error(`GIF frame ${i + 1} byte length mismatch`)
    }
  }

  if (input.repeat !== undefined && !Number.isFinite(input.repeat)) throw new Error('Invalid GIF repeat count')
  const { palette, hasTransparency } = quantizeRgbaPalette(frames)
  const transparentIndex = 255
  const opaqueCount = hasTransparency ? 255 : 256
  const repeat = Math.max(0, Math.min(65535, Math.round(input.repeat ?? 0)))
  const paletteLookup = createPaletteLookup()

  const parts: Uint8Array[] = []
  // Header "GIF89a"
  parts.push(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))
  // Logical Screen Descriptor (global color table 256 entries -> packed 0xF7)
  parts.push(new Uint8Array([
    width & 0xff, (width >> 8) & 0xff,
    height & 0xff, (height >> 8) & 0xff,
    0xf7,
    hasTransparency ? transparentIndex : 0,
    0x00,
  ]))
  // Global Color Table (256 * 3 bytes)
  parts.push(palette)
  // GIF89a NETSCAPE2.0 looping extension: omit entirely when playing once
  // (repeat === 1), write 0 for infinite loop, or (repeat - 1) extra repeats.
  if (repeat !== 1) {
    const loopCount = repeat === 0 ? 0 : repeat - 1
    parts.push(new Uint8Array([
      0x21, 0xff, 0x0b,
      0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
      0x03, 0x01, loopCount & 0xff, (loopCount >> 8) & 0xff,
      0x00,
    ]))
  }

  let cumulativeMs = 0
  let emittedCs = 0
  for (const frame of frames) {
    // GIF delays are integer centiseconds; round against the cumulative clock so
    // 24 fps (4.1667 cs) alternates 4/5 cs instead of drifting at a fixed 25 fps.
    cumulativeMs += Number.isFinite(frame.delayMs) ? Math.max(0, frame.delayMs) : 42
    const targetCs = Math.round(cumulativeMs / 10)
    const delayCs = Math.max(2, Math.min(65535, targetCs - emittedCs))
    emittedCs += delayCs
    const packedGce = (2 << 2) | (hasTransparency ? 1 : 0) // disposal=2 (restore background)
    parts.push(new Uint8Array([
      0x21, 0xf9, 0x04,
      packedGce,
      delayCs & 0xff, (delayCs >> 8) & 0xff,
      hasTransparency ? transparentIndex : 0,
      0x00,
    ]))
    // Image Descriptor (full canvas, uses global color table)
    parts.push(new Uint8Array([
      0x2c,
      0x00, 0x00, 0x00, 0x00,
      width & 0xff, (width >> 8) & 0xff,
      height & 0xff, (height >> 8) & 0xff,
      0x00,
    ]))
    const indices = mapFrameToPalette(frame.rgba, palette, opaqueCount, transparentIndex, hasTransparency, paletteLookup)
    resetPaletteLookup(paletteLookup)
    parts.push(encodeGifLzw(indices, 8))
  }

  // GIF Trailer
  parts.push(new Uint8Array([0x3b]))
  return concatBytes(parts)
}

// ---------------------------------------------------------------------------
// PNG Image Sequence ZIP Exporter
// ---------------------------------------------------------------------------

/** Bundles rendered PNG frames (`frame_0001.png`...) into a downloadable `.zip` via `fflate`. */
export function exportPngSequenceZip(input: {
  name: string
  fps: number
  frames: readonly Uint8Array[]
}): Uint8Array {
  const { frames, fps, name } = input
  if (!frames.length || frames.length > 1800) {
    throw new Error('PNG sequence frame count must be between 1 and 1800')
  }
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('Invalid sequence frame rate')
  const pad = frames.length >= 10000 ? 5 : 4
  const files: Record<string, Uint8Array> = {}
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i]
    try { readAnimationPng(frame, false) } catch {
      throw new Error(`Sequence frame ${i + 1} is not a valid PNG`)
    }
    files[`frame_${String(i + 1).padStart(pad, '0')}.png`] = frame
  }
  const manifest = JSON.stringify(
    {
      name: name || 'motion',
      fps,
      frameCount: frames.length,
      durationMs: Math.round((frames.length / Math.max(1, fps)) * 1000),
    },
    null,
    2,
  )
  files['manifest.json'] = new TextEncoder().encode(`${manifest}\n`)
  return zipSync(files, { level: 0 })
}
