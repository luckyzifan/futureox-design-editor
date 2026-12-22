import { cloneValue } from './draft'
import type { DesignSystem } from './design-system'
import { stroke, type DesignDocument, type DesignNode } from './model'
import { applySharedCorners } from './sketch-shared-corners'
import { readSharedStyleFade } from './sketch-shared-fade'

export type SharedStyleField = 'fills' | 'strokes' | 'textStyle' | 'effects' | 'layoutGrids'
export type SharedStyleRecord = DesignSystem['styles'][string]

/** Materialize the resolved stroke payload of a paint style onto a node.
 * Full Sketch layer styles own their complete stroke geometry; Figma
 * paint-only styles replace stroke paints while preserving local geometry. */
export function materializePaintStyleStrokes(target: DesignNode, style: SharedStyleRecord) {
  if (style.kind !== 'paint') return false
  if (style.strokes?.length) {
    target.strokes = cloneValue(style.strokes)
    return true
  }
  if (!Array.isArray(style.value)) return false
  const paints = style.value as DesignNode['strokes'][number]['paint'][]
  target.strokes = paints.map((paint, index) => {
    const existing = target.strokes[index]
    return existing
      ? { ...existing, paint: cloneValue(paint) }
      : { ...stroke('#000000', 1), paint: cloneValue(paint) }
  })
  return true
}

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
 * bounce back after commit (#2622). When `doc` is supplied and `target` belongs
 * to a component instance, preserve its resolved value as a literal instance
 * override so detaching or deleting a shared style never snaps back to master. */
export function detachSharedStyleFieldInDraft(target: DesignNode, field: SharedStyleField, doc?: DesignDocument) {
  const styleId = target.styleRefs?.[field]
  if (!styleId) return false
  const style = doc?.designSystem?.styles[styleId]
  if (style) {
    if (field === 'fills' && style.kind === 'paint' && Array.isArray(style.value)) {
      target.fills = cloneValue(style.value)
    } else if (field === 'strokes' && style.kind === 'paint') {
      materializePaintStyleStrokes(target, style)
    } else if (field === 'effects' && style.kind === 'effect' && Array.isArray(style.value)) {
      target.effects = cloneValue(style.value)
    } else if (field === 'textStyle' && style.kind === 'text' && style.value && typeof style.value === 'object') {
      const { fontSize, includeAlignment: _ia, ...rest } = style.value as Record<string, unknown>
      if (typeof fontSize === 'number') target.fontSize = fontSize
      target.textStyle = { ...target.textStyle, ...(cloneValue(rest) as NonNullable<DesignNode['textStyle']>) }
    } else if (field === 'layoutGrids' && style.kind === 'grid' && Array.isArray(style.value)) {
      target.layoutGrids = cloneValue(style.value)
    }
  }
  delete target.styleRefs![field]
  if (field === 'fills') delete target.sketchLayerStyleOverridden
  if (!Object.keys(target.styleRefs!).length) delete target.styleRefs
  if (doc) {
    const ownerId = target.instanceOrigin?.owner ?? (target.instance && !target.instanceOrigin ? target.id : undefined)
    const key = target.instanceOrigin?.key ?? '$root'
    const owner = ownerId ? doc.nodes[ownerId] : undefined
    if (ownerId && owner?.instance) {
      const overrides = { ...owner.instance.overrides }
      const nextFields: Record<string, unknown> = overrides[key] ? { ...overrides[key] } : {}
      if (field === 'fills') nextFields.fills = cloneValue(target.fills)
      else if (field === 'strokes') nextFields.strokes = cloneValue(target.strokes)
      else if (field === 'effects') nextFields.effects = cloneValue(target.effects)
      else if (field === 'textStyle') {
        if (target.textStyle) nextFields.textStyle = cloneValue(target.textStyle)
        nextFields.fontSize = target.fontSize
      } else if (field === 'layoutGrids' && target.layoutGrids) {
        nextFields.layoutGrids = cloneValue(target.layoutGrids)
      }
      if (target.styleRefs && Object.keys(target.styleRefs).length) nextFields.styleRefs = { ...target.styleRefs }
      else nextFields.styleRefs = {}
      overrides[key] = nextFields as (typeof overrides)[string]
      doc.nodes[ownerId] = { ...owner, instance: { ...owner.instance, overrides } }
    }
  }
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
    fields.push('sketchLayerStyleOverridden', 'sketchFade')
    if (style.strokes?.length) fields.push('strokes')
    if (style.effects?.length) fields.push('effects')
    if (style.sketchCorners?.enabled) {
      fields.push('radii', 'smoothing', 'autoCorners', 'cornerStyle', 'cornerStyles')
    }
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
  if (field === 'fills') {
    delete target.sketchLayerStyleOverridden
    applySharedCorners(target, style.sketchCorners)
    const sharedFade = readSharedStyleFade(doc, styleId)
    if (sharedFade) {
      target.sketchFade = cloneValue(sharedFade)
      if (doc.schemaVersion < 38) doc.schemaVersion = 38
    } else {
      delete target.sketchFade
    }
  }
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
