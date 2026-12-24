/** Persistent Dev Mode redline measurements.
 *
 * Stored in the document's inert compatibility envelope so local `.fd`, binary
 * saves, undo/redo and Futureox `.fig` meta round-trips preserve them without
 * changing artwork pixels or renderer semantics. */
import type { DesignDocument, Point } from './model'

export const DEV_MEASURES_EXTENSION = 'design.futureox/dev-measures'
export const DEV_MEASURE_LIMIT = 512

export type DevMeasure = {
  id: string
  pageId: string
  from: Point
  to: Point
}

type Envelope = {
  contractVersion: 1
  requiredCapabilities: string[]
  extensions: Record<string, unknown>
}

type BoundsEntry = { bounds: { x: number; y: number; width: number; height: number } }

const finiteCoordinate = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e7

export function validDevMeasure(value: unknown): value is DevMeasure {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  if (Object.keys(item).some(key => !['id', 'pageId', 'from', 'to'].includes(key))) return false
  if (typeof item.id !== 'string' || !item.id || item.id.length > 128) return false
  if (typeof item.pageId !== 'string' || !item.pageId || item.pageId.length > 128) return false
  for (const end of ['from', 'to'] as const) {
    const point = item[end]
    if (!point || typeof point !== 'object' || Array.isArray(point)) return false
    const p = point as Record<string, unknown>
    if (Object.keys(p).some(key => key !== 'x' && key !== 'y')) return false
    if (!finiteCoordinate(p.x) || !finiteCoordinate(p.y)) return false
  }
  const from = item.from as Point, to = item.to as Point
  return Math.hypot(to.x - from.x, to.y - from.y) > 1e-9
}

export function parseDevMeasuresPayload(value: unknown): DevMeasure[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  const root = value as Record<string, unknown>
  if (Object.keys(root).some(key => key !== 'version' && key !== 'items') || root.version !== 1 || !Array.isArray(root.items)) return []
  const seen = new Set<string>()
  const items: DevMeasure[] = []
  for (const entry of root.items.slice(0, DEV_MEASURE_LIMIT)) {
    if (!validDevMeasure(entry) || seen.has(entry.id)) continue
    seen.add(entry.id)
    items.push({ id: entry.id, pageId: entry.pageId, from: { ...entry.from }, to: { ...entry.to } })
  }
  return items
}

export function readDevMeasures(document: DesignDocument): DevMeasure[] {
  return parseDevMeasuresPayload(document.fdCompatibility?.extensions?.[DEV_MEASURES_EXTENSION])
}

export function validateDevMeasuresExtension(document: DesignDocument): void {
  const envelope = document.fdCompatibility
  if (!envelope || !Object.hasOwn(envelope.extensions, DEV_MEASURES_EXTENSION)) return
  const raw = envelope.extensions[DEV_MEASURES_EXTENSION]
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Dev Mode 测量数据无效')
  const root = raw as Record<string, unknown>
  if (Object.keys(root).some(key => key !== 'version' && key !== 'items') || root.version !== 1 || !Array.isArray(root.items)) {
    throw new Error('Dev Mode 测量数据无效')
  }
  if (root.items.length > DEV_MEASURE_LIMIT) throw new Error('Dev Mode 测量线数量超限')
  const ids = new Set<string>()
  for (const item of root.items) {
    if (!validDevMeasure(item) || ids.has(item.id)) throw new Error('Dev Mode 测量数据无效')
    ids.add(item.id)
  }
}

function cloneEnvelope(document: DesignDocument): Envelope {
  const current = document.fdCompatibility
  return current
    ? {
        contractVersion: 1,
        requiredCapabilities: [...current.requiredCapabilities],
        extensions: { ...current.extensions },
      }
    : { contractVersion: 1, requiredCapabilities: [], extensions: {} }
}

export function writeDevMeasures(document: DesignDocument, measures: readonly DevMeasure[]): void {
  const envelope = cloneEnvelope(document)
  const items = measures
    .filter(validDevMeasure)
    .filter((item, index, all) => all.findIndex(candidate => candidate.id === item.id) === index)
    .slice(0, DEV_MEASURE_LIMIT)
    .map(item => ({ id: item.id, pageId: item.pageId, from: { ...item.from }, to: { ...item.to } }))
  if (items.length) envelope.extensions[DEV_MEASURES_EXTENSION] = { version: 1, items }
  else delete envelope.extensions[DEV_MEASURES_EXTENSION]
  if (!envelope.requiredCapabilities.length && !Object.keys(envelope.extensions).length) {
    delete document.fdCompatibility
  } else {
    document.fdCompatibility = envelope
  }
}

export function addDevMeasure(document: DesignDocument, measure: DevMeasure): boolean {
  if (!validDevMeasure(measure)) return false
  const current = readDevMeasures(document)
  if (current.length >= DEV_MEASURE_LIMIT || current.some(item => item.id === measure.id)) return false
  writeDevMeasures(document, [...current, measure])
  return true
}

export function removeDevMeasure(document: DesignDocument, id: string): boolean {
  const current = readDevMeasures(document)
  const next = current.filter(item => item.id !== id)
  if (next.length === current.length) return false
  writeDevMeasures(document, next)
  return true
}

export function clearDevMeasures(document: DesignDocument, pageId?: string): boolean {
  const current = readDevMeasures(document)
  const next = pageId === undefined ? [] : current.filter(item => item.pageId !== pageId)
  if (next.length === current.length) return false
  writeDevMeasures(document, next)
  return true
}

/** Snap a measurement endpoint to the nearest layer corner or edge in screen
 * pixels, keeping the authored point when no candidate is close enough. */
export function snapDevMeasurePoint(point: Point, entries: Iterable<BoundsEntry>, tolerance: number): Point {
  if (!(tolerance > 0) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return point
  let best = point, bestDistance = tolerance
  const consider = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    const distance = Math.hypot(x - point.x, y - point.y)
    if (distance <= bestDistance) {
      bestDistance = distance
      best = { x, y }
    }
  }
  for (const { bounds } of entries) {
    const left = bounds.x, right = bounds.x + bounds.width
    const top = bounds.y, bottom = bounds.y + bounds.height
    consider(left, top); consider(right, top); consider(left, bottom); consider(right, bottom)
    if (point.x >= left && point.x <= right) {
      consider(point.x, top); consider(point.x, bottom)
    }
    if (point.y >= top && point.y <= bottom) {
      consider(left, point.y); consider(right, point.y)
    }
    const clampedX = Math.max(left, Math.min(right, point.x))
    const clampedY = Math.max(top, Math.min(bottom, point.y))
    if (clampedX === left || clampedX === right) consider(clampedX, clampedY)
    if (clampedY === top || clampedY === bottom) consider(clampedX, clampedY)
  }
  return best
}
