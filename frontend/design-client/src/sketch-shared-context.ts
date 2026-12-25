import { emptySystem } from './design-system'
import { cloneValue } from './draft'
import { blendModes, type Blend, type DesignDocument, type DesignNode } from './model'
import { clamp } from './shared/format-helpers'
import { clearSketchStyleBindings } from './sketch-style-variable-bindings'

export type SharedStyleContext = {
  opacity: number
  blend: Blend
}

export const DEFAULT_SHARED_STYLE_CONTEXT: SharedStyleContext = {
  opacity: 1,
  blend: 'normal',
}

const VALID_BLENDS: ReadonlySet<string> = new Set(blendModes)

export function validSharedStyleContext(value: unknown): value is SharedStyleContext {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as { opacity?: unknown; blend?: unknown }
  return (
    typeof record.opacity === 'number' &&
    Number.isFinite(record.opacity) &&
    record.opacity >= 0 &&
    record.opacity <= 1 &&
    typeof record.blend === 'string' &&
    VALID_BLENDS.has(record.blend)
  )
}

export function captureSharedContext(node: DesignNode): SharedStyleContext {
  const opacity = Number.isFinite(node.opacity) ? clamp(node.opacity, 0, 1) : 1
  const blend: Blend = node.blend === 'pass-through' || !VALID_BLENDS.has(node.blend)
    ? 'normal'
    : (node.blend as Blend)
  return { opacity, blend }
}

export function readSharedStyleContext(doc: DesignDocument, styleId: string): SharedStyleContext | undefined {
  const table = doc.designSystem?.sketchContainers?.sharedStyleContext as Record<string, unknown> | undefined
  const raw = table?.[styleId]
  return validSharedStyleContext(raw) ? raw : undefined
}

export function writeSharedStyleContext(
  doc: DesignDocument,
  styleId: string,
  context: SharedStyleContext | undefined,
): void {
  if (!context) {
    deleteSharedStyleContext(doc, styleId)
    return
  }
  if (!validSharedStyleContext(context)) return
  const system = (doc.designSystem ??= emptySystem())
  const containers = (system.sketchContainers ??= {})
  const table = (containers.sharedStyleContext ??= {}) as Record<string, SharedStyleContext>
  table[styleId] = cloneValue(context)
}

export function cloneSharedStyleContext(doc: DesignDocument, fromId: string, toId: string): void {
  const existing = readSharedStyleContext(doc, fromId)
  if (existing) writeSharedStyleContext(doc, toId, existing)
}

export function deleteSharedStyleContext(doc: DesignDocument, styleId: string): void {
  const containers = doc.designSystem?.sketchContainers
  if (!containers) return
  const table = containers.sharedStyleContext as Record<string, unknown> | undefined
  if (table && Object.hasOwn(table, styleId)) {
    delete table[styleId]
    if (!Object.keys(table).length) delete containers.sharedStyleContext
  }
}

export function applySharedContext(node: DesignNode, context: SharedStyleContext | undefined): void {
  if (!context || !validSharedStyleContext(context)) return
  clearSketchStyleBindings(node, ['opacity'])
  node.opacity = context.opacity
  node.blend = context.blend
}
