import { cloneValue } from './draft'
import type { DesignNode, Effect, Paint, Stroke } from './model'
import { resourceLimits } from './resource-budget'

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

function bounded(value: unknown): SketchDefaultStyle | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const fills = Array.isArray(record.fills) && record.fills.length <= MAX_DEFAULT_STYLE_PAINTS && record.fills.every(validPaint)
    ? record.fills as Paint[] : null
  const strokes = Array.isArray(record.strokes) && record.strokes.length <= MAX_DEFAULT_STYLE_PAINTS && record.strokes.every(validStroke)
    ? record.strokes as Stroke[] : null
  const effects = Array.isArray(record.effects) && record.effects.length <= MAX_DEFAULT_STYLE_EFFECTS && record.effects.every(validEffect)
    ? record.effects as Effect[] : null
  const radii = Array.isArray(record.radii) && record.radii.length === 4 && record.radii.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)
    ? record.radii as [number, number, number, number] : null
  if (!fills || !strokes || !effects || !radii) return null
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

export const sketchDefaultStyle = {
  getSnapshot(): SketchDefaultStyle | null {
    load()
    return snapshot
  },
  capture(node: DesignNode): boolean {
    if (node.fills.length > MAX_DEFAULT_STYLE_PAINTS || node.strokes.length > MAX_DEFAULT_STYLE_PAINTS ||
        node.effects.length > MAX_DEFAULT_STYLE_EFFECTS) return false
    const next = bounded({
      fills: cloneValue(node.fills), strokes: cloneValue(node.strokes), effects: cloneValue(node.effects),
      radii: [...node.radii], cornerStyle: node.cornerStyle, cornerStyles: node.cornerStyles ? cloneValue(node.cornerStyles) : undefined,
      smoothing: node.smoothing,
    })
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
  node.fills = cloneValue(style.fills) as Paint[]
  node.strokes = cloneValue(style.strokes) as Stroke[]
  node.effects = cloneValue(style.effects) as Effect[]
  node.radii = [...style.radii] as [number, number, number, number]
  if (style.cornerStyle) node.cornerStyle = style.cornerStyle
  else delete node.cornerStyle
  if (style.cornerStyles) node.cornerStyles = cloneValue(style.cornerStyles)
  else delete node.cornerStyles
  node.smoothing = style.smoothing
  return true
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
    if (node.fills.length > MAX_DEFAULT_STYLE_PAINTS || node.strokes.length > MAX_DEFAULT_STYLE_PAINTS ||
        node.effects.length > MAX_DEFAULT_STYLE_EFFECTS) return false
    const next = bounded({
      fills: cloneValue(node.fills), strokes: cloneValue(node.strokes), effects: cloneValue(node.effects),
      radii: [...node.radii], cornerStyle: node.cornerStyle, cornerStyles: node.cornerStyles ? cloneValue(node.cornerStyles) : undefined,
      smoothing: node.smoothing,
    })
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
  node.fills = cloneValue(style.fills) as Paint[]
  node.strokes = cloneValue(style.strokes) as Stroke[]
  node.effects = cloneValue(style.effects) as Effect[]
  node.radii = [...style.radii] as [number, number, number, number]
  if (style.cornerStyle) node.cornerStyle = style.cornerStyle
  else delete node.cornerStyle
  if (style.cornerStyles) node.cornerStyles = cloneValue(style.cornerStyles)
  else delete node.cornerStyles
  node.smoothing = style.smoothing
  return true
}
