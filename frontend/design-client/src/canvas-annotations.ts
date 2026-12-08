import { uid, type Bounds, type Point } from './model'

/**
 * Session-local canvas annotations: comment pins, slice regions, and
 * normalized visual markups (`box` / `pen` / `text`) for visual-feedback
 * workflows with Design Agent.
 *
 * These are tool overlays owned by the local editor session — they are not
 * part of the design document, never persist into .forma/IndexedDB, and do
 * not sync.
 */
export type CanvasComment = { id: string; page: string; x: number; y: number; text: string; createdAt: number }
export type CanvasSlice = { id: string; page: string; name: string; bounds: Bounds }

export type CanvasMarkupKind = 'box' | 'pen' | 'text'
export type NormalizedPoint = { readonly x: number; readonly y: number }
export type NormalizedBox = {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface CanvasMarkup {
  readonly id: string
  readonly page: string
  readonly kind: CanvasMarkupKind
  readonly color: string
  readonly strokeWidth: number
  readonly createdAt: number
  readonly targetNodeId?: string
  readonly targetLabel?: string
  readonly frameBounds?: Bounds
  readonly box?: NormalizedBox
  readonly points?: readonly NormalizedPoint[]
  readonly anchor?: NormalizedPoint
  readonly text?: string
}

export interface AddMarkupInput {
  readonly page: string
  readonly kind: CanvasMarkupKind
  readonly color?: string
  readonly strokeWidth?: number
  readonly targetNodeId?: string
  readonly targetLabel?: string
  readonly frameBounds?: Bounds
  readonly box?: NormalizedBox
  readonly points?: readonly NormalizedPoint[]
  readonly anchor?: NormalizedPoint
  readonly text?: string
}

export interface MarkupAgentPayloadItem {
  readonly id: string
  readonly kind: CanvasMarkupKind
  readonly targetNodeId?: string
  readonly targetLabel?: string
  readonly normalizedBox?: NormalizedBox
  readonly pixelBox?: Bounds
  readonly pointCount?: number
  readonly normalizedAnchor?: NormalizedPoint
  readonly text?: string
}

export interface MarkupAgentPayload {
  readonly version: 1
  readonly page: string
  readonly instruction: string
  readonly markupCount: number
  readonly items: readonly MarkupAgentPayloadItem[]
}

export type CanvasAnnotations = {
  comments: CanvasComment[]
  slices: CanvasSlice[]
  markups: CanvasMarkup[]
}

export const MAX_COMMENTS = 200
export const MAX_SLICES = 64
export const MAX_MARKUPS = 64
export const MAX_PEN_POINTS = 512
export const MAX_MARKUP_HISTORY = 32
const MAX_MARKUP_TEXT_CHARS = 500
const DEFAULT_MARKUP_COLOR = '#ef4444'
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

const EMPTY: CanvasAnnotations = { comments: [], slices: [], markups: [] }
const stores = new Map<string, CanvasAnnotations>()
const markupUndo = new Map<string, CanvasMarkup[][]>()
const markupRedo = new Map<string, CanvasMarkup[][]>()
const listeners = new Set<() => void>()

function publish() {
  for (const fn of listeners) fn()
}

function validUnit(n: number): boolean {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

function validateFrameBounds(bounds: Bounds | undefined): Bounds | undefined {
  if (bounds === undefined) return undefined
  if (
    !Number.isFinite(bounds.x) ||
    !Number.isFinite(bounds.y) ||
    !Number.isFinite(bounds.width) ||
    !Number.isFinite(bounds.height) ||
    bounds.width <= 0 ||
    bounds.height <= 0
  ) {
    throw new RangeError('Invalid markup frameBounds')
  }
  return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
}

function pushMarkupHistory(documentId: string, previous: CanvasMarkup[]) {
  const stack = markupUndo.get(documentId) ?? []
  stack.push(previous)
  if (stack.length > MAX_MARKUP_HISTORY) stack.shift()
  markupUndo.set(documentId, stack)
  markupRedo.set(documentId, [])
}

/** useSyncExternalStore contract: the snapshot is referentially stable until
 * a mutation publishes the next immutable value. */
export function subscribeAnnotations(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function annotationsFor(documentId: string): CanvasAnnotations {
  return stores.get(documentId) ?? EMPTY
}

export function addComment(documentId: string, page: string, point: Point): CanvasComment {
  const entry = annotationsFor(documentId)
  if (entry.comments.length >= MAX_COMMENTS) throw new Error(`评论最多支持 ${MAX_COMMENTS} 条`)
  const comment: CanvasComment = { id: uid(), page, x: point.x, y: point.y, text: '', createdAt: Date.now() }
  stores.set(documentId, { ...entry, comments: [...entry.comments, comment] })
  publish()
  return comment
}

export function updateComment(documentId: string, id: string, text: string) {
  const entry = annotationsFor(documentId)
  if (!entry.comments.some((c) => c.id === id)) return
  stores.set(documentId, {
    ...entry,
    comments: entry.comments.map((c) => (c.id === id ? { ...c, text } : c)),
  })
  publish()
}

export function removeComment(documentId: string, id: string) {
  const entry = annotationsFor(documentId)
  stores.set(documentId, { ...entry, comments: entry.comments.filter((c) => c.id !== id) })
  publish()
}

export function addSlice(documentId: string, page: string, bounds: Bounds): CanvasSlice {
  const entry = annotationsFor(documentId)
  if (entry.slices.length >= MAX_SLICES) throw new Error(`切片最多支持 ${MAX_SLICES} 个`)
  const slice: CanvasSlice = {
    id: uid(),
    page,
    name: `切片 ${entry.slices.length + 1}`,
    bounds: { ...bounds },
  }
  stores.set(documentId, { ...entry, slices: [...entry.slices, slice] })
  publish()
  return slice
}

export function removeSlice(documentId: string, id: string) {
  const entry = annotationsFor(documentId)
  stores.set(documentId, { ...entry, slices: entry.slices.filter((s) => s.id !== id) })
  publish()
}

/**
 * Add a normalized visual markup (`box` | `pen` | `text`) to the local canvas
 * session with strict coordinate bounds and undo/redo support.
 */
export function addMarkup(documentId: string, input: AddMarkupInput): CanvasMarkup {
  const entry = annotationsFor(documentId)
  if (entry.markups.length >= MAX_MARKUPS) {
    throw new RangeError(`画布标注最多支持 ${MAX_MARKUPS} 条`)
  }
  if (!input.page || typeof input.page !== 'string') {
    throw new TypeError('Markup page id is required')
  }
  const color = input.color ?? DEFAULT_MARKUP_COLOR
  if (!HEX_COLOR_RE.test(color)) {
    throw new RangeError(`Invalid markup hex color: ${color}`)
  }
  const strokeWidth = input.strokeWidth ?? 2
  if (!Number.isFinite(strokeWidth) || strokeWidth < 1 || strokeWidth > 32) {
    throw new RangeError(`Invalid markup strokeWidth: ${strokeWidth}`)
  }
  const frameBounds = validateFrameBounds(input.frameBounds)

  let box: NormalizedBox | undefined
  let points: NormalizedPoint[] | undefined
  let anchor: NormalizedPoint | undefined
  let text: string | undefined

  if (input.kind === 'box') {
    const b = input.box
    if (!b || !validUnit(b.x) || !validUnit(b.y) || !validUnit(b.width) || !validUnit(b.height) || b.width <= 0 || b.height <= 0 || b.x + b.width > 1.0001 || b.y + b.height > 1.0001) {
      throw new RangeError('Box markup requires normalized coordinates in [0, 1]')
    }
    box = {
      x: round3(b.x),
      y: round3(b.y),
      width: round3(Math.min(b.width, 1 - b.x)),
      height: round3(Math.min(b.height, 1 - b.y)),
    }
  } else if (input.kind === 'pen') {
    const pts = input.points
    if (!Array.isArray(pts) || pts.length < 2 || pts.length > MAX_PEN_POINTS) {
      throw new RangeError(`Pen markup requires between 2 and ${MAX_PEN_POINTS} points`)
    }
    points = pts.map((p) => {
      if (!p || !validUnit(p.x) || !validUnit(p.y)) {
        throw new RangeError('Pen markup points must be normalized in [0, 1]')
      }
      return { x: round3(p.x), y: round3(p.y) }
    })
  } else if (input.kind === 'text') {
    const a = input.anchor
    if (!a || !validUnit(a.x) || !validUnit(a.y)) {
      throw new RangeError('Text markup requires normalized anchor in [0, 1]')
    }
    const cleaned = (input.text ?? '').trim()
    if (!cleaned || cleaned.length > MAX_MARKUP_TEXT_CHARS) {
      throw new RangeError(`Text markup must be 1–${MAX_MARKUP_TEXT_CHARS} characters`)
    }
    anchor = { x: round3(a.x), y: round3(a.y) }
    text = cleaned
  } else {
    throw new TypeError(`Unsupported markup kind: ${String(input.kind)}`)
  }

  const markup: CanvasMarkup = {
    id: uid(),
    page: input.page,
    kind: input.kind,
    color,
    strokeWidth,
    createdAt: Date.now(),
    ...(input.targetNodeId ? { targetNodeId: input.targetNodeId } : {}),
    ...(input.targetLabel ? { targetLabel: input.targetLabel.slice(0, 120) } : {}),
    ...(frameBounds ? { frameBounds } : {}),
    ...(box ? { box } : {}),
    ...(points ? { points } : {}),
    ...(anchor ? { anchor } : {}),
    ...(text ? { text } : {}),
  }

  pushMarkupHistory(documentId, entry.markups)
  stores.set(documentId, { ...entry, markups: [...entry.markups, markup] })
  publish()
  return markup
}

export function removeMarkup(documentId: string, id: string): boolean {
  const entry = annotationsFor(documentId)
  if (!entry.markups.some(m => m.id === id)) return false
  pushMarkupHistory(documentId, entry.markups)
  stores.set(documentId, { ...entry, markups: entry.markups.filter(m => m.id !== id) })
  publish()
  return true
}

export function clearMarkups(documentId: string, page?: string): number {
  const entry = annotationsFor(documentId)
  const remaining = page ? entry.markups.filter(m => m.page !== page) : []
  const removed = entry.markups.length - remaining.length
  if (removed === 0) return 0
  pushMarkupHistory(documentId, entry.markups)
  stores.set(documentId, { ...entry, markups: remaining })
  publish()
  return removed
}

export function undoMarkup(documentId: string): boolean {
  const stack = markupUndo.get(documentId)
  if (!stack || stack.length === 0) return false
  const entry = annotationsFor(documentId)
  const previous = stack.pop()!
  const redoStack = markupRedo.get(documentId) ?? []
  redoStack.push(entry.markups)
  if (redoStack.length > MAX_MARKUP_HISTORY) redoStack.shift()
  markupRedo.set(documentId, redoStack)
  stores.set(documentId, { ...entry, markups: previous })
  publish()
  return true
}

export function redoMarkup(documentId: string): boolean {
  const redoStack = markupRedo.get(documentId)
  if (!redoStack || redoStack.length === 0) return false
  const entry = annotationsFor(documentId)
  const next = redoStack.pop()!
  const undoStack = markupUndo.get(documentId) ?? []
  undoStack.push(entry.markups)
  if (undoStack.length > MAX_MARKUP_HISTORY) undoStack.shift()
  markupUndo.set(documentId, undoStack)
  stores.set(documentId, { ...entry, markups: next })
  publish()
  return true
}

export function markupHistoryDepth(documentId: string): { undo: number; redo: number } {
  return {
    undo: markupUndo.get(documentId)?.length ?? 0,
    redo: markupRedo.get(documentId)?.length ?? 0,
  }
}

function boundingBoxOfPoints(points: readonly NormalizedPoint[]): NormalizedBox {
  let minX = 1
  let minY = 1
  let maxX = 0
  let maxY = 0
  for (const p of points) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  return {
    x: round3(minX),
    y: round3(minY),
    width: round3(Math.max(0, maxX - minX)),
    height: round3(Math.max(0, maxY - minY)),
  }
}

/**
 * Serialize active markups on a page into a compact, bounded agent payload
 * with normalized coordinates (and pixel projections when `frameBounds` is
 * present), avoiding raw document dumps.
 */
export function buildMarkupAgentPayload(
  documentId: string,
  page: string,
  instruction: string,
): MarkupAgentPayload {
  const active = annotationsFor(documentId).markups.filter(m => m.page === page)
  const items: MarkupAgentPayloadItem[] = active.map((m) => {
    const normalizedBox =
      m.kind === 'box'
        ? m.box
        : m.kind === 'pen' && m.points
          ? boundingBoxOfPoints(m.points)
          : undefined
    const pixelBox =
      normalizedBox && m.frameBounds
        ? {
            x: Math.round(m.frameBounds.x + normalizedBox.x * m.frameBounds.width),
            y: Math.round(m.frameBounds.y + normalizedBox.y * m.frameBounds.height),
            width: Math.round(normalizedBox.width * m.frameBounds.width),
            height: Math.round(normalizedBox.height * m.frameBounds.height),
          }
        : undefined
    return {
      id: m.id,
      kind: m.kind,
      ...(m.targetNodeId ? { targetNodeId: m.targetNodeId } : {}),
      ...(m.targetLabel ? { targetLabel: m.targetLabel } : {}),
      ...(normalizedBox ? { normalizedBox } : {}),
      ...(pixelBox ? { pixelBox } : {}),
      ...(m.points ? { pointCount: m.points.length } : {}),
      ...(m.anchor ? { normalizedAnchor: m.anchor } : {}),
      ...(m.text ? { text: m.text } : {}),
    }
  })

  return {
    version: 1,
    page,
    instruction: String(instruction || '').trim().slice(0, 2000),
    markupCount: items.length,
    items,
  }
}
