import type { DesignNode, Paint, Stroke, Effect } from './model'
import { clearWholeTextRunColor } from './text'
export type StyleField = 'fills' | 'strokes' | 'effects'
export type StyleItem = Paint | Stroke | Effect
export type StyleSlot = { index: number; kind: string; ids: string[] }
export const styleKind = (field: StyleField, item: StyleItem) => field === 'strokes' ? (item as Stroke).paint.kind : (item as Paint | Effect).kind
export function styleSlots(nodes: DesignNode[], field: StyleField, skip?: (item: StyleItem) => boolean): StyleSlot[] {
  const slots = new Map<string, StyleSlot>()
  for (const node of nodes) node[field].forEach((item, index) => {
    // #5838: internal placeholders (Sketch container tints) form no slot so
    // multi-selection editing cannot reach them through the fills list.
    if (skip?.(item)) return
    const kind = styleKind(field, item), key = `${index}:${kind}`
    if (!slots.has(key)) slots.set(key, { index, kind, ids: [] })
    slots.get(key)!.ids.push(node.id)
  })
  return [...slots.values()].sort((a, b) => a.index - b.index || a.kind.localeCompare(b.kind))
}
export function editStyleSlot(node: DesignNode, field: StyleField, slot: StyleSlot, edit: (item: StyleItem) => void) {
  const item = node[field][slot.index]
  if (slot.ids.includes(node.id) && item && styleKind(field, item) === slot.kind) edit(item)
}
export function styleValue(item: StyleItem, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined, item)
}
export function setStyleValue(item: StyleItem, path: string, value: unknown) {
  const keys = path.split('.'), last = keys.pop()!
  const parent = keys.length ? styleValue(item, keys.join('.')) : item
  if (!parent || typeof parent !== 'object') return false
  ;(parent as Record<string, unknown>)[last] = value
  return true
}

const TEXT_RUN_COLOR_BINDING_RE = /^textRuns\.\d+\.color$/

export function hasClearableStyleStack(node: DesignNode | undefined, stack: StyleField): boolean {
  if (!node) return false
  if (node[stack].length > 0 || node.styleRefs?.[stack] !== undefined) return true
  if (stack === 'fills' && node.kind === 'text') {
    return (
      !!node.textRuns?.some(run => run.color !== undefined) ||
      Object.keys(node.bindings ?? {}).some(path => TEXT_RUN_COLOR_BINDING_RE.test(path))
    )
  }
  return false
}

export function clearStyleStack(node: DesignNode, stack: StyleField) {
  node[stack] = []
  if (stack === 'fills') {
    clearWholeTextRunColor(node)
    delete node.sketchLayerStyleOverridden
  }
  if (stack === 'strokes') {
    delete node.strokeWeights
  }
  if (node.styleRefs && Object.hasOwn(node.styleRefs, stack)) {
    delete node.styleRefs[stack]
    if (!Object.keys(node.styleRefs).length) delete node.styleRefs
  }
  if (!node.bindings) return
  for (const path of Object.keys(node.bindings)) {
    if (
      path === stack ||
      path.startsWith(stack + '.') ||
      (stack === 'fills' && TEXT_RUN_COLOR_BINDING_RE.test(path)) ||
      (stack === 'strokes' && (path === 'strokeWeights' || path.startsWith('strokeWeights.')))
    ) {
      delete node.bindings[path]
    }
  }
  if (!Object.keys(node.bindings).length) delete node.bindings
}
