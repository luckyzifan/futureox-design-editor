import { cloneValue } from './draft'
import { uid, type DesignNode, type Paint, type Stroke } from './model'
import { clearWholeTextRunColor } from './text'
import { sanitizePaintValueForUnmanaged, sanitizeStrokeValueForUnmanaged } from './unmanaged-colors'

/** Single-paint row editing for the inspector Fill/Stroke stacks. The clipboard
 * is app-local and only ever carries one authored paint (including gradients
 * and image/video payloads), so pasting cannot replace a whole layer stack. */
export type PaintRowField = 'fills' | 'strokes'
const MAX_PAINT_ROWS = 16
type CopiedRow = { field: PaintRowField; value: Paint | Stroke }

let copied: CopiedRow | null = null

export function copyPaintRow(field: PaintRowField, source: Paint | Stroke) {
  copied = { field, value: cloneValue(source) }
}

export function hasCopiedPaintRow(field: PaintRowField) {
  return copied?.field === field
}

export function readCopiedPaintRow(field: PaintRowField): Paint | Stroke | undefined {
  return copied?.field === field ? cloneValue(copied.value) : undefined
}

export function resetPaintRowClipboard() {
  copied = null
}

type ManagedContext = boolean | { colorManagement?: unknown }
function managedDocument(value: ManagedContext): boolean {
  return typeof value === 'boolean' ? value : !!value.colorManagement
}

function freshPaint(source: Paint, managed: ManagedContext = true): Paint {
  const next = { ...cloneValue(source), id: uid() }
  sanitizePaintValueForUnmanaged(next, managedDocument(managed))
  return next
}

function freshStroke(source: Stroke, managed: ManagedContext = true): Stroke {
  const copiedStroke = cloneValue(source)
  const next = { ...copiedStroke, id: uid(), paint: { ...copiedStroke.paint, id: uid() } }
  sanitizeStrokeValueForUnmanaged(next, managedDocument(managed))
  return next
}

function removeBindingsWhere(node: DesignNode, drop: (path: string) => boolean) {
  if (!node.bindings) return
  const next: Record<string, string> = {}
  let changed = false
  for (const [path, id] of Object.entries(node.bindings)) {
    if (drop(path)) changed = true
    else next[path] = id
  }
  if (!changed) return
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
}

function indexedBinding(path: string, prefix: string) {
  if (!path.startsWith(prefix)) return undefined
  const rest = path.slice(prefix.length)
  const dot = rest.indexOf('.')
  const raw = dot < 0 ? rest : rest.slice(0, dot)
  if (!/^\d+$/.test(raw)) return undefined
  const index = Number(raw)
  if (!Number.isSafeInteger(index)) return undefined
  return { index, suffix: dot < 0 ? '' : rest.slice(dot) }
}

/** Paint/stroke/effect bindings are index-addressed. Deleting or moving a row
 * must move the binding with that row instead of silently retargeting its
 * peer (`fills.0.color` would otherwise become the color of the next fill). */
function remapIndexedBindings(
  node: DesignNode,
  field: 'fills' | 'strokes' | 'effects',
  index: (at: number) => number | undefined,
) {
  if (!node.bindings) return
  const prefix = `${field}.`
  const next: Record<string, string> = {}
  let changed = false
  for (const [path, id] of Object.entries(node.bindings)) {
    const parsed = indexedBinding(path, prefix)
    if (!parsed) {
      next[path] = id
      continue
    }
    const target = index(parsed.index)
    if (target === undefined) {
      changed = true
      continue
    }
    const mapped = `${prefix}${target}${parsed.suffix}`
    if (mapped !== path || target !== parsed.index) changed = true
    next[mapped] = id
  }
  if (!changed && Object.keys(next).length === Object.keys(node.bindings).length) return
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
}

function rangeMove(from: number, to: number) {
  return (at: number) => {
    if (at === from) return to
    if (from < to) return at > from && at <= to ? at - 1 : at
    return at >= to && at < from ? at + 1 : at
  }
}

function duplicateIndexedBindings(
  node: DesignNode,
  field: 'fills' | 'strokes' | 'effects',
  index: number,
) {
  if (!node.bindings) return
  const prefix = `${field}.`
  const next: Record<string, string> = {}
  const copied: Array<[string, string]> = []
  let changed = false
  for (const [path, id] of Object.entries(node.bindings)) {
    const parsed = indexedBinding(path, prefix)
    if (!parsed) {
      next[path] = id
      continue
    }
    if (parsed.index === index) {
      next[path] = id
      copied.push([parsed.suffix, id])
    } else if (parsed.index > index) {
      next[`${prefix}${parsed.index + 1}${parsed.suffix}`] = id
      changed = true
    } else next[path] = id
  }
  if (copied.length) changed = true
  for (const [suffix, id] of copied) next[`${prefix}${index + 1}${suffix}`] = id
  if (!changed) return
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
}

function paintStopPrefix(field: PaintRowField, index: number) {
  return field === 'fills' ? `fills.${index}.stops.` : `strokes.${index}.paint.stops.`
}

/** Remove gradient stop bindings that no longer address a live stop when a
 * paint changes kind, loses stops, or a row is removed. */
export function reconcilePaintRowBindings(node: DesignNode, field: PaintRowField, index: number) {
  const paint = field === 'fills' ? node.fills[index] : node.strokes[index]?.paint
  if (!paint) return
  const prefix = paintStopPrefix(field, index)
  const gradient = ['linear', 'radial', 'angular', 'diamond'].includes(paint.kind)
  const stopLimit = gradient ? (paint.stops?.length ?? 0) : 0
  removeBindingsWhere(node, path => {
    if (!path.startsWith(prefix)) return false
    const raw = path.slice(prefix.length).split('.')[0]
    const stop = Number(raw)
    return !/^\d+$/.test(raw) || !Number.isSafeInteger(stop) || stop >= stopLimit
  })
}

/** Clear every stop binding for a paint row (gradient -> solid and similar). */
export function clearPaintStopBindings(node: DesignNode, field: PaintRowField, index: number) {
  const prefix = paintStopPrefix(field, index)
  removeBindingsWhere(node, path => path.startsWith(prefix))
}

/** Drop bindings whose indexed row/stop no longer exists after structural edits. */
export function pruneInvalidIndexedBindings(node: DesignNode) {
  removeBindingsWhere(node, path => {
    const parts = path.split('.')
    if (parts[0] === 'fills') {
      const index = Number(parts[1])
      if (!/^\d+$/.test(parts[1] ?? '') || !node.fills[index]) return true
      if (parts[2] === 'stops') {
        const stop = Number(parts[3])
        return !/^\d+$/.test(parts[3] ?? '') || !Number.isSafeInteger(stop) ||
          stop >= (node.fills[index].stops?.length ?? 0)
      }
      return false
    }
    if (parts[0] === 'strokes') {
      const index = Number(parts[1])
      const paint = node.strokes[index]?.paint
      if (!/^\d+$/.test(parts[1] ?? '') || !paint) return true
      if (parts[2] === 'paint' && parts[3] === 'stops') {
        const stop = Number(parts[4])
        return !/^\d+$/.test(parts[4] ?? '') || !Number.isSafeInteger(stop) ||
          stop >= (paint.stops?.length ?? 0)
      }
      return false
    }
    if (parts[0] === 'effects') {
      const index = Number(parts[1])
      return !/^\d+$/.test(parts[1] ?? '') || !node.effects[index]
    }
    return false
  })
}

/** Append the copied paint/stroke as one authored change. Returns the new index. */
export function appendCopiedPaintRow(node: DesignNode, field: PaintRowField, managed: ManagedContext = true): number | null {
  if (!copied || copied.field !== field) return null
  if (field === 'fills') {
    if (node.fills.length >= MAX_PAINT_ROWS) return null
    node.fills.push(freshPaint(copied.value as Paint, managed))
    clearWholeTextRunColor(node)
    return node.fills.length - 1
  }
  if (node.strokes.length >= MAX_PAINT_ROWS) return null
  node.strokes.push(freshStroke(copied.value as Stroke, managed))
  return node.strokes.length - 1
}

/** ⌘D: duplicate the focused row in place, keeping a unique identity. */
export function duplicatePaintRow(node: DesignNode, field: PaintRowField, index: number): number | null {
  if (field === 'fills') {
    const source = node.fills[index]
    if (!source || node.fills.length >= MAX_PAINT_ROWS) return null
    node.fills.splice(index + 1, 0, freshPaint(source))
    duplicateIndexedBindings(node, field, index)
    clearWholeTextRunColor(node)
    return index + 1
  }
  const source = node.strokes[index]
  if (!source || node.strokes.length >= MAX_PAINT_ROWS) return null
  node.strokes.splice(index + 1, 0, freshStroke(source))
  duplicateIndexedBindings(node, field, index)
  return index + 1
}

export function movePaintRow(node: DesignNode, field: PaintRowField, from: number, to: number): boolean {
  if (from === to) return false
  if (field === 'fills') {
    const list = node.fills
    if (from < 0 || from >= list.length || to < 0 || to >= list.length) return false
    const [item] = list.splice(from, 1)
    list.splice(to, 0, item)
    remapIndexedBindings(node, field, rangeMove(from, to))
    clearWholeTextRunColor(node)
    return true
  }
  const list = node.strokes
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return false
  const [item] = list.splice(from, 1)
  list.splice(to, 0, item)
  remapIndexedBindings(node, field, rangeMove(from, to))
  return true
}

/** Delete one indexed paint row, including any bindings that addressed it. */
export function removePaintRow(node: DesignNode, field: PaintRowField, index: number): boolean {
  const list = node[field]
  if (index < 0 || index >= list.length) return false
  list.splice(index, 1)
  remapIndexedBindings(node, field, at => at === index ? undefined : at > index ? at - 1 : at)
  if (field === 'fills') clearWholeTextRunColor(node)
  return true
}

export function removePaintRowById(node: DesignNode, field: PaintRowField, id: string): boolean {
  const index = node[field].findIndex(item => item.id === id)
  return index >= 0 ? removePaintRow(node, field, index) : false
}

export function duplicateEffectRow(node: DesignNode, index: number): number | null {
  const source = node.effects[index]
  if (!source || node.effects.length >= MAX_PAINT_ROWS) return null
  node.effects.splice(index + 1, 0, { ...cloneValue(source), id: uid() })
  duplicateIndexedBindings(node, 'effects', index)
  return index + 1
}

export function moveEffectRow(node: DesignNode, from: number, to: number): boolean {
  if (from === to) return false
  if (from < 0 || from >= node.effects.length || to < 0 || to >= node.effects.length) return false
  const [item] = node.effects.splice(from, 1)
  node.effects.splice(to, 0, item)
  remapIndexedBindings(node, 'effects', rangeMove(from, to))
  return true
}

export function removeEffectRow(node: DesignNode, index: number): boolean {
  if (index < 0 || index >= node.effects.length) return false
  node.effects.splice(index, 1)
  remapIndexedBindings(node, 'effects', at => at === index ? undefined : at > index ? at - 1 : at)
  return true
}

export function removeEffectRowById(node: DesignNode, id: string): boolean {
  const index = node.effects.findIndex(item => item.id === id)
  return index >= 0 ? removeEffectRow(node, index) : false
}

/** Replace the effect stack with a filtered view while moving indexed bindings
 * to the surviving rows' new indices. */
export function filterEffectRows(node: DesignNode, keep: (effect: NonNullable<DesignNode['effects'][number]>) => boolean) {
  const mapping = new Map<number, number | undefined>()
  let nextIndex = 0
  const kept = node.effects.filter((effect, index) => {
    const keepIt = keep(effect)
    mapping.set(index, keepIt ? nextIndex++ : undefined)
    return keepIt
  })
  node.effects = kept
  remapIndexedBindings(node, 'effects', at => mapping.get(at))
}
