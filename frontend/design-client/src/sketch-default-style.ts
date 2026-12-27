import { validColor } from './color'
import { cloneValue } from './draft'
import { blendModes, MAX_GRADIENT_STOPS, uid, type DesignNode, type Effect, type Paint, type Stroke, type TextStyle } from './model'
import { resourceLimits } from './resource-budget'
import { isSketchInstanceTintPaint } from './sketch-tint-fills'
import { supportsStrokeAlignment } from './stroke-profile'

/** Host-owned Sketch "Set as Default Style" preference. It never comes from
 * document content or an imported layer, and it is bounded before it can be
 * applied to a new shape. */
export const SKETCH_DEFAULT_STYLE_KEY = 'forma.sketch-default-style.v1'
export const FIGMA_DEFAULT_STYLE_KEY = 'forma.figma-default-style.v1'
export const MAX_DEFAULT_STYLE_PAINTS = resourceLimits().maxFillsPerLayer
export const MAX_DEFAULT_STYLE_EFFECTS = resourceLimits().maxEffectsPerLayer
export const MAX_DEFAULT_STYLE_BYTES = 64 * 1024

export type SketchDefaultStyle = Readonly<{
  fills: readonly Paint[]
  strokes: readonly Stroke[]
  effects: readonly Effect[]
  radii: readonly [number, number, number, number]
  cornerStyle?: DesignNode['cornerStyle']
  cornerStyles?: DesignNode['cornerStyles']
  smoothing: number
  opacity?: number
  blend?: DesignNode['blend']
  fontSize?: number
  textStyle?: TextStyle
}>

let snapshot: SketchDefaultStyle | null = null
let loaded = false
const listeners = new Set<() => void>()

const PORTABLE_PAINT_KINDS = new Set(['solid', 'linear', 'radial', 'angular', 'diamond', 'mesh', 'shader'])
const GRADIENT_PAINT_KINDS = new Set(['linear', 'radial', 'angular', 'diamond'])
const VALID_EFFECT_KINDS = new Set([
  'shadow', 'inner-shadow', 'blur', 'background-blur', 'glass', 'noise',
  'texture', 'color-controls', 'gaussian-blur', 'motion-blur', 'zoom-blur', 'shader',
])

const finiteIn = (value: unknown, min = -1e7, max = 1e7): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max

function storage(): Storage | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage } catch { return undefined }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isPortablePaint(paint: Paint): boolean {
  if (isSketchInstanceTintPaint(paint)) return false
  if (!PORTABLE_PAINT_KINDS.has(paint.kind)) return false
  if (paint.sourceNodeId !== undefined || paint.image !== undefined || paint.video !== undefined) return false
  return true
}

function validPaint(paint: unknown): paint is Paint {
  if (!isPlainObject(paint)) return false
  const kind = paint.kind
  if (typeof paint.id !== 'string' || !paint.id || typeof kind !== 'string' || !PORTABLE_PAINT_KINDS.has(kind)) return false
  if (typeof paint.visible !== 'boolean') return false
  if (paint.sourceNodeId !== undefined || paint.image !== undefined || paint.video !== undefined) return false
  if (typeof paint.color !== 'string' || !validColor(paint.color, true)) return false
  if (!finiteIn(paint.opacity, 0, 1)) return false
  if (paint.angle !== undefined && !finiteIn(paint.angle)) return false
  if (paint.blend !== undefined && !blendModes.includes(paint.blend as typeof blendModes[number])) return false
  if (!Array.isArray(paint.stops) || paint.stops.length > MAX_GRADIENT_STOPS) return false
  if (GRADIENT_PAINT_KINDS.has(kind) && paint.stops.length < 2) return false
  for (const stop of paint.stops) {
    if (!isPlainObject(stop) || !finiteIn(stop.offset, 0, 1) || typeof stop.color !== 'string' || !validColor(stop.color, true)) {
      return false
    }
  }
  if (paint.transform != null) {
    if (!Array.isArray(paint.transform) || paint.transform.length !== 6 || !paint.transform.every(v => finiteIn(v))) return false
    const t = paint.transform as number[]
    if (Math.abs(t[0] * t[3] - t[1] * t[2]) < 1e-12) return false
  }
  return true
}

function validStroke(stroke: unknown): stroke is Stroke {
  if (!isPlainObject(stroke)) return false
  if (typeof stroke.id !== 'string' || !stroke.id || !validPaint(stroke.paint)) return false
  if (!finiteIn(stroke.width, 0, 10000)) return false
  if (!['center', 'inside', 'outside'].includes(stroke.align as string)) return false
  if (!['butt', 'round', 'square'].includes(stroke.cap as string)) return false
  if (!['miter', 'round', 'bevel'].includes(stroke.join as string)) return false
  if (typeof stroke.dash !== 'string') return false
  if (stroke.miterLimit !== undefined && !finiteIn(stroke.miterLimit, 0.01, 1000)) return false
  if (stroke.dashOffset !== undefined && !finiteIn(stroke.dashOffset)) return false
  return true
}

function validEffect(fx: unknown): fx is Effect {
  if (!isPlainObject(fx)) return false
  if (typeof fx.id !== 'string' || !fx.id || typeof fx.kind !== 'string' || !VALID_EFFECT_KINDS.has(fx.kind)) return false
  if (typeof fx.visible !== 'boolean') return false
  if (typeof fx.color !== 'string' || !validColor(fx.color, true)) return false
  if (!finiteIn(fx.opacity, 0, 1)) return false
  if (!finiteIn(fx.radius, 0, 1000)) return false
  if (!finiteIn(fx.x) || !finiteIn(fx.y) || !finiteIn(fx.spread) || !finiteIn(fx.amount)) return false
  if (fx.blend !== undefined && !blendModes.includes(fx.blend as typeof blendModes[number])) return false
  return true
}

function validTextStyle(value: unknown): value is TextStyle {
  if (!isPlainObject(value)) return false
  const style = value as Record<string, unknown>
  if (style.fontId !== undefined && style.fontId !== 'default') return false
  if (style.fallbacks !== undefined &&
      (!Array.isArray(style.fallbacks) || style.fallbacks.some(item => item !== 'default'))) return false
  if (style.weight !== undefined &&
      (typeof style.weight !== 'number' || !Number.isFinite(style.weight) || style.weight < 1 || style.weight > 1000)) return false
  if (style.lineHeight !== undefined &&
      (typeof style.lineHeight !== 'number' || !Number.isFinite(style.lineHeight) || style.lineHeight < 0.1 || style.lineHeight > 10)) return false
  if (style.lineHeightPixels !== undefined &&
      (typeof style.lineHeightPixels !== 'number' || !Number.isFinite(style.lineHeightPixels) || style.lineHeightPixels < 0.1 || style.lineHeightPixels > 40960)) return false
  if (style.letterSpacing !== undefined &&
      (typeof style.letterSpacing !== 'number' || !Number.isFinite(style.letterSpacing) || style.letterSpacing < -1000 || style.letterSpacing > 1000)) return false
  if (style.wrap !== undefined && typeof style.wrap !== 'boolean') return false
  if (style.align !== undefined && !['start', 'center', 'end', 'justify'].includes(style.align as string)) return false
  if (style.direction !== undefined && !['auto', 'ltr', 'rtl'].includes(style.direction as string)) return false
  if (style.wrapStyle !== undefined && !['auto', 'balance', 'pretty'].includes(style.wrapStyle as string)) return false
  if (style.truncation !== undefined && !['none', 'ending'].includes(style.truncation as string)) return false
  if (style.maxLines !== undefined &&
      (!Number.isInteger(style.maxLines) || (style.maxLines as number) < 1 || (style.maxLines as number) > 10000)) return false
  return true
}

function bounded(value: unknown): SketchDefaultStyle | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const rawFills = Array.isArray(record.fills) && record.fills.length <= MAX_DEFAULT_STYLE_PAINTS && record.fills.every(validPaint)
    ? record.fills as Paint[] : null
  const fills = rawFills ? rawFills.filter(paint => !isSketchInstanceTintPaint(paint)) : null
  const strokes = Array.isArray(record.strokes) && record.strokes.length <= MAX_DEFAULT_STYLE_PAINTS && record.strokes.every(validStroke)
    ? record.strokes as Stroke[] : null
  const effects = Array.isArray(record.effects) && record.effects.length <= MAX_DEFAULT_STYLE_EFFECTS && record.effects.every(validEffect)
    ? record.effects as Effect[] : null
  const radii = Array.isArray(record.radii) && record.radii.length === 4 && record.radii.every(entry => finiteIn(entry, 0, 1e7))
    ? record.radii as [number, number, number, number] : null
  if (!fills || !strokes || !effects || !radii) return null
  if (record.fontSize !== undefined &&
      (typeof record.fontSize !== 'number' || !Number.isFinite(record.fontSize) || record.fontSize < 1 || record.fontSize > 4096)) return null
  if (record.textStyle !== undefined && !validTextStyle(record.textStyle)) return null
  if (record.smoothing !== undefined && !finiteIn(record.smoothing, 0, 1)) return null
  if (record.opacity !== undefined && !finiteIn(record.opacity, 0, 1)) return null
  if (record.blend !== undefined && record.blend !== 'pass-through' && !blendModes.includes(record.blend as typeof blendModes[number])) return null
  const cornerStyleValues = ['angled', 'inside-square', 'inside-arc'] as const
  const perCornerValues = ['rounded', ...cornerStyleValues] as const
  const cornerStyle = cornerStyleValues.includes(record.cornerStyle as typeof cornerStyleValues[number])
    ? record.cornerStyle as DesignNode['cornerStyle'] : undefined
  const perCorner = Array.isArray(record.cornerStyles) && record.cornerStyles.length === 4 &&
    record.cornerStyles.every(style => style === null || perCornerValues.includes(style as typeof perCornerValues[number]))
    ? record.cornerStyles as NonNullable<DesignNode['cornerStyles']> : undefined
  const smoothing = record.smoothing === undefined ? 0 : record.smoothing as number
  const opacity = record.opacity === undefined ? undefined : record.opacity as number
  const blend = record.blend as DesignNode['blend'] | undefined
  return Object.freeze({
    fills: Object.freeze(fills), strokes: Object.freeze(strokes), effects: Object.freeze(effects), radii: Object.freeze(radii) as [number, number, number, number],
    ...(cornerStyle ? { cornerStyle } : {}),
    ...(perCorner ? { cornerStyles: perCorner } : {}),
    smoothing,
    ...(opacity !== undefined ? { opacity } : {}),
    ...(blend !== undefined ? { blend } : {}),
    ...(record.fontSize !== undefined ? { fontSize: record.fontSize as number } : {}),
    ...(record.textStyle !== undefined ? { textStyle: cloneValue(record.textStyle as TextStyle) } : {}),
  })
}

function load() {
  if (loaded) return
  loaded = true
  try {
    const raw = storage()?.getItem(SKETCH_DEFAULT_STYLE_KEY)
    snapshot = raw ? bounded(JSON.parse(raw)) : null
  } catch { snapshot = null }
}

function changed() { listeners.forEach(listener => listener()) }

function portableTextStyle(style: TextStyle): TextStyle {
  const next = cloneValue(style)
  next.fontId = 'default'
  next.fallbacks = Array.isArray(next.fallbacks) ? next.fallbacks.filter(id => id === 'default') : []
  return next
}

function captureRecipe(node: DesignNode): SketchDefaultStyle | null {
  const fills = node.fills.filter(isPortablePaint)
  const strokes = node.strokes.filter(item => item?.paint && isPortablePaint(item.paint))
  if (fills.length > MAX_DEFAULT_STYLE_PAINTS || strokes.length > MAX_DEFAULT_STYLE_PAINTS ||
      node.effects.length > MAX_DEFAULT_STYLE_EFFECTS) return null
  const isText = node.kind === 'text'
  return bounded({
    fills: cloneValue(fills), strokes: cloneValue(strokes), effects: cloneValue(node.effects),
    radii: [...node.radii], cornerStyle: node.cornerStyle, cornerStyles: node.cornerStyles ? cloneValue(node.cornerStyles) : undefined,
    smoothing: node.smoothing,
    opacity: node.opacity,
    blend: node.blend,
    ...(isText ? {
      fontSize: node.fontSize,
      ...(node.textStyle ? { textStyle: portableTextStyle(node.textStyle) } : {}),
    } : {}),
  })
}

function cloneRecipeFills(fills: readonly Paint[]): Paint[] {
  return fills
    .filter(fill => !isSketchInstanceTintPaint(fill))
    .map(fill => {
      const next = cloneValue(fill) as Paint
      next.id = uid()
      return next
    })
}

function cloneRecipeStrokes(
  strokes: readonly Stroke[],
  normalizeAlign: boolean,
  markers?: readonly Stroke[],
): Stroke[] {
  return strokes.map((source, index) => {
    const next = cloneValue(source) as Stroke
    next.id = uid()
    if (next.paint) next.paint.id = uid()
    if (normalizeAlign) next.align = 'center'
    if (markers) {
      const prior = markers[index] ?? markers[0]
      if (prior?.startMarker && prior.startMarker !== 'none') next.startMarker = prior.startMarker
      if (prior?.endMarker && prior.endMarker !== 'none') next.endMarker = prior.endMarker
    }
    return next
  })
}

function cloneRecipeEffects(effects: readonly Effect[]): Effect[] {
  return effects.map(fx => {
    const next = cloneValue(fx) as Effect
    next.id = uid()
    return next
  })
}

function clearStaleBindings(node: DesignNode, exactKeys: readonly string[], prefixes: readonly string[]): void {
  if (!node.bindings) return
  for (const key of Object.keys(node.bindings)) {
    if (exactKeys.includes(key) || prefixes.some(prefix => key.startsWith(prefix))) {
      delete node.bindings[key]
    }
  }
  if (!Object.keys(node.bindings).length) delete node.bindings
}

function applyRecipe(node: DesignNode, style: SketchDefaultStyle): boolean {
  const normalizeStrokeAlign = !supportsStrokeAlignment(node)
  const exactBindings: string[] = []
  const prefixBindings: string[] = ['effects.']
  if (node.kind === 'line') {
    // Lines and arrows need a stroke (and arrows keep their markers) even when
    // the captured default came from an unstroked rectangle. They also never
    // become filled shapes merely because the donor shape had a fill.
    if (style.strokes.length) {
      node.strokes = cloneRecipeStrokes(style.strokes, true, node.strokes)
      prefixBindings.push('strokes.')
    }
  } else {
    node.fills = cloneRecipeFills(style.fills)
    node.strokes = cloneRecipeStrokes(style.strokes, normalizeStrokeAlign)
    prefixBindings.push('fills.', 'strokes.')
  }
  node.effects = cloneRecipeEffects(style.effects)
  if (node.kind === 'rectangle' || node.kind === 'frame') {
    node.radii = [...style.radii] as [number, number, number, number]
    if (style.cornerStyle) node.cornerStyle = style.cornerStyle
    else delete node.cornerStyle
    if (style.cornerStyles) node.cornerStyles = cloneValue(style.cornerStyles)
    else delete node.cornerStyles
    node.smoothing = style.smoothing
    exactBindings.push('cornerRadius')
    prefixBindings.push('radii.')
  } else {
    // Corner radii belong to rectangles and frames; ellipses, polygons, stars,
    // lines and text must not inherit a rectangular radius recipe.
    node.radii = [0, 0, 0, 0]
    delete node.cornerStyle
    delete node.cornerStyles
    if (node.kind !== 'text') node.smoothing = 0
    exactBindings.push('cornerRadius')
    prefixBindings.push('radii.')
  }
  if (style.opacity !== undefined) {
    node.opacity = style.opacity
    exactBindings.push('opacity')
  }
  if (style.blend !== undefined) {
    const canPassThrough = node.kind === 'frame' || node.kind === 'group' || node.kind === 'section'
    node.blend = style.blend === 'pass-through' && !canPassThrough ? 'normal' : style.blend
  }
  if (node.kind === 'text') {
    if (style.fontSize !== undefined) {
      node.fontSize = style.fontSize
      exactBindings.push('fontSize')
    }
    if (style.textStyle !== undefined) {
      node.textStyle = cloneValue(style.textStyle) as TextStyle
      prefixBindings.push('textStyle.')
    }
  }
  clearStaleBindings(node, exactBindings, prefixBindings)
  return true
}

export const sketchDefaultStyle = {
  getSnapshot(): SketchDefaultStyle | null {
    load()
    return snapshot
  },
  capture(node: DesignNode): boolean {
    const next = captureRecipe(node)
    if (!next) return false
    const serialized = JSON.stringify(next)
    // Image/video paint payloads and oversized effect stacks stay out of the
    // host preference; a default style is a bounded appearance recipe.
    if (serialized.length > MAX_DEFAULT_STYLE_BYTES) return false
    // A successful capture supersedes persisted state, even when storage is unavailable.
    loaded = true
    snapshot = next
    try { storage()?.setItem(SKETCH_DEFAULT_STYLE_KEY, serialized) } catch { /* session-only */ }
    changed()
    return true
  },
  clear() {
    snapshot = null
    loaded = true
    try { storage()?.removeItem(SKETCH_DEFAULT_STYLE_KEY) } catch { /* session-only */ }
    changed()
  },
  subscribe(listener: () => void) {
    load()
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
}

export function applySketchDefaultStyle(node: DesignNode): boolean {
  const style = sketchDefaultStyle.getSnapshot()
  if (!style) return false
  return applyRecipe(node, style)
}

let figmaSnapshot: SketchDefaultStyle | null = null
let figmaLoaded = false
const figmaListeners = new Set<() => void>()
function figmaChanged() { figmaListeners.forEach(listener => listener()) }
function loadFigma() {
  if (figmaLoaded) return
  figmaLoaded = true
  try {
    const raw = storage()?.getItem(FIGMA_DEFAULT_STYLE_KEY)
    figmaSnapshot = raw ? bounded(JSON.parse(raw)) : null
  } catch { figmaSnapshot = null }
}
export const figmaDefaultStyle = {
  getSnapshot(): SketchDefaultStyle | null {
    loadFigma()
    return figmaSnapshot
  },
  capture(node: DesignNode): boolean {
    const next = captureRecipe(node)
    if (!next) return false
    const serialized = JSON.stringify(next)
    if (serialized.length > MAX_DEFAULT_STYLE_BYTES) return false
    figmaLoaded = true
    figmaSnapshot = next
    try { storage()?.setItem(FIGMA_DEFAULT_STYLE_KEY, serialized) } catch { /* session-only */ }
    figmaChanged()
    return true
  },
  clear() {
    figmaSnapshot = null
    figmaLoaded = true
    try { storage()?.removeItem(FIGMA_DEFAULT_STYLE_KEY) } catch { /* session-only */ }
    figmaChanged()
  },
  subscribe(listener: () => void) {
    loadFigma()
    figmaListeners.add(listener)
    return () => { figmaListeners.delete(listener) }
  },
}
export function applyFigmaDefaultStyle(node: DesignNode): boolean {
  const style = figmaDefaultStyle.getSnapshot()
  if (!style) return false
  return applyRecipe(node, style)
}
