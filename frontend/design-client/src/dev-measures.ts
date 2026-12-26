/** Persistent Dev Mode redline measurements.
 *
 * Stored in the document's inert compatibility envelope so local `.fd`, binary
 * saves, undo/redo and Futureox `.fig` meta round-trips preserve them without
 * changing artwork pixels or renderer semantics. */
import { clippedEntryBounds } from './canvas-measurement-space'
import { isProtectedPage } from './fig-document'
import { apply, inverse } from './geometry'
import { uid, type DesignDocument, type Matrix, type Point } from './model'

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

type BoundsEntry = {
  id?: string
  bounds: { x: number; y: number; width: number; height: number }
  ancestors?: readonly string[]
  matrix?: Matrix
}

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
  if (!document.pages.some(page => page.id === measure.pageId) || isProtectedPage(document, measure.pageId)) {
    return false
  }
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

/** Drop Dev Mode measurements whose owning page no longer exists in `document`. */
export function pruneDevMeasures(document: DesignDocument): boolean {
  const current = readDevMeasures(document)
  if (!current.length) return false
  const validPages = new Set(document.pages.map(page => page.id))
  const kept = current.filter(item => validPages.has(item.pageId))
  if (kept.length === current.length) return false
  writeDevMeasures(document, kept)
  return true
}

/** Clone page-owned Dev Mode measurements from `sourcePageId` onto `targetPageId`. */
export function clonePageDevMeasures(
  source: DesignDocument,
  target: DesignDocument,
  sourcePageId: string,
  targetPageId: string,
): void {
  const sourceMeasures = readDevMeasures(source).filter(item => item.pageId === sourcePageId)
  if (!sourceMeasures.length) return
  const current = readDevMeasures(target)
  const usedIds = new Set(current.map(item => item.id))
  const clones: DevMeasure[] = []
  for (const item of sourceMeasures) {
    let id = uid()
    while (usedIds.has(id)) id = uid()
    usedIds.add(id)
    clones.push({ id, pageId: targetPageId, from: { ...item.from }, to: { ...item.to } })
  }
  writeDevMeasures(target, [...current, ...clones])
}

function clipBoundsForDevMeasure(
  doc: DesignDocument | undefined,
  entry: BoundsEntry,
  byId: ReadonlyMap<string, BoundsEntry> | null,
): BoundsEntry['bounds'] | null {
  if (!doc || !entry.ancestors?.length || !byId) return entry.bounds
  const clipped = clippedEntryBounds(doc, { bounds: entry.bounds, ancestors: entry.ancestors }, id => byId.get(id))
  if (!clipped) return null
  for (const ancestorId of entry.ancestors) {
    const ancestor = doc.nodes[ancestorId]
    if (!ancestor?.clip) continue
    const ancestorEntry = byId.get(ancestorId)
    const m = ancestorEntry?.matrix
    if (!m) continue
    const det = m[0] * m[3] - m[1] * m[2]
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12 || ancestor.width <= 0 || ancestor.height <= 0) return null
    if (Math.abs(m[1]) <= 1e-9 && Math.abs(m[2]) <= 1e-9) continue
    const inv = inverse(m)
    const corners = [
      apply(inv, { x: clipped.x, y: clipped.y }),
      apply(inv, { x: clipped.x + clipped.width, y: clipped.y }),
      apply(inv, { x: clipped.x + clipped.width, y: clipped.y + clipped.height }),
      apply(inv, { x: clipped.x, y: clipped.y + clipped.height }),
    ]
    if (
      corners.some(pt => !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) ||
      corners.every(pt => pt.x < -1e-6) ||
      corners.every(pt => pt.x > ancestor.width + 1e-6) ||
      corners.every(pt => pt.y < -1e-6) ||
      corners.every(pt => pt.y > ancestor.height + 1e-6)
    ) return null
  }
  return clipped
}
/** Snap a measurement endpoint to the nearest layer corner or edge in screen
 * pixels, keeping the authored point when no candidate is close enough.
 * When `doc` is provided, layers clipped outside `clip: true` ancestors are
 * excluded and partially clipped layers snap to their visible clipped box. */
export function snapDevMeasurePoint(
  point: Point,
  entries: Iterable<BoundsEntry>,
  tolerance: number,
  doc?: DesignDocument,
): Point {
  if (!(tolerance > 0) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return point
  const list = doc ? Array.from(entries) : null
  const byId = list ? new Map<string, BoundsEntry>(list.flatMap(entry => entry.id ? [[entry.id, entry] as const] : [])) : null
  let best = point, bestDistance = tolerance
  const consider = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    const distance = Math.hypot(x - point.x, y - point.y)
    if (distance <= bestDistance) {
      bestDistance = distance
      best = { x, y }
    }
  }
  for (const entry of list ?? entries) {
    const bounds = clipBoundsForDevMeasure(doc, entry, byId)
    if (!bounds) continue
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
