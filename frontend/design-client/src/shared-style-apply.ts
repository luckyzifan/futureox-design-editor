import type { DesignSystem } from './design-system'
import type { DesignDocument, DesignNode } from './model'

export type SharedStyleField = 'fills' | 'strokes' | 'textStyle' | 'effects' | 'layoutGrids'
export type SharedStyleRecord = DesignSystem['styles'][string]

export function compatibleSharedStyle(field: SharedStyleField, style: SharedStyleRecord): boolean {
  if (field === 'fills') {
    return style.kind === 'paint' && (Array.isArray(style.value) && style.value.length > 0 || !style.strokes?.length)
  }
  if (field === 'strokes') {
    // Figma paint styles carry one palette and can be applied to either a fill
    // or a border. A Sketch layer style may additionally carry full strokes.
    return style.kind === 'paint' &&
      ((style.strokes?.length ?? 0) > 0 || (Array.isArray(style.value) && style.value.length > 0))
  }
  if (field === 'textStyle') return style.kind === 'text'
  if (field === 'layoutGrids') return style.kind === 'grid'
  return style.kind === 'effect'
}

/** Drop one resolved style reference inside an existing draft edit. Local
 * edits made while a Figma style is linked must detach that field in the same
 * undo step; otherwise the kernel re-applies the style and the edit appears to
 * bounce back after commit (#2622). */
export function detachSharedStyleFieldInDraft(target: DesignNode, field: SharedStyleField) {
  if (!target.styleRefs?.[field]) return false
  delete target.styleRefs[field]
  if (field === 'fills') delete target.sketchLayerStyleOverridden
  if (!Object.keys(target.styleRefs).length) delete target.styleRefs
  return true
}

function sharedStyleTargetsField(field: SharedStyleField, style: SharedStyleRecord, path: string) {
  if (field === 'fills') {
    return path.startsWith('fills.') ||
      (!!style.strokes?.length && path.startsWith('strokes.')) ||
      (!!style.effects?.length && path.startsWith('effects.'))
  }
  if (field === 'strokes') return path.startsWith('strokes.')
  if (field === 'textStyle') return path === 'fontSize' || path.startsWith('textStyle.')
  if (field === 'effects') return path.startsWith('effects.')
  return false
}

function sharedStyleClearedFields(field: SharedStyleField, style: SharedStyleRecord) {
  const fields: string[] = [field]
  if (field === 'textStyle') fields.push('fontSize')
  if (field === 'fills') {
    if (style.strokes?.length) fields.push('strokes')
    if (style.effects?.length) fields.push('effects')
  }
  return fields
}

/** Applying a shared style must remove the same field's literal instance
 * override and conflicting variable bindings. The kernel gives explicit
 * compound overrides and node bindings precedence over shared styles, so a
 * stale override otherwise makes the newly linked style appear inert. */
export function applySharedStyleInDraft(
  doc: DesignDocument,
  nodeId: string,
  field: SharedStyleField,
  styleId: string,
): boolean {
  const target = doc.nodes[nodeId]
  const style = doc.designSystem?.styles[styleId]
  if (!target || !style || !compatibleSharedStyle(field, style)) return false
  if (field === 'textStyle' && target.kind !== 'text') return false
  if (field === 'layoutGrids' && target.kind !== 'frame') return false
  const matches = (path: string) => sharedStyleTargetsField(field, style, path)
  let clearedBindings = false
  if (target.bindings) {
    const next: Record<string, string> = {}
    for (const [path, id] of Object.entries(target.bindings)) {
      if (matches(path)) clearedBindings = true
      else next[path] = id
    }
    if (clearedBindings) {
      if (Object.keys(next).length) target.bindings = next
      else delete target.bindings
    }
  }
  target.styleRefs = { ...target.styleRefs, [field]: styleId }
  if (field === 'fills') delete target.sketchLayerStyleOverridden
  if (field === 'layoutGrids') delete target.layoutGrid

  const ownerId = target.instanceOrigin?.owner ?? (target.instance && !target.instanceOrigin ? target.id : undefined)
  const key = target.instanceOrigin?.key ?? '$root'
  const owner = ownerId ? doc.nodes[ownerId] : undefined
  if (!ownerId || !owner?.instance) return true
  const overrides = { ...owner.instance.overrides }
  const existing = overrides[key]
  const nextFields: Record<string, unknown> = existing ? { ...existing } : {}
  let changed = false
  for (const name of sharedStyleClearedFields(field, style)) {
    if (Object.hasOwn(nextFields, name)) {
      delete nextFields[name]
      changed = true
    }
  }
  if (nextFields.bindings && typeof nextFields.bindings === 'object' && !Array.isArray(nextFields.bindings)) {
    const existingBindings = nextFields.bindings as Record<string, string>
    const nextBindings: Record<string, string> = {}
    let bindingChanged = false
    for (const [path, id] of Object.entries(existingBindings)) {
      if (matches(path)) bindingChanged = true
      else nextBindings[path] = id
    }
    if (bindingChanged) {
      nextFields.bindings = nextBindings
      changed = true
    }
  }
  if (clearedBindings) {
    // Suppress the master component's matching binding as well as the local one.
    nextFields.bindings = { ...(target.bindings || {}) }
    changed = true
  }
  // Keep the instance override style map in sync so transient hover previews
  // and direct drafts show the newly linked style before captureOverrides.
  nextFields.styleRefs = { ...(target.styleRefs || {}) }
  changed = true
  if (changed) {
    if (Object.keys(nextFields).length) overrides[key] = nextFields as typeof existing
    else delete overrides[key]
    doc.nodes[ownerId] = { ...owner, instance: { ...owner.instance, overrides } }
  }
  return true
}
