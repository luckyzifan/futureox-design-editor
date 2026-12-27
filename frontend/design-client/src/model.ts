import { validateSketchDataBinding, validateSketchDataCatalog } from './sketch-data-contract'
import { validVariantMap } from './variant-names'
import { utf8ByteLength } from './shared/encoding'
import { graphemeBoundaryChecker } from './intl-text'
import { validOpenTypeFeature } from './opentype-features'
import {sourceBitmap} from './source-bitmap'
import { assertDocumentStructure, documentCapacity } from './document-capacity'
import { resourceLimits } from './resource-budget'
import { documentNodeValues, hasDocumentNodeTable, immutableDocument, lookupDocumentNode, projectedIds, projectedNode, projectionRoot } from './immutable-document'
import { validSharedCorners } from './sketch-shared-corners'
import { GRADIENT_SPREAD_SCHEMA, hasSchema43Features, hasSchema44Features, hasTextRangeAxes, INDIVIDUAL_STROKE_SCHEMA, prototypeNeedsSchema38, schema15AfterNodes, schema15Node, schema38AfterNodes, schema38Node, schema42AfterNodes, schema42Node, SHADER_CODE_LAYER_SCHEMA, supportsIndividualStrokes, TEXT_BASELINE_OFFSET_LIMIT, TEXT_BASELINE_OFFSET_SCHEMA, VERTEX_CORNER_SMOOTHING_SCHEMA } from './schema-features'
export { GRADIENT_SPREAD_SCHEMA, hasSchema38Features, hasSchema42Features, hasSchema43Features, hasSchema44Features, INDIVIDUAL_STROKE_SCHEMA, prototypeNeedsSchema38, SHADER_CODE_LAYER_SCHEMA, supportsIndividualStrokes, TEXT_BASELINE_OFFSET_LIMIT, TEXT_BASELINE_OFFSET_SCHEMA } from './schema-features'
import { defaultShaderDefinition, shaderError, type ShaderDefinition } from './shader-model'
import { codeLayerError, type CodeLayer } from './code-layer'
export type { ShaderDefinition, ShaderUniform, ShaderUniformType } from './shader-model'
export type { CodeLayer } from './code-layer'
import { validateRepeat, validateRepeatDocument, type RepeatTransform } from './repeat-transforms'
import { allActions, hasLogic, validateLogicActions } from './prototype-logic'
import { hasExtendedPrototypeTriggers, isPrototypeTrigger, normalizePrototypeKey, PROTOTYPE_TRIGGER_SCHEMA } from './prototype-triggers'
export { hasExtendedPrototypeTriggers, PROTOTYPE_TRIGGER_SCHEMA } from './prototype-triggers'
import { validateFdCompatibility, type FdCompatibility } from './fd-extensions'
import { validateDevMeasuresExtension } from './dev-measures'
import { validateVectorBrush } from './vector-brush'
import { validStroke, validProfiles } from './stroke-profile'
import { validateMotionTracks } from './motion-tracks'
import type { AnimationClip } from './animation'
import { defaultColorSettings, validColor, validColorSettings, type ColorSettings } from './color'
import { isEmbeddedRasterUri } from './embedded-raster'
import { rasterUri, validateRasterAssets } from './raster-assets'
import { validate_sketch_srgb_png } from './generated/design-kernel/design_kernel'
import { MAX_FIG_IMAGE_URI_BYTES, validateFigImageBytes } from './import-fig-image'
import { isLocalVideoData } from './local-video-fill'
import { defaultMeshGradient, validMeshGradient, type MeshGradient } from './mesh-gradient'
import { localizedRuntimeError } from './runtime-error-i18n'
import { TEXT_LIST_NUMBER_STYLES, validListAffix, validListBullet, validListStart, type TextListNumberStyle } from './list-options'
import { validTextLinkUrl } from './safe-url'
export { defaultMeshGradient, validMeshGradient, type MeshGradient, type MeshPoint } from './mesh-gradient'
export const MAX_GRADIENT_STOPS = resourceLimits().maxGradientStops
export type Point = { x: number; y: number }
export type Matrix = [number, number, number, number, number, number]
export type Bounds = { x: number; y: number; width: number; height: number }
export type RulerGuide = {id:string;axis:'x'|'y';position:number}
export const MAX_SHAPE_POINTS = resourceLimits().maxShapePoints
export const MAX_TEXT_CODE_UNITS = resourceLimits().maxTextCodeUnits
export type Kind =
  | 'slice'
  | 'frame'
  | 'section'
  | 'group'
  | 'rectangle'
  | 'ellipse'
  | 'polygon'
  | 'star'
  | 'line'
  | 'vector'
  | 'text'
export const blendModes = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
  'linear-burn',
  'linear-dodge',
  'plus-lighter',
  'plus-darker',
] as const
export type Blend = (typeof blendModes)[number]
export type NodeBlend = Blend | 'pass-through'
/** Image paint adjustments, Figma imageColorAdjust uniforms
 * (imageColorAdjustPaint): field names and order follow
 * `struct UniformBlock{…globalTint,globalColor,globalShadows,globalHighlights,
 * globalExposure,globalTemperature,globalContrast,highlightShadowThreshold…}`.
 * All sliders span [-1,1]; the shader itself clamps globalColor to that range. */
export type ImageAdjust = {
  exposure: number
  contrast: number
  temperature: number
  tint: number
  highlights: number
  shadows: number
  color: number
  highlightShadowThreshold?: number
  detail?: number
  vignette?: number
  brightness?: number
}
export const defaultImageAdjust = (): ImageAdjust => ({
  exposure: 0,
  contrast: 0,
  temperature: 0,
  tint: 0,
  highlights: 0,
  shadows: 0,
  color: 0,
  highlightShadowThreshold: 0.5,
})
export const isIdentityImageAdjust = (a: ImageAdjust): boolean =>
  !a.exposure && !a.contrast && !a.temperature && !a.tint && !a.highlights && !a.shadows && !a.color &&
  !a.detail && !a.vignette && !a.brightness &&
  (a.highlightShadowThreshold === undefined || a.highlightShadowThreshold === 0.5)
export type PatternTileMode = 'none' | 'grid' | 'stagger_horizontal' | 'stagger_vertical'
export type PatternTile = {
  mode: PatternTileMode
  /** Cell period in node-local px per axis; 0 = the image's native extent
   * (the shader's `patternTexSizePixels`). */
  size: [number, number]
  /** `offsetPixels` in node-local px (`patternBoundsOffsetPixels` folds in:
   * same pre-repeat translation, opposite sign). */
  offset: [number, number]
  /** Pins the scaled image box to the fill on each axis. The trailing
   * spacing gap is outside that box, and rotation is about the pin. */
  alignment?: ['start'|'center'|'end', 'start'|'center'|'end']
  /** Uniform scale of the native image. Omitted means 1. Explicit `size` is not scaled again. */
  scale?: number
  /** Pattern rotation in degrees, applied before the repeat. */
  rotation?: number
  /** Transparent gap after the scaled image, in node-local pixels. */
  spacing?: [number, number]
}
export const defaultPatternTile = (): PatternTile => ({ mode: 'grid', size: [0, 0], offset: [0, 0] })
export type SketchFade = {
  enabled: boolean
  radial: boolean
  from: [number, number]
  to: [number, number]
  ellipse: number
  stops: { position: number; alpha: number }[]
}
export type VideoPlaybackSettings = {
  autoplay?: boolean
  loop?: boolean
  muted?: boolean
  trimStart?: number
  trimEnd?: number
  posterTime?: number
}
export type Paint = {
  colorInterpolation?: 'rgb' | 'oklab' | 'oklch'
  /** SVG linear-gradient spread mode (schema 42). Absent = pad. */
  spreadMethod?: 'pad' | 'repeat' | 'reflect'
  id: string
  kind: 'solid' | 'linear' | 'radial' | 'image' | 'angular' | 'diamond' | 'mesh' | 'pattern' | 'shader'
  /** Local WGSL shader definition (schema 44, `kind === 'shader'` only). */
  shader?: ShaderDefinition
  transform?: Matrix
  color: string
  opacity: number
  visible: boolean
  angle: number
  stops: { offset: number; color: string }[]
  image?: string
  /** The original local video. The image is the authored, deterministic poster. */
  video?: string
  /** Authored video playback settings (autoplay, loop, muted, trim, poster time). */
  videoSettings?: VideoPlaybackSettings
  fit: 'cover' | 'contain' | 'stretch'
  blend: Blend
  /** Image adjustments (schema 13, image paints only); absent = identity. */
  adjust?: ImageAdjust
  /** Pattern tiling (schema 14, image/pattern paints); absent = single
   * placement, `mode: 'none'` renders the same way. */
  tile?: PatternTile
  /** Source layer node ID for Figma `pattern` fills/strokes (`kind === 'pattern'`). */
  sourceNodeId?: string
  /** Freeform 2D mesh gradient control lattice (schema 38+). */
  mesh?: MeshGradient
}
export type WidthPoint = { position: number; left: number; right: number }
export type DynamicStroke = { frequency: number; wiggle: number; smoothen: number; seed?: number }
export type CornerStyle = 'angled' | 'inside-square' | 'inside-arc'
export type PerCornerStyle = CornerStyle | 'rounded'
export type StrokeMarker = 'none' | 'arrow' | 'triangle' | 'reversed-triangle' | 'circle' | 'open-circle' | 'diamond' | 'square' | 'open-square' | 'bar'
export type Stroke = {
  /** Sketch widths per border, clockwise from the top. */
  sideWeights?: [number, number, number, number]
  /** Explicit single-side selection retained when all side weights are zero (e.g. width 0). */
  strokeSide?: 'top' | 'right' | 'bottom' | 'left'
  startMarker?: StrokeMarker
  endMarker?: StrokeMarker
  id: string
  paint: Paint
  width: number
  align: 'inside' | 'center' | 'outside'
  cap: 'butt' | 'round' | 'square'
  /** Independent open-path endpoint caps; absent inherits `cap`. */
  startCap?: 'butt' | 'round' | 'square'
  endCap?: 'butt' | 'round' | 'square'
  join: 'miter' | 'round' | 'bevel'
  /** FIG/Sketch/SVG miter limit. Absent means 4, the historical renderer cap. Sketch's usual authored value is 10. */
  miterLimit?: number
  dash: string
  dashOffset?: number
  /** Sketch borderOptions.centerDashes. Gaps change so each sharp corner sits on a dash center. */
  centerDashes?: boolean
  widthProfile?: WidthPoint[]
  visible: boolean
}
export type ColorControls = { space?: 'srgb' | 'display-p3'; brightness: number; contrast: number; saturation: number; hue: number }
export const defaultColorControls = (): ColorControls => ({ space:'srgb', brightness: 0, contrast: 1, saturation: 1, hue: 0 })
export function validColorControls(c: unknown): c is ColorControls {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return false
  const v = c as ColorControls
  return Object.keys(c).every(k => ['space','brightness','contrast','saturation','hue'].includes(k)) &&
    (v.space === undefined || ['srgb','display-p3'].includes(v.space)) &&
    [v.brightness,v.contrast,v.saturation,v.hue].every(Number.isFinite) &&
    v.brightness >= -1 && v.brightness <= 1 && v.contrast >= 0 && v.contrast <= 4 &&
    v.saturation >= 0 && v.saturation <= 4 && Math.abs(v.hue) <= 1e7
}
const usesColorControls = (e: Effect) => e.kind === 'color-controls' || e.colorControls != null
const usesSpatialBlur = (e: Effect) => e.kind === 'gaussian-blur' || e.kind === 'motion-blur'
const usesZoomBlur = (e: Effect) => e.kind === 'zoom-blur'

const findEffect = (list: unknown, match: (e: Effect) => boolean): Effect | undefined =>
  Array.isArray(list) ? list.find(e => e && match(e)) : undefined
/** One node's first effect that matches: its own first, then its overrides'. */
export function findNodeEffect(n: DesignNode | undefined, match: (e: Effect) => boolean): Effect | undefined {
  if (!n) return undefined
  const own = findEffect(n.effects, match)
  if (own) return own
  if (n.instance?.overrides) for (const o of Object.values(n.instance.overrides)) {
    const effect = findEffect(o.effects, match)
    if (effect) return effect
  }
  return undefined
}
/** findDocumentEffect once no node holds a match: animated keyframes, then shared styles. */
export function findDocumentEffectAfterNodes(d: DesignDocument, match: (e: Effect) => boolean): Effect | undefined {
  let animated: Effect | undefined
  if (d.animations?.some(clip => clip.tracks.some(track => track.keyframes.some(key => {
    animated = findEffect(key.value.effects, match)
    return !!animated
  })))) return animated
  for (const style of Object.values(d.designSystem?.styles ?? {})) {
    const effect = findEffect(style.effects, match) ?? (style.kind === 'effect' ? findEffect(style.value, match) : undefined)
    if (effect) return effect
  }
  return undefined
}
function findDocumentEffect(d: DesignDocument, nodes: DesignNode[], match: (e: Effect) => boolean): Effect | undefined {
  for (const n of nodes) { const effect = findNodeEffect(n, match); if (effect) return effect }
  return findDocumentEffectAfterNodes(d, match)
}
export function hasSchema17Features(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  return !!findDocumentEffect(d, nodes, usesColorControls)
}
export function hasSchema18Features(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  return !!findDocumentEffect(d, nodes, usesSpatialBlur)
}
export function hasSchema19Features(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  return !!findDocumentEffect(d, nodes, usesZoomBlur)
}
const runs21 = (r: any) => Array.isArray(r) && r.some(run => run && (run.letterSpacing !== undefined || run.lineHeight !== undefined))
/** The nodes of hasSchema21Features. */
export function schema21Node(n: DesignNode | undefined): boolean {
  return !!(runs21(n?.textRuns) || n?.instance?.overrides && Object.values(n.instance.overrides).some(o => runs21(o.textRuns)))
}
export function hasSchema21Features(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  return nodes.some(schema21Node)
}
const runs27 = (r: any) => Array.isArray(r) && r.some(run => run && run.italic === true)
/** The nodes of hasSchema27Features. */
export function schema27Node(n: DesignNode | undefined): boolean {
  return !!(runs27(n?.textRuns) || n?.instance?.overrides && Object.values(n.instance.overrides).some(o => runs27(o.textRuns)))
}
export function hasSchema27Features(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  return nodes.some(schema27Node)
}
export function hasSchema22Features(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  return nodes.some(node => node?.layout?.reverseFlow === true)
}
type WrapStyle37 = { wrapStyle?: unknown; truncation?: unknown; maxLines?: unknown }
const marked37 = (style: WrapStyle37 | null | undefined) =>
  !!style && (style.wrapStyle === 'balance' || style.wrapStyle === 'pretty' || style.truncation === 'ending' || style.maxLines !== undefined)
/** Text schema-37 feature gate, retaining the text-specific validation error. */
export function schema37Node(node: DesignNode | undefined): boolean {
  return !!(marked37(node?.textStyle) ||
    node?.instance?.overrides && Object.values(node.instance.overrides).some(override => marked37(override.textStyle as WrapStyle37 | undefined)))
}
/** hasSchema37Features once no node carries it. */
export const schema37AfterNodes = (d: DesignDocument): boolean =>
  Object.values(d.designSystem?.styles || {}).some(style => style.kind === 'text' && marked37(style.value as WrapStyle37))
export function hasSchema37Features(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  return nodes.some(n => n?.devStatus !== undefined || schema37Node(n)) || schema37AfterNodes(d)
}
const listed33 = (style: { list?: unknown; listLevel?: unknown } | null | undefined) =>
  !!style && (style.list !== undefined || style.listLevel !== undefined)
const runs33 = (value: unknown) => Array.isArray(value) && value.some(run => listed33(run?.paragraph))
/** The nodes of hasSchema33Features. */
export function schema33Node(node: DesignNode | undefined): boolean {
  return !!(listed33(node?.textStyle) || runs33(node?.textRuns) ||
    node?.instance?.overrides && Object.values(node.instance.overrides).some(override => listed33(override.textStyle as { list?: unknown } | undefined) || runs33(override.textRuns)))
}
export function hasSchema33Features(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  return nodes.some(schema33Node)
}
const verticalAlign20 = (s: any) => s?.verticalAlign !== undefined && s.verticalAlign !== 'top'
const paragraph20 = (r: any) => Array.isArray(r) && r.some(r=>r?.paragraph != null)
/** hasSchema20Features before the nodes: prototype transitions. */
export function schema20BeforeNodes(d: DesignDocument): boolean {
  const action = (a: import('./prototype').PrototypeAction): boolean =>
    a.transitionStyle !== undefined || !!a.thenActions?.some(action) ||
    !!a.elseIf?.some(b => b.actions.some(action)) || !!a.elseActions?.some(action)
  return Object.values(d.prototype?.interactions||{}).some(es=>es.some(e=>e.actions.some(action) || !!e.endActions?.some(action)))
}
/** The nodes of hasSchema20Features. */
export function schema20Node(n: DesignNode | undefined): boolean {
  return !!(n && (verticalAlign20(n.textStyle) || paragraph20(n.textRuns) ||
    (n.instance?.overrides && Object.values(n.instance.overrides).some(o => verticalAlign20(o.textStyle) || paragraph20(o.textRuns)))))
}
/** hasSchema20Features once no node carries it. */
export const schema20AfterNodes = (d: DesignDocument): boolean =>
  Object.values(d.designSystem?.styles||{}).some(s=>s.kind==='text'&&verticalAlign20(s.value))
export function hasSchema20Features(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  return schema20BeforeNodes(d) || nodes.some(schema20Node) || schema20AfterNodes(d)
}
export type ZoomBlur = {amount:number;center:[number,number]}
export function validZoomBlur(value:unknown):value is ZoomBlur {
  if(!value || typeof value!=='object' || Array.isArray(value))return false
  const z=value as ZoomBlur
  return Object.keys(value).every(k=>['amount','center'].includes(k)) && Number.isFinite(z.amount) && z.amount>=0 && z.amount<=1000 &&
    Array.isArray(z.center) && z.center.length===2 && z.center.every(v=>Number.isFinite(v)&&Math.abs(v)<=1e6)
}
export const MAX_BLUR_STOPS = resourceLimits().maxBlurStops
export type BlurStop = { offset: number; strength: number }
export type SketchBlurRamp = { shape: 'linear' | 'radial'; ellipse: number; stops: BlurStop[] }
export type GradientBlur = {
  start: [number, number]
  end: [number, number]
  startCount: number
  endCount: number
  smooth: boolean
  sketch?: SketchBlurRamp
}
function validGradientBlur(gradient: GradientBlur | undefined): boolean {
  if (!gradient) return false
  return [gradient.start, gradient.end].every(point => Array.isArray(point) && point.length === 2 &&
    point.every(value => Number.isFinite(value) && Math.abs(value) <= 1e7)) &&
    [gradient.startCount, gradient.endCount].every(count => Number.isFinite(count) && count >= 0 && count <= 64) &&
    typeof gradient.smooth === 'boolean' && (!gradient.sketch || validSketchBlurRamp(gradient.sketch))
}
function validSketchBlurRamp(ramp: SketchBlurRamp): boolean {
  const bounded = (value: number, max: number) => Number.isFinite(value) && value >= 0 && value <= max
  return (ramp.shape === 'linear' || ramp.shape === 'radial') && bounded(ramp.ellipse, 1e6) &&
    Array.isArray(ramp.stops) && ramp.stops.length >= 2 && ramp.stops.length <= MAX_BLUR_STOPS &&
    ramp.stops.every((stop, index) => bounded(stop.offset, 1) && bounded(stop.strength, 1) &&
      (index === 0 || ramp.stops[index - 1].offset <= stop.offset))
}
function validBlurKind(kind: Effect['kind'], gradient: GradientBlur): boolean {
  return kind === 'background-blur' || kind === (gradient.sketch ? 'gaussian-blur' : 'blur')
}
export type Effect = {
  shadowKnockout?: boolean
  sketchShadowOffset?: boolean
  sketchBackdrop?: boolean
  zoomBlur?: ZoomBlur
  motionAngle?: number
  motionZoomOrigin?: ZoomBlur['center']
  colorControls?: ColorControls
  id: string
  kind: 'shadow' | 'inner-shadow' | 'blur' | 'background-blur' | 'glass' | 'noise' | 'texture' | 'color-controls' | 'gaussian-blur' | 'motion-blur' | 'zoom-blur' | 'shader'
  /** Local WGSL shader definition (schema 44, `kind === 'shader'` only). */
  shader?: ShaderDefinition
  visible: boolean
  radius: number
  x: number
  y: number
  spread: number
  color: string
  opacity: number
  blend?: Blend
  amount: number
  glass?: {
    bevelSize?: number
    splay?: number
    material?: 'clear' | 'tinted' | 'custom'
    tintColor?: string
    depth: number
    refraction: number
    dispersion: number
    lightAngle: number
    lightIntensity: number
  }
  texture?: { noiseSize: [number, number]; clipToShape: boolean; noise?: 'figma' | 'gabor' | 'perlin' }
  noise?: {
    mode: 'monotone' | 'duotone' | 'multitone'
    density: number
    noiseSize: [number, number]
    secondaryColor?: string
    seed?: number
  }
  gradientBlur?: GradientBlur
  inactiveGradientBlur?: { baseRadius: number; parameters: GradientBlur }
  /** kiwi Effect.showShadowBehindNode: when false, outer shadow is knocked out inside visible fill coverage. */
  showShadowBehindNode?: boolean
}
export type Vertex = Point & { id: string }
export type Edge = { id: string; from: string; to: string; c1?: Point; c2?: Point }
export const CURVE_MODES = ['straight', 'mirrored', 'independent', 'asymmetric'] as const
export type CurveMode = typeof CURVE_MODES[number]
export type Network = { filledFaces?:string[][]; curveModes?: Record<string, CurveMode>; vertices: Vertex[]; edges: Edge[]; fillRule: 'evenodd' | 'nonzero' }
export type LayoutAlign =
  | 'start'
  | 'center'
  | 'end'
  | 'stretch'
  | 'space-between'
  | 'space-around'
  | 'space-evenly'
  | 'unsafe-center'
  | 'unsafe-end'
export const LAYOUT_GAP_LIMIT = 1e5
/** Keyframed auto-layout item spacing. Older documents omit the field. */
export const LAYOUT_SPACING_SCHEMA = 37 as const
export type StackingOrder = 'first-on-top' | 'last-on-top'
export type GridTrack =
  | { mode: 'fixed'; value: number; min?: number; max?: number }
  | { mode: 'flex'; value: number; min?: number; max?: number }
  | { mode: 'hug'; min?: number; max?: number }

export function validGridTrack(track: unknown): track is GridTrack {
  if (!track || typeof track !== 'object' || Array.isArray(track)) return false
  const t = track as Record<string, unknown>
  const keys = Object.keys(t)
  const allowed = t.mode === 'hug' ? ['mode', 'min', 'max'] : ['mode', 'value', 'min', 'max']
  if (keys.some(k => !allowed.includes(k))) return false
  if (t.min !== undefined && (typeof t.min !== 'number' || !Number.isFinite(t.min) || t.min < 0 || t.min > 1e5)) return false
  if (t.max !== undefined && (typeof t.max !== 'number' || !Number.isFinite(t.max) || t.max < 0 || t.max > 1e5)) return false
  if (typeof t.min === 'number' && typeof t.max === 'number' && t.min > t.max) return false
  if (t.mode === 'hug') return true
  if (t.mode === 'fixed') {
    return typeof t.value === 'number' && Number.isFinite(t.value) && t.value >= 0 && t.value <= 1e5
  }
  if (t.mode === 'flex') {
    return typeof t.value === 'number' && Number.isFinite(t.value) && t.value >= 0.01 && t.value <= 1e5
  }
  return false
}

function splitTopLevelGridTokens(raw: string): string[] | null {
  const tokens: string[] = []
  let current = ''
  let depth = 0
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (ch === '(') {
      depth++
      current += ch
    } else if (ch === ')') {
      depth--
      if (depth < 0) return null
      current += ch
    } else if (depth === 0 && (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',')) {
      if (current) {
        tokens.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (depth !== 0) return null
  if (current) tokens.push(current)
  return tokens
}

function splitTopLevelComma(raw: string): string[] | null {
  const parts: string[] = []
  let current = ''
  let depth = 0
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (ch === '(') {
      depth++
      current += ch
    } else if (ch === ')') {
      depth--
      if (depth < 0) return null
      current += ch
    } else if (depth === 0 && ch === ',') {
      parts.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  if (depth !== 0) return null
  parts.push(current.trim())
  return parts
}

function parseGridLengthPx(token: string): number | null {
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:px)?$/.exec(token)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value) || value < 0 || value > 1e5) return null
  return value
}

function parseGridFlex(token: string): number | null {
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+))fr$/.exec(token)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value) || value < 0.01 || value > 1e5) return null
  return value
}

function isHugKeyword(token: string): boolean {
  return token === 'hug' || token === 'auto' || token === 'min-content' || token === 'max-content'
}

function parseSingleGridTrack(rawToken: string): GridTrack | null {
  const token = rawToken.trim().toLowerCase()
  if (!token) return null
  if (isHugKeyword(token)) return { mode: 'hug' }
  if (token.startsWith('minmax(') && token.endsWith(')')) {
    const inner = token.slice('minmax('.length, -1).trim()
    const args = splitTopLevelComma(inner)
    if (!args || args.length !== 2 || !args[0] || !args[1]) return null
    const [minTok, maxTok] = args
    // CSS Grid forbids <flex> as the min argument of minmax().
    if (parseGridFlex(minTok) !== null) return null
    let minPx: number | undefined
    if (!isHugKeyword(minTok)) {
      const parsedMin = parseGridLengthPx(minTok)
      if (parsedMin === null) return null
      minPx = parsedMin
    }
    const maxFr = parseGridFlex(maxTok)
    if (maxFr !== null) {
      return minPx !== undefined
        ? { mode: 'flex', value: maxFr, min: minPx }
        : { mode: 'flex', value: maxFr }
    }
    if (isHugKeyword(maxTok)) {
      return minPx !== undefined ? { mode: 'hug', min: minPx } : { mode: 'hug' }
    }
    const maxPx = parseGridLengthPx(maxTok)
    if (maxPx === null) return null
    if (minPx !== undefined && minPx > maxPx) return null
    const track: GridTrack = { mode: 'hug', ...(minPx !== undefined ? { min: minPx } : {}), max: maxPx }
    return validGridTrack(track) ? track : null
  }
  const fr = parseGridFlex(token)
  if (fr !== null) return { mode: 'flex', value: fr }
  const px = parseGridLengthPx(token)
  if (px !== null) return { mode: 'fixed', value: px }
  return null
}

/** Parse CSS-like heterogeneous grid track templates including `120px 1fr 2fr`,
 * `60px hug 1fr`, `repeat(3, 1fr)`, `repeat(2, 120px 1fr)`, and `minmax(100px, 1fr)`. */
export function parseGridTrackTemplate(raw: string): GridTrack[] | null {
  const parseList = (input: string, allowRepeat: boolean): GridTrack[] | null => {
    const tokens = splitTopLevelGridTokens(input.trim())
    if (!tokens || !tokens.length) return null
    const out: GridTrack[] = []
    for (const rawToken of tokens) {
      const lower = rawToken.trim().toLowerCase()
      if (lower.startsWith('repeat(') && lower.endsWith(')')) {
        if (!allowRepeat) return null
        const inner = rawToken.trim().slice('repeat('.length, -1)
        const parts = splitTopLevelComma(inner)
        if (!parts || parts.length !== 2) return null
        if (!/^\d+$/.test(parts[0])) return null
        const count = Number(parts[0])
        if (!Number.isInteger(count) || count < 1 || count > 64) return null
        const repeated = parseList(parts[1], false)
        if (!repeated || !repeated.length) return null
        if (out.length + repeated.length * count > 64) return null
        for (let i = 0; i < count; i++) {
          for (const track of repeated) out.push({ ...track })
        }
        continue
      }
      const track = parseSingleGridTrack(rawToken)
      if (!track) return null
      out.push(track)
      if (out.length > 64) return null
    }
    return out.length && out.length <= 64 ? out : null
  }
  return parseList(raw, true)
}

export function formatGridTrackTemplate(tracks: GridTrack[] | undefined): string {
  if (!tracks?.length) return ''
  return tracks
    .map(track => {
      if (track.min !== undefined || track.max !== undefined) {
        if (track.mode === 'flex') {
          const minPart = track.min !== undefined ? `${track.min}px` : '0px'
          return `minmax(${minPart}, ${track.value}fr)`
        }
        if (track.mode === 'hug') {
          const minPart = track.min !== undefined ? `${track.min}px` : 'hug'
          const maxPart = track.max !== undefined ? `${track.max}px` : 'hug'
          return `minmax(${minPart}, ${maxPart})`
        }
        const minPart = `${track.min ?? track.value}px`
        const maxPart = `${track.max ?? track.value}px`
        return `minmax(${minPart}, ${maxPart})`
      }
      return track.mode === 'hug' ? 'hug' : track.mode === 'flex' ? `${track.value}fr` : `${track.value}px`
    })
    .join(' ')
}

export type AutoLayout = {
  mode: 'none' | 'horizontal' | 'vertical' | 'grid'
  gap: number
  lineGap: number
  padding: [number, number, number, number]
  wrap: boolean
  reverseFlow?: boolean
  bordersAffectLayout?: boolean
  stackingOrder?: StackingOrder
  alignContent?: 'space-between'
  sketchWrapAlignment?: 'start' | 'center' | 'end' | 'space-between' | 'space-around' | 'space-evenly'
  justify: LayoutAlign
  align: LayoutAlign | 'baseline'
  columns: number
  fillRows: boolean
  gridColumns?: GridTrack[]
  gridRows?: GridTrack[]
}
export type Sizing = {
  width: 'fixed' | 'hug' | 'fill' | 'relative'
  height: 'fixed' | 'hug' | 'fill' | 'relative'
  widthRatio?: number
  heightRatio?: number
  minWidth: number
  minHeight: number
  maxWidth: number
  maxHeight: number
  absolute: boolean
  alignSelf: LayoutAlign | null
  justifySelf?: LayoutAlign | null
  columnSpan: number
  rowSpan: number
  columnStart?: number
  rowStart?: number
}
export type ConstraintAnchor = 'start' | 'center' | 'end' | 'stretch' | 'scale'
export type Constraints = {
  horizontal: ConstraintAnchor
  vertical: ConstraintAnchor
  referenceWidth?: number | null
  referenceHeight?: number | null
  unclampedWidth?: number | null
  unclampedHeight?: number | null
  /** Figma group constraint edits are solved against the enclosing frame. */
  frameScoped?: boolean
}
/** A missing alignment keeps the original stretched grid. Count 0 means Auto. */
export const MAX_LAYOUT_GRIDS = resourceLimits().maxLayoutGrids
export type LayoutGrid = {
  axis: 'column' | 'row' | 'uniform'
  count: number
  gutter: number
  margin: number
  color: string
  visible: boolean
  opacity: number
  alignment?: 'start' | 'end' | 'center' | 'stretch'
  sectionSize?: number
}
export const defaultLayoutGrid = (): LayoutGrid => ({
  axis: 'column',
  count: 12,
  gutter: 20,
  margin: 0,
  color: '#ff0000',
  visible: true,
  opacity: 0.1,
})
export const defaultLayout = (): AutoLayout => ({
  mode: 'horizontal',
  gap: 12,
  lineGap: 12,
  padding: [16, 16, 16, 16],
  wrap: false,
  justify: 'start',
  align: 'start',
  columns: 3,
  fillRows: false,
})
export const defaultSizing = (): Sizing => ({
  width: 'fixed',
  height: 'fixed',
  minWidth: 0.01,
  minHeight: 0.01,
  maxWidth: 1e7,
  maxHeight: 1e7,
  absolute: false,
  alignSelf: null,
  justifySelf: null,
  columnSpan: 1,
  rowSpan: 1,
})
export type EllipseArc = { startAngle: number; sweepAngle: number; innerRadius: number }
export type CurveCommand = {move:[number,number]}|{line:[number,number]}|{quad:[number,number,number,number]}|{cubic:[number,number,number,number,number,number]}|'close'
export type VectorCornerSource = { network: Network; radii: number[]; smoothing: number; smoothings?: number[]; scale: [number, number] }
export type VectorGeometry = {fillRule:'evenodd'|'nonzero';fill:CurveCommand[];stroke?:CurveCommand[];cornerSource?:VectorCornerSource}
export type ExportSetting = { id: string; format: 'png' | 'svg' | 'jpeg' | 'jpg' | 'webp' | 'avif' | 'pdf' | 'pdf-vector' | 'tiff' | 'heic' | 'eps'; scale: number; suffix: string; includeBoundingBox?: boolean }

export function defaultLayerExportSetting(): ExportSetting {
  return { id: uid(), format: 'png', scale: 1, suffix: '' }
}
export function exportSuffixHasForbiddenCharacters(value: string): boolean {
  if (Array.from(value).some(character => {
    const code = character.charCodeAt(0)
    return code <= 31 || (code >= 127 && code <= 159) || '\\:*?"<>|'.includes(character)
  })) return true
  if (value.includes('/')) {
    if (value.startsWith('/') || value.includes('//')) return true
    const segments = value.split('/')
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]
      if (segment === '.' || segment === '..') return true
      if (segment === '' && index + 1 < segments.length) return true
    }
  }
  return false
}
export type ConnectorEndpoint={point:Point;nodeId?:string;anchor?:Point}
export type SpatialExtrusion = {
  depth: number
  color?: string
  lighting?: number
}
export type SpatialPose = {
  rotateX: number; rotateY: number; rotateZ: number; depth: number
  origin: [number, number]; backfaceVisible: boolean; visible: boolean
  extrusion?: SpatialExtrusion
}
export type SpatialPerspective = { distance: number; visible: boolean; origin?: [number, number] }
export type SpatialEffects = { pose?: SpatialPose; perspective?: SpatialPerspective; preserve3d?: boolean }
export type BooleanOperandOperation = 'none' | 'union' | 'subtract' | 'intersect' | 'exclude'
export type DesignNode = {
  sketchData?: import('./sketch-data').SketchNodeDataBinding
  spatial?: SpatialEffects
  vectorGeometry?: VectorGeometry
  vectorBrush?: import('./vector-brush').VectorBrush
  dynamicStroke?: DynamicStroke
  guides?: RulerGuide[]
  textPath?: {network:Network;offset:number;normal:number;reverse:boolean}
  pathOffset?:number
  connector?: {from:ConnectorEndpoint;to:ConnectorEndpoint;style:'straight'|'elbow';labelPosition?:number;labelBackground?:boolean}
  board?: {kind:string;rows?:number;columns?:number;language?:string}
  /** Sandboxed local canvas Code Layer (schema 44, frame placeholder host). */
  codeLayer?: CodeLayer
  repeat?: RepeatTransform
  layoutGrid?: LayoutGrid
  layoutGrids?: LayoutGrid[]
  prototypeOverflow?: import('./prototype').PrototypeOverflow
  /** Sketch "Fix position when scrolling". Presence requires schema 37. */
  fixedToViewport?: boolean
  /** Figma sticky scroll. Presence requires schema 39 and excludes fixedToViewport. */
  stickyScroll?: boolean

  exportSettings?: ExportSetting[]
  arc?: EllipseArc
  cornerRadius?: number
  constrainProportions?: boolean
  /** Target width/height pair retained by the design kernel. */
  targetAspectRatio?: [number, number]
  booleanOperation?: 'union' | 'subtract' | 'intersect' | 'exclude' | 'compoundNonzero' | 'compoundEvenodd'
  booleanOperandOperation?: BooleanOperandOperation
  bindings?: Record<string, string>
  styleRefs?: Record<string, string>
  sketchLayerStyleOverridden?: boolean
  sketchTextStyleOverridden?: boolean
  /** Local collection selections, inherited by descendants. Instance roots keep authored placement only. */
  variableModes?: Record<string, string>
  maskType?: 'alpha' | 'luminance' | 'outline' | 'shape'
  maskChain?: 'start' | 'break'
  id: string
  name: string
  kind: Kind
  transform: Matrix
  width: number
  height: number
  children: string[]
  visible: boolean
  locked: boolean
  opacity: number
  blend: NodeBlend
  fills: Paint[]
  strokes: Stroke[]
  /** Figma Individual Strokes: [top, right, bottom, left] border weights (schema 38). */
  strokeWeights?: [number, number, number, number]
  effects: Effect[]
  radii: [number, number, number, number]
  autoCorners?: boolean
  cornerStyle?: CornerStyle
  cornerStyles?: [PerCornerStyle | null, PerCornerStyle | null, PerCornerStyle | null, PerCornerStyle | null]
  smoothing: number
  clip: boolean
  graphic?: boolean
  sketchTemplate?: boolean
  sketchFade?: SketchFade
  mask: boolean
  points: number
  innerRadius: number
  network?: Network
  text: string
  fontSize: number
  textStyle?: TextStyle
  textRuns?: TextRun[]
  layout?: AutoLayout
  sizing?: Sizing
  constraints?: Constraints
  component?: {
    variants: Record<string, string>
    properties: Record<string, ComponentProperty>
    slots?: Record<string, { name: string; targetKey: string }>
    description?: string
    documentationLinks?: { uri: string; label?: string }[]
    exposedInstances?: string[]
    disabledOverrides?: string[]
  }
  componentSet?: boolean
  /** Set-level component property definitions shared across all variants and instances. */
  componentSetProperties?: Record<string, ComponentProperty>
  componentKey?: string
  instance?: ComponentInstance
  instanceOrigin?: { owner: string; key: string; source: string }
  /** Handoff status for an authored frame or section. Absent means unmarked. */
  devStatus?: 'ready' | 'completed'
}
export const TEXT_CASES = ['original', 'upper', 'lower', 'title', 'smallCaps', 'smallCapsForced'] as const
export type TextCase = typeof TEXT_CASES[number]
export type TextStyle = {
  verticalAlign?: 'top' | 'center' | 'bottom'
  textCase?: TextCase
  paragraphSpacing?: number
  paragraphIndent?: number
  /** Figma list style for every paragraph that does not set its own. */
  list?: TextListStyle
  /** Indent level 0–4. Absent means the first level. */
  listLevel?: number
  /** First ordered number for the layer's ordered list (defaults to 1). */
  listStartOffset?: number
  /** Start a new ordered numbering segment at this paragraph. */
  isFirstLineOfList?: boolean
  /** Checked state for a checklist layer/paragraph. */
  checklistChecked?: boolean
  /** FIG-authored list spacing, kept separately from plain paragraph spacing. */
  listSpacing?: number
  /** Ordered list starting number (1..999999). Absent means 1. */
  listStart?: number
  /** Optional text around each bullet or number marker. */
  listPrefix?: string
  listSuffix?: string
  /** Custom bullet glyph; absent uses the level-specific bullet. */
  listBullet?: string
  /** Ordered marker style; absent cycles decimal/alpha/roman by level. */
  listNumberStyle?: TextListNumberStyle
  fontId: string
  fallbacks: string[]
  weight: number
  /** Layer-level italic for text without per-range overrides. */
  italic?: boolean
  lineHeight: number
  /** Absolute advance for an explicitly pixel-sized line box. */
  lineHeightPixels?: number
  /** Imported line boxes retain the baseline and advance policy of the source. */
  lineBoxBaseline?: '' | 'nearest-point' | 'sketch-font-leading' | 'sketch-fixed-advance' | 'figma-pixel-leading' | 'figma-font-metrics'
  /** Text with an automatic line box uses the font's own line metrics. */
  lineHeightAuto?: boolean
  letterSpacing: number
  wrap: boolean
  /** Pretty keeps the paragraph prefix full and avoids a lone final word when it fits. */
  wrapStyle?: 'auto' | 'balance' | 'pretty'
  /** Absent and `none` paint every line. `ending` draws a trailing ellipsis. */
  truncation?: 'none' | 'ending'
  /** Optional line-count cap when `truncation === 'ending'` (1..10000). */
  maxLines?: number
  align: 'start' | 'center' | 'end' | 'justify'
  direction: 'auto' | 'ltr' | 'rtl'
  /** OpenType feature toggles in harfbuzz syntax ("-liga", "kern", "ss01"). */
  features?: string[]
  /** Variation axes beyond the reserved wght, e.g. [{tag:'wdth',value:75}]. */
  variations?: { tag: string; value: number }[]
  /** Vertical CJK writing (upright CJK, rotated Latin runs). */
  writingMode?: 'horizontal' | 'vertical'
  /** Vertical text trim (`standard` | `cap-height`). */
  leadingTrim?: 'standard' | 'cap-height'
  /** Hang opening/closing punctuation outside the text box edge. */
  hangingPunctuation?: boolean
  /** Hang list markers (bullets/numbers) outside the text box edge. */
  hangingList?: boolean
}
export type TextListStyle = 'bullet' | 'ordered' | 'checklist'
export type TextParagraph = { align: 'start'|'center'|'end'|'justify'; minimumLineHeight: number; maximumLineHeight: number; spacing: number; indent: number; list?: TextListStyle | 'none'; listLevel?: number; listStartOffset?: number; isFirstLineOfList?: boolean; checklistChecked?: boolean }
export const MAX_LIST_START_OFFSET = 100000
export function validTextList(list: unknown, level: unknown, allowNone = false) {
  if (list === undefined && level === undefined) return true
  if (list !== 'bullet' && list !== 'ordered' && list !== 'checklist' && !(allowNone && list === 'none')) return false
  if (level === undefined) return true
  return (list === 'bullet' || list === 'ordered' || list === 'checklist') && Number.isInteger(level) && (level as number) >= 0 && (level as number) <= 4
}
export function validListStartOffset(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_LIST_START_OFFSET)
}
export function validTextParagraph(p: TextParagraph): boolean {
  return !!p && ['start','center','end','justify'].includes(p.align)
    && [p.minimumLineHeight,p.maximumLineHeight,p.spacing].every(v=>Number.isFinite(v)&&v>=0&&v<=10000)
    && Number.isFinite(p.indent)&&Math.abs(p.indent)<=10000
    && (p.maximumLineHeight===0||p.maximumLineHeight>=p.minimumLineHeight)
    && validTextList(p.list, p.listLevel, true)
    && validListStartOffset(p.listStartOffset)
    && (p.isFirstLineOfList === undefined || typeof p.isFirstLineOfList === 'boolean')
    && (p.checklistChecked === undefined || typeof p.checklistChecked === 'boolean')
}
export function validRangeAxes(axes: unknown): boolean {
  if (!Array.isArray(axes) || axes.length > 16) return false
  const seen = new Set<string>()
  for (const axis of axes) {
    if (!axis || typeof axis.tag !== 'string' || !/^[a-zA-Z0-9]{4}$/.test(axis.tag) || axis.tag === 'wght' ||
        seen.has(axis.tag) || !Number.isFinite(axis.value) || Math.abs(axis.value) > 10000) return false
    seen.add(axis.tag)
  }
  return true
}

export type TextRun = {
  /** Schema 38. Absent inherits the layer. Empty explicitly clears inherited axes. */
  variations?: TextStyle['variations']
  /** Optional per-range OpenType feature toggles in harfbuzz syntax ("ss01", "-liga"). */
  features?: string[]
  paragraph?: TextParagraph
  textCase?: TextCase
  color?: string
  underline?: boolean
  italic?: boolean
  strikethrough?: boolean
  link?: string
  start: number
  end: number
  fontId?: string
  fontSize?: number
  weight?: number
  /** Design pixels added after each cluster in the run. */
  letterSpacing?: number
  /** Multiplier of this run's font size. Overrides the node line-height floor on lines that use it. */
  lineHeight?: number
  /** Schema 43. Design-pixel baseline shift; positive raises the glyphs. Absent = 0. */
  baselineOffset?: number
}
export const defaultTextStyle = (): TextStyle => ({
  fontId: 'default',
  fallbacks: [],
  weight: 400,
  lineHeight: 1.35,
  letterSpacing: 0,
  wrap: false,
  align: 'start',
  direction: 'auto',
})
export type ComponentProperty = {
  name: string
  kind: 'text' | 'boolean' | 'instance-swap'
  targetKey: string
  /** Other layers that receive the same property value. */
  alsoTargets?: string[]
  /** Kept from the file even though no layer reference was present. */
  unbound?: boolean
  /** Curated component IDs prioritized in Instance Swap pickers. */
  preferredValues?: string[]
  /** Per-variant target keys for component-set-level properties (`variantId -> [componentKey, ...]`). */
  variantTargets?: Record<string, string[]>
  /** Authored per-variant starting values, preserved when a property is created across variants. */
  variantValues?: Record<string, string | boolean>
  defaultValue: string | boolean
}
export type ComponentInstance = {
  slotContents?: Record<string, string[]>
  componentId: string
  overrides: Record<string, Record<string, unknown>>
  propertyValues: Record<string, string | boolean>
}
export type Page = { id: string; name: string; children: string[]; background: string; guides?:RulerGuide[]; variableModes?: Record<string, string> }
export type AnnotationCategory = { id: string; label: string; color: string }
export type ReviewCategory = 'general' | 'development' | 'interaction' | 'accessibility' | 'content'
export type LocalReview = {
  id: string
  pageId: string
  position: Point
  nodeId?: string
  kind: 'comment' | 'annotation'
  resolved: boolean
  messages: { id: string; author: string; text: string; createdAt: number }[]
  category?: AnnotationCategory | ReviewCategory
  properties?: string[]
  pinnedProperties?: string[]
}
export type DesignDocument = {
  fdCompatibility?: FdCompatibility | null
  reviews?: LocalReview[]
  designSystem?: import('./design-system').DesignSystem
  prototype?: import('./prototype').Prototype
  colorManagement?: ColorSettings
  rasterProfile?: 'analytic' | 'figma' | 'figmaSoftware'
  fonts?: Record<string, { family: string; style?: string; data: string; index?: number; postscript?: string }>
  animations?: AnimationClip[]
  schemaVersion: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26 | 27 | 28 | 29 | 30 | 31 | 32 | 33 | 34 | 35 | 36 | 37 | 38 | 39 | 40 | 41 | 42 | 43 | 44
  id: string
  name: string
  pages: Page[]
  nodes: Record<string, DesignNode>
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isDocumentUuid = (value: string) => uuid.test(value)
export const uid = () => crypto.randomUUID()
export const identity = (): Matrix => [1, 0, 0, 1, 0, 0]
export const container = (n: DesignNode) => ['frame', 'section', 'group'].includes(n.kind)
export const maskChild = (doc: DesignDocument, n: DesignNode) =>
  n.booleanOperation
    ? undefined
    : n.children.map((id) => projectedNode(doc, id)).find((child) => child?.mask && child.visible)
export const paint = (color = '#818cf8', kind: Paint['kind'] = 'solid'): Paint => ({
  id: uid(),
  kind,
  color,
  opacity: 1,
  visible: true,
  angle: 90,
  stops: [
    { offset: 0, color },
    { offset: 1, color: '#f5b8dc' },
  ],
  fit: 'cover',
  blend: 'normal',
  ...(kind === 'mesh' ? { mesh: defaultMeshGradient() } : {}),
  ...(kind === 'pattern' ? { tile: defaultPatternTile() } : {}),
  ...(kind === 'shader' ? { shader: defaultShaderDefinition(uid()) } : {}),
})
export const stroke = (color = '#303344', width = 2): Stroke => ({
  id: uid(),
  paint: paint(color),
  width,
  align: 'center',
  cap: 'round',
  join: 'round',
  dash: '',
  visible: true,
})
/** Sketch's borderOptions.centerDashes is on for newly created borders. */
export const sketchDefaultStroke = (color = '#303344', width = 2): Stroke => ({
  ...stroke(color, width),
  centerDashes: true,
})
export const figmaDefaultStroke = (): Stroke => ({
  id: uid(),
  paint: paint('#000000'),
  width: 1,
  align: 'inside',
  cap: 'butt',
  join: 'miter',
  dash: '',
  visible: true,
})
/** Default translucent glass tint (sRGB #172033 at 35%). Glass tint alpha
 * lives in the authored color so CPU, native GPU and WebGPU keep one value. */
export const GLASS_DEFAULT_TINT_COLOR = 'color(srgb 0.090196 0.12549 0.2 / 0.35)'
export const GLASS_DEFAULT_TINT_OPACITY = 0.35
export const effect = (kind: Effect['kind']): Effect => ({
  id: uid(),
  kind,
  visible: true,
  radius: kind === 'glass' ? 12 : kind === 'texture' ? 2 : kind === 'shader' ? 0 : 8,
  x: 0,
  y: kind === 'shadow' ? 8 : 0,
  spread: 0,
  color: kind === 'glass' ? GLASS_DEFAULT_TINT_COLOR : '#172033',
  opacity: kind === 'noise' ? 0.2 : kind === 'glass' ? 0.5 : kind === 'shader' ? 1 : 0.25,
  amount: kind === 'glass' ? 14 : kind === 'texture' ? 3 : kind === 'noise' ? 0.5 : kind === 'shader' ? 0 : 0.65,
  ...(kind === 'shader' ? { shader: defaultShaderDefinition(uid()) } : {}),
  ...(kind === 'zoom-blur' ? {zoomBlur:{amount:10,center:[0.5,0.5] as [number,number]},radius:0,amount:0,opacity:1} : {}),
  ...(kind === 'motion-blur' ? {motionAngle:0} : {}),
  ...(kind === 'color-controls' ? { colorControls: defaultColorControls(), radius: 0, amount: 0, opacity: 1 } : {}),
  ...(kind === 'glass'
    ? { glass: { depth: 8, refraction: 0.5, dispersion: 0.3, lightAngle: 45, lightIntensity: 0.5 } }
    : {}),
  ...(kind === 'texture'
    ? { texture: { noiseSize: [8, 8] as [number, number], clipToShape: true } }
    : {}),
  ...(kind === 'noise'
    ? { noise: { mode: 'monotone' as const, density: 0.5, noiseSize: [4, 4] as [number, number], seed: 1 } }
    : {}),
})
/** Figma 126 default effect presets (Drop/Inner shadow: X=0, Y=4, Blur=4, Spread=0, #000000 25%). */
export const figmaDefaultEffect = (kind: Effect['kind']): Effect => {
  const base = effect(kind)
  if (kind === 'shadow') {
    return {
      ...base,
      x: 0,
      y: 4,
      radius: 4,
      spread: 0,
      color: '#000000',
      opacity: 0.25,
      showShadowBehindNode: false,
    }
  }
  if (kind === 'inner-shadow') {
    return {
      ...base,
      x: 0,
      y: 4,
      radius: 4,
      spread: 0,
      color: '#000000',
      opacity: 0.25,
    }
  }
  return base
}
export const defaultNodeNames: Readonly<Record<Kind, string>> = {
  slice: '切片',
  frame: '画板',
  section: '分区',
  group: '编组',
  rectangle: '矩形',
  ellipse: '椭圆',
  polygon: '多边形',
  star: '星形',
  line: '直线',
  vector: '矢量',
  text: '文字',
}
const defaultNodeNamesEn: Readonly<Record<Kind, string>> = {
  slice: 'Slice',
  frame: 'Frame',
  section: 'Section',
  group: 'Group',
  rectangle: 'Rectangle',
  ellipse: 'Ellipse',
  polygon: 'Polygon',
  star: 'Star',
  line: 'Line',
  vector: 'Vector',
  text: 'Text',
}
/** New-layer default name in the current interface language. */
export function defaultNodeName(kind: Kind, locale: 'zh-CN' | 'en') {
  return locale === 'en' ? defaultNodeNamesEn[kind] : defaultNodeNames[kind]
}
/** Localized name for a generated layer whose source name must stay intact. */
export function localizedGeneratedName(locale: 'zh-CN' | 'en', zh: string, en: string) {
  const names: Record<'zh-CN' | 'en', string> = { 'zh-CN': zh, en }
  return names[locale]
}
/** Derived fill/outline layer names follow the interface language, never the document. */
export function fillLayerName(sourceName: string, locale: 'zh-CN' | 'en') {
  return `${sourceName} / ${localizedGeneratedName(locale, '填充', 'Fill')}`
}
export function outlineLayerName(sourceName: string, locale: 'zh-CN' | 'en') {
  return `${sourceName} / ${localizedGeneratedName(locale, '描边轮廓', 'Outline')}`
}
/** True while a layer still carries a generated name in either interface
 * language. Preset creation tools that name their layer (Triangle, Rounded
 * Rectangle) keep that name through the commit. */
export function isDefaultNodeName(kind: Kind, name: string): boolean {
  return name === defaultNodeNames[kind] || name === defaultNodeNamesEn[kind]
}
export function node(kind: Kind, x = 0, y = 0, width = 160, height = 120): DesignNode {
  return {
    id: uid(),
    kind,
    name: defaultNodeNames[kind],
    transform: [1, 0, 0, 1, x, y],
    width,
    height,
    children: [],
    visible: true,
    locked: false,
    opacity: 1,
    blend: 'normal',
    fills:
      kind === 'slice' || kind === 'line' || kind === 'vector' || kind === 'group'
        ? []
        : [paint(kind === 'frame' ? '#ffffff' : kind === 'section' ? '#e7e8ef' :
            kind === 'polygon' || kind === 'star' ? '#d9d9d9' : '#818cf8')],
    strokes: kind === 'line' || kind === 'vector' ? [stroke()] : [],
    effects: [],
    radii: [0, 0, 0, 0],
    smoothing: 0,
    clip: kind === 'frame',
    mask: false,
    points: kind === 'star' ? 5 : 3,
    innerRadius: kind === 'star' ? (3 - Math.sqrt(5)) / 2 : 0.45,
    text: '双击编辑文字',
    fontSize: 28,
  }
}
export function blank(name = '未命名设计'): DesignDocument {
  return {
    schemaVersion: 2,
    rasterProfile: 'analytic',
    id: uid(),
    name,
    pages: [{ id: uid(), name: '页面 1', children: [], background: '#f5f5f5' }],
    nodes: {},
  }
}
export function blankForLocale(
  locale: 'zh-CN' | 'en',
  name?: string,
  colorProfile?: 'unmanaged' | 'srgb' | 'display-p3',
): DesignDocument {
  const document = locale === 'en' ? blank(name ?? 'Untitled') : blank(name)
  if (locale === 'en') document.pages[0].name = 'Page 1'
  if (colorProfile === 'srgb' || colorProfile === 'display-p3') {
    document.schemaVersion = 3
    document.rasterProfile = 'figma'
    document.colorManagement = {
      ...defaultColorSettings(),
      documentSpace: colorProfile,
      ...(colorProfile === 'display-p3' ? { compositingSpace: 'display-p3' as const } : {}),
    }
  }
  return document
}
export function demo(): DesignDocument {
  const d = blank('futureox-desgin · 探索画布')
  d.schemaVersion = 5
  const p = d.pages[0]
  p.name = '探索画布'
  const add = (n: DesignNode, parent?: DesignNode) => {
    d.nodes[n.id] = n
    ;(parent ? parent.children : p.children).push(n.id)
    return n
  }
  const section = add(node('section', 40, 35, 1150, 720))
  section.name = '01 / 视觉探索'
  section.fills = [paint('#e4e6ed')]
  section.radii = [24, 24, 24, 24]
  const board = add(node('frame', 30, 45, 700, 570), section)
  board.name = 'futureox-desgin / 工作空间'
  board.radii = [22, 22, 22, 22]
  board.effects = [effect('shadow')]
  const title = add(node('text', 45, 40, 540, 65), board)
  title.text = '让想法，自由生长。'
  title.fontSize = 38
  title.fills = [paint('#222438')]
  const sub = add(node('text', 47, 110, 570, 38), board)
  sub.text = '在无限画布上，构建属于你的下一种可能。'
  sub.fontSize = 16
  sub.fills = [paint('#828595')]
  const card = add(node('rectangle', 42, 180, 610, 245), board)
  card.radii = [22, 22, 22, 22]
  card.fills = [paint('#8073dd', 'linear')]
  card.fills[0].stops = [
    { offset: 0, color: '#666fda' },
    { offset: 0.6, color: '#a098e7' },
    { offset: 1, color: '#efc0d7' },
  ]
  const ball = add(node('ellipse', 320, 215, 180, 180), board)
  ball.fills = [paint('#ffcfae', 'radial')]
  ball.fills[0].stops = [
    { offset: 0, color: '#fff1d9' },
    { offset: 1, color: '#ed99b0' },
  ]
  const star = add(node('star', 120, 245, 125, 125), board)
  star.fills = [paint('#fff7e0')]
  star.transform = [0.96, 0.28, -0.28, 0.96, 120, 245]
  star.innerRadius = 0.65
  const glass = add(node('rectangle', 380, 290, 235, 100), board)
  glass.radii = [18, 18, 18, 18]
  glass.fills = [{ ...paint('#ffffff'), opacity: 0.14 }]
  glass.effects = [effect('glass')]
  glass.strokes = [{ ...stroke('#ffffff', 1), paint: { ...paint('#ffffff'), opacity: 0.5 } }]
  const caption = add(node('text', 410, 323, 180, 42), board)
  caption.text = 'Ideas in motion'
  caption.fontSize = 20
  caption.fills = [paint('#ffffff')]
  const foot = add(node('text', 45, 472, 550, 40), board)
  foot.text = '设计 · 编辑 · 创造'
  foot.fontSize = 18
  foot.fills = [paint('#686d85')]
  const small = add(node('frame', 760, 45, 355, 570), section)
  small.name = '色彩与材质'
  small.radii = [22, 22, 22, 22]
  small.fills = [paint('#faf9f5')]
  const st = add(node('text', 30, 35, 300, 50), small)
  st.text = '随心组合'
  st.fontSize = 27
  st.fills = [paint('#282b3d')]
  ;['#c8c0ee', '#f3ccac', '#b5d2cc'].forEach((c, i) => {
    const a = add(node('rectangle', 30 + i * 101, 110, 90, 110), small)
    a.radii = [16, 16, 16, 16]
    a.fills = [paint(c)]
  })
  const texture = add(node('rectangle', 30, 250, 293, 220), small)
  texture.radii = [20, 20, 20, 20]
  texture.fills = [paint('#cfbca5', 'linear')]
  texture.effects = [{ ...effect('noise'), opacity: 0.18, amount: 0.75 }]
  const hint = add(node('text', 48, 335, 250, 70), small)
  hint.text = 'Make space\nfor something new.'
  hint.fontSize = 24
  hint.fills = [paint('#4b4139')]
  return d
}
const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
const wellFormed = (value: string) => {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = value.charCodeAt(++i)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
    } else if (c >= 0xdc00 && c <= 0xdfff) return false
  }
  return true
}
export const PROTOTYPE_FLOW_SCHEMA = 35
/** Sketch "fix position when scrolling" layer flag. */
export const PROTOTYPE_FIXED_SCHEMA = 37
/** Figma sticky scroll and overlay backdrop color, opacity, and outside-click. */
export const PROTOTYPE_STICKY_SCHEMA = 39
export const validFlowName = (name: string) => !!name.trim() && [...name].length <= 200 && wellFormed(name)
export function validatePrototypeFlows(doc: DesignDocument, value: unknown) {
  if (value === undefined) return
  if (!Array.isArray(value)) throw new Error('无效的原型流程')
  const ids = new Set<string>(), starts = new Set<string>()
  for (const flow of value) {
    if (!isObject(flow) || Object.keys(flow).some(key => !['id', 'name', 'startNode', 'description'].includes(key)) ||
        (flow.description !== undefined && (typeof flow.description !== 'string' || !wellFormed(flow.description) || utf8ByteLength(flow.description) > 2000)) ||
        typeof flow.id !== 'string' || !flow.id.trim() || !wellFormed(flow.id) || utf8ByteLength(flow.id) > 128 || ids.has(flow.id) ||
        typeof flow.name !== 'string' || !validFlowName(flow.name) ||
        typeof flow.startNode !== 'string' || starts.has(flow.startNode))
      throw new Error('无效或重复的原型流程')
    const startNode = projectedNode(doc, flow.startNode)
    if (!startNode || startNode.kind !== 'frame' || startNode.instanceOrigin) throw new Error('无效或重复的原型流程')
    ids.add(flow.id)
    starts.add(flow.startNode)
  }
}
/** Locale-specific duplicate suffix. The 200-character budget belongs to copyName. */
export function duplicateName(name: string, locale: 'zh-CN' | 'en') {
  return copyName(name, locale === 'en' ? ' copy' : ' 副本')
}
export function copyName(name: string, suffix: string) {
  let result = ''
  for (const character of name) {
    if (result.length + character.length + suffix.length > 200) break
    result += character
  }
  return result + suffix
}
/** Empty node maps are legacy-compatible; an explicit override (even {}) has semantics. */
/** The nodes of hasLocalTools. */
export function localToolsNode(n: DesignNode | undefined): boolean {
  return !!n?.board || !!n?.connector || !!n?.textPath || !!n?.pathOffset || n?.kind==='slice' || n?.network?.filledFaces!==undefined ||
    !!n?.exportSettings?.some(s=>!['png','svg'].includes(s.format))
}
export function hasLocalTools(d:DesignDocument, nodes = documentNodeValues(d)){
  return !!d.reviews?.length || !!d.designSystem?.annotationCategories?.length || nodes.some(localToolsNode)
}
export function hasRulerGuides(d:DesignDocument, nodes = documentNodeValues(d)){return d.pages.some(p=>!!p.guides?.length)||nodes.some(n=>!!n?.guides?.length)}
/** Frame guides and prototype overflow are frame-level schema 12 fields. */
export function hasSchema12FrameProperties(d: Pick<DesignDocument, 'nodes'>, nodes = documentNodeValues(d)): boolean {
  return nodes.some(n => n?.layoutGrid != null || n?.layoutGrids?.length || n?.prototypeOverflow != null)
}
const gradientBlurEffect = (effect: Effect) => !!(effect.gradientBlur || effect.inactiveGradientBlur)
/** The nodes of hasGradientBlur. */
export function gradientBlurNode(n: DesignNode | undefined): boolean {
  return !!(n?.effects?.some(gradientBlurEffect) ||
    n?.instance?.overrides && Object.values(n.instance.overrides).some(o => Array.isArray(o.effects) && o.effects.some(gradientBlurEffect)))
}
/** hasGradientBlur once no node carries it. */
export const gradientBlurAfterNodes = (d: Pick<DesignDocument,'nodes'|'animations'|'designSystem'>): boolean =>
  !!d.animations?.some(c => c.tracks.some(t => t.keyframes.some(k => k.value.effects.some(gradientBlurEffect)))) ||
  Object.values(d.designSystem?.styles || {}).some(s => s.kind === 'effect' && Array.isArray(s.value) && s.value.some(gradientBlurEffect))
export function hasGradientBlur(d: Pick<DesignDocument,'nodes'|'animations'|'designSystem'>, nodes = documentNodeValues(d)): boolean {
  return nodes.some(gradientBlurNode) || gradientBlurAfterNodes(d)
}
/** The nodes of hasLocalVariableModes. */
export function localVariableModesNode(n: DesignNode | undefined): boolean {
  return !!((n?.variableModes && Object.keys(n.variableModes).length > 0) ||
    n?.instance?.overrides && Object.values(n.instance.overrides).some(
      (fields) => isObject(fields) && Object.hasOwn(fields, 'variableModes'),
    ))
}
export function hasLocalVariableModes(d: Pick<DesignDocument, 'nodes'> & { pages?: Page[] }, nodes = documentNodeValues(d)): boolean {
  return (d.pages?.some((p) => Object.keys(p.variableModes || {}).length > 0) ?? false) || nodes.some(localVariableModesNode)
}
/** Validate before resolution as well as on save, including preview fast paths. */
/** Schema-13 authored image adjustments (Figma imageColorAdjust). */
const adjustedPaints = (paints: unknown) =>
  Array.isArray(paints) && paints.some((p: Paint) => p?.kind === 'image' && p.adjust != null)
/** The nodes of hasImageAdjusts. */
export function imageAdjustsNode(n: DesignNode | undefined): boolean {
  return !!(adjustedPaints(n?.fills) || adjustedPaints(n?.strokes?.map((s: Stroke) => s?.paint)) ||
    n?.instance?.overrides && Object.values(n.instance.overrides).some(
      (fields) => isObject(fields) && (adjustedPaints(fields.fills) || adjustedPaints(fields.strokes)),
    ))
}
/** hasImageAdjusts once no node carries it. */
export const imageAdjustsAfterNodes = (d: Pick<DesignDocument,'nodes'|'animations'|'designSystem'>): boolean =>
  !!d.animations?.some(c => c.tracks.some(t => t.keyframes.some(k => adjustedPaints(k.value.fills) || adjustedPaints(k.value.strokes.map((s: Stroke) => s.paint))))) ||
  Object.values(d.designSystem?.styles || {}).some(s => s.kind === 'paint' && Array.isArray(s.value) && adjustedPaints(s.value))
export function hasImageAdjusts(d: Pick<DesignDocument,'nodes'|'animations'|'designSystem'>, nodes = documentNodeValues(d)): boolean {
  return nodes.some(imageAdjustsNode) || imageAdjustsAfterNodes(d)
}
/** Schema-14 authored pattern tiling (pattern fill). */
const tiledPaints = (paints: unknown) =>
  Array.isArray(paints) && paints.some((p: Paint) => p?.kind === 'image' && p.tile != null)
/** The nodes of hasPatternTiles. */
export function patternTilesNode(n: DesignNode | undefined): boolean {
  return !!(tiledPaints(n?.fills) || tiledPaints(n?.strokes?.map((s: Stroke) => s?.paint)) ||
    n?.instance?.overrides && Object.values(n.instance.overrides).some(
      (fields) => isObject(fields) && (tiledPaints(fields.fills) || tiledPaints(fields.strokes)),
    ))
}
/** hasPatternTiles once no node carries it. */
export const patternTilesAfterNodes = (d: Pick<DesignDocument,'nodes'|'animations'|'designSystem'>): boolean =>
  !!d.animations?.some(c => c.tracks.some(t => t.keyframes.some(k => tiledPaints(k.value.fills) || tiledPaints(k.value.strokes.map((s: Stroke) => s.paint))))) ||
  Object.values(d.designSystem?.styles || {}).some(s => s.kind === 'paint' && Array.isArray(s.value) && tiledPaints(s.value))
export function hasPatternTiles(d: Pick<DesignDocument,'nodes'|'animations'|'designSystem'>, nodes = documentNodeValues(d)): boolean {
  return nodes.some(patternTilesNode) || patternTilesAfterNodes(d)
}
export function validateVariableModes(d: DesignDocument) {
  validateNodeVariableModes(d, documentNodeValues(d))
}
// `localModes` is the node part of hasLocalVariableModes when the caller already walked the nodes (scanSchemaFeatures).
function validateNodeVariableModes(d: DesignDocument, nodes: DesignNode[], localModes?: boolean) {
  if (d.schemaVersion < 6 && (localModes ?? hasLocalVariableModes(d)))
    throw new Error('局部变量模式需要设计文件版本 6')
  const validateModes = (modes: unknown) => {
    if (
      !isObject(modes) ||
      Object.keys(modes).length > 128 ||
      Object.entries(modes).some(([id, mode]) => {
        const collection = d.designSystem?.collections?.[id]
        return (
          typeof mode !== 'string' ||
          !Object.hasOwn(d.designSystem?.collections || {}, id) ||
          !Array.isArray(collection?.modes) ||
          !collection.modes.includes(mode)
        )
      })
    )
      throw new Error('局部变量模式或集合无效')
  }
  for (const page of d.pages) {
    if (page?.variableModes !== undefined) {
      if (!d.designSystem) throw new Error('页面变量模式需要设计系统')
      validateModes(page.variableModes)
    }
  }
  for (const n of nodes) {
    if (n?.variableModes !== undefined) validateModes(n.variableModes)
    if (n?.instance?.overrides) for (const fields of Object.values(n.instance.overrides)) {
      if (!isObject(fields)) throw new Error('实例覆盖数据无效')
      if (Object.hasOwn(fields, 'variableModes')) {
        if (!d.designSystem) throw new Error('局部变量模式覆盖需要设计系统')
        validateModes(fields.variableModes)
      }
    }
  }
}
/** Local numeric contract shared by full admission and immutable transform edits. */
export function validNodeTransform(value: unknown): value is Matrix {
  if (!Array.isArray(value) || value.length !== 6) return false
  for (let i = 0; i < 6; i++) {
    const v = value[i]
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 1e7) return false
  }
  return Math.abs(value[0] * value[3] - value[1] * value[2]) >= 1e-9
}

// Dense local wire IDs are common in imported paths. Reuse their immutable
// alphabet only after checking every actual ID in order. Arbitrary IDs retain
// exact Set membership, including duplicate detection.
function networkIndex(prefix: string) {
  const ids = Array.from({ length: 256 }, (_, i) => prefix + i)
  return { ids, positions: new Map(ids.map((id, i) => [id, i])) }
}
const vertexIndex = networkIndex('v'), edgeIndex = networkIndex('e'), numericIndex = networkIndex('')
// Positive results for locally owned immutable data. Document-wide references,
// fonts on a new catalogue and network rules for a different schema are checked
// by their ordinary paths. Weak keys do not retain documents or asset bytes.
const validatedFontCatalogues = new WeakSet<object>()
const validatedNetworkSchemas = new WeakMap<NonNullable<DesignNode['network']>, number>()
const validatedVectorGeometrySchemas = new WeakMap<NonNullable<DesignNode['vectorGeometry']>, number>()

function networkIdDomain(rows: { id: string }[], index: ReturnType<typeof networkIndex>) {
  const table = rows[0]?.id === '0' ? numericIndex : index
  const size = rows.length
  let indexed = size <= table.ids.length
  for (let i = 0; indexed && i < size; i++) indexed = rows[i]?.id === table.ids[i]
  if (indexed) return { size, has: (id: string) => (table.positions.get(id) ?? Infinity) < size }
  return new Set(rows.map(row => row.id))
}

// Every schema gate in validateDocument that asks whether any node carries a feature. Each gate
// used to walk the whole node list on its own, so a large document at an old schema version paid
// for sixteen walks of the same nodes. The gates now walk together, once, in the order they are
// asked. A gate still stops at its first node, as its own walk did. A document-level fact that
// already settles a gate spares its walk. An exception from a gate's walk waits for that gate's
// turn and is thrown there, so a malformed document is refused by the same gate with the same
// error. Nothing is read from a node that the schema version leaves no gate for.
const FEATURE_LOCAL_TOOLS = 1 << 0, FEATURE_VARIABLE_MODES = 1 << 1, FEATURE_GRADIENT_BLUR = 1 << 2,
  FEATURE_IMAGE_ADJUSTS = 1 << 3, FEATURE_PATTERN_TILES = 1 << 4, FEATURE_SCHEMA_20 = 1 << 5,
  FEATURE_EFFECT_19 = 1 << 6, FEATURE_SCHEMA_15 = 1 << 7, FEATURE_STROKE_MARKERS = 1 << 8,
  FEATURE_LAYER_EXPORTS = 1 << 9, FEATURE_SCHEMA_21 = 1 << 10, FEATURE_SCHEMA_27 = 1 << 11,
  FEATURE_SCHEMA_33 = 1 << 12, FEATURE_SCHEMA_37 = 1 << 13, FEATURE_SCHEMA_38 = 1 << 14,
  FEATURE_SCHEMA_42 = 1 << 15
type SchemaFeatureScan = {
  /** One gate's answer; the exception its own walk met is thrown in its place. */
  has(bit: number): boolean
  /** The first effect the schema-19 gate matched, as findDocumentEffect returned it. */
  effect19(): Effect | undefined
}
function scanSchemaFeatures(d: DesignDocument, featureDoc: DesignDocument, nodes: DesignNode[], matchEffect: (e: Effect) => boolean): SchemaFeatureScan {
  const version = d.schemaVersion
  // Gates still walking, gates answered by a node, gates whose walk met an exception.
  let pending = 0, found = 0, failed = 0, effect: Effect | undefined
  const errors: unknown[] = []
  const before = (bit: number, test: () => unknown) => {
    try { if (test()) found |= bit; else pending |= bit }
    catch (error) { failed |= bit; errors[31 - Math.clz32(bit)] = error }
  }
  if (version < 10) before(FEATURE_LOCAL_TOOLS, () => !!featureDoc.reviews?.length || !!featureDoc.designSystem?.annotationCategories?.length)
  if (version < 6) before(FEATURE_VARIABLE_MODES, () => featureDoc.pages?.some(p => Object.keys(p.variableModes || {}).length > 0) ?? false)
  if (version < 20) before(FEATURE_SCHEMA_20, () => schema20BeforeNodes(featureDoc))
  if (version < 38) before(FEATURE_SCHEMA_38, () => Object.keys(featureDoc.designSystem?.sketchDatasets ?? {}).length)
  pending |= (version < 9 ? FEATURE_GRADIENT_BLUR : 0) | (version < 13 ? FEATURE_IMAGE_ADJUSTS : 0) |
    (version < 14 ? FEATURE_PATTERN_TILES : 0) | (version < 19 ? FEATURE_EFFECT_19 : 0) | (version < 15 ? FEATURE_SCHEMA_15 : 0) |
    (version < 8 ? FEATURE_STROKE_MARKERS | FEATURE_LAYER_EXPORTS : 0) | (version < 21 ? FEATURE_SCHEMA_21 : 0) |
    (version < 27 ? FEATURE_SCHEMA_27 : 0) | (version < 33 ? FEATURE_SCHEMA_33 : 0) | (version < 37 ? FEATURE_SCHEMA_37 : 0) |
    (version < 42 ? FEATURE_SCHEMA_42 : 0)
  let gate = 0
  for (let index = 0; pending && index < nodes.length; index++) {
    const n = nodes[index]
    // Every scan skipped a node that is nothing; each read below is its own, in gate order.
    if (!n) continue
    try {
      if (pending & FEATURE_LOCAL_TOOLS) { gate = FEATURE_LOCAL_TOOLS; if (localToolsNode(n)) { found |= gate; pending ^= gate } }
      if (pending & FEATURE_VARIABLE_MODES) { gate = FEATURE_VARIABLE_MODES; if (localVariableModesNode(n)) { found |= gate; pending ^= gate } }
      if (pending & FEATURE_GRADIENT_BLUR) { gate = FEATURE_GRADIENT_BLUR; if (gradientBlurNode(n)) { found |= gate; pending ^= gate } }
      if (pending & FEATURE_IMAGE_ADJUSTS) { gate = FEATURE_IMAGE_ADJUSTS; if (imageAdjustsNode(n)) { found |= gate; pending ^= gate } }
      if (pending & FEATURE_PATTERN_TILES) { gate = FEATURE_PATTERN_TILES; if (patternTilesNode(n)) { found |= gate; pending ^= gate } }
      if (pending & FEATURE_SCHEMA_20) { gate = FEATURE_SCHEMA_20; if (schema20Node(n)) { found |= gate; pending ^= gate } }
      if (pending & FEATURE_EFFECT_19) { gate = FEATURE_EFFECT_19; const hit = findNodeEffect(n, matchEffect); if (hit) { effect = hit; found |= gate; pending ^= gate } }
      if (pending & FEATURE_SCHEMA_15) { gate = FEATURE_SCHEMA_15; if (schema15Node(n)) { found |= gate; pending ^= gate } }
      if (pending & FEATURE_STROKE_MARKERS) { gate = FEATURE_STROKE_MARKERS; if (strokeMarkersNode(n)) { found |= gate; pending ^= gate } }
      if (pending & FEATURE_LAYER_EXPORTS) { gate = FEATURE_LAYER_EXPORTS; if (layerExportsNode(n)) { found |= gate; pending ^= gate } }
      if (pending & FEATURE_SCHEMA_21) { gate = FEATURE_SCHEMA_21; if (schema21Node(n)) { found |= gate; pending ^= gate } }
      if (pending & FEATURE_SCHEMA_27) { gate = FEATURE_SCHEMA_27; if (schema27Node(n)) { found |= gate; pending ^= gate } }
      if (pending & FEATURE_SCHEMA_33) { gate = FEATURE_SCHEMA_33; if (schema33Node(n)) { found |= gate; pending ^= gate } }
      if (pending & FEATURE_SCHEMA_37) { gate = FEATURE_SCHEMA_37; if (schema37Node(n)) { found |= gate; pending ^= gate } }
      if (pending & FEATURE_SCHEMA_38) { gate = FEATURE_SCHEMA_38; if (schema38Node(n)) { found |= gate; pending ^= gate } }
      if (pending & FEATURE_SCHEMA_42) { gate = FEATURE_SCHEMA_42; if (schema42Node(n)) { found |= gate; pending ^= gate } }
    } catch (error) {
      // That gate's own walk met this exception at this node and would have stopped here. The
      // gates after it ask later, so they are not read for this node.
      failed |= gate; errors[31 - Math.clz32(gate)] = error; pending ^= gate
    }
  }
  return {
    has(bit) {
      if (failed & bit) throw errors[31 - Math.clz32(bit)]
      if (found & bit) return true
      switch (bit) {
        case FEATURE_GRADIENT_BLUR: return gradientBlurAfterNodes(featureDoc)
        case FEATURE_IMAGE_ADJUSTS: return imageAdjustsAfterNodes(featureDoc)
        case FEATURE_PATTERN_TILES: return patternTilesAfterNodes(featureDoc)
        case FEATURE_SCHEMA_20: return schema20AfterNodes(featureDoc)
        case FEATURE_SCHEMA_15: return schema15AfterNodes(featureDoc)
        case FEATURE_STROKE_MARKERS: return strokeMarkersAfterNodes(featureDoc)
        case FEATURE_SCHEMA_37: return schema37AfterNodes(featureDoc)
        case FEATURE_SCHEMA_38: return schema38AfterNodes(featureDoc)
        case FEATURE_SCHEMA_42: return schema42AfterNodes(featureDoc)
        default: return false
      }
    },
    effect19() {
      if (failed & FEATURE_EFFECT_19) throw errors[6]
      return found & FEATURE_EFFECT_19 ? effect : findDocumentEffectAfterNodes(d, matchEffect)
    },
  }
}
/** Page-scoped admission of an already valid document. Cold pages are not rechecked. */
export type DocumentValidationScope = { pageId: string; ids: readonly string[] }
export const TABLE_MAX_ROWS = 50
export const TABLE_MAX_COLUMNS = 30
export const TABLE_MAX_CELLS = 600
const boardKinds = [
  'sticky',
  'table',
  'code-block',
  'spec',
  'shape-whiteboard-square',
  'shape-whiteboard-ellipse',
  'shape-whiteboard-rounded-rectangle',
  'shape-whiteboard-triangle-up',
  'shape-whiteboard-triangle-down',
  'shape-whiteboard-diamond',
  'sites-responsive-set',
]
const codeLanguages = ['plain', 'javascript', 'typescript', 'rust', 'python', 'json']
export function validateDocument(value: unknown, scope?: DocumentValidationScope): DesignDocument {
  if (
    !isObject(value) ||
    ![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44].includes(value.schemaVersion as number) ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    !Array.isArray(value.pages) ||
    !hasDocumentNodeTable(value)
  )
    throw new Error('无效的设计文件或不支持的格式版本')
  validateFdCompatibility(value.fdCompatibility)
  const d = value as unknown as DesignDocument
  validateDevMeasuresExtension(d)
  if (!scope) validateSketchDataCatalog(d.designSystem?.sketchDatasets, d.schemaVersion)
  if (d.prototype?.flows !== undefined) {
    if (d.schemaVersion < PROTOTYPE_FLOW_SCHEMA) throw new Error('多原型流程需要设计文件版本 35')
    validatePrototypeFlows(d, d.prototype.flows)
  }
  if (hasExtendedPrototypeTriggers(d) && d.schemaVersion < PROTOTYPE_TRIGGER_SCHEMA)
    throw new Error('扩展原型触发器需要设计文件版本 37')
  // Reuse one local enumeration while retaining every validation below.
  // This is not a cached validity certificate for mutable document objects.
  // A page scope validates the edited nodes only. The caller has already proved
  // the previous snapshot and that this edit did not retarget cold pages.
  let nodeIds: readonly string[]
  let nodes: DesignNode[]
  if (scope) {
    const scopedIds: string[] = [], scopedNodes: DesignNode[] = []
    for (let index = 0; index < scope.ids.length; index++) {
      const id = scope.ids[index], node = lookupDocumentNode(d, id)
      if (node) { scopedIds.push(id); scopedNodes.push(node) }
    }
    nodeIds = scopedIds
    nodes = scopedNodes
  } else {
    nodeIds = projectedIds(d)
    nodes = documentNodeValues(d)
  }
  const featureDoc = scope
    ? { ...projectionRoot(d), nodes: Object.fromEntries(nodeIds.map((id, index) => [id, nodes[index]])) } as DesignDocument
    : d
  let guideCount=0
  const validateGuides=(guides:unknown,frame=true)=>{
    if(guides===undefined)return
    if(!Array.isArray(guides)||guides.length>1000||(guides.length&&(d.schemaVersion<11||!frame)))throw new Error('参考线需要版本11，且只能属于页面/画板/分区')
    const ids=new Set<string>()
    for(const g of guides){if(!isObject(g)||typeof g.id!=='string'||!g.id||g.id.length>128||ids.has(g.id)||!['x','y'].includes(String(g.axis))||typeof g.position!=='number'||!Number.isFinite(g.position)||Math.abs(g.position)>1e7||Object.keys(g).some(k=>!['id','axis','position'].includes(k)))throw new Error('无效参考线');ids.add(g.id)}
    guideCount+=guides.length;if(guideCount>20000)throw new Error('参考线数量超限')
  }
  for(const page of d.pages)validateGuides(page?.guides)
  if (d.rasterProfile !== undefined && !['analytic', 'figma', 'figmaSoftware'].includes(d.rasterProfile))
    throw new Error('未知的文档渲染模式')
  if (!isDocumentUuid(d.id) || !d.name.trim() || d.name.length > 200 || !wellFormed(d.name))
    throw new Error('文档标识或名称无效')
  if(d.reviews!==undefined){
    if(!Array.isArray(d.reviews)||d.reviews.length>2000||(d.reviews.length&&d.schemaVersion<10))throw new Error('本地评论需要版本10')
    const ids=new Set<string>()
    for(const r of d.reviews){
      if(!r||typeof r.id!=='string'||!r.id||r.id.length>128||ids.has(r.id)||!r.position||![r.position.x,r.position.y].every(v=>Number.isFinite(v)&&Math.abs(v)<=1e7)||!d.pages.some(p=>p.id===r.pageId)||(r.nodeId!==undefined&&!lookupDocumentNode(d,r.nodeId))||!['comment','annotation'].includes(r.kind)||typeof r.resolved!=='boolean'||!Array.isArray(r.messages)||!r.messages.length||r.messages.length>1000)throw new Error('本地评论无效')
      if(r.category!==undefined){
        const c=r.category
        if(typeof c==='string'){
          if(!['general','development','interaction','accessibility','content'].includes(c))throw new Error('标注分类无效')
        }else{
          if(!c||typeof c.id!=='string'||!c.id||c.id.length>128||typeof c.label!=='string'||!c.label.trim()||c.label.length>200||typeof c.color!=='string'||!c.color.trim()||c.color.length>64||!validColor(c.color,!!d.colorManagement))throw new Error('标注分类无效')
        }
      }
      if(r.properties!==undefined){
        if(!Array.isArray(r.properties)||r.properties.length>64||r.properties.some(p=>typeof p!=='string'||!p.trim()||p.length>128))throw new Error('标注属性无效')
      }
      if(r.pinnedProperties!==undefined){
        if(!Array.isArray(r.pinnedProperties)||r.pinnedProperties.length>16||r.pinnedProperties.some(prop=>typeof prop!=='string'||!prop||prop.length>64))throw new Error('本地评论无效')
      }
      ids.add(r.id)
      for(const m of r.messages){if(!m||typeof m.id!=='string'||!m.id||m.id.length>128||ids.has(m.id)||typeof m.author!=='string'||!m.author||m.author.length>200||typeof m.text!=='string'||!m.text.trim()||m.text.length>10000||!Number.isSafeInteger(m.createdAt)||m.createdAt<0)throw new Error('本地评论消息无效');ids.add(m.id)}
    }
  }
  // One walk of the nodes answers every schema gate below.
  const features = scanSchemaFeatures(d, featureDoc, nodes, e => usesZoomBlur(e) ||
    (d.schemaVersion < 18 && usesSpatialBlur(e)) || (d.schemaVersion < 17 && usesColorControls(e)))
  if (d.schemaVersion < 10 && features.has(FEATURE_LOCAL_TOOLS)) throw new Error('本地扩展工具需要设计文件版本10')
  validateNodeVariableModes(featureDoc, nodes, d.schemaVersion < 6 ? features.has(FEATURE_VARIABLE_MODES) : undefined)
  if (d.designSystem) {
    const hiddenFlag = (value: unknown) => value === undefined || typeof value === 'boolean'
    for (const collection of Object.values(d.designSystem.collections ?? {})) {
      if (!hiddenFlag(collection?.hiddenFromPublishing)) throw new Error('变量集合隐藏发布标记无效')
    }
    for (const variable of Object.values(d.designSystem.variables ?? {})) {
      if (!hiddenFlag(variable?.hiddenFromPublishing)) throw new Error('变量隐藏发布标记无效')
    }
    for (const style of Object.values(d.designSystem.styles ?? {})) {
      if (!hiddenFlag(style?.hiddenFromPublishing)) throw new Error('共享样式隐藏发布标记无效')
      if (style?.kind === 'paint') {
        const paints = Array.isArray(style.value) ? style.value : [style.value]
        const invalidPaint = (p: any) => p && typeof p === 'object' &&
          (p.kind === 'shader' || p.shader !== undefined) && (p.kind !== 'shader' || shaderError(p.shader) !== undefined)
        if (paints.some(invalidPaint) || (style.strokes ?? []).some((s: any) => invalidPaint(s?.paint)))
          throw new Error('共享样式着色器无效')
      } else if (style?.kind === 'effect') {
        const effects = Array.isArray(style.value) ? style.value : [style.value]
        const invalidEffect = (e: any) => e && typeof e === 'object' &&
          (e.kind === 'shader' || e.shader !== undefined) && (e.kind !== 'shader' || shaderError(e.shader) !== undefined)
        if (effects.some(invalidEffect) || (style.effects ?? []).some(invalidEffect))
          throw new Error('共享样式着色器无效')
      }
    }
  }
  if (d.schemaVersion < 9 && features.has(FEATURE_GRADIENT_BLUR)) throw new Error('渐变模糊需要设计文件版本 9')
  if (d.schemaVersion < 13 && features.has(FEATURE_IMAGE_ADJUSTS)) throw new Error('图片调整需要设计文件版本 13')
  if (d.schemaVersion < 14 && features.has(FEATURE_PATTERN_TILES)) throw new Error('图案平铺需要设计文件版本 14')
  if (d.schemaVersion < 20 && features.has(FEATURE_SCHEMA_20)) throw new Error('段落和文本垂直对齐需要设计文件版本 20')
  if (d.schemaVersion < 19) {
    const unsupported = features.effect19()
    if (unsupported) {
      if (usesZoomBlur(unsupported)) throw new Error('缩放模糊需要设计文件版本 19')
      if (usesSpatialBlur(unsupported) && d.schemaVersion < 18) throw new Error('高斯与运动模糊需要设计文件版本 18')
      throw new Error('颜色调整需要设计文件版本 17')
    }
  }
  if (d.schemaVersion < 15 && features.has(FEATURE_SCHEMA_15)) throw new Error('此设计功能需要设计文件版本 15')
  if (d.schemaVersion < 8 && (features.has(FEATURE_STROKE_MARKERS) || features.has(FEATURE_LAYER_EXPORTS))) throw new Error('描边端点需要设计文件版本 8')
  if (d.schemaVersion < 21 && features.has(FEATURE_SCHEMA_21)) throw new Error('片段字距或行高需要设计文件版本 21')
  if (d.schemaVersion < 27 && features.has(FEATURE_SCHEMA_27)) throw new Error('斜体文字区间需要设计文件版本 27')
  if (d.schemaVersion < 33 && features.has(FEATURE_SCHEMA_33)) throw new Error('文字列表需要设计文件版本 33')
  if (d.schemaVersion < 37 && features.has(FEATURE_SCHEMA_37)) throw new Error('文字换行样式和末尾截断需要设计文件版本 37')
  for (const style of Object.values(featureDoc.designSystem?.styles ?? {})) {
    if (style.sketchCorners !== undefined &&
        (d.schemaVersion < 38 || style.kind !== 'paint' || !validSharedCorners(style.sketchCorners)))
      throw new Error('共享样式的角属性无效或文件版本低于 38')
  }
  if (d.schemaVersion < INDIVIDUAL_STROKE_SCHEMA && prototypeNeedsSchema38(featureDoc))
    throw new Error('原型媒体、替换页面和动画动作需要设计文件版本 38')
  if (d.schemaVersion < INDIVIDUAL_STROKE_SCHEMA && features.has(FEATURE_SCHEMA_38)) {
    if (nodes.some(hasTextRangeAxes)) throw new Error('文字区间的可变字体轴需要设计文件版本 38')
    throw new Error('独立四边描边需要设计文件版本 38')
  }
  if (d.schemaVersion < GRADIENT_SPREAD_SCHEMA && features.has(FEATURE_SCHEMA_42))
    throw new Error('SVG 渐变扩展模式需要设计文件版本 42')
  if (d.schemaVersion < TEXT_BASELINE_OFFSET_SCHEMA && hasSchema43Features(featureDoc, nodes))
    throw new Error('文字基线偏移需要设计文件版本 43')
  if (d.schemaVersion < SHADER_CODE_LAYER_SCHEMA && hasSchema44Features(featureDoc, nodes))
    throw new Error('自定义着色器和代码图层需要设计文件版本 44')
  // Mirror scene::Document::validate and animation::validate schema gates.
  // This pre-initialization boundary is not a replacement for full Rust validation.
  const prototypeInteractions = d.prototype?.interactions
  if (prototypeInteractions) {
    const interactionEntries = Object.entries(prototypeInteractions)
    if (interactionEntries.length > 20000) throw new Error('原型交互数量超限')
    for (const [ownerId, events] of interactionEntries) {
      if (!lookupDocumentNode(d, ownerId) || !Array.isArray(events) || events.length > 32)
        throw new Error('无效的原型事件目标或数量超限')
      for (const event of events) {
        if (!isPrototypeTrigger(event?.trigger)) throw new Error('无效的原型触发器')
        if (event.delayMs !== undefined && (typeof event.delayMs !== 'number' || !Number.isFinite(event.delayMs) || event.delayMs < 0 || event.delayMs > 3600000))
          throw new Error('无效的原型延迟时间')
        if (event.mediaHitTimeMs !== undefined && (typeof event.mediaHitTimeMs !== 'number' || !Number.isInteger(event.mediaHitTimeMs) || event.mediaHitTimeMs < 0 || event.mediaHitTimeMs > 3600000))
          throw new Error('无效的原型媒体触发时间')
        if (event.key !== undefined && (event.trigger !== 'key' || normalizePrototypeKey(event.key) !== event.key))
          throw new Error('无效的原型按键')
        if (event.trigger === 'key' && event.key === undefined) throw new Error('无效的原型按键')
        if (event.endActions !== undefined && event.trigger !== 'while-hovering' && event.trigger !== 'while-pressing')
          throw new Error('悬停或按住的结束动作不能挂在一次性触发器上')
        if (hasLogic(event.actions) && d.schemaVersion < 15) throw new Error('Prototype logic requires schema 15')
        if (event.endActions && hasLogic(event.endActions) && d.schemaVersion < 15) throw new Error('Prototype logic requires schema 15')
        validateLogicActions(d, event.actions)
        if (event.endActions) validateLogicActions(d, event.endActions)
        for (const act of allActions([...event.actions, ...(event.endActions ?? [])])) {
          if (act.durationMs !== undefined && (typeof act.durationMs !== 'number' || !Number.isFinite(act.durationMs) || act.durationMs < 0 || act.durationMs > 10000))
            throw new Error('原型过渡时长不能超过 10000 毫秒')
          if (act.springParams?.initialVelocity !== undefined && (typeof act.springParams.initialVelocity !== 'number' || !Number.isFinite(act.springParams.initialVelocity) || Math.abs(act.springParams.initialVelocity) > 1e6))
            throw new Error('原型弹簧初始速度无效')
          if ((act.alignX !== undefined || act.alignY !== undefined) && (act.kind !== 'scroll-to' ||
              (act.alignX !== undefined && !['start', 'center', 'end'].includes(act.alignX)) ||
              (act.alignY !== undefined && !['start', 'center', 'end'].includes(act.alignY))))
            throw new Error('原型滚动对齐参数无效')
        }
      }
    }
  }
  if (d.schemaVersion < 4 && (d.designSystem != null || d.prototype != null))
    throw new Error('设计系统和原型需要设计文件版本 4')
  const hasMaterialParameters = (effects: unknown) =>
    Array.isArray(effects) && effects.some((e) => isObject(e) && (e.glass != null || e.texture != null))
  if (d.schemaVersion < 5 && (
    Object.values(d.designSystem?.styles || {}).some((s) => s?.kind === 'effect' && hasMaterialParameters(s.value)) ||
    (Array.isArray(d.animations) && d.animations.some((c) =>
      Array.isArray(c?.tracks) && c.tracks.some((t) =>
        Array.isArray(t?.keyframes) && t.keyframes.some((k) => hasMaterialParameters(k?.value?.effects)))))
  )) throw new Error('材质参数需要设计文件版本 5')
  validateAnimatedLayoutSpacing(d)
  validateAnimatedSpatialPose(d)
  validateMotionTracks(d)
  const limits = resourceLimits()
  if (d.fonts !== undefined && !validatedFontCatalogues.has(d.fonts)) {
    if (!isObject(d.fonts) ||
      Object.keys(d.fonts).length > limits.maxDocumentFonts ||
      Object.entries(d.fonts).some(
        ([id, font]) =>
          id === 'default' ||
          !id ||
          utf8ByteLength(id) > 128 ||
          !wellFormed(id) ||
          !isObject(font) ||
          typeof font.family !== 'string' ||
          !font.family.trim() ||
          font.family.length > 200 ||
          !wellFormed(font.family) ||
          typeof font.data !== 'string' ||
          font.data.length > Math.ceil(limits.maxDocumentFontBytes / 3) * 4 ||
          !/^[A-Za-z0-9+/]*={0,2}$/.test(font.data),
      )) throw new Error('字体资源无效或超过限制')
    if (immutableDocument(d.fonts)) validatedFontCatalogues.add(d.fonts)
  }
  assertDocumentStructure(scope ? Math.max(nodeIds.length, 1) : nodeIds.length, d.pages.length)
  const seen = new Set<string>()
  if (
    d.colorManagement !== undefined &&
    (d.schemaVersion < 3 ||
      d.rasterProfile === 'analytic' ||
      !validColorSettings(d.colorManagement))
  )
    throw new Error('广色域/HDR 配置无效，或文件版本不支持')
  // Imported palettes repeat across fills, stops and strokes. Only immutable
  // color strings share a positive result, within this document's color mode.
  const managed = !!d.colorManagement, knownColors = new Set<string>(), knownImages = new Set<string>()
  const maxEmbeddedPngUriBytes = Math.max(
    MAX_FIG_IMAGE_URI_BYTES,
    23 + Math.ceil(Math.max(4 * 1024 * 1024, documentCapacity().documentBytes) / 3) * 4,
  )
  const validEmbeddedRaster = (uri: string): boolean => {
    if (knownImages.has(uri)) return true
    const maxUriBytes = uri.startsWith('data:image/png;base64,') ? maxEmbeddedPngUriBytes : MAX_FIG_IMAGE_URI_BYTES
    if (!isEmbeddedRasterUri(uri) || uri.length > maxUriBytes) return false
    const comma = uri.indexOf(',')
    if (comma < 0) return false
    const declaredMime = uri.slice(5, comma - 7)
    const b64 = uri.slice(comma + 1)
    if (b64.length % 4 !== 0) return false
    let bytes: Uint8Array
    try {
      const fromB64 = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64
      if (typeof fromB64 === 'function') {
        bytes = fromB64(b64)
      } else {
        const binary = atob(b64)
        bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      }
      if (!managed && declaredMime === 'image/png' && d.designSystem?.sketchContainers?.sketchDocumentColorSpace === 1) {
        validate_sketch_srgb_png(bytes)
      } else {
        const checked = validateFigImageBytes(bytes, managed, maxUriBytes)
        if (checked.mime !== declaredMime) return false
      }
    } catch {
      return false
    }
    if (knownImages.size < 256) knownImages.add(uri)
    return true
  }
  validateRasterAssets(d.designSystem?.rasterAssets, validEmbeddedRaster)
  const color = { test: (value: unknown) => {
    if (typeof value !== 'string') return false
    if (knownColors.has(value)) return true
    if (!validColor(value, managed)) return false
    if (knownColors.size < 1024) knownColors.add(value)
    return true
  } }
  if (d.designSystem?.annotationCategories !== undefined) {
    if (!Array.isArray(d.designSystem.annotationCategories) || d.designSystem.annotationCategories.length > 200)
      throw new Error('标注分类无效')
    for (const cat of d.designSystem.annotationCategories) {
      if (!isObject(cat) || typeof cat.id !== 'string' || !cat.id || cat.id.length > 128 ||
          typeof cat.label !== 'string' || !cat.label.trim() || cat.label.length > 200 ||
          typeof cat.color !== 'string' || !cat.color.trim() || cat.color.length > 64 || !color.test(cat.color))
        throw new Error('标注分类无效')
    }
  }
  const finite = (n: unknown, min = -1e7, max = 1e7) =>
    typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max
  const validAdjust = (a: unknown) =>
    isObject(a) &&
    Object.keys(a).every((k) =>
      ['exposure', 'contrast', 'temperature', 'tint', 'highlights', 'shadows', 'color', 'highlightShadowThreshold', 'detail', 'vignette', 'brightness'].includes(k),
    ) &&
    ['exposure', 'contrast', 'temperature', 'tint', 'highlights', 'shadows', 'color', 'detail', 'vignette', 'brightness'].every(
      (k) => a[k] === undefined || finite(a[k], -1, 1),
    ) &&
    (a.highlightShadowThreshold === undefined || finite(a.highlightShadowThreshold, 0, 1))
  const validTile = (t: unknown) =>
    isObject(t) &&
    Object.keys(t).every((k) => ['mode', 'size', 'offset', 'alignment', 'scale', 'rotation', 'spacing'].includes(k)) &&
    ['mode', 'size', 'offset'].every((k) => Object.hasOwn(t, k)) &&
    ['none', 'grid', 'stagger_horizontal', 'stagger_vertical'].includes(t.mode as string) &&
    Array.isArray(t.size) && t.size.length === 2 &&
    Array.isArray(t.offset) && t.offset.length === 2 &&
    (t.size as unknown[]).every((v) => finite(v, 0)) &&
    (t.offset as unknown[]).every((v) => finite(v)) &&
    (t.alignment === undefined || (Array.isArray(t.alignment) && t.alignment.length === 2 &&
      t.alignment.every(value => ['start','center','end'].includes(value)))) &&
    (t.scale === undefined || finite(t.scale, Number.MIN_VALUE, 1e6)) &&
    (t.rotation === undefined || finite(t.rotation, -1e6, 1e6)) &&
    (t.spacing === undefined || (Array.isArray(t.spacing) && t.spacing.length === 2 && t.spacing.every(value => finite(value, 0, 1e7))))
  const validPaint = (p: Paint) =>
    p &&
    ['solid', 'linear', 'radial', 'image', 'angular', 'diamond', 'mesh', 'pattern', 'shader'].includes(p.kind) &&
    color.test(p.color) &&
    (p.kind === 'shader' ? (p.shader !== undefined && shaderError(p.shader) === undefined) : p.shader === undefined) &&
    (p.colorInterpolation == null || p.colorInterpolation === 'rgb' || p.colorInterpolation === 'oklab' || p.colorInterpolation === 'oklch') &&
    (p.spreadMethod == null || (p.kind === 'linear' && ['pad', 'repeat', 'reflect'].includes(p.spreadMethod))) &&
    blendModes.includes(p.blend ?? 'normal') &&
    finite(p.opacity, 0, 1) &&
    finite(p.angle) &&
    (p.fit === undefined || ['cover', 'contain', 'stretch'].includes(p.fit)) &&
    (p.adjust === undefined || (p.kind === 'image' && validAdjust(p.adjust))) &&
    (p.tile === undefined || ((p.kind === 'image' || p.kind === 'pattern') && validTile(p.tile))) &&
    (p.sourceNodeId === undefined || (p.kind === 'pattern' && typeof p.sourceNodeId === 'string' && p.sourceNodeId.length > 0 && p.sourceNodeId.length <= 256 && !!lookupDocumentNode(d, p.sourceNodeId))) &&
    (p.kind === 'mesh' ? validMeshGradient(p.mesh, c => color.test(c)) : p.mesh === undefined) &&
    (p.transform == null || (
      Array.isArray(p.transform) && p.transform.length === 6 &&
      p.transform.every((v) => finite(v)) &&
      Math.abs(p.transform[0] * p.transform[3] - p.transform[1] * p.transform[2]) >= 1e-12
    )) &&
    Array.isArray(p.stops) &&
    (!['linear', 'radial', 'angular', 'diamond'].includes(p.kind) || p.stops.length >= 2) &&
    p.stops.length <= MAX_GRADIENT_STOPS &&
    p.stops.every((s) => finite(s.offset, 0, 1) && color.test(s.color)) &&
    (!p.image || !!sourceBitmap(p.image) || validEmbeddedRaster(rasterUri(d, p.image))) &&
    (p.video === undefined || (d.schemaVersion >= 34 && p.kind === 'image' && typeof p.image === 'string' && p.image.startsWith('data:image/png;base64,') &&
      p.image.length <= 12 * 1024 * 1024 && isLocalVideoData(p.video))) &&
    (p.videoSettings === undefined || (p.video !== undefined && isObject(p.videoSettings) &&
      (p.videoSettings.autoplay === undefined || typeof p.videoSettings.autoplay === 'boolean') &&
      (p.videoSettings.loop === undefined || typeof p.videoSettings.loop === 'boolean') &&
      (p.videoSettings.muted === undefined || typeof p.videoSettings.muted === 'boolean') &&
      (p.videoSettings.trimStart === undefined || finite(p.videoSettings.trimStart, 0, 86400)) &&
      (p.videoSettings.trimEnd === undefined || finite(p.videoSettings.trimEnd, 0, 86400)) &&
      (p.videoSettings.trimStart === undefined || p.videoSettings.trimEnd === undefined || p.videoSettings.trimEnd >= p.videoSettings.trimStart) &&
      (p.videoSettings.posterTime === undefined || finite(p.videoSettings.posterTime, 0, 86400))))
  const paints = (list: Paint[]) => Array.isArray(list) && list.length <= limits.maxFillsPerLayer && list.every(validPaint)
  const defaultStyle = defaultTextStyle()
  function validateText(n: DesignNode) {
    const style = n?.textStyle === undefined ? defaultStyle : { ...defaultStyle, ...n.textStyle }
    const cases = [style.textCase, ...(n.textRuns || []).map(r => r.textCase)]
    if (cases.some(c => c !== undefined && !TEXT_CASES.includes(c))) throw Error('文字大小写属性无效')
    if (d.schemaVersion < 15 && (cases.some(c => c !== undefined && c !== 'original') || n.textRuns?.some(r=>r.textCase !== undefined))) throw Error('文字显示大小写需要设计文件版本 15')
    if (
      n?.textStyle !== undefined &&
      (!isObject(n.textStyle) ||
        !finite(style.weight, 1, 1000) ||
        !finite(style.lineHeight, 0.1, 10) ||
        (style.lineHeightPixels !== undefined && !finite(style.lineHeightPixels, 0.1, 40960)) ||
        !finite(style.letterSpacing, -1000, 1000) ||
        typeof style.wrap !== 'boolean' ||
        (style.wrapStyle !== undefined && style.wrapStyle !== 'auto' && style.wrapStyle !== 'balance' && style.wrapStyle !== 'pretty') ||
        (style.truncation !== undefined && style.truncation !== 'none' && style.truncation !== 'ending') ||
        (style.maxLines !== undefined && (!Number.isInteger(style.maxLines) || style.maxLines < 1 || style.maxLines > 10000)) ||
        (d.schemaVersion < 37 && (style.wrapStyle === 'balance' || style.wrapStyle === 'pretty' || style.truncation === 'ending' || style.maxLines !== undefined)) ||
        !['start', 'center', 'end', 'justify'].includes(style.align) ||
        !['top','center','bottom'].includes(style.verticalAlign ?? 'top') ||
        !['auto', 'ltr', 'rtl'].includes(style.direction) ||
        (style.leadingTrim !== undefined && style.leadingTrim !== 'standard' && style.leadingTrim !== 'cap-height') ||
        (style.hangingPunctuation !== undefined && typeof style.hangingPunctuation !== 'boolean') ||
        (style.hangingList !== undefined && typeof style.hangingList !== 'boolean') ||
        !validTextList(style.list, style.listLevel) ||
        !validListStartOffset(style.listStartOffset) ||
        (style.isFirstLineOfList !== undefined && typeof style.isFirstLineOfList !== 'boolean') ||
        (style.checklistChecked !== undefined && typeof style.checklistChecked !== 'boolean') ||
        (style.listSpacing !== undefined && !finite(style.listSpacing, 0, 10000)) ||
        (style.listStart !== undefined && (style.list !== 'ordered' || !validListStart(style.listStart))) ||
        (style.listNumberStyle !== undefined && (style.list !== 'ordered' ||
          !(TEXT_LIST_NUMBER_STYLES as readonly string[]).includes(style.listNumberStyle))) ||
        (style.listBullet !== undefined && (style.list !== 'bullet' || !validListBullet(style.listBullet))) ||
        (style.listPrefix !== undefined && ((style.list !== 'bullet' && style.list !== 'ordered') || !validListAffix(style.listPrefix))) ||
        (style.listSuffix !== undefined && ((style.list !== 'bullet' && style.list !== 'ordered') || !validListAffix(style.listSuffix))) ||
        !Array.isArray(style.fallbacks) ||
        style.fallbacks.length > 16 ||
        (style.variations !== undefined && !validRangeAxes(style.variations)) ||
        (style.features !== undefined && (!Array.isArray(style.features) || style.features.length > 16 || style.features.some(f => !validOpenTypeFeature(f)))) ||
        [style.fontId, ...style.fallbacks].some(
          (id) =>
            typeof id !== 'string' ||
            (id !== 'default' && (!d.fonts || !Object.hasOwn(d.fonts, id))),
        ))
    )
      throw new Error('文字样式或字体引用无效')
    if (n?.textRuns !== undefined) {
      if (!Array.isArray(n.textRuns) || n.textRuns.length > 4096 || typeof n.text !== 'string')
        throw new Error('文字样式区间无效')
      if (n.textRuns.length === 0) return
      const onBoundary = graphemeBoundaryChecker(n.text)
      let end = 0
      for (const run of n.textRuns) {
        if (isObject(run) && Object.prototype.hasOwnProperty.call(run, 'baselineOffset') &&
            run.baselineOffset !== undefined &&
            (d.schemaVersion < TEXT_BASELINE_OFFSET_SCHEMA ||
              !finite(run.baselineOffset, -TEXT_BASELINE_OFFSET_LIMIT, TEXT_BASELINE_OFFSET_LIMIT)))
          throw new Error('文字基线偏移无效或需要设计文件版本 43')
        if (
          !isObject(run) ||
          !onBoundary(run.start) ||
          !onBoundary(run.end) ||
          run.start < end ||
          (run.paragraph !== undefined && !validTextParagraph(run.paragraph)) ||
          run.start >= run.end ||
          (run.italic !== undefined && typeof run.italic !== 'boolean') ||
          (run.fontSize !== undefined && !finite(run.fontSize, 1, 4096)) ||
          (run.weight !== undefined && !finite(run.weight, 1, 1000)) ||
          (run.variations !== undefined && (d.schemaVersion < 38 || !validRangeAxes(run.variations))) ||
          (run.features !== undefined && (!Array.isArray(run.features) || run.features.length > 16 || run.features.some(f => !validOpenTypeFeature(f)))) ||
          (run.color != null && !color.test(run.color)) ||
          (run.link != null && (typeof run.link !== 'string' || !wellFormed(run.link) || !validTextLinkUrl(run.link))) ||
          (run.letterSpacing !== undefined && !finite(run.letterSpacing, -1000, 1000)) ||
          (run.lineHeight !== undefined && !finite(run.lineHeight, 0.1, 10)) ||
          (run.fontId !== undefined &&
            run.fontId !== 'default' &&
            (!d.fonts || !Object.hasOwn(d.fonts, run.fontId)))
        )
          throw new Error('文字样式区间必须位于完整字素边界')
        end = run.end
      }
    }
  }
  const constraintModes = ['start', 'center', 'end', 'stretch', 'scale']
  let hasRepeat = false
  for (let index = 0; index < nodes.length; index++) {
    const id = nodeIds[index], n = nodes[index]
    if (!isObject(n)) throw localizedRuntimeError(`图层数据无效：${id}`)
    if (n.sketchData !== undefined) validateSketchDataBinding(n.sketchData, d.designSystem?.sketchDatasets, d.schemaVersion)
    if (n.sketchLayerStyleOverridden !== undefined && (typeof n.sketchLayerStyleOverridden !== 'boolean' ||
        n.sketchLayerStyleOverridden && d.schemaVersion < 26)) throw new Error('图层样式覆盖需要设计文件版本 26')
    if (n.sketchTextStyleOverridden !== undefined && (typeof n.sketchTextStyleOverridden !== 'boolean' ||
        n.sketchTextStyleOverridden && d.schemaVersion < 26)) throw new Error('文字样式覆盖需要设计文件版本 26')
    if (n.guides !== undefined) validateGuides(n.guides, n.kind === 'frame' || n.kind === 'section')
    if (n.spatial !== undefined) {
      const spatial = n.spatial
      const inRange = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
      if (d.schemaVersion < 24) throw new Error('3D 效果需要设计文件版本 24')
      if (!isObject(spatial) || Object.keys(spatial).some(key => !['pose', 'perspective', 'preserve3d'].includes(key)))
        throw new Error('无效的 3D 效果字段')
      if (spatial.pose === undefined && spatial.perspective === undefined &&
          (spatial.preserve3d === undefined || spatial.preserve3d === false))
        throw new Error('3D 效果至少需要变换、透视或保留嵌套 3D')
      if (spatial.preserve3d !== undefined && (typeof spatial.preserve3d !== 'boolean' ||
          spatial.preserve3d && (d.schemaVersion < 25 || n.kind !== 'frame' || n.graphic)))
        throw new Error('保留嵌套 3D 需要画框和设计文件版本 25')
      const pose = spatial.pose
      if (pose !== undefined && (!isObject(pose) || ['slice', 'section'].includes(n.kind) ||
          Object.keys(pose).some(key => !['rotateX', 'rotateY', 'rotateZ', 'depth', 'origin', 'backfaceVisible', 'visible', 'extrusion'].includes(key)) ||
          ![pose.rotateX, pose.rotateY, pose.rotateZ].every(angle => inRange(angle, -36000, 36000)) ||
          !inRange(pose.depth, -1e6, 1e6) || !Array.isArray(pose.origin) || pose.origin.length !== 2 ||
          !pose.origin.every(axis => inRange(axis, 0, 1)) || typeof pose.backfaceVisible !== 'boolean' || typeof pose.visible !== 'boolean'))
        throw new Error('无效的 3D 变换参数')
      if (pose?.extrusion !== undefined) {
        const ext = pose.extrusion
        if (!isObject(ext) || Object.keys(ext).some(key => !['depth', 'color', 'lighting'].includes(key)) ||
            !inRange(ext.depth, 0, 2000) ||
            (ext.lighting !== undefined && !inRange(ext.lighting, 0, 1)) ||
            (ext.color !== undefined && (typeof ext.color !== 'string' || !validColor(ext.color, managed))))
          throw new Error('无效的 3D 挤出参数')
      }
      const perspective = spatial.perspective
      if (perspective !== undefined && (!isObject(perspective) || n.kind !== 'frame' || n.graphic ||
          Object.keys(perspective).some(key => key !== 'distance' && key !== 'visible' && key !== 'origin') ||
          !inRange(perspective.distance, 1, 1e7) || typeof perspective.visible !== 'boolean' ||
          (perspective.origin !== undefined && (!Array.isArray(perspective.origin) || perspective.origin.length !== 2 ||
            !perspective.origin.every(axis => inRange(axis, -2, 3))))))
        throw new Error('透视需要画框和有效的透视距离')
    }
    if (n.kind === 'slice' && (d.schemaVersion < 10 || n.fills.length || n.strokes.length || n.effects.length || n.children.length || n.network || n.mask))
      throw new Error('切片需要版本10，且不能包含绘制内容')
    if (n.pathOffset !== undefined && (!Number.isFinite(n.pathOffset) || Math.abs(n.pathOffset) > 10000 ||
        (n.pathOffset !== 0 && (d.schemaVersion < 10 || ['text', 'frame', 'section', 'group', 'slice'].includes(n.kind)))))
      throw new Error('路径偏移数据无效')
    if (n.vectorBrush !== undefined) {
      if (d.schemaVersion < 15) throw new Error('矢量笔刷需要版本 15')
      validateVectorBrush(n)
    }
    if (n.dynamicStroke !== undefined) {
      const ds = n.dynamicStroke
      if (d.schemaVersion < 15) throw new Error('动态描边需要版本 15')
      if (['text', 'slice'].includes(n.kind) || n.booleanOperation || !isObject(ds) ||
          Object.keys(ds).some(k => !['frequency', 'wiggle', 'smoothen', 'seed'].includes(k)) ||
          !finite(ds.frequency, 0, 100) || !finite(ds.wiggle, 0, 100) || !finite(ds.smoothen, 0, 1) ||
          (ds.seed !== undefined && (!Number.isInteger(ds.seed) || ds.seed < 0 || ds.seed > 4294967295)))
        throw new Error('动态描边参数无效')
    }
    if (n.repeat !== undefined) {
      hasRepeat = true
      if (d.schemaVersion < 15) throw Error('重复变换需要版本 15')
      validateRepeat(n.repeat)
    }
    // Layout grids mirror scene.rs: schema-12 frames only, finite ranges
    // and a parseable color.
    if (n.graphic !== undefined && (typeof n.graphic !== 'boolean' ||
        n.graphic && (d.schemaVersion < 23 || n.kind !== 'frame' || n.layout && n.layout.mode !== 'none')))
      throw new Error('图形容器需要版本 23，且不能同时使用堆叠布局')
    if (n.sketchTemplate !== undefined && (typeof n.sketchTemplate !== 'boolean' ||
        n.sketchTemplate && (d.schemaVersion < 32 || n.kind !== 'frame')))
      throw new Error('Sketch 模板需要设计文件版本 32 及画框或图形')
    if (n.devStatus !== undefined && (d.schemaVersion < 37 || !!n.instanceOrigin ||
        (n.kind !== 'frame' && n.kind !== 'section') || (n.devStatus !== 'ready' && n.devStatus !== 'completed')))
      throw new Error('交付状态需要设计文件版本 37，且只能属于画板或分区')
    if (n?.layoutGrid !== undefined || n?.layoutGrids !== undefined) {
      if (d.schemaVersion < 12 || n.kind !== 'frame' ||
          (n.layoutGrids !== undefined && (!Array.isArray(n.layoutGrids) ||
            n.layoutGrids.length > MAX_LAYOUT_GRIDS || n.layoutGrid !== undefined && n.layoutGrids.length > 0)))
        throw new Error('布局网格需要版本12，且只能属于画板')
      const grids = n.layoutGrid === undefined ? n.layoutGrids ?? [] : [n.layoutGrid]
      for (const grid of grids) {
        if (!isObject(grid)) throw new Error('布局网格参数无效')
        const g = { ...defaultLayoutGrid(), ...grid } as LayoutGrid
        const fixed = g.alignment === 'start' || g.alignment === 'end' || g.alignment === 'center'
        if (!['column', 'row', 'uniform'].includes(g.axis) || !Number.isInteger(g.count) ||
            g.count < 0 || g.count > 64 || (g.count === 0 && g.sectionSize === undefined) ||
            (g.alignment !== undefined && !fixed && g.alignment !== 'stretch') ||
            (fixed && g.sectionSize === undefined) ||
            (g.sectionSize !== undefined && !finite(g.sectionSize, 0.01)) ||
            !finite(g.gutter, 0) || !finite(g.margin, 0) || !finite(g.opacity, 0, 1) ||
            typeof g.visible !== 'boolean' || !color.test(g.color))
          throw new Error('布局网格参数无效')
      }
    }
    if (n?.prototypeOverflow !== undefined && (d.schemaVersion < 12 || n.kind !== 'frame' ||
      !['none','horizontal','vertical','both'].includes(n.prototypeOverflow)))
      throw new Error('原型溢出设置需要版本12，且只能属于画板')
    if (n?.fixedToViewport !== undefined && (typeof n.fixedToViewport !== 'boolean' || d.schemaVersion < PROTOTYPE_FIXED_SCHEMA))
      throw new Error('滚动固定图层需要设计文件版本 37')
    if (n?.stickyScroll !== undefined && (typeof n.stickyScroll !== 'boolean' || d.schemaVersion < PROTOTYPE_STICKY_SCHEMA))
      throw new Error('滚动吸顶需要设计文件版本 39')
    if (n?.stickyScroll === true && n.fixedToViewport === true)
      throw new Error('滚动吸顶不能同时固定在视口')
    if (n?.strokeWeights !== undefined) {
      if (d.schemaVersion < INDIVIDUAL_STROKE_SCHEMA) throw new Error('独立四边描边需要设计文件版本 38')
      if (!supportsIndividualStrokes(n) || !Array.isArray(n.strokeWeights) || n.strokeWeights.length !== 4 ||
          !n.strokeWeights.every(w => finite(w, 0, 10000)))
        throw new Error('独立四边描边参数无效')
    }
    if (Array.isArray(n?.strokes) && n.strokes.some((s) => s?.strokeSide !== undefined)) {
      if (d.schemaVersion < INDIVIDUAL_STROKE_SCHEMA) throw new Error('独立四边描边需要设计文件版本 38')
      if (n.strokes.some((s) => s?.strokeSide !== undefined && s.sideWeights === undefined && n.strokeWeights === undefined))
        throw new Error('独立四边描边参数无效')
    }
    if (n?.sketchFade != null) {
      const fade = n.sketchFade
      const point = (p: number[]) => Array.isArray(p) && p.length === 2 && p.every(v => finite(v,-1000,1000))
      if (typeof fade.enabled !== 'boolean' || typeof fade.radial !== 'boolean' ||
          !point(fade.from) || !point(fade.to) || Math.hypot(fade.to[0]-fade.from[0],fade.to[1]-fade.from[1]) <= 1e-6 ||
          (fade.ellipse !== 0 && !finite(fade.ellipse,1e-4,1e4)) ||
          !Array.isArray(fade.stops) || fade.stops.length < 2 || fade.stops.length > MAX_GRADIENT_STOPS ||
          fade.stops.some((stop,i) => !stop || !finite(stop.position, i ? fade.stops[i-1].position : 0, 1) || !finite(stop.alpha,0,1))) {
        throw new Error('渐隐位置或透明度色标无效')
      }
    }
    if (n?.exportSettings !== undefined) {
      const settings = n.exportSettings
      if (!Array.isArray(settings) || settings.length > limits.maxNodeExportSettings || new Set(settings.map(s => s?.id)).size !== settings.length || settings.some(s =>
        !s || typeof s.id !== 'string' || !s.id || !wellFormed(s.id) || utf8ByteLength(s.id) > 128 || !['png','svg','jpeg','jpg','webp','avif','pdf','pdf-vector','tiff','heic','eps'].includes(s.format) ||
        !finite(s.scale,0,128) || typeof s.suffix !== 'string' || !wellFormed(s.suffix) || s.suffix.length>80 || exportSuffixHasForbiddenCharacters(s.suffix) ||
        (s.includeBoundingBox !== undefined && typeof s.includeBoundingBox !== 'boolean'))) throw new Error('图层导出设置无效')
      if(settings.length && d.schemaVersion<8) throw new Error('图层导出设置需要设计文件版本 8')
    }
    if (d.schemaVersion < 7 && (n?.arc != null || (n?.cornerRadius ?? 0) !== 0 || n?.constrainProportions))
      throw new Error('参数化图形和比例锁定需要设计文件版本 7')
    if (n?.constrainProportions !== undefined && typeof n.constrainProportions !== 'boolean')
      throw new Error('比例锁定属性无效')
    if (!finite(n?.cornerRadius ?? 0, 0) || ((n?.cornerRadius ?? 0) !== 0 && (n.network != null || !(['polygon', 'star'].includes(n.kind) || (n.kind === 'ellipse' && n.arc != null)))))
      throw new Error('多边形圆角无效')
    if (n?.arc != null && (!isObject(n.arc) || n.kind !== 'ellipse' || n.network != null ||
      !finite(n.arc.startAngle) || !finite(n.arc.sweepAngle, -Math.PI * 2, Math.PI * 2) ||
      !finite(n.arc.innerRadius, 0, 1) || Object.keys(n.arc).some(k => !['startAngle', 'sweepAngle', 'innerRadius'].includes(k))))
      throw new Error('椭圆圆弧参数无效')
    // Match the kernel's Option<String>: omitted/null is the legacy default;
    // either explicit mask mode is extended authoring and requires schema 4.
    if (n?.maskChain != null && (d.schemaVersion < 4 || !['start', 'break'].includes(n.maskChain)))
      throw new Error('蒙版链无效或文档版本低于 4')
    if (n?.maskType != null) {
      if (!['alpha', 'luminance', 'outline', 'shape'].includes(n.maskType)) throw new Error('蒙版类型无效')
      if (d.schemaVersion < 4) throw new Error('显式蒙版类型需要设计文件版本 4')
    }
    if (n?.booleanOperandOperation != null && !['none', 'union', 'subtract', 'intersect', 'exclude'].includes(n.booleanOperandOperation))
      throw new Error('无效的复合形状子路径布尔运算')
    // Node::requires_schema4 applies even to currently invisible/inactive content.
    const extendedPaint = (p: Paint) => p && (p.transform != null || p.kind === 'angular' || p.kind === 'diamond')
    if (d.schemaVersion < 4 && (
      n?.booleanOperation != null || n?.booleanOperandOperation != null || Object.keys(n?.bindings || {}).length > 0 || Object.keys(n?.styleRefs || {}).length > 0 ||
      (Array.isArray(n?.textRuns) && n.textRuns.some((r) => r && (r.color != null || r.link != null || r.underline === true || r.strikethrough === true))) ||
      (n?.textStyle && ((n.textStyle.paragraphSpacing ?? 0) !== 0 || (n.textStyle.paragraphIndent ?? 0) !== 0 || n.textStyle.align === 'justify')) ||
      (Array.isArray(n?.fills) && n.fills.some(extendedPaint)) ||
      (Array.isArray(n?.strokes) && n.strokes.some((s) => extendedPaint(s?.paint)))
    )) throw new Error('扩展编辑属性需要设计文件版本 4')
    if (d.schemaVersion < 5 && hasMaterialParameters(n?.effects))
      throw new Error('材质参数需要设计文件版本 5')
    if (n.textStyle !== undefined || n.textRuns !== undefined) validateText(n)
    if (
      !n ||
      n.id !== id ||
      !isDocumentUuid(id) ||
      !Object.hasOwn(defaultNodeNames, n.kind) ||
      !validNodeTransform(n.transform) ||
      // Import admission follows Rust's positive f64 extent contract. UI
      // resize minimums must not reject thin source groups/components.
      !finite(n.width, Number.MIN_VALUE) ||
      !finite(n.height, Number.MIN_VALUE) ||
      !Array.isArray(n.children) ||
      (!container(n) && !n.booleanOperation && n.children.length) ||
      !paints(n.fills) ||
      !Array.isArray(n.strokes) ||
      n.strokes.length > limits.maxStrokesPerLayer ||
      !n.strokes.every((s) => validStroke(s) && validPaint(s.paint)) ||
      !validProfiles(n) ||
      !Array.isArray(n.effects) ||
      n.effects.length > limits.maxEffectsPerLayer ||
      !n.effects.every(
        (e) =>
          [
            'shadow',
            'inner-shadow',
            'blur',
            'background-blur',
            'glass',
            'noise',
            'texture',
            'color-controls',
            'gaussian-blur',
            'motion-blur', 'zoom-blur',
            'shader',
          ].includes(e.kind) &&
          (e.kind === 'shader' ? (e.shader !== undefined && shaderError(e.shader) === undefined && !e.glass && !e.texture && !e.noise && !e.gradientBlur) : e.shader === undefined) &&
          (e.showShadowBehindNode === undefined || typeof e.showShadowBehindNode === 'boolean') &&
          (e.shadowKnockout === undefined || typeof e.shadowKnockout === 'boolean' && (!e.shadowKnockout || e.kind === 'shadow')) &&
          (e.sketchShadowOffset === undefined || typeof e.sketchShadowOffset === 'boolean' && (!e.sketchShadowOffset || e.kind === 'shadow')) &&
          (e.sketchBackdrop === undefined || typeof e.sketchBackdrop === 'boolean' && (!e.sketchBackdrop || (e.kind === 'background-blur' || e.kind === 'glass') && (!e.gradientBlur || !!e.gradientBlur.sketch))) &&
          (e.zoomBlur == null ? e.kind!=='zoom-blur' : (e.kind==='zoom-blur' && validZoomBlur(e.zoomBlur) && e.radius===0 && !e.colorControls && !e.glass && !e.texture && !e.gradientBlur)) &&
          (e.motionAngle === undefined || (finite(e.motionAngle, -1e7, 1e7) &&
            (e.kind === 'motion-blur' || e.kind === 'zoom-blur' || e.motionAngle === 0))) &&
          (e.motionZoomOrigin == null || (e.kind === 'motion-blur' && Array.isArray(e.motionZoomOrigin) &&
            e.motionZoomOrigin.length === 2 && e.motionZoomOrigin.every(value => finite(value, -1e6, 1e6)))) &&
          (e.kind !== 'color-controls' || e.colorControls != null) &&
          (e.colorControls == null || (d.schemaVersion >= 17 && (['color-controls','background-blur'].includes(e.kind) || e.kind==='glass' && !!e.glass) && validColorControls(e.colorControls) && !e.texture && (!e.gradientBlur || e.kind === 'background-blur'))) &&
          finite(e.radius, 0, 1000) &&
          [e.x, e.y, e.spread, e.amount].every((v) => finite(v)) &&
          finite(e.opacity, 0, 1) &&
          (e.gradientBlur == null || (validBlurKind(e.kind, e.gradientBlur) && !e.glass && !e.texture &&
            validGradientBlur(e.gradientBlur))) &&
          (e.inactiveGradientBlur == null || (validBlurKind(e.kind, e.inactiveGradientBlur.parameters) && !e.glass && !e.texture &&
            !e.gradientBlur && finite(e.inactiveGradientBlur.baseRadius, 0, 1000) &&
            validGradientBlur(e.inactiveGradientBlur.parameters))) &&
          (!e.glass ||
            (e.kind === 'glass' &&
              !e.texture &&
              finite(e.glass.depth, 0, 1000) &&
              (e.glass.splay === undefined || finite(e.glass.splay, 0, 1)) &&
              (e.glass.bevelSize === undefined || finite(e.glass.bevelSize, 0.001, 1000)) &&
              (e.glass.material === undefined || ['clear', 'tinted', 'custom'].includes(e.glass.material)) &&
              (e.glass.tintColor === undefined || color.test(e.glass.tintColor)) &&
              finite(e.glass.lightAngle, -1e7, 1e7) &&
              [e.glass.refraction, e.glass.dispersion, e.glass.lightIntensity].every((v) =>
                finite(v, 0, 1),
              ))) &&
          (!e.texture ||
            (e.kind === 'texture' &&
              !e.glass &&
              !e.noise &&
              Array.isArray(e.texture.noiseSize) &&
              e.texture.noiseSize.length === 2 &&
              e.texture.noiseSize.every((v) => finite(v, 0.001, 10000)) &&
              typeof e.texture.clipToShape === 'boolean' &&
              (e.texture.noise === undefined || ['figma', 'gabor', 'perlin'].includes(e.texture.noise)))) &&
          (!e.noise ||
            (isObject(e.noise) &&
              e.kind === 'noise' &&
              !e.glass &&
              !e.texture &&
              !e.gradientBlur &&
              !e.colorControls &&
              !e.zoomBlur &&
              Object.keys(e.noise).every((k) => ['mode', 'density', 'noiseSize', 'secondaryColor', 'seed'].includes(k)) &&
              ['monotone', 'duotone', 'multitone'].includes(e.noise.mode) &&
              finite(e.noise.density, 0, 1) &&
              Array.isArray(e.noise.noiseSize) &&
              e.noise.noiseSize.length === 2 &&
              e.noise.noiseSize.every((v) => finite(v, 0.001, 10000)) &&
              (e.noise.secondaryColor === undefined || (e.noise.mode === 'duotone' && color.test(e.noise.secondaryColor))) &&
              (e.noise.seed === undefined || (Number.isInteger(e.noise.seed) && e.noise.seed >= 0 && e.noise.seed <= 4294967295)))) &&
          (e.blend === undefined || blendModes.includes(e.blend)) &&
          color.test(e.color),
      ) ||
      (n.autoCorners !== undefined && typeof n.autoCorners !== 'boolean') ||
      (n.cornerStyles !== undefined && (!Array.isArray(n.cornerStyles) || n.cornerStyles.length !== 4 ||
        !Array.from(n.cornerStyles).every(style => style === null || ['rounded','angled','inside-square','inside-arc'].includes(style)))) ||
      (n.cornerStyle !== undefined && !['angled', 'inside-square', 'inside-arc'].includes(n.cornerStyle)) ||
      !Array.isArray(n.radii) ||
      n.radii.length !== 4 ||
      !n.radii.every((v) => finite(v, 0)) ||
      !finite(n.smoothing, 0, 1) ||
      !finite(n.opacity, 0, 1) ||
      (n.blend !== 'pass-through' && !blendModes.includes(n.blend ?? 'normal')) ||
      !Number.isSafeInteger(n.points) ||
      !finite(n.points, n.kind === 'polygon' || n.kind === 'star' ? 3 : 0, MAX_SHAPE_POINTS) ||
      !finite(n.innerRadius, 0, 1) ||
      typeof n.name !== 'string' ||
      !wellFormed(n.name) ||
      typeof n.text !== 'string' ||
      !wellFormed(n.text) ||
      n.text.length > MAX_TEXT_CODE_UNITS ||
      !finite(n.fontSize, 1, 4096)
    )
      throw localizedRuntimeError(`图层数据无效：${id}`)
    if (n.codeLayer !== undefined) {
      if (n.kind !== 'frame' || d.schemaVersion < SHADER_CODE_LAYER_SCHEMA)
        throw new Error('代码图层需要帧图层和设计文件版本 44')
      if (codeLayerError(n.codeLayer)) throw new Error('代码图层数据无效')
    }
    if (n.board !== undefined) {
      const board = n.board
      if (!isObject(board) || typeof board.kind !== 'string' || !boardKinds.includes(board.kind) ||
          Object.keys(board).some((key) => !['kind', 'rows', 'columns', 'language'].includes(key)))
        throw new Error('白板内容无效')
      if (board.kind === 'spec' && (d.schemaVersion < 10 || n.kind !== 'text' ||
          board.rows !== undefined || board.columns !== undefined || board.language !== undefined))
        throw new Error('规格文档需要 Markdown 文本图层')
      if (board.language !== undefined &&
          (typeof board.language !== 'string' || !codeLanguages.includes(board.language)))
        throw new Error('无效的代码语言')
      const rows = board.rows, columns = board.columns
      if (board.kind === 'table' && (
          typeof rows !== 'number' || !Number.isInteger(rows) || rows < 1 || rows > TABLE_MAX_ROWS ||
          typeof columns !== 'number' || !Number.isInteger(columns) || columns < 1 || columns > TABLE_MAX_COLUMNS ||
          rows * columns > TABLE_MAX_CELLS))
        throw new Error('表格尺寸无效：最多 50 行、30 列且不超过 600 个单元格')
    }
    if (n.layout !== undefined) {
      if (!isObject(n.layout) || !container(n)) throw new Error('自动布局只能应用于容器')
      const l = { ...defaultLayout(), ...n.layout }
      if (l.reverseFlow === true && d.schemaVersion < 22) throw new Error('反向堆栈流需要设计文件版本 22')
      if (l.bordersAffectLayout === true && d.schemaVersion < 30) throw new Error('边框计入布局需要设计文件版本 30')
      if (l.stackingOrder !== undefined && (d.schemaVersion < 31 || !['first-on-top', 'last-on-top'].includes(l.stackingOrder)))
        throw new Error('重叠顺序需要设计文件版本 31 和有效的叠放方向')
      if (l.sketchWrapAlignment !== undefined && (d.schemaVersion < 38 ||
          !['start','center','end','space-between','space-around','space-evenly'].includes(l.sketchWrapAlignment)))
        throw new Error('无效的 Sketch 换行对齐')
      if (l.alignContent !== undefined && (d.schemaVersion < 38 || !l.wrap || l.alignContent !== 'space-between'))
        throw new Error('换行多行分布需要设计文件版本 38 且开启换行')
      if ((l.gridColumns !== undefined || l.gridRows !== undefined) && (
        (l.gridColumns !== undefined && (!Array.isArray(l.gridColumns) || l.gridColumns.length > 64 || (l.gridColumns.length > 0 && l.gridColumns.length !== l.columns) || !l.gridColumns.every(validGridTrack))) ||
        (l.gridRows !== undefined && (!Array.isArray(l.gridRows) || l.gridRows.length > 64 || !l.gridRows.every(validGridTrack))) ||
        (((l.gridColumns?.length ?? 0) > 0 || (l.gridRows?.length ?? 0) > 0) && d.schemaVersion < 38)
      ))
        throw new Error('异构网格轨道需要设计文件版本 38 且列数一致')
      if (
        !['none', 'horizontal', 'vertical', 'grid'].includes(l.mode) ||
        !finite(l.gap, -LAYOUT_GAP_LIMIT, LAYOUT_GAP_LIMIT) ||
        !finite(l.lineGap, -LAYOUT_GAP_LIMIT, LAYOUT_GAP_LIMIT) ||
        !Array.isArray(l.padding) ||
        l.padding.length !== 4 ||
        !l.padding.every((v) => finite(v, 0, 1e5)) ||
        typeof l.wrap !== 'boolean' ||
        (l.reverseFlow !== undefined && typeof l.reverseFlow !== 'boolean') ||
        (l.bordersAffectLayout !== undefined && typeof l.bordersAffectLayout !== 'boolean') ||
        typeof l.fillRows !== 'boolean' ||
        !Number.isInteger(l.columns) ||
        !finite(l.columns, 1, 64) ||
        ![
          'start',
          'center',
          'end',
          'stretch',
          'space-between',
          'space-around',
          'space-evenly', 'unsafe-center', 'unsafe-end',
        ].includes(l.justify) ||
        !(['start', 'center', 'end', 'stretch', 'unsafe-center', 'unsafe-end'].includes(l.align) ||
          l.align === 'baseline' && l.mode === 'horizontal')
      )
        throw new Error('自动布局参数无效')
    }
    if (n.sizing !== undefined) {
      if (!isObject(n.sizing)) throw new Error('尺寸配置无效')
      const z = { ...defaultSizing(), ...n.sizing }
      if (
        !['fixed', 'hug', 'fill', 'relative'].includes(z.width) ||
        !['fixed', 'hug', 'fill', 'relative'].includes(z.height) ||
        !finite(z.minWidth, 0.01) ||
        !finite(z.minHeight, 0.01) ||
        !finite(z.maxWidth, z.minWidth) ||
        !finite(z.maxHeight, z.minHeight) ||
        typeof z.absolute !== 'boolean' ||
        (z.alignSelf !== null && !['start', 'center', 'end', 'stretch'].includes(z.alignSelf)) ||
        (z.justifySelf !== undefined && z.justifySelf !== null &&
          (d.schemaVersion < 38 || !['start', 'center', 'end', 'stretch'].includes(z.justifySelf))) ||
        ![z.rowSpan, z.columnSpan].every((v) => Number.isInteger(v) && finite(v, 1, 64)) ||
        (z.columnStart !== undefined && (d.schemaVersion < 38 || !Number.isInteger(z.columnStart) || !finite(z.columnStart, 1, 64))) ||
        (z.rowStart !== undefined && (d.schemaVersion < 38 || !Number.isInteger(z.rowStart) || !finite(z.rowStart, 1, 256)))
      )
        throw new Error('响应式尺寸参数无效')
      for (const [mode, ratio] of [[z.width, z.widthRatio], [z.height, z.heightRatio]] as const) {
        if ((mode === 'relative' || ratio !== undefined) &&
            (d.schemaVersion < 29 || !finite(ratio, 0, 100)))
          throw new Error('相对尺寸需要有效的百分比及设计文件版本 29')
      }
      if (
        (z.width === 'hug' || z.height === 'hug') &&
        n.kind !== 'text' &&
        (!n.layout || n.layout.mode === 'none')
      )
        throw new Error('内容自适应需要文本或自动布局')
    }
    if (n.constraints !== undefined) {
      if (!isObject(n.constraints)) throw new Error('约束配置无效')
      const c = n.constraints
      if (
        !constraintModes.includes(c.horizontal ?? 'start') || !constraintModes.includes(c.vertical ?? 'start') ||
        (c.referenceWidth != null && !finite(c.referenceWidth, 0.01)) ||
        (c.referenceHeight != null && !finite(c.referenceHeight, 0.01)) ||
        (c.unclampedWidth != null && !finite(c.unclampedWidth, -1e7, 1e7)) ||
        (c.unclampedHeight != null && !finite(c.unclampedHeight, -1e7, 1e7))
      )
        throw new Error('约束参数无效')
    }
    if (n.network && validatedNetworkSchemas.get(n.network) !== d.schemaVersion) {
      const g = n.network
      if (
        !Array.isArray(g.vertices) ||
        !Array.isArray(g.edges) ||
        g.vertices.length > 10000 ||
        g.edges.length > 20000
      )
        throw new Error('矢量网络超过限制')
      const vertices = networkIdDomain(g.vertices, vertexIndex), edges = networkIdDomain(g.edges, edgeIndex)
      if (g.curveModes !== undefined && (d.schemaVersion < 28 || !isObject(g.curveModes) ||
          Object.entries(g.curveModes).some(([id, mode]) => !vertices.has(id) || !CURVE_MODES.includes(mode as CurveMode))))
        throw new Error('矢量锚点类型需要设计文件版本 28 和有效的锚点引用')
      if (g.filledFaces !== undefined && (d.schemaVersion < 10 || !Array.isArray(g.filledFaces) ||
          g.filledFaces.length > 10000 || g.filledFaces.some(face => !Array.isArray(face) || face.length > 10000 ||
            face.some(edgeId => Number.isNaN(edgeId) || !edges.has(edgeId)))))
        throw new Error('矢量区域填充数据无效')
      if (vertices.size !== g.vertices.length || edges.size !== g.edges.length ||
          !g.vertices.every(v => finite(v.x) && finite(v.y)) ||
          !g.edges.every(e => vertices.has(e.from) && vertices.has(e.to) &&
            (!e.c1 || finite(e.c1.x) && finite(e.c1.y)) && (!e.c2 || finite(e.c2.x) && finite(e.c2.y))))
        throw new Error('矢量网络引用无效')
      if (immutableDocument(g)) validatedNetworkSchemas.set(g, d.schemaVersion)
    }
    if(n.vectorGeometry!==undefined) {
      const geometry=n.vectorGeometry
      if(d.schemaVersion >= 16 && n.kind === 'vector' && !n.network && !n.vectorBrush && validatedVectorGeometrySchemas.get(geometry) === d.schemaVersion) {
        // Already deep-frozen and validated for this schema band.
      } else {
        if(d.schemaVersion<16||n.kind!=='vector'||n.network||n.vectorBrush||!isObject(geometry)||Object.keys(geometry).some(key=>!['fillRule','fill','stroke','cornerSource'].includes(key))||!['evenodd','nonzero'].includes(geometry.fillRule)||!Array.isArray(geometry.fill)||(geometry.stroke!==undefined&&!Array.isArray(geometry.stroke))||geometry.fill.length+(geometry.stroke?.length??0)>131072)throw Error('矢量路径需要版本 16，且必须只有一个权威几何表示')
        if (geometry.cornerSource !== undefined) {
          const source = geometry.cornerSource
          if (!isObject(source) || !Array.isArray(source.network?.vertices) || !Array.isArray(source.network?.edges) ||
              !Array.isArray(source.radii) || source.radii.length < 3 || source.radii.length > 10000 ||
              source.radii.length !== source.network.vertices.length || source.radii.length !== source.network.edges.length ||
              !source.radii.every(radius => finite(radius, 0, 1e7)) || !finite(source.smoothing, 0, 1) ||
              (source.smoothings !== undefined && (!Array.isArray(source.smoothings) ||
                source.smoothings.length !== source.radii.length ||
                !source.smoothings.every(smoothing => finite(smoothing, 0, 1)))) ||
              !Array.isArray(source.scale) || source.scale.length !== 2 || !source.scale.every(v => Number.isFinite(v) && v > 0))
            throw Error('可编辑矢量圆角数据无效')
          if (source.smoothings !== undefined && d.schemaVersion < VERTEX_CORNER_SMOOTHING_SCHEMA)
            throw Error('逐点圆角平滑需要设计文件版本 41')
          if (source.network.curveModes !== undefined) {
            const ids = new Set(source.network.vertices.map(v => v.id))
            if (d.schemaVersion < 28 || !isObject(source.network.curveModes) ||
                Object.entries(source.network.curveModes).some(([id, mode]) => !ids.has(id) || !CURVE_MODES.includes(mode as CurveMode)))
              throw new Error('矢量锚点类型需要设计文件版本 28 和有效的锚点引用')
          }
        }
        // Missing stroke reuses this exact fill array. Validate each carrier once,
        // and avoid allocating an entries array and opcode map per curve. Dense
        // imported geometry still visits every coordinate on every admission.
        for(const curves of geometry.stroke===undefined||geometry.stroke===geometry.fill?[geometry.fill]:[geometry.fill,geometry.stroke])for(const curve of curves){
          if(curve==='close')continue
          if(!isObject(curve))throw Error('矢量曲线命令无效')
          const keys=Object.keys(curve)
          if(keys.length!==1)throw Error('矢量曲线命令无效')
          const op=keys[0],values=(curve as Record<string,unknown>)[op],length=op==='move'||op==='line'?2:op==='quad'?4:op==='cubic'?6:0
          if(!length||!Array.isArray(values)||values.length!==length||!values.every(v=>finite(v)))throw Error('矢量曲线坐标无效')
        }
        if (immutableDocument(geometry)) validatedVectorGeometrySchemas.set(geometry, d.schemaVersion)
      }
    }
    if (n.component !== undefined) {
      if (
        !isObject(n.component) ||
        !container(n) ||
        n.instance ||
        n.instanceOrigin ||
        n.componentSet
      )
        throw localizedRuntimeError('主组件数据无效')
      if (n.component.variants !== undefined &&
        (!isObject(n.component.variants) || !validVariantMap(n.component.variants)))
        throw localizedRuntimeError('变体属性无效')
      if (n.component.properties !== undefined && !isObject(n.component.properties))
        throw localizedRuntimeError('组件属性无效')
    }
    if (
      n.componentSet !== undefined &&
      (typeof n.componentSet !== 'boolean' || (n.componentSet && !container(n)))
    )
      throw localizedRuntimeError('组件集数据无效')
    if (
      n.componentSetProperties !== undefined &&
      (!n.componentSet || !isObject(n.componentSetProperties) ||
        Object.values(n.componentSetProperties).some(prop =>
          prop?.variantValues !== undefined && !isObject(prop.variantValues)))
    )
      throw localizedRuntimeError('组件集属性无效')
    if (
      n.componentKey !== undefined &&
      (typeof n.componentKey !== 'string' || !n.componentKey || n.componentKey.length > 4096)
    )
      throw localizedRuntimeError('组件图层标识无效')
    if (n.instance !== undefined) {
      if (
        !isObject(n.instance) ||
        typeof n.instance.componentId !== 'string' ||
        !projectedNode(d, n.instance.componentId)?.component ||
        (n.instance.overrides !== undefined && !isObject(n.instance.overrides)) ||
        (n.instance.propertyValues !== undefined && !isObject(n.instance.propertyValues))
      )
        throw localizedRuntimeError('实例引用或覆盖数据无效')
      if (n.instance.overrides) {
        for (const fields of Object.values(n.instance.overrides)) {
          if (Array.isArray(fields?.textRuns) && fields.textRuns.some(run =>
            run?.variations !== undefined && !validRangeAxes(run.variations)))
            throw localizedRuntimeError('实例文字区间的可变字体轴无效')
          if (isObject(fields) && Object.hasOwn(fields, 'strokeWeights') && fields.strokeWeights !== null && fields.strokeWeights !== undefined) {
            if (!Array.isArray(fields.strokeWeights) || fields.strokeWeights.length !== 4 ||
                !(fields.strokeWeights as unknown[]).every(w => finite(w, 0, 10000)))
              throw localizedRuntimeError('实例引用或覆盖数据无效')
          }
          if (isObject(fields) && Object.hasOwn(fields, 'sketchLayerStyleOverridden') && fields.sketchLayerStyleOverridden !== undefined) {
            if (typeof fields.sketchLayerStyleOverridden !== 'boolean' || (fields.sketchLayerStyleOverridden && d.schemaVersion < 26))
              throw localizedRuntimeError('实例引用或覆盖数据无效')
          }
        }
      }
    }
    if (n.instanceOrigin !== undefined) {
      const o = n.instanceOrigin
      if (
        !isObject(o) ||
        typeof o.owner !== 'string' ||
        !projectedNode(d, o.owner)?.instance ||
        typeof o.key !== 'string' ||
        !o.key ||
        o.key.length > 4096 ||
        typeof o.source !== 'string'
      )
        throw localizedRuntimeError('实例图层来源无效')
    }
  }
  if (hasRepeat) validateRepeatDocument(d)
  const visit = (id: string, depth: number) => {
    const node = projectedNode(d, id)
    if (depth > 64 || seen.has(id) || !node)
      throw localizedRuntimeError('图层结构包含循环、重复或无效引用')
    seen.add(id)
    node.children.forEach((c) => visit(c, depth + 1))
  }
  const pages = new Set<string>()
  for (const p of d.pages) {
    if (
      !p ||
      typeof p.id !== 'string' ||
      !isDocumentUuid(p.id) ||
      pages.has(p.id) ||
      typeof p.name !== 'string' ||
      !wellFormed(p.name) ||
      !color.test(p.background) ||
      !Array.isArray(p.children)
    )
      throw localizedRuntimeError('页面数据无效')
    pages.add(p.id)
    if (!scope) p.children.forEach((id) => visit(id, 0))
  }
  const finalizeSpatial = () => {
    const version = normalizedSpatialSchemaVersion(d)
    if (version === d.schemaVersion) return d
    if (Object.isFrozen(d)) return { ...d, schemaVersion: version }
    d.schemaVersion = version
    return d
  }
  if (scope) {
    if (!pages.has(scope.pageId)) throw localizedRuntimeError('页面数据无效')
    for (const id of scope.ids) if (!lookupDocumentNode(d, id)) throw localizedRuntimeError('文件包含未归属页面的图层')
    return finalizeSpatial()
  }
  if (seen.size !== nodes.length) throw localizedRuntimeError('文件包含未归属页面的图层')
  return finalizeSpatial()
}

export function hasAnimatedSpatialPose(d: { animations?: { tracks?: { keyframes?: { value?: { spatial?: unknown } }[] }[] }[] }): boolean {
  return !!d.animations?.some(clip => clip.tracks?.some(track =>
    track.keyframes?.some(key => key.value?.spatial !== undefined && key.value?.spatial !== null)))
}
function normalizedSpatialSchemaVersion(d: DesignDocument): DesignDocument['schemaVersion'] {
  if (d.schemaVersion !== 24 && d.schemaVersion !== 25) return d.schemaVersion
  let any = hasAnimatedSpatialPose(d), shared = false
  for (const n of documentNodeValues(d)) {
    if (!n.spatial) continue
    any = true
    if (n.spatial.preserve3d) shared = true
  }
  return !any ? 23 : d.schemaVersion === 25 && !shared ? 24 : d.schemaVersion
}

// Structural edits must remain renderable before publishing a new snapshot.
// Keep this cheaper than validating every paint during each pointer update.
export function validateStructure(doc: DesignDocument) {
  const count = projectedIds(doc).length
  assertDocumentStructure(count, doc.pages.length)
  const seen = new Set<string>()
  const visit = (id: string, depth: number) => {
    if (depth > 64) throw localizedRuntimeError('图层嵌套最多支持 64 层；本次操作未应用')
    const n = projectedNode(doc, id)
    if (!n || seen.has(id)) throw localizedRuntimeError('图层结构包含无效或重复引用；本次操作未应用')
    seen.add(id)
    for (const child of n.children) visit(child, depth + 1)
  }
  for (const page of doc.pages) for (const root of page.children) visit(root, 0)
  if (seen.size !== count) throw localizedRuntimeError('存在未归属页面的图层；本次操作未应用')
}

/** Structure check for a document that differs from a valid one only by moving
 * whole subtrees between `children` lists, as a drag preview does: `next`
 * may differ from `base` in the list of `target` and in the lists the nodes
 * in `moving` came from, and nowhere else. It re-establishes every rule of
 * validateStructure from those lists instead of walking the whole document:
 * each moved node is referenced exactly once, nothing else changed
 * membership, every reference in a changed list resolves, and each moved
 * subtree still hangs under a page at most 64 levels deep. `base` must
 * already satisfy validateStructure; a caller that cannot promise that, or
 * cannot name the changed lists, uses validateStructure. Same errors. */
export function validateMovedStructure(
  base: DesignDocument, next: DesignDocument, moving: readonly string[], target: string, parents: ReadonlyMap<string, string>,
) {
  const moved = new Set(moving)
  if (!moved.size) return
  // Typed declarations: a call that never returns lets the checks narrow.
  const invalid: () => never = () => { throw localizedRuntimeError('图层结构包含无效或重复引用；本次操作未应用') }
  const tooDeep: () => never = () => { throw localizedRuntimeError('图层嵌套最多支持 64 层；本次操作未应用') }
  const orphan: () => never = () => { throw localizedRuntimeError('存在未归属页面的图层；本次操作未应用') }
  const list = (doc: DesignDocument, container: string) =>
    projectedNode(doc, container)?.children ?? doc.pages.find(page => page.id === container)?.children
  const containers = new Set<string>([target])
  for (const id of moved) {
    const from = parents.get(id)
    // A moved node was somewhere before, and still exists.
    if (from === undefined || !projectedNode(next, id)) invalid()
    containers.add(from)
  }
  // Where each moved node is now, and that in each of these lists nothing
  // else changed membership: any other change is out of the contract and
  // is rejected rather than checked.
  const place = new Map<string, string>()
  for (const container of containers) {
    const before = list(base, container), after = list(next, container)
    if (!before || !after) invalid()
    const stays = new Map<string, number>()
    for (const id of before) if (!moved.has(id)) stays.set(id, (stays.get(id) ?? 0) + 1)
    for (const id of after) {
      if (!projectedNode(next, id)) invalid()
      if (moved.has(id)) {
        if (place.has(id)) invalid()
        place.set(id, container)
      } else {
        const left = (stays.get(id) ?? 0) - 1
        if (left < 0) invalid()
        stays.set(id, left)
      }
    }
    // A reference that is no longer where it was left a node no page reaches.
    for (const left of stays.values()) if (left > 0) orphan()
  }
  // A moved node that reached none of these lists is such a node too.
  if (place.size !== moved.size) orphan()
  const isPage = (id: string) => next.pages.some(page => page.id === id)
  // Each node is referenced at most once here, so a walk that meets itself
  // again is a cycle no page reaches.
  /** Levels below its page of a node placed in `container`, through the
   * structure of `next`. */
  const depthBelow = (container: string) => {
    let depth = 0, at = container
    const seen = new Set<string>()
    for (;;) {
      if (seen.has(at)) orphan()
      seen.add(at)
      if (isPage(at)) return depth
      if (!projectedNode(next, at)) invalid()
      const up = place.get(at) ?? parents.get(at)
      if (up === undefined) orphan()
      depth++
      at = up
    }
  }
  for (const id of moved) {
    // A moved node inside another moved node is covered by that outer node.
    const from = parents.get(id)!
    if (moved.has(from)) continue
    const depth = depthBelow(place.get(id)!)
    if (depth > 64) tooDeep()
    let before = 0
    for (let up = from; !isPage(up); up = parents.get(up)!) before++
    // The subtree kept its shape, so it only needs walking where it now sits deeper.
    if (depth <= before) continue
    const stack: [string, number][] = [[id, depth]]
    const seen = new Set<string>()
    while (stack.length) {
      const [node, level] = stack.pop()!
      if (seen.has(node)) invalid()
      seen.add(node)
      if (level > 64) tooDeep()
      const children = projectedNode(next, node)?.children
      if (!children) invalid()
      for (const child of children) stack.push([child, level + 1])
    }
  }
}

export function hasAnimatedLayoutSpacing(d: { animations?: { tracks?: { keyframes?: { value?: { layoutGap?: number } }[] }[] }[] }): boolean {
  return !!d.animations?.some(clip => clip.tracks?.some(track => track.keyframes?.some(key => key.value?.layoutGap !== undefined)))
}
export function validateAnimatedLayoutSpacing(d: DesignDocument) {
  for (const clip of d.animations ?? []) for (const track of clip.tracks ?? []) {
    const node = projectedNode(d, track.nodeId)
    for (const key of track.keyframes ?? []) {
      const gap = key.value?.layoutGap
      if (gap === undefined) continue
      if (typeof gap !== 'number' || !Number.isFinite(gap) || gap < -LAYOUT_GAP_LIMIT || gap > LAYOUT_GAP_LIMIT)
        throw new Error('动画布局间距无效')
      if (!node?.layout || node.layout.mode === 'none') throw new Error('动画布局间距需要自动布局')
      if (d.schemaVersion < LAYOUT_SPACING_SCHEMA) throw new Error('自动布局间距关键帧需要设计文件版本 37')
    }
  }
}
export function validateAnimatedSpatialPose(d: DesignDocument) {
  for (const clip of d.animations ?? []) for (const track of clip.tracks ?? [])
    for (const key of track.keyframes ?? [])
      if (key.value?.spatial !== undefined && key.value?.spatial !== null && d.schemaVersion < 24)
        throw new Error('动画 3D 变换需要设计文件版本 24')
}
const markerStroke = (value: unknown) => Array.isArray(value) && value.some(s => s &&
  ((s.startMarker != null && s.startMarker !== 'none') || (s.endMarker != null && s.endMarker !== 'none')))
/** The nodes of hasStrokeMarkers. */
export function strokeMarkersNode(n: DesignNode | undefined): boolean {
  return !!(markerStroke(n?.strokes) || n?.instance?.overrides && Object.values(n.instance.overrides).some(o => markerStroke(o.strokes)))
}
/** hasStrokeMarkers once no node carries it. */
export const strokeMarkersAfterNodes = (d: DesignDocument): boolean =>
  !!d.animations?.some(c => c.tracks.some(t => t.keyframes.some(k => markerStroke(k.value.strokes))))
export function hasStrokeMarkers(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  return nodes.some(strokeMarkersNode) || strokeMarkersAfterNodes(d)
}

/** The nodes of hasLayerExports. */
export function layerExportsNode(n: DesignNode | undefined): boolean {
  return !!(n?.exportSettings?.length || n?.instance?.overrides && Object.values(n.instance.overrides).some(o => Array.isArray(o.exportSettings) && o.exportSettings.length))
}
export function hasLayerExports(d: DesignDocument, nodes = documentNodeValues(d)): boolean {
  return nodes.some(layerExportsNode)
}
