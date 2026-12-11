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

export function readSharedStyleFade(doc: DesignDocument, styleId: string): SketchFade | undefined {
  const table = doc.designSystem?.sketchContainers?.sharedStyleFades as Record<string, unknown> | undefined
  const raw = table?.[styleId]
  return validSketchFade(raw) ? raw : undefined
}

export function writeSharedStyleFade(doc: DesignDocument, styleId: string, fade: SketchFade | undefined): void {
  if (!fade) {
    deleteSharedStyleFade(doc, styleId)
    return
  }
  if (!validSketchFade(fade)) return
  const system = (doc.designSystem ??= emptySystem())
  const containers = (system.sketchContainers ??= {})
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
  const table = containers?.sharedStyleFades as Record<string, unknown> | undefined
  if (!table || !Object.hasOwn(table, styleId)) return
  delete table[styleId]
  if (!Object.keys(table).length) delete containers!.sharedStyleFades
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
