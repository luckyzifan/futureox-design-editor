import { cloneValue } from './draft'
import { uid, type DesignNode, type Paint, type Stroke } from './model'
import { clearWholeTextRunColor } from './text'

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

function freshPaint(source: Paint): Paint {
  return { ...cloneValue(source), id: uid() }
}

function freshStroke(source: Stroke): Stroke {
  const copiedStroke = cloneValue(source)
  return { ...copiedStroke, id: uid(), paint: { ...copiedStroke.paint, id: uid() } }
}

/** Append the copied paint/stroke as one authored change. Returns the new index. */
export function appendCopiedPaintRow(node: DesignNode, field: PaintRowField): number | null {
  if (!copied || copied.field !== field) return null
  if (field === 'fills') {
    if (node.fills.length >= MAX_PAINT_ROWS) return null
    node.fills.push(freshPaint(copied.value as Paint))
    clearWholeTextRunColor(node)
    return node.fills.length - 1
  }
  if (node.strokes.length >= MAX_PAINT_ROWS) return null
  node.strokes.push(freshStroke(copied.value as Stroke))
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
    clearWholeTextRunColor(node)
    return true
  }
  const list = node.strokes
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return false
  const [item] = list.splice(from, 1)
  list.splice(to, 0, item)
  return true
}

export function removePaintRowById(node: DesignNode, field: PaintRowField, id: string): boolean {
  if (field === 'fills') {
    const index = node.fills.findIndex(item => item.id === id)
    if (index < 0) return false
    node.fills.splice(index, 1)
    clearWholeTextRunColor(node)
    return true
  }
  const index = node.strokes.findIndex(item => item.id === id)
  if (index < 0) return false
  node.strokes.splice(index, 1)
  return true
}