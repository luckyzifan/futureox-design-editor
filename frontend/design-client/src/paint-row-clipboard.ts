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

/** Paint/stroke bindings are index-addressed. Deleting or moving a row must
 * move the binding with that row instead of silently retargeting its peer
 * (`fills.0.color` would otherwise become the color of the next fill). */
function remapPaintBindings(node: DesignNode, field: PaintRowField, index: (at: number) => number | undefined) {
  if (!node.bindings) return
  const prefix = `${field}.`
  const next: Record<string, string> = {}
  let changed = false
  for (const [path, id] of Object.entries(node.bindings)) {
    if (!path.startsWith(prefix)) {
      next[path] = id
      continue
    }
    const rest = path.slice(prefix.length)
    const dot = rest.indexOf('.')
    const raw = dot < 0 ? rest : rest.slice(0, dot)
    const at = Number(raw)
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(at)) {
      next[path] = id
      continue
    }
    const target = index(at)
    if (target === undefined) continue
    const suffix = dot < 0 ? '' : rest.slice(dot)
    next[`${prefix}${target}${suffix}`] = id
    if (target !== at) changed = true
  }
  if (!changed && Object.keys(next).length === Object.keys(node.bindings).length) return
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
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
    clearWholeTextRunColor(node)
    return index + 1
  }
  const source = node.strokes[index]
  if (!source || node.strokes.length >= MAX_PAINT_ROWS) return null
  node.strokes.splice(index + 1, 0, freshStroke(source))
  return index + 1
}

export function movePaintRow(node: DesignNode, field: PaintRowField, from: number, to: number): boolean {
  if (from === to) return false
  if (field === 'fills') {
    const list = node.fills
    if (from < 0 || from >= list.length || to < 0 || to >= list.length) return false
    const [item] = list.splice(from, 1)
    list.splice(to, 0, item)
    remapPaintBindings(node, field, at => at === from ? to : at === to ? from : at)
    clearWholeTextRunColor(node)
    return true
  }
  const list = node.strokes
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return false
  const [item] = list.splice(from, 1)
  list.splice(to, 0, item)
  remapPaintBindings(node, field, at => at === from ? to : at === to ? from : at)
  return true
}

/** Delete one indexed paint row, including any bindings that addressed it. */
export function removePaintRow(node: DesignNode, field: PaintRowField, index: number): boolean {
  const list = node[field]
  if (index < 0 || index >= list.length) return false
  list.splice(index, 1)
  remapPaintBindings(node, field, at => at === index ? undefined : at > index ? at - 1 : at)
  if (field === 'fills') clearWholeTextRunColor(node)
  return true
}

export function removePaintRowById(node: DesignNode, field: PaintRowField, id: string): boolean {
  const index = node[field].findIndex(item => item.id === id)
  return index >= 0 ? removePaintRow(node, field, index) : false
}