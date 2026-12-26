import { cloneValue } from './draft'
import { uid, type DesignNode, type Effect, type Paint, type Stroke, type TextStyle } from './model'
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
  fontSize?: number
  textStyle?: TextStyle
}>

let snapshot: SketchDefaultStyle | null = null
let loaded = false
const listeners = new Set<() => void>()

function storage(): Storage | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage } catch { return undefined }
}

function validPaint(paint: unknown): paint is Paint {
  if (!paint || typeof paint !== 'object' || Array.isArray(paint)) return false
  const record = paint as Record<string, unknown>
  return typeof record.id === 'string' && typeof record.kind === 'string' && typeof record.visible === 'boolean'
}

function validStroke(stroke: unknown): stroke is Stroke {
  return !!stroke && typeof stroke === 'object' && !Array.isArray(stroke) &&
    typeof (stroke as Stroke).id === 'string' && !!validPaint((stroke as Stroke).paint)
}

function validEffect(fx: unknown): fx is Effect {
  return !!fx && typeof fx === 'object' && !Array.isArray(fx) &&
    typeof (fx as Effect).id === 'string' && typeof (fx as Effect).kind === 'string'
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function validTextStyle(value: unknown): value is TextStyle {
  if (!isPlainObject(value)) return false
  const style = value as Record<string, unknown>
  if (style.fontId !== undefined && typeof style.fontId !== 'string') return false
  if (style.fallbacks !== undefined &&
      (!Array.isArray(style.fallbacks) || style.fallbacks.some(item => typeof item !== 'string'))) return false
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
  const radii = Array.isArray(record.radii) && record.radii.length === 4 && record.radii.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)
    ? record.radii as [number, number, number, number] : null
  if (!fills || !strokes || !effects || !radii) return null
  if (record.fontSize !== undefined &&
      (typeof record.fontSize !== 'number' || !Number.isFinite(record.fontSize) || record.fontSize < 1 || record.fontSize > 4096)) return null
  if (record.textStyle !== undefined && !validTextStyle(record.textStyle)) return null
  const cornerStyleValues = ['angled', 'inside-square', 'inside-arc'] as const
  const perCornerValues = ['rounded', ...cornerStyleValues] as const
  const cornerStyle = cornerStyleValues.includes(record.cornerStyle as typeof cornerStyleValues[number])
    ? record.cornerStyle as DesignNode['cornerStyle'] : undefined
  const perCorner = Array.isArray(record.cornerStyles) && record.cornerStyles.length === 4 &&
    record.cornerStyles.every(style => style === null || perCornerValues.includes(style as typeof perCornerValues[number]))
    ? record.cornerStyles as NonNullable<DesignNode['cornerStyles']> : undefined
  const smoothing = typeof record.smoothing === 'number' && Number.isFinite(record.smoothing) && record.smoothing >= 0 && record.smoothing <= 100
    ? record.smoothing : 0
  return Object.freeze({
    fills: Object.freeze(fills), strokes: Object.freeze(strokes), effects: Object.freeze(effects), radii: Object.freeze(radii) as [number, number, number, number],
    ...(cornerStyle ? { cornerStyle } : {}),
    ...(perCorner ? { cornerStyles: perCorner } : {}),
    smoothing,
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

function captureRecipe(node: DesignNode): SketchDefaultStyle | null {
  const fills = node.fills.filter(paint => !isSketchInstanceTintPaint(paint))
  if (fills.length > MAX_DEFAULT_STYLE_PAINTS || node.strokes.length > MAX_DEFAULT_STYLE_PAINTS ||
      node.effects.length > MAX_DEFAULT_STYLE_EFFECTS) return null
  const isText = node.kind === 'text'
  return bounded({
    fills: cloneValue(fills), strokes: cloneValue(node.strokes), effects: cloneValue(node.effects),
    radii: [...node.radii], cornerStyle: node.cornerStyle, cornerStyles: node.cornerStyles ? cloneValue(node.cornerStyles) : undefined,
    smoothing: node.smoothing,
    ...(isText ? {
      fontSize: node.fontSize,
      ...(node.textStyle ? { textStyle: cloneValue(node.textStyle) } : {}),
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

function applyRecipe(node: DesignNode, style: SketchDefaultStyle): boolean {
  const normalizeStrokeAlign = !supportsStrokeAlignment(node)
  if (node.kind === 'line') {
    // Lines and arrows need a stroke (and arrows keep their markers) even when
    // the captured default came from an unstroked rectangle. They also never
    // become filled shapes merely because the donor shape had a fill.
    if (style.strokes.length) {
      node.strokes = cloneRecipeStrokes(style.strokes, true, node.strokes)
    }
  } else {
    node.fills = cloneRecipeFills(style.fills)
    node.strokes = cloneRecipeStrokes(style.strokes, normalizeStrokeAlign)
  }
  node.effects = cloneRecipeEffects(style.effects)
  if (node.kind === 'rectangle') {
    node.radii = [...style.radii] as [number, number, number, number]
    if (style.cornerStyle) node.cornerStyle = style.cornerStyle
    else delete node.cornerStyle
    if (style.cornerStyles) node.cornerStyles = cloneValue(style.cornerStyles)
    else delete node.cornerStyles
    node.smoothing = style.smoothing
  } else {
    // Corner radii belong to rectangles; ellipses, polygons, stars, lines and
    // text must not inherit a rectangular radius recipe.
    node.radii = [0, 0, 0, 0]
    delete node.cornerStyle
    delete node.cornerStyles
    if (node.kind !== 'text') node.smoothing = 0
  }
  if (node.kind === 'text') {
    if (style.fontSize !== undefined) node.fontSize = style.fontSize
    if (style.textStyle !== undefined) node.textStyle = cloneValue(style.textStyle) as TextStyle
  }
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
    return true
  },
  clear() {
    figmaSnapshot = null
    figmaLoaded = true
    try { storage()?.removeItem(FIGMA_DEFAULT_STYLE_KEY) } catch { /* session-only */ }
  },
}
export function applyFigmaDefaultStyle(node: DesignNode): boolean {
  const style = figmaDefaultStyle.getSnapshot()
  if (!style) return false
  return applyRecipe(node, style)
}
