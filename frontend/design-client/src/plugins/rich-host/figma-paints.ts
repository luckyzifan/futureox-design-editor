import { blendModes, effect, paint, stroke, type Effect, type Matrix, type Paint, type Stroke } from '../../model'
import { figmaColorToDocumentColor, figmaColorToHex, hexToFigmaColor } from './colors'
import { PluginApiError } from './errors'
import { bytesFromDataUrl, dataUrlForImage, imageContentId } from './images'
import { boolean, finite, record, shortText } from './value-guards'

export const BLEND_TO_FIGMA: Record<string, string> = {
  normal: 'NORMAL', multiply: 'MULTIPLY', screen: 'SCREEN', overlay: 'OVERLAY', darken: 'DARKEN', lighten: 'LIGHTEN',
  'color-dodge': 'COLOR_DODGE', 'color-burn': 'COLOR_BURN', 'hard-light': 'HARD_LIGHT', 'soft-light': 'SOFT_LIGHT',
  difference: 'DIFFERENCE', exclusion: 'EXCLUSION', hue: 'HUE', saturation: 'SATURATION', color: 'COLOR', luminosity: 'LUMINOSITY',
  'linear-burn': 'LINEAR_BURN', 'linear-dodge': 'LINEAR_DODGE', 'pass-through': 'PASS_THROUGH',
}
export const FIGMA_TO_BLEND = Object.fromEntries(Object.entries(BLEND_TO_FIGMA).map(([key, value]) => [value, key]))

export type PluginImage = { mime: string; bytes: Uint8Array; base64: string }
function mapFill(value: unknown, images?: Map<string, PluginImage>): Paint {
  const fill = record(value, 'fill')
  const type = fill.type
  const visible = fill.visible === undefined ? true : boolean(fill.visible, 'fill.visible')
  const opacity = fill.opacity === undefined ? 1 : finite(fill.opacity, 'fill.opacity', 0, 1)
  const rawBlend = fill.blendMode === undefined ? 'NORMAL' : fill.blendMode
  const blend = typeof rawBlend === 'string' && Object.hasOwn(FIGMA_TO_BLEND, rawBlend)
    ? FIGMA_TO_BLEND[rawBlend] : undefined
  if (!blendModes.includes(blend as Paint['blend']))
    throw new PluginApiError('invalid_value', 'fill.blendMode must name a supported paint blend mode')
  if (type === 'SOLID') {
    const color = figmaColorToHex(fill.color)
    const made = paint(color.hex)
    made.opacity = Math.min(1, opacity * color.alpha)
    made.visible = visible
    made.blend = blend as Paint['blend']
    made.stops = [{ offset: 0, color: color.hex }, { offset: 1, color: color.hex }]
    return made
  }
  const gradientKind = type === 'GRADIENT_LINEAR' ? 'linear'
    : type === 'GRADIENT_RADIAL' ? 'radial'
      : type === 'GRADIENT_ANGULAR' ? 'angular'
        : type === 'GRADIENT_DIAMOND' ? 'diamond'
          : null
  if (gradientKind) {
    const stops = fill.gradientStops
    if (!Array.isArray(stops) || stops.length < 2) throw new PluginApiError('invalid_value', `${String(type)} needs at least two gradientStops`)
    const mapped = stops.map(stop => {
      const item = record(stop, 'gradientStop')
      return { offset: finite(item.position, 'gradientStop.position', 0, 1), color: figmaColorToDocumentColor(item.color) }
    })
    const made = paint(mapped[0].color, gradientKind)
    made.opacity = opacity
    made.visible = visible
    made.blend = blend as Paint['blend']
    made.stops = mapped
    if (fill.gradientTransform !== undefined) {
      made.transform = parseGradientTransform(fill.gradientTransform)
      made.angle = angleOf(fill.gradientTransform)
    } else {
      made.angle = 180
    }
    return made
  }
  if (type === 'IMAGE') {
    const hash = shortText(fill.imageHash, 'imageHash', 80)
    const stored = images?.get(hash)
    if (!stored) throw new PluginApiError('invalid_value', 'Unknown image hash. Create the image with figma.createImage first.')
    const made = paint('#ffffff', 'image')
    const scale = String(fill.scaleMode || 'FILL')
    made.fit = scale === 'FIT' ? 'contain' : scale === 'CROP' ? 'stretch' : 'cover'
    made.image = dataUrlForImage(stored.mime, stored.base64)
    made.opacity = opacity
    made.visible = visible
    made.blend = blend as Paint['blend']
    return made
  }
  throw new PluginApiError('unsupported_api', `Fill ${String(type)} is not available. SOLID, GRADIENT_LINEAR, GRADIENT_RADIAL, GRADIENT_ANGULAR, GRADIENT_DIAMOND, and IMAGE are supported. The previous paints were left unchanged.`)
}
function parseGradientTransform(value: unknown): Matrix {
  if (!Array.isArray(value) || value.length !== 2 || !Array.isArray(value[0]) || !Array.isArray(value[1]) || value[0].length < 3 || value[1].length < 3) {
    throw new PluginApiError('invalid_value', 'gradientTransform must be a 2×3 matrix')
  }
  const matrix = [value[0][0], value[1][0], value[0][1], value[1][1], value[0][2], value[1][2]]
  if (matrix.some(item => typeof item !== 'number' || !Number.isFinite(item))) {
    throw new PluginApiError('invalid_value', 'gradientTransform must be finite')
  }
  const determinant = matrix[0] * matrix[3] - matrix[1] * matrix[2]
  if (Math.abs(determinant) < 1e-12) throw new PluginApiError('invalid_value', 'gradientTransform is singular')
  return matrix as Matrix
}
function angleToGradientTransform(angle: number): [[number, number, number], [number, number, number]] {
  const rad = (Number.isFinite(angle) ? angle : 180) * Math.PI / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  return [[cos, -sin, 0], [sin, cos, 0]]
}
function angleOf(transform: unknown): number {
  if (!Array.isArray(transform) || !Array.isArray(transform[0]) || !Array.isArray(transform[1])) return 180
  const a = Number(transform[0][0])
  const b = Number(transform[1][0])
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 180
  const degrees = Math.atan2(b, a) * 180 / Math.PI
  return Number.isFinite(degrees) ? degrees : 180
}
export function mapFills(value: unknown, images?: Map<string, PluginImage>): Paint[] {
  if (!Array.isArray(value) || value.length > 16) throw new PluginApiError('invalid_value', 'fills must be an array of at most 16 paints')
  return value.map(item => mapFill(item, images))
}
export function mapStrokePaint(value: unknown): Paint {
  const body = record(value, 'stroke')
  return mapFill({ ...body, type: body.type ?? 'SOLID' })
}
export function blankStroke(width: number): Stroke {
  const made = stroke('#000000', width)
  made.align = 'center'
  made.cap = 'butt'
  return made
}
export function mapEffects(value: unknown): Effect[] {
  if (!Array.isArray(value) || value.length > 16) throw new PluginApiError('invalid_value', 'effects must be an array of at most 16 effects')
  return value.map(item => {
    const effectValue = record(item, 'effect')
    const visible = effectValue.visible === undefined ? true : boolean(effectValue.visible, 'effect.visible')
    if (effectValue.type === 'DROP_SHADOW' || effectValue.type === 'INNER_SHADOW') {
      const made = effect(effectValue.type === 'DROP_SHADOW' ? 'shadow' : 'inner-shadow')
      const color = effectValue.color ? figmaColorToHex(effectValue.color) : { hex: '#000000', alpha: 1 }
      const offset = effectValue.offset ? record(effectValue.offset, 'effect.offset') : {}
      made.visible = visible
      made.color = color.hex
      made.opacity = color.alpha
      made.x = finite(offset.x ?? 0, 'effect.offset.x', -1e7, 1e7)
      made.y = finite(offset.y ?? 0, 'effect.offset.y', -1e7, 1e7)
      made.radius = finite(effectValue.radius ?? 0, 'effect.radius', 0, 1000)
      made.spread = finite(effectValue.spread ?? 0, 'effect.spread', -1e7, 1e7)
      return made
    }
    if (effectValue.type === 'LAYER_BLUR' || effectValue.type === 'BACKGROUND_BLUR') {
      const made = effect(effectValue.type === 'LAYER_BLUR' ? 'blur' : 'background-blur')
      made.visible = visible
      made.radius = finite(effectValue.radius ?? 0, 'effect.radius', 0, 1000)
      made.x = 0
      made.y = 0
      made.spread = 0
      made.opacity = 1
      return made
    }
    throw new PluginApiError('unsupported_api', `Effect ${String(effectValue.type)} is not available`)
  })
}
function authoredImageMode(item: Paint) {
  return item.tile && item.tile.mode !== 'none' ? 'TILE' : item.transform ? 'CROP'
    : item.fit === 'contain' ? 'FIT' : item.fit === 'stretch' ? 'CROP' : 'FILL'
}
function hasLocalImageSettings(item: Paint) {
  return item.kind === 'image' && (item.transform || item.adjust || item.tile)
}

export function mapNodeFills(value: unknown, images: Map<string, PluginImage>, id: string | undefined, previous: Paint[]): Paint[] {
  const next = mapFills(value, images)
  if (!id) return next
  const source = value as Array<Record<string, unknown>>
  const used = new Set<string>()
  return next.map((mapped, i) => {
    const raw = source[i]
    if (typeof raw.__futureoxPaintOrigin !== 'string' || !raw.__futureoxPaintOrigin.startsWith(id + ':')) return mapped
    if (mapped.kind === 'solid') {
      const origin = previous.find(p => p.kind === 'solid' && id + ':' + p.id === raw.__futureoxPaintOrigin)
      if (!origin || used.has(origin.id)) return mapped
      const projected = solidPaintView(origin)
      const color = record(raw.color, 'fill.color')
      // Preserve authored data only when the guest returned its own unchanged view.
      if (color.r === projected.color.r && color.g === projected.color.g && color.b === projected.color.b &&
          (color.a ?? 1) === 1 && (raw.opacity ?? 1) === projected.opacity &&
          (raw.visible ?? true) === projected.visible && (raw.blendMode ?? 'NORMAL') === projected.blendMode) {
        used.add(origin.id)
        return origin
      }
      return mapped
    }
    if (mapped.kind !== 'image') return mapped
    const origin = previous.find(p => hasLocalImageSettings(p) && id + ':' + p.id === raw.__futureoxPaintOrigin)
    if (!origin) throw new PluginApiError('image_paint_changed', 'The source image fill changed. Read fills again before writing.')
    if (raw.scaleMode !== authoredImageMode(origin) || ['imageTransform', 'filters', 'scalingFactor', 'rotation'].some(k => Object.hasOwn(raw, k)))
      throw new PluginApiError('unsupported_api', 'Editing crop, tiling, or image filters on a local image fill is not supported. The fill was left unchanged.')
    const copyId = used.has(origin.id) ? mapped.id : origin.id
    used.add(origin.id)
    return { ...origin, id: copyId, image: mapped.image, opacity: mapped.opacity, visible: mapped.visible,
      blend: (raw.blendMode ?? 'NORMAL') === figmaPaintBlend(origin.blend) ? origin.blend : mapped.blend }
  })
}

function figmaPaintBlend(blend: Paint['blend']) {
  return blend === 'plus-lighter' ? 'LINEAR_DODGE' : blend === 'plus-darker' ? 'LINEAR_BURN' : BLEND_TO_FIGMA[blend]
}

function solidPaintView(item: Paint) {
  const c = hexToFigmaColor(item.color)
  return { type: 'SOLID', color: { r: c.r, g: c.g, b: c.b }, opacity: Math.min(1, item.opacity * (c.a ?? 1)),
    visible: item.visible, blendMode: figmaPaintBlend(item.blend) }
}

export function toFigmaFills(fills: Paint[], images?: Map<string, PluginImage>, urls?: Map<string, string>, nodeId?: string) {
  return fills.map(item => {
    const blendMode = figmaPaintBlend(item.blend)
    if (item.kind === 'image' && item.image) {
      let hash = urls?.get(item.image) ?? null
      if (!hash) {
        const decoded = bytesFromDataUrl(item.image)
        if (decoded && images && urls) {
          hash = imageContentId(decoded.bytes)
          let binary = ''
          for (const byte of decoded.bytes) binary += String.fromCharCode(byte)
          images.set(hash, { mime: decoded.mime, bytes: decoded.bytes, base64: btoa(binary) })
          urls.set(item.image, hash)
        }
      }
      const scale = item.fit === 'contain' ? 'FIT' : item.fit === 'stretch' ? 'CROP' : 'FILL'
      const keep = nodeId && hasLocalImageSettings(item) ? { __futureoxPaintOrigin: nodeId + ':' + item.id } : {}
      return { type: 'IMAGE', imageHash: hash, scaleMode: keep.__futureoxPaintOrigin ? authoredImageMode(item) : scale, opacity: item.opacity, visible: item.visible, blendMode, ...keep }
    }
    if (item.kind === 'solid') return { ...solidPaintView(item), ...(nodeId ? { __futureoxPaintOrigin: nodeId + ':' + item.id } : {}) }
    const gradient = item.kind === 'linear' ? 'GRADIENT_LINEAR'
      : item.kind === 'radial' ? 'GRADIENT_RADIAL'
        : item.kind === 'angular' ? 'GRADIENT_ANGULAR'
          : item.kind === 'diamond' ? 'GRADIENT_DIAMOND'
            : null
    if (gradient) return {
      type: gradient, opacity: item.opacity, visible: item.visible, blendMode,
      gradientTransform: item.transform
        ? [[item.transform[0], item.transform[2], item.transform[4]], [item.transform[1], item.transform[3], item.transform[5]]]
        : angleToGradientTransform(item.angle),
      gradientStops: item.stops.map(stop => {
        const c = hexToFigmaColor(stop.color)
        return { position: stop.offset, color: { r: c.r, g: c.g, b: c.b, a: c.a ?? 1 } }
      }),
    }
    return { type: 'UNSUPPORTED', kind: item.kind }
  })
}
export function toFigmaEffects(effects: Effect[]) {
  return effects.map(item => {
    if (item.kind === 'shadow' || item.kind === 'inner-shadow') return {
      type: item.kind === 'shadow' ? 'DROP_SHADOW' : 'INNER_SHADOW', visible: item.visible,
      color: { ...hexToFigmaColor(item.color), a: item.opacity }, offset: { x: item.x, y: item.y }, radius: item.radius, spread: item.spread,
    }
    if (item.kind === 'blur' || item.kind === 'background-blur') return {
      type: item.kind === 'blur' ? 'LAYER_BLUR' : 'BACKGROUND_BLUR', visible: item.visible, radius: item.radius,
    }
    return { type: 'UNSUPPORTED', kind: item.kind }
  })
}
