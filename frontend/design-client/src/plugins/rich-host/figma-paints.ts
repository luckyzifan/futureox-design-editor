import { MAX_GRADIENT_STOPS, blendModes, effect, isIdentityImageAdjust, paint, stroke, type Effect, type ImageAdjust, type Matrix, type Paint, type Stroke } from '../../model'
import { figmaColorToDocumentColor, figmaColorToOpaqueColor, hexToFigmaColor, type FigmaColorSpace } from './colors'
import { PluginApiError } from './errors'
import { bytesFromDataUrl, dataUrlForImage, imageContentId } from './images'
import { bytesToBase64 } from '../../shared/encoding'
import { boolean, finite, record, shortText } from './value-guards'

export const BLEND_TO_FIGMA: Record<string, string> = {
  normal: 'NORMAL', multiply: 'MULTIPLY', screen: 'SCREEN', overlay: 'OVERLAY', darken: 'DARKEN', lighten: 'LIGHTEN',
  'color-dodge': 'COLOR_DODGE', 'color-burn': 'COLOR_BURN', 'hard-light': 'HARD_LIGHT', 'soft-light': 'SOFT_LIGHT',
  difference: 'DIFFERENCE', exclusion: 'EXCLUSION', hue: 'HUE', saturation: 'SATURATION', color: 'COLOR', luminosity: 'LUMINOSITY',
  'linear-burn': 'LINEAR_BURN', 'linear-dodge': 'LINEAR_DODGE', 'pass-through': 'PASS_THROUGH',
}
export const FIGMA_TO_BLEND = Object.fromEntries(Object.entries(BLEND_TO_FIGMA).map(([key, value]) => [value, key]))

export type PluginImage = { mime: string; bytes: Uint8Array; base64: string }
export type ColorVariableAlphaResolver = (variableId: string) => { defaultAlpha: number; effectiveAlpha: number } | undefined
function boundColorAlias(fill: Record<string, unknown>): string | null {
  const bound = fill.boundVariables
  if (!bound || typeof bound !== 'object' || Array.isArray(bound)) return null
  const alias = (bound as Record<string, unknown>).color
  if (!alias || typeof alias !== 'object' || Array.isArray(alias)) return null
  const entry = alias as Record<string, unknown>
  return entry.type === 'VARIABLE_ALIAS' && typeof entry.id === 'string' && entry.id.length > 0 && entry.id.length <= 128 ? entry.id : null
}
function boundColorOpacity(rawOpacity: number, alphas: { defaultAlpha: number; effectiveAlpha: number }): number {
  // Bound colors already carry the variable's effective-mode alpha, so store
  // only the independent paint opacity multiplier. Collapse matching alpha to
  // 1 against effectiveAlpha (which equals defaultAlpha when no non-default
  // mode overrides it) so an explicit opacity in another mode that happens to
  // equal defaultAlpha is preserved instead of forced back to 1.
  if (Math.abs(rawOpacity - alphas.effectiveAlpha) <= 1e-6) return 1
  if (alphas.effectiveAlpha > 1e-6) return Math.min(1, Math.max(0, rawOpacity / alphas.effectiveAlpha))
  return rawOpacity > 0 ? rawOpacity : 1
}
function mapImageFilters(value: unknown): ImageAdjust | undefined {
  if (value === undefined) return undefined
  const filters = record(value, 'fill.filters')
  const input: Record<string, number> = {}
  for (const [key, raw] of Object.entries(filters)) {
    const mapped = key === 'saturation' ? 'color' : key
    if (!['exposure', 'contrast', 'color', 'temperature', 'tint', 'highlights', 'shadows'].includes(mapped))
      throw new PluginApiError('unsupported_api', `fill.filters.${key} is not available`)
    input[mapped] = finite(raw, `fill.filters.${key}`, -1, 1)
  }
  const adjust: ImageAdjust = {
    exposure: input.exposure ?? 0,
    contrast: input.contrast ?? 0,
    temperature: input.temperature ?? 0,
    tint: input.tint ?? 0,
    highlights: input.highlights ?? 0,
    shadows: input.shadows ?? 0,
    color: input.color ?? 0,
    highlightShadowThreshold: 0.5,
  }
  return isIdentityImageAdjust(adjust) ? undefined : adjust
}
function mapFigmaFiltersToView(adjust: ImageAdjust | undefined): Record<string, number> | undefined {
  if (!adjust || isIdentityImageAdjust(adjust)) return undefined
  const out: Record<string, number> = {}
  if (adjust.exposure) out.exposure = adjust.exposure
  if (adjust.contrast) out.contrast = adjust.contrast
  if (adjust.color) out.saturation = adjust.color
  if (adjust.temperature) out.temperature = adjust.temperature
  if (adjust.tint) out.tint = adjust.tint
  if (adjust.highlights) out.highlights = adjust.highlights
  if (adjust.shadows) out.shadows = adjust.shadows
  return Object.keys(out).length ? out : undefined
}
function mapFill(value: unknown, images?: Map<string, PluginImage>, colorSpace: FigmaColorSpace = 'srgb', variableAlphas?: ColorVariableAlphaResolver): Paint {
  const fill = record(value, 'fill')
  const type = fill.type
  const visible = fill.visible === undefined ? true : boolean(fill.visible, 'fill.visible')
  const opacity = fill.opacity === undefined ? 1 : finite(fill.opacity, 'fill.opacity', 0, 1)
  const rawBlend = fill.blendMode === undefined ? 'NORMAL' : fill.blendMode
  const mappedBlend = typeof rawBlend === 'string' && Object.hasOwn(FIGMA_TO_BLEND, rawBlend)
    ? FIGMA_TO_BLEND[rawBlend] : undefined
  // Figma allows PASS_THROUGH on paints (e.g. backgrounds/fills), which composites like normal paint.
  const blend = mappedBlend === 'pass-through' ? 'normal' : mappedBlend
  if (!blendModes.includes(blend as Paint['blend']))
    throw new PluginApiError('invalid_value', 'fill.blendMode must name a supported paint blend mode')
  if (type === 'SOLID') {
    const color = figmaColorToOpaqueColor(fill.color, colorSpace)
    const made = paint(color.color)
    const rawOpacity = Math.min(1, opacity * color.alpha)
    const boundColor = variableAlphas ? boundColorAlias(fill) : null
    const alphas = boundColor ? variableAlphas?.(boundColor) : undefined
    made.opacity = alphas ? boundColorOpacity(rawOpacity, alphas) : rawOpacity
    made.visible = visible
    made.blend = blend as Paint['blend']
    made.stops = [{ offset: 0, color: color.color }, { offset: 1, color: color.color }]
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
    if (stops.length > MAX_GRADIENT_STOPS) throw new PluginApiError('invalid_value', `${String(type)} supports at most ${MAX_GRADIENT_STOPS} gradientStops`)
    const mapped = stops.map(stop => {
      const item = record(stop, 'gradientStop')
      const rawPos = typeof item.position === 'number' && Number.isFinite(item.position)
        ? (item.position < 0 && item.position >= -1e-9 ? 0 : item.position > 1 && item.position <= 1 + 1e-9 ? 1 : item.position)
        : item.position
      return { offset: finite(rawPos, 'gradientStop.position', 0, 1), color: figmaColorToDocumentColor(item.color, colorSpace) }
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
    if (fill.scaleMode !== undefined && typeof fill.scaleMode !== 'string')
      throw new PluginApiError('invalid_value', 'fill.scaleMode must be FILL, FIT, CROP, or TILE')
    const scale = fill.scaleMode ?? 'FILL'
    if (!['FILL', 'FIT', 'CROP', 'TILE'].includes(scale))
      throw new PluginApiError('invalid_value', 'fill.scaleMode must be FILL, FIT, CROP, or TILE')
    made.image = dataUrlForImage(stored.mime, stored.base64)
    made.opacity = opacity
    made.visible = visible
    made.blend = blend as Paint['blend']
    const adjust = mapImageFilters(fill.filters)
    if (adjust) made.adjust = adjust
    const rotation = fill.rotation === undefined ? 0 : finite(fill.rotation, 'fill.rotation', -1e6, 1e6)
    if (scale === 'TILE') {
      made.fit = 'cover'
      const tile = { mode: 'grid' as const, size: [0, 0] as [number, number], offset: [0, 0] as [number, number], ...(rotation ? { rotation } : {}) }
      const rawScale = fill.scalingFactor !== undefined ? fill.scalingFactor : fill.scale
      if (rawScale !== undefined) {
        const field = fill.scalingFactor !== undefined ? 'fill.scalingFactor' : 'fill.scale'
        const scaleFactor = finite(rawScale, field, 0.001, 1e6)
        if (scaleFactor !== 1) (tile as { scale?: number }).scale = scaleFactor
      }
      made.tile = tile
    } else {
      made.fit = scale === 'FIT' ? 'contain' : scale === 'CROP' ? 'stretch' : 'cover'
      if (rotation) {
        const rad = rotation * Math.PI / 180
        const cos = Math.cos(rad), sin = Math.sin(rad)
        made.transform = [cos, sin, -sin, cos, 0.5 - 0.5 * cos + 0.5 * sin, 0.5 - 0.5 * sin - 0.5 * cos]
      }
      if (fill.imageTransform !== undefined) {
        if (!Array.isArray(fill.imageTransform) || fill.imageTransform.length !== 2 || !Array.isArray(fill.imageTransform[0]) || !Array.isArray(fill.imageTransform[1]))
          throw new PluginApiError('invalid_value', 'fill.imageTransform must be a 2×3 matrix')
        const m = parseGradientTransform(fill.imageTransform)
        made.transform = [m[0], m[1], m[2], m[3], m[4], m[5]]
      }
    }
    return made
  }
  throw new PluginApiError('unsupported_api', `Fill ${String(type)} is not available. SOLID, GRADIENT_LINEAR, GRADIENT_RADIAL, GRADIENT_ANGULAR, GRADIENT_DIAMOND, and IMAGE are supported. The previous paints were left unchanged.`)
}
function parseGradientTransform(value: unknown): Matrix {
  if (!Array.isArray(value) || value.length !== 2 || !Array.isArray(value[0]) || !Array.isArray(value[1]) || value[0].length !== 3 || value[1].length !== 3) {
    throw new PluginApiError('invalid_value', 'gradientTransform must be a 2×3 matrix')
  }
  const matrix = [value[0][0], value[1][0], value[0][1], value[1][1], value[0][2], value[1][2]]
  if (matrix.some(item => typeof item !== 'number' || !Number.isFinite(item) || Math.abs(item) > 1e100)) {
    throw new PluginApiError('invalid_value', 'gradientTransform must be finite')
  }
  const determinant = matrix[0] * matrix[3] - matrix[1] * matrix[2]
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) throw new PluginApiError('invalid_value', 'gradientTransform is singular')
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
export function mapFills(value: unknown, images?: Map<string, PluginImage>, colorSpace: FigmaColorSpace = 'srgb', variableAlphas?: ColorVariableAlphaResolver): Paint[] {
  if (!Array.isArray(value) || value.length > 16) throw new PluginApiError('invalid_value', 'fills must be an array of at most 16 paints')
  return value.map(item => mapFill(item, images, colorSpace, variableAlphas))
}
export function mapStrokePaint(value: unknown, colorSpace: FigmaColorSpace = 'srgb', images?: Map<string, PluginImage>, variableAlphas?: ColorVariableAlphaResolver, origin?: { paint: Paint; bindingId?: string }): Paint {
  const body = record(value, 'stroke')
  const mapped = mapFill({ ...body, type: body.type ?? 'SOLID' }, images, colorSpace, variableAlphas)
  const colorId = boundColorAlias(body)
  // An unchanged consumer readback can equal a different mode's default alpha.
  // Preserve the independent multiplier instead of normalizing as a fresh bind.
  if (origin && colorId && colorId === origin.bindingId && origin.paint.kind === 'solid' && mapped.kind === 'solid') {
    const alpha = variableAlphas?.(colorId)?.effectiveAlpha
    const rawOpacity = body.opacity === undefined ? 1 : finite(body.opacity, 'stroke.opacity', 0, 1)
    if (alpha !== undefined && Math.abs(rawOpacity - origin.paint.opacity * alpha) <= 1e-6) mapped.opacity = origin.paint.opacity
  }
  return mapped
}
export function blankStroke(width: number): Stroke {
  const made = stroke('#000000', width)
  made.align = 'center'
  made.cap = 'butt'
  return made
}
function parseNoiseSize(value: unknown, defaultSize: [number, number]): [number, number] {
  if (value === undefined) return [...defaultSize]
  if (typeof value === 'number') {
    const n = finite(value, 'effect.noiseSize', 0.001, 10000)
    return [n, n]
  }
  if (Array.isArray(value) && value.length === 2) {
    return [
      finite(value[0], 'effect.noiseSize[0]', 0.001, 10000),
      finite(value[1], 'effect.noiseSize[1]', 0.001, 10000),
    ]
  }
  throw new PluginApiError('invalid_value', 'effect.noiseSize must be a positive number or [width, height]')
}

function parseEffectPoint(value: unknown, field: string, fallback: [number, number]): [number, number] {
  if (value === undefined) return [...fallback]
  if (Array.isArray(value) && value.length === 2) {
    return [finite(value[0], `${field}[0]`, -1e7, 1e7), finite(value[1], `${field}[1]`, -1e7, 1e7)]
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>
    return [finite(rec.x, `${field}.x`, -1e7, 1e7), finite(rec.y, `${field}.y`, -1e7, 1e7)]
  }
  throw new PluginApiError('invalid_value', `${field} must be [x, y] or { x, y }`)
}

export function mapEffects(value: unknown, colorSpace: FigmaColorSpace = 'srgb'): Effect[] {
  if (!Array.isArray(value) || value.length > 16) throw new PluginApiError('invalid_value', 'effects must be an array of at most 16 effects')
  return value.map(item => {
    const effectValue = record(item, 'effect')
    const visible = effectValue.visible === undefined ? true : boolean(effectValue.visible, 'effect.visible')
    if (effectValue.type === 'DROP_SHADOW' || effectValue.type === 'INNER_SHADOW') {
      const made = effect(effectValue.type === 'DROP_SHADOW' ? 'shadow' : 'inner-shadow')
      const color = effectValue.color !== undefined ? figmaColorToOpaqueColor(effectValue.color, colorSpace) : { color: '#000000', alpha: 1 }
      const offset = effectValue.offset !== undefined ? record(effectValue.offset, 'effect.offset') : {}
      made.visible = visible
      made.color = color.color
      made.opacity = color.alpha
      made.x = finite(offset.x ?? 0, 'effect.offset.x', -1e7, 1e7)
      made.y = finite(offset.y ?? 0, 'effect.offset.y', -1e7, 1e7)
      made.radius = finite(effectValue.radius ?? 0, 'effect.radius', 0, 1000)
      made.spread = finite(effectValue.spread ?? 0, 'effect.spread', -1e7, 1e7)
      if (effectValue.blendMode !== undefined) {
        if (typeof effectValue.blendMode !== 'string')
          throw new PluginApiError('invalid_value', 'effect.blendMode must be a string')
        const rawBlend = effectValue.blendMode
        const blend = Object.hasOwn(FIGMA_TO_BLEND, rawBlend) ? FIGMA_TO_BLEND[rawBlend] : undefined
        if (!blend) throw new PluginApiError('invalid_value', `effect.blendMode ${rawBlend} is not supported`)
        made.blend = (blend === 'pass-through' ? 'normal' : blend) as Effect['blend']
      }
      if (effectValue.showShadowBehindNode !== undefined) {
        made.showShadowBehindNode = boolean(effectValue.showShadowBehindNode, 'effect.showShadowBehindNode')
      }
      return made
    }
    if (
      effectValue.type === 'PROGRESSIVE_BLUR' ||
      ((effectValue.type === 'LAYER_BLUR' || effectValue.type === 'BACKGROUND_BLUR') &&
        effectValue.blurType === 'PROGRESSIVE')
    ) {
      let kind: 'blur' | 'background-blur' = 'blur'
      if (effectValue.type === 'BACKGROUND_BLUR') {
        kind = 'background-blur'
      } else if (effectValue.type === 'PROGRESSIVE_BLUR' && effectValue.blurTarget !== undefined) {
        if (typeof effectValue.blurTarget !== 'string')
          throw new PluginApiError('invalid_value', 'effect.blurTarget must be LAYER or BACKGROUND')
        const target = effectValue.blurTarget
        if (target === 'BACKGROUND') kind = 'background-blur'
        else if (target !== 'LAYER') throw new PluginApiError('invalid_value', 'effect.blurTarget must be LAYER or BACKGROUND')
      }
      const made = effect(kind)
      made.visible = visible
      made.radius = finite(effectValue.radius ?? 12, 'effect.radius', 0, 1000)
      made.x = 0
      made.y = 0
      made.spread = 0
      made.opacity = 1
      const start = parseEffectPoint(effectValue.start ?? effectValue.startOffset, 'effect.start', [0, 0])
      const end = parseEffectPoint(effectValue.end ?? effectValue.endOffset, 'effect.end', [0, 100])
      let startCount: number
      if (effectValue.startCount !== undefined) {
        startCount = finite(effectValue.startCount, 'effect.startCount', 0, 64)
      } else if (effectValue.startRadius !== undefined) {
        const sr = finite(effectValue.startRadius, 'effect.startRadius', 0, 1000)
        startCount = made.radius > 0 ? Math.min(64, sr / made.radius) : 0
      } else {
        startCount = 0
      }
      const endCount = effectValue.endCount !== undefined
        ? finite(effectValue.endCount, 'effect.endCount', 0, 64)
        : 1
      const smooth = effectValue.smooth === undefined ? true : boolean(effectValue.smooth, 'effect.smooth')
      made.gradientBlur = { start, end, startCount, endCount, smooth }
      return made
    }
    if (effectValue.type === 'LAYER_BLUR' || effectValue.type === 'BACKGROUND_BLUR') {
      if (effectValue.blurType !== undefined && effectValue.blurType !== 'NORMAL') {
        throw new PluginApiError('unsupported_api', `blurType ${String(effectValue.blurType)} is not available`)
      }
      const made = effect(effectValue.type === 'LAYER_BLUR' ? 'blur' : 'background-blur')
      made.visible = visible
      made.radius = finite(effectValue.radius ?? 0, 'effect.radius', 0, 1000)
      made.x = 0
      made.y = 0
      made.spread = 0
      made.opacity = 1
      return made
    }
    if (effectValue.type === 'GLASS') {
      const made = effect('glass')
      made.visible = visible
      made.radius = finite(effectValue.radius ?? 0, 'effect.radius', 0, 1000)
      made.x = 0
      made.y = 0
      made.spread = 0
      made.opacity = 1
      const glass: NonNullable<Effect['glass']> = {
        depth: finite(effectValue.depth ?? 8, 'effect.depth', 0, 1000),
        refraction: finite(effectValue.refraction ?? 0.5, 'effect.refraction', 0, 1),
        dispersion: finite(effectValue.dispersion ?? 0, 'effect.dispersion', 0, 1),
        lightAngle: finite(effectValue.lightAngle ?? effectValue.specularAngle ?? 45, 'effect.lightAngle', -1e7, 1e7),
        lightIntensity: finite(effectValue.lightIntensity ?? effectValue.specularIntensity ?? 0.5, 'effect.lightIntensity', 0, 1),
      }
      if (effectValue.splay !== undefined) {
        glass.splay = finite(effectValue.splay, 'effect.splay', 0, 1)
      }
      if (effectValue.bevelSize !== undefined) {
        glass.bevelSize = finite(effectValue.bevelSize, 'effect.bevelSize', 0.001, 1000)
      }
      if (effectValue.material !== undefined) {
        if (typeof effectValue.material !== 'string') {
          throw new PluginApiError('invalid_value', 'effect.material must be clear, tinted, or custom')
        }
        const normalized = effectValue.material.toLowerCase()
        if (normalized !== 'clear' && normalized !== 'tinted' && normalized !== 'custom') {
          throw new PluginApiError('invalid_value', 'effect.material must be clear, tinted, or custom')
        }
        glass.material = normalized
      }
      if (effectValue.tintColor !== undefined) {
        if (typeof effectValue.tintColor === 'string') {
          if (!/^#[0-9a-f]{6}$/i.test(effectValue.tintColor.trim())) {
            throw new PluginApiError('invalid_value', 'effect.tintColor must be a Figma RGBA object or #rrggbb hex color')
          }
          glass.tintColor = effectValue.tintColor.trim().toLowerCase()
        } else {
          glass.tintColor = figmaColorToDocumentColor(effectValue.tintColor, colorSpace)
        }
        made.color = glass.tintColor
      }
      made.glass = glass
      return made
    }
    if (effectValue.type === 'NOISE') {
      const made = effect('noise')
      made.visible = visible
      if (effectValue.noiseType !== undefined && typeof effectValue.noiseType !== 'string') {
        throw new PluginApiError('invalid_value', 'effect.noiseType must be MONOTONE, DUOTONE, or MULTITONE')
      }
      const rawType = effectValue.noiseType === undefined ? 'MONOTONE' : effectValue.noiseType.toUpperCase()
      const noiseModes: Record<string, NonNullable<Effect['noise']>['mode']> = {
        MONOTONE: 'monotone',
        DUOTONE: 'duotone',
        MULTITONE: 'multitone',
      }
      const mode = Object.hasOwn(noiseModes, rawType) ? noiseModes[rawType] : undefined
      if (!mode) throw new PluginApiError('invalid_value', 'effect.noiseType must be MONOTONE, DUOTONE, or MULTITONE')
      const density = finite(effectValue.density ?? 0.5, 'effect.density', 0, 1)
      const noiseSize = parseNoiseSize(effectValue.noiseSize, [4, 4])
      if (effectValue.color !== undefined) {
        const color = figmaColorToOpaqueColor(effectValue.color, colorSpace)
        made.color = color.color
        made.opacity = color.alpha
      } else {
        made.color = '#000000'
        made.opacity = 1
      }
      if (effectValue.blendMode !== undefined) {
        if (typeof effectValue.blendMode !== 'string') {
          throw new PluginApiError('invalid_value', 'effect.blendMode must be a string')
        }
        const rawBlend = effectValue.blendMode
        const mappedBlend = Object.hasOwn(FIGMA_TO_BLEND, rawBlend) ? FIGMA_TO_BLEND[rawBlend] : undefined
        const blend = mappedBlend === 'pass-through' ? 'normal' : mappedBlend
        if (!blend || !blendModes.includes(blend as NonNullable<Effect['blend']>)) {
          throw new PluginApiError('unsupported_api', `Blend mode ${rawBlend} is not available`)
        }
        made.blend = blend as NonNullable<Effect['blend']>
      }
      const noiseParams: NonNullable<Effect['noise']> = { mode, density, noiseSize }
      if (effectValue.secondaryColor !== undefined) {
        if (mode !== 'duotone') {
          throw new PluginApiError('invalid_value', 'effect.secondaryColor is only valid for DUOTONE noise')
        }
        noiseParams.secondaryColor = figmaColorToOpaqueColor(effectValue.secondaryColor, colorSpace).color
      }
      if (effectValue.seed !== undefined) {
        if (typeof effectValue.seed !== 'number' || !Number.isInteger(effectValue.seed) || effectValue.seed < 0 || effectValue.seed > 4294967295) {
          throw new PluginApiError('invalid_value', 'effect.seed must be an integer between 0 and 4294967295')
        }
        noiseParams.seed = effectValue.seed
      }
      made.noise = noiseParams
      made.amount = density
      return made
    }
    if (effectValue.type === 'TEXTURE') {
      const made = effect('texture')
      made.visible = visible
      made.radius = finite(effectValue.radius ?? 4, 'effect.radius', 0, 1000)
      const noiseSize = parseNoiseSize(effectValue.noiseSize, [8, 8])
      const clipToShape = effectValue.clipToShape === undefined ? true : boolean(effectValue.clipToShape, 'effect.clipToShape')
      const textureParams: NonNullable<Effect['texture']> = { noiseSize, clipToShape }
      if (effectValue.noise !== undefined) {
        if (typeof effectValue.noise !== 'string') {
          throw new PluginApiError('invalid_value', 'effect.noise must be figma, gabor, or perlin')
        }
        const style = effectValue.noise.toLowerCase()
        if (style !== 'figma' && style !== 'gabor' && style !== 'perlin') {
          throw new PluginApiError('invalid_value', 'effect.noise must be figma, gabor, or perlin')
        }
        textureParams.noise = style
      }
      made.texture = textureParams
      return made
    }
    throw new PluginApiError('unsupported_api', `Effect ${String(effectValue.type)} is not available`)
  })
}
function isPureCenteredRotation(m: Matrix): boolean {
  const [a, b, c, d, tx, ty] = m
  if (Math.abs(Math.hypot(a, b) - 1) > 1e-5) return false
  if (Math.abs(a - d) > 1e-5 || Math.abs(b + c) > 1e-5) return false
  const cx = 0.5 * a + 0.5 * c + tx
  const cy = 0.5 * b + 0.5 * d + ty
  return Math.abs(cx - 0.5) <= 1e-5 && Math.abs(cy - 0.5) <= 1e-5
}
function matrixToFigmaTransform(m: Matrix): [[number, number, number], [number, number, number]] {
  return [[m[0], m[2], m[4]], [m[1], m[3], m[5]]]
}
function authoredImageMode(item: Paint): 'TILE' | 'CROP' | 'FIT' | 'FILL' {
  if (item.tile && item.tile.mode !== 'none') return 'TILE'
  if (item.fit === 'stretch') return 'CROP'
  if (item.transform && !isPureCenteredRotation(item.transform)) return 'CROP'
  return item.fit === 'contain' ? 'FIT' : 'FILL'
}
function imageRotationValue(item: Paint): number {
  if (typeof item.tile?.rotation === 'number' && Math.abs(item.tile.rotation) > 1e-6) return item.tile.rotation
  if (item.transform) {
    const degrees = Math.atan2(item.transform[1], item.transform[0]) * 180 / Math.PI
    return Number.isFinite(degrees) && Math.abs(degrees) > 1e-6 ? Math.round(degrees * 1000) / 1000 : 0
  }
  return 0
}
function hasLocalImageSettings(item: Paint) {
  return item.kind === 'image' && (item.transform || item.adjust || item.tile)
}

function paintBindingsMatch(raw: Record<string, unknown>, bindings: Record<string, string> | undefined, index: number): boolean {
  const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  const bound = object(raw.boundVariables)
  const hasBound = Boolean(bound && Object.keys(bound).length)
  const color = bindings?.[`fills.${index}.color`]
  const opacity = bindings?.[`fills.${index}.opacity`]
  if (!color && !opacity) return !hasBound
  if (!bound) return false
  const colorAlias = object(bound.color)
  const opacityAlias = object(bound.opacity)
  const matches = (alias: Record<string, unknown> | undefined, expected: string | undefined) =>
    expected ? alias?.type === 'VARIABLE_ALIAS' && alias.id === expected : alias === undefined
  return matches(colorAlias, color) && matches(opacityAlias, opacity)
}
/** Keep the authored angle-only representation when a guest returns its own
 * projected matrix unchanged. An explicit or edited matrix is always mapped
 * normally; the protected paint origin prevents matching a different paint. */
export function isImplicitGradient(paint: Paint): boolean {
  return !paint.transform && ['linear', 'radial', 'angular', 'diamond'].includes(paint.kind)
}
export function preserveImplicitGradientOrigins(value: unknown, mapped: Paint[], previous: Paint[], originId: string | undefined, colorSpace: FigmaColorSpace): Paint[] {
  if (!originId || !Array.isArray(value)) return mapped
  const used = new Set<string>()
  return mapped.map((next, index) => {
    const raw = value[index] as Record<string, unknown>
    if (!raw || typeof raw.__futureoxPaintOrigin !== 'string') return next
    const origin = previous.find(p => originId + ':' + p.id === raw.__futureoxPaintOrigin && isImplicitGradient(p) && p.kind === next.kind)
    if (!origin || !next.transform) return next
    const [a,b] = angleToGradientTransform(origin.angle)
    const projectedMatrix = [a[0], b[0], a[1], b[1], a[2], b[2]]
    if (!next.transform.every((n, i) => n === projectedMatrix[i])) return next
    const duplicate = used.has(origin.id)
    used.add(origin.id)
    // Keep an unchanged read/show/write round trip byte-exact. If the guest
    // changes stops or paint properties, retain its actual edits and only
    // preserve the unchanged implicit geometry.
    const projected = toFigmaFills([origin], undefined, undefined, undefined, colorSpace)[0] as Record<string, unknown>
    if (!duplicate && JSON.stringify(raw.gradientStops) === JSON.stringify(projected.gradientStops) &&
        (raw.opacity ?? 1) === projected.opacity && (raw.visible ?? true) === projected.visible &&
        (raw.blendMode ?? 'NORMAL') === projected.blendMode) return origin
    const { transform: _projection, ...angleOnly } = next
    return { ...angleOnly, angle: origin.angle }
  })
}
/** Ordinary explicit gradients can return an unchanged, canonical guest view.
 * Keep the existing paint at the same slot only for a true no-op; edits and
 * additions continue through the normal mapping path. */
export function preserveExplicitGradientNoops(value: unknown, mapped: Paint[], previous: Paint[], colorSpace: FigmaColorSpace, bindings?: Record<string, string>): Paint[] {
  if (!Array.isArray(value) || mapped.length !== previous.length) return mapped
  return mapped.map((next, index) => {
    const origin = previous[index]
    if (!origin?.transform || !['linear', 'radial', 'angular', 'diamond'].includes(origin.kind) || origin.kind !== next.kind) return next
    const raw = value[index] as Record<string, unknown>
    const projected = toFigmaFills([origin], undefined, undefined, undefined, colorSpace)[0] as Record<string, unknown>
    if (!raw || JSON.stringify(raw.gradientTransform) !== JSON.stringify(projected.gradientTransform) ||
        (raw.opacity ?? 1) !== projected.opacity || (raw.visible ?? true) !== projected.visible ||
        (raw.blendMode ?? 'NORMAL') !== projected.blendMode || !paintBindingsMatch(raw, bindings, index)) return next
    const stops = raw.gradientStops
    const expected = projected.gradientStops
    if (!Array.isArray(stops) || !Array.isArray(expected) || stops.length !== expected.length) return next
    const sameStops = stops.every((stop, i) => {
      if (!stop || typeof stop !== 'object') return false
      const a = stop as Record<string, unknown>, b = expected[i] as Record<string, unknown>
      const color = a.color as Record<string, unknown> | undefined, want = b.color as Record<string, unknown> | undefined
      if (!color || !want || a.position !== b.position || color.r !== want.r || color.g !== want.g ||
          color.b !== want.b || (color.a ?? 1) !== (want.a ?? 1)) return false
      const alias = bindings?.[`fills.${index}.stops.${i}.color`]
      const bound = a.boundVariables && typeof a.boundVariables === 'object' && !Array.isArray(a.boundVariables)
        ? a.boundVariables as Record<string, unknown>
        : undefined
      const hasBound = Boolean(bound && Object.keys(bound).length)
      if (!alias) return !hasBound
      const colorAlias = bound?.color && typeof bound.color === 'object' && !Array.isArray(bound.color)
        ? bound.color as { type?: unknown; id?: unknown }
        : undefined
      return colorAlias?.type === 'VARIABLE_ALIAS' && colorAlias.id === alias
    })
    return sameStops ? origin : next
  })
}

export function mapNodeFills(value: unknown, images: Map<string, PluginImage>, id: string | undefined, previous: Paint[], colorSpace: FigmaColorSpace = 'srgb', variableAlphas?: ColorVariableAlphaResolver, bindings?: Record<string, string>): Paint[] {
  const implicitPreserved = preserveImplicitGradientOrigins(value, mapFills(value, images, colorSpace, variableAlphas), previous, id, colorSpace)
  const next = preserveExplicitGradientNoops(value, implicitPreserved, previous, colorSpace, bindings)
  if (!id) return next
  const source = value as Array<Record<string, unknown>>
  const used = new Set<string>()
  return next.map((mapped, i) => {
    const raw = source[i]
    if (typeof raw.__futureoxPaintOrigin !== 'string' || !raw.__futureoxPaintOrigin.startsWith(id + ':')) return mapped
    if (mapped.kind === 'solid') {
      const origin = previous.find(p => p.kind === 'solid' && id + ':' + p.id === raw.__futureoxPaintOrigin)
      if (!origin || used.has(origin.id)) return mapped
      const projected = solidPaintView(origin, colorSpace)
      const color = record(raw.color, 'fill.color')
      // Preserve authored data only when the guest returned its own unchanged view.
      if (color.r === projected.color.r && color.g === projected.color.g && color.b === projected.color.b &&
          (color.a ?? 1) === 1 && (raw.opacity ?? 1) === projected.opacity &&
          (raw.visible ?? true) === projected.visible && (raw.blendMode ?? 'NORMAL') === projected.blendMode &&
          paintBindingsMatch(raw, bindings, i)) {
        used.add(origin.id)
        return origin
      }
      return mapped
    }
    if (mapped.kind !== 'image') return mapped
    const origin = previous.find(p => hasLocalImageSettings(p) && id + ':' + p.id === raw.__futureoxPaintOrigin)
    if (!origin) throw new PluginApiError('image_paint_changed', 'The source image fill changed. Read fills again before writing.')
    const authoredMode = authoredImageMode(origin)
    const authoredFilters = mapFigmaFiltersToView(origin.adjust)
    const rawFilters = mapFigmaFiltersToView(mapImageFilters(raw.filters))
    const filtersChanged = raw.filters !== undefined && JSON.stringify(rawFilters ?? null) !== JSON.stringify(authoredFilters ?? null)
    const authoredRotation = imageRotationValue(origin)
    const rotationChanged = raw.rotation !== undefined && Math.abs(Number(raw.rotation) - authoredRotation) > 1e-3
    const rawScaling = raw.scalingFactor !== undefined ? raw.scalingFactor : raw.scale
    const scalingFactorChanged = rawScaling !== undefined && (
      authoredMode !== 'TILE' ||
      Math.abs(finite(rawScaling, raw.scalingFactor !== undefined ? 'fill.scalingFactor' : 'fill.scale', 0.001, 1e6) - (origin.tile?.scale ?? 1)) > 1e-6
    )
    const originTransform = origin.transform
    const imageTransformChanged = raw.imageTransform !== undefined && (
      authoredMode !== 'CROP' ||
      !originTransform ||
      parseGradientTransform(raw.imageTransform).some((n, idx) => Math.abs(n - originTransform[idx]) > 1e-6)
    )
    if (raw.scaleMode !== authoredMode || scalingFactorChanged || imageTransformChanged || filtersChanged || rotationChanged)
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

function solidPaintView(item: Paint, colorSpace: FigmaColorSpace = 'srgb') {
  const c = hexToFigmaColor(item.color, colorSpace)
  return { type: 'SOLID', color: { r: c.r, g: c.g, b: c.b }, opacity: Math.min(1, item.opacity * (c.a ?? 1)),
    visible: item.visible, blendMode: figmaPaintBlend(item.blend) }
}

export function toFigmaFills(fills: Paint[], images?: Map<string, PluginImage>, urls?: Map<string, string>, nodeId?: string, colorSpace: FigmaColorSpace = 'srgb') {
  return fills.map(item => {
    const blendMode = figmaPaintBlend(item.blend)
    if (item.kind === 'image' && item.image) {
      let hash = urls?.get(item.image) ?? null
      if (!hash) {
        const decoded = bytesFromDataUrl(item.image)
        if (decoded) {
          hash = imageContentId(decoded.bytes)
          if (images && urls) {
            images.set(hash, { mime: decoded.mime, bytes: decoded.bytes, base64: bytesToBase64(decoded.bytes) })
            urls.set(item.image, hash)
          }
        } else if (/^img:\/\/[^\s\u0000-\u001f\u007f]+$/i.test(item.image)) {
          hash = imageContentId(new TextEncoder().encode(item.image))
          urls?.set(item.image, hash)
        }
      }
      const scaleMode = authoredImageMode(item)
      const keep = nodeId && hasLocalImageSettings(item) ? { __futureoxPaintOrigin: nodeId + ':' + item.id } : {}
      const filters = mapFigmaFiltersToView(item.adjust)
      const rotation = imageRotationValue(item)
      const scalingFactor = scaleMode === 'TILE' ? (item.tile?.scale ?? 1) : undefined
      const imageTransform = scaleMode === 'CROP' && item.transform ? matrixToFigmaTransform(item.transform) : undefined
      return {
        type: 'IMAGE', imageHash: hash, scaleMode,
        ...(scalingFactor !== undefined ? { scalingFactor } : {}),
        ...(imageTransform ? { imageTransform } : {}),
        ...(filters ? { filters } : {}), ...(rotation ? { rotation } : {}),
        opacity: item.opacity, visible: item.visible, blendMode, ...keep,
      }
    }
    if (item.kind === 'solid') return { ...solidPaintView(item, colorSpace), ...(nodeId ? { __futureoxPaintOrigin: nodeId + ':' + item.id } : {}) }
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
      ...(nodeId && isImplicitGradient(item) ? { __futureoxPaintOrigin: nodeId + ':' + item.id } : {}),
      gradientStops: item.stops.map(stop => {
        const c = hexToFigmaColor(stop.color, colorSpace)
        return { position: stop.offset, color: { r: c.r, g: c.g, b: c.b, a: c.a ?? 1 } }
      }),
    }
    return { type: 'UNSUPPORTED', kind: item.kind }
  })
}
function effectColorView(color: string, opacity: number, colorSpace: FigmaColorSpace) {
  const c = hexToFigmaColor(color, colorSpace)
  return { r: c.r, g: c.g, b: c.b, a: Math.min(1, Math.max(0, opacity * (c.a ?? 1))) }
}
export function toFigmaEffects(effects: Effect[], colorSpace: FigmaColorSpace = 'srgb') {
  return effects.map(item => {
    if (item.kind === 'shadow' || item.kind === 'inner-shadow') return {
      type: item.kind === 'shadow' ? 'DROP_SHADOW' : 'INNER_SHADOW', visible: item.visible,
      color: effectColorView(item.color, item.opacity, colorSpace), offset: { x: item.x, y: item.y }, radius: item.radius, spread: item.spread,
      blendMode: figmaPaintBlend(item.blend ?? 'normal') || 'NORMAL',
      ...(item.showShadowBehindNode !== undefined ? { showShadowBehindNode: item.showShadowBehindNode } : {}),
    }
    if ((item.kind === 'blur' || item.kind === 'gaussian-blur' || item.kind === 'background-blur') && item.gradientBlur) {
      return {
        type: 'PROGRESSIVE_BLUR',
        blurType: 'PROGRESSIVE',
        blurTarget: item.kind === 'background-blur' ? 'BACKGROUND' : 'LAYER',
        visible: item.visible,
        radius: item.radius,
        start: [...item.gradientBlur.start],
        end: [...item.gradientBlur.end],
        startCount: item.gradientBlur.startCount,
        endCount: item.gradientBlur.endCount,
        smooth: item.gradientBlur.smooth,
      }
    }
    if (item.kind === 'blur' || item.kind === 'background-blur') return {
      type: item.kind === 'blur' ? 'LAYER_BLUR' : 'BACKGROUND_BLUR', visible: item.visible, radius: item.radius,
    }
    if (item.kind === 'glass' && item.glass) {
      const g = item.glass
      return {
        type: 'GLASS',
        visible: item.visible,
        radius: item.radius,
        depth: g.depth,
        refraction: g.refraction,
        dispersion: g.dispersion,
        lightAngle: g.lightAngle,
        lightIntensity: g.lightIntensity,
        ...(g.splay !== undefined ? { splay: g.splay } : {}),
        ...(g.bevelSize !== undefined ? { bevelSize: g.bevelSize } : {}),
        ...(g.material ? { material: g.material } : {}),
        ...(g.tintColor ? { tintColor: hexToFigmaColor(g.tintColor, colorSpace) } : {}),
      }
    }
    if (item.kind === 'noise' && item.noise) {
      const n = item.noise
      return {
        type: 'NOISE',
        visible: item.visible,
        noiseType: n.mode.toUpperCase(),
        density: n.density,
        noiseSize: n.noiseSize[0] === n.noiseSize[1] ? n.noiseSize[0] : [...n.noiseSize],
        color: effectColorView(item.color, item.opacity, colorSpace),
        blendMode: figmaPaintBlend(item.blend ?? 'normal') || 'NORMAL',
        ...(n.secondaryColor ? { secondaryColor: hexToFigmaColor(n.secondaryColor, colorSpace) } : {}),
        ...(n.seed !== undefined ? { seed: n.seed } : {}),
      }
    }
    if (item.kind === 'texture' && item.texture) {
      const t = item.texture
      return {
        type: 'TEXTURE',
        visible: item.visible,
        radius: item.radius,
        noiseSize: t.noiseSize[0] === t.noiseSize[1] ? t.noiseSize[0] : [...t.noiseSize],
        clipToShape: t.clipToShape,
        ...(t.noise ? { noise: t.noise } : {}),
      }
    }
    return { type: 'UNSUPPORTED', kind: item.kind }
  })
}
