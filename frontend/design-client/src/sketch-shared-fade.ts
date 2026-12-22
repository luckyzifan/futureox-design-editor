import { emptySystem } from './design-system'
import { cloneValue } from './draft'
import { MAX_GRADIENT_STOPS, type DesignDocument, type DesignNode, type SketchFade } from './model'

/** Component sources own the effect. Instances render their inherited
 * Fade after resolution but do not expose editable stops in Sketch. */
export function canUseSketchFade(n: DesignNode): boolean {
  return (!n.mask || n.maskType === 'alpha' || n.maskType === 'shape') &&
    !n.instance && !n.instanceOrigin && !n.spatial && !n.repeat && !n.vectorBrush &&
    n.width > 0 && n.height > 0 &&
    ['rectangle', 'ellipse', 'polygon', 'star', 'text', 'vector', 'group', 'frame', 'line'].includes(n.kind)
}

export const defaultSketchFade = (): SketchFade => ({
  enabled: true,
  radial: false,
  from: [0.5, 0],
  to: [0.5, 1],
  ellipse: 0,
  stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }],
})

function finiteInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
}

export function validSketchFade(value: unknown): value is SketchFade {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const fade = value as SketchFade
  const point = (p: unknown): p is [number, number] =>
    Array.isArray(p) && p.length === 2 && p.every(v => finiteInRange(v, -1000, 1000))
  if (typeof fade.enabled !== 'boolean' || typeof fade.radial !== 'boolean' ||
      !point(fade.from) || !point(fade.to) ||
      Math.hypot(fade.to[0] - fade.from[0], fade.to[1] - fade.from[1]) <= 1e-6 ||
      (fade.ellipse !== 0 && !finiteInRange(fade.ellipse, 1e-4, 1e4)) ||
      !Array.isArray(fade.stops) || fade.stops.length < 2 || fade.stops.length > MAX_GRADIENT_STOPS) {
    return false
  }
  return fade.stops.every((stop, i) =>
    !!stop &&
    finiteInRange(stop.position, i ? fade.stops[i - 1].position : 0, 1) &&
    finiteInRange(stop.alpha, 0, 1))
}

function parseSketchPoint(value: unknown): [number, number] | undefined {
  if (Array.isArray(value) && value.length === 2) {
    return value.every(item => finiteInRange(item, -1000, 1000)) ? value as [number, number] : undefined
  }
  if (typeof value === 'string') {
    const match = /^\{\s*([^,]+)\s*,\s*([^}]+)\s*\}$/.exec(value.trim())
    const x = match ? Number(match[1]) : NaN
    const y = match ? Number(match[2]) : NaN
    return finiteInRange(x, -1000, 1000) && finiteInRange(y, -1000, 1000) ? [x, y] : undefined
  }
  return undefined
}

function legacyNativeFade(raw: unknown): SketchFade | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as { isProgressive?: unknown; gradient?: unknown }
  const gradient = record.gradient
  if (!gradient || typeof gradient !== 'object' || Array.isArray(gradient)) return undefined
  const g = gradient as Record<string, unknown>
  const from = parseSketchPoint(g.from)
  const to = parseSketchPoint(g.to)
  const type = g.gradientType
  if (!from || !to || (type !== 0 && type !== 1)) return undefined
  if (!Array.isArray(g.stops)) return undefined
  const stops = g.stops.flatMap(stop => {
    if (!stop || typeof stop !== 'object' || Array.isArray(stop)) return []
    const item = stop as { position?: unknown; color?: unknown }
    const color = item.color
    const alpha = color && typeof color === 'object' && !Array.isArray(color)
      ? (color as { alpha?: unknown }).alpha : undefined
    if (!finiteInRange(item.position, 0, 1) || !finiteInRange(alpha, 0, 1)) return []
    return [{ position: item.position, alpha }]
  })
  if (stops.length !== g.stops.length) return undefined
  const ellipse = typeof g.elipseLength === 'number' && Number.isFinite(g.elipseLength)
    ? g.elipseLength : 0
  const fade: SketchFade = {
    enabled: record.isProgressive === true || record.isProgressive === 1,
    radial: type === 1,
    from,
    to,
    ellipse,
    stops,
  }
  return validSketchFade(fade) ? fade : undefined
}

export function readSharedStyleFade(doc: DesignDocument, styleId: string): SketchFade | undefined {
  const containers = doc.designSystem?.sketchContainers
  const table = containers?.sharedStyleFades as Record<string, unknown> | undefined
  const raw = table?.[styleId]
  if (validSketchFade(raw)) return raw
  const fidelity = containers?.sharedStyleFidelity as
    Record<string, { sketchSourceFade?: unknown; sketchFade?: unknown }> | undefined
  const style = fidelity?.[styleId]
  return legacyNativeFade(style?.sketchSourceFade) ?? legacyNativeFade(style?.sketchFade)
}

function clearLegacyFidelityFade(containers: Record<string, unknown> | undefined, styleId: string) {
  const fidelity = containers?.sharedStyleFidelity as Record<string, Record<string, unknown>> | undefined
  const entry = fidelity?.[styleId]
  if (!entry) return
  delete entry.sketchSourceFade
  delete entry.sketchFade
  if (!Object.keys(entry).length) delete fidelity![styleId]
  if (!Object.keys(fidelity!).length) delete containers!.sharedStyleFidelity
}

export function writeSharedStyleFade(doc: DesignDocument, styleId: string, fade: SketchFade | undefined): void {
  if (!fade) {
    deleteSharedStyleFade(doc, styleId)
    return
  }
  if (!validSketchFade(fade)) return
  const system = (doc.designSystem ??= emptySystem())
  const containers = (system.sketchContainers ??= {})
  clearLegacyFidelityFade(containers, styleId)
  const table = (containers.sharedStyleFades ??= {}) as Record<string, SketchFade>
  table[styleId] = cloneValue(fade)
  if (doc.schemaVersion < 38) doc.schemaVersion = 38
}

export function cloneSharedStyleFade(doc: DesignDocument, fromId: string, toId: string): void {
  const existing = readSharedStyleFade(doc, fromId)
  if (existing) writeSharedStyleFade(doc, toId, existing)
}

export function deleteSharedStyleFade(doc: DesignDocument, styleId: string): void {
  const containers = doc.designSystem?.sketchContainers
  if (!containers) return
  const table = containers.sharedStyleFades as Record<string, unknown> | undefined
  if (table && Object.hasOwn(table, styleId)) {
    delete table[styleId]
    if (!Object.keys(table).length) delete containers.sharedStyleFades
  }
  clearLegacyFidelityFade(containers, styleId)
}

export function applySharedFade(node: DesignNode, fade: SketchFade | undefined, doc?: DesignDocument): void {
  if (fade && validSketchFade(fade)) {
    if (!canUseSketchFade(node)) return
    node.sketchFade = cloneValue(fade)
    if (doc && doc.schemaVersion < 38) doc.schemaVersion = 38
    return
  }
  delete node.sketchFade
}
