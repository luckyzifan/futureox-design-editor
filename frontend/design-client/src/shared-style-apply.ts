import { cloneValue } from './draft'
import type { DesignSystem } from './design-system'
import { defaultTextStyle, stroke, type DesignDocument, type DesignNode } from './model'

export type SharedStyleField = 'fills' | 'strokes' | 'textStyle' | 'effects' | 'layoutGrids'
export type SharedStyleRecord = DesignSystem['styles'][string]

/** Layout grids are authored only on frames, components and instances. */
export function supportsLayoutGridStyle(node: DesignNode) {
  return node.kind === 'frame' || !!node.component || !!node.instance
}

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

export function sharedStyleBindingsForField(field: SharedStyleField, style: SharedStyleRecord): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [path, variableId] of Object.entries(style.bindings || {})) {
    if (!variableId) continue
    if (field === 'fills') {
      if (path.startsWith('fills.') ||
          (!!style.strokes?.length && path.startsWith('strokes.')) ||
          (!!style.effects?.length && path.startsWith('effects.'))) out[path] = variableId
    } else if (field === 'strokes') {
      if (style.strokes?.length) {
        if (path.startsWith('strokes.')) out[path] = variableId
      } else if (path.startsWith('fills.')) {
        const rest = path.slice('fills.'.length)
        const dot = rest.indexOf('.')
        if (dot > 0) out[`strokes.${rest.slice(0, dot)}.paint.${rest.slice(dot + 1)}`] = variableId
      }
    } else if (field === 'effects') {
      if (path.startsWith('effects.')) out[path] = variableId
    } else if (field === 'textStyle') {
      if (path === 'opacity' || path === 'fontSize' || path.startsWith('textStyle.')) out[path] = variableId
    } else if (field === 'layoutGrids') {
      if (path.startsWith('layoutGrids.')) out[path] = variableId
    }
  }
  return out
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
  const materialized: Record<string, unknown> = {}
  let appliedStyleBindings: Record<string, string> = {}
  if (style) {
    if (field === 'fills' && style.kind === 'paint' && Array.isArray(style.value)) {
      target.fills = cloneValue(style.value)
      materialized.fills = cloneValue(target.fills)
      if (style.strokes?.length) {
        target.strokes = cloneValue(style.strokes)
        materialized.strokes = cloneValue(target.strokes)
      }
      if (style.effects?.length) {
        target.effects = cloneValue(style.effects)
        materialized.effects = cloneValue(target.effects)
      }
    } else if (field === 'strokes' && style.kind === 'paint') {
      materializePaintStyleStrokes(target, style)
      materialized.strokes = cloneValue(target.strokes)
    } else if (field === 'effects' && style.kind === 'effect' && Array.isArray(style.value)) {
      target.effects = cloneValue(style.value)
      materialized.effects = cloneValue(target.effects)
    } else if (field === 'textStyle' && style.kind === 'text' && style.value && typeof style.value === 'object') {
      const { fontSize, includeAlignment, ...rest } = cloneValue(style.value) as Record<string, unknown>
      if (includeAlignment === false) {
        delete rest.align
        delete rest.verticalAlign
      }
      if (typeof fontSize === 'number') target.fontSize = fontSize
      const existingStyle = target.textStyle ? cloneValue(target.textStyle) : defaultTextStyle()
      target.textStyle = { ...existingStyle, ...(rest as NonNullable<DesignNode['textStyle']>) }
      if (target.textStyle) materialized.textStyle = cloneValue(target.textStyle)
      if (typeof target.fontSize === 'number') materialized.fontSize = target.fontSize
    } else if (field === 'layoutGrids' && style.kind === 'grid' && Array.isArray(style.value)) {
      target.layoutGrids = cloneValue(style.value)
      delete target.layoutGrid
      materialized.layoutGrids = cloneValue(target.layoutGrids)
    }
    appliedStyleBindings = sharedStyleBindingsForField(field, style)
    if (Object.keys(appliedStyleBindings).length) {
      target.bindings = { ...appliedStyleBindings, ...(target.bindings || {}) }
      materialized.bindings = cloneValue(target.bindings)
    }
  }
  delete target.styleRefs![field]
  if (field === 'fills') delete target.sketchLayerStyleOverridden
  if (field === 'textStyle') delete target.sketchTextStyleOverridden
  if (!Object.keys(target.styleRefs!).length) delete target.styleRefs
  if (doc) {
    const ownerId = target.instanceOrigin?.owner ?? (target.instance && !target.instanceOrigin ? target.id : undefined)
    const key = target.instanceOrigin?.key ?? '$root'
    const owner = ownerId ? doc.nodes[ownerId] : undefined
    if (ownerId && owner?.instance) {
      const overrides = { ...owner.instance.overrides }
      const nextFields: Record<string, unknown> = overrides[key] ? { ...overrides[key] } : {}
      for (const [name, value] of Object.entries(materialized)) nextFields[name] = value
      if (target.styleRefs && Object.keys(target.styleRefs).length) nextFields.styleRefs = { ...target.styleRefs }
      else nextFields.styleRefs = {}
      overrides[key] = nextFields as (typeof overrides)[string]
      owner.instance = { ...owner.instance, overrides }
    }
  }
  return true
}

function resolveComponentSource(doc: DesignDocument, owner: DesignNode, key: string): DesignNode | undefined {
  const componentId = owner.instance?.componentId
  if (!componentId) return undefined
  if (key === '$root') return doc.nodes[componentId]
  const segments = key.split('/')
  let currentComponentId: string | undefined = componentId
  for (let index = 0; index < segments.length; index++) {
    const component = currentComponentId ? doc.nodes[currentComponentId] : undefined
    if (!component) return undefined
    const segment = segments[index]
    const stack = [...component.children]
    let matched: DesignNode | undefined
    while (stack.length) {
      const id = stack.pop()
      if (id === undefined) continue
      const node = doc.nodes[id]
      if (!node) continue
      if ((node.componentKey || node.id) === segment) { matched = node; break }
      if (!node.instance) for (const child of node.children) stack.push(child)
    }
    if (!matched) return undefined
    if (index === segments.length - 1) return matched
    const prefix = segments.slice(0, index + 1).join('/')
    const swapped = owner.instance?.overrides[prefix]?.swapComponent
    currentComponentId = typeof swapped === 'string' ? swapped : matched.instance?.componentId
  }
  return undefined
}

function resolveOverrideBase(doc: DesignDocument, owner: DesignNode, key: string): DesignNode | undefined {
  if (key === '$root') return owner
  for (const candidate of Object.values(doc.nodes)) {
    if (candidate.instanceOrigin?.owner === owner.id && candidate.instanceOrigin.key === key) return candidate
  }
  return resolveComponentSource(doc, owner, key)
}

function materializeStyleOverrideField(
  doc: DesignDocument,
  owner: DesignNode,
  key: string,
  fields: Record<string, unknown>,
  field: SharedStyleField,
  style: SharedStyleRecord,
) {
  const base = resolveOverrideBase(doc, owner, key)
  const put = (name: string, value: unknown) => {
    if (Object.hasOwn(fields, name)) return
    fields[name] = value
  }
  if (field === 'fills' && style.kind === 'paint' && Array.isArray(style.value)) {
    put('fills', cloneValue(style.value))
    if (style.strokes?.length) put('strokes', cloneValue(style.strokes))
    if (style.effects?.length) put('effects', cloneValue(style.effects))
  } else if (field === 'strokes' && style.kind === 'paint') {
    if (!Object.hasOwn(fields, 'strokes')) {
      if (style.strokes?.length) fields.strokes = cloneValue(style.strokes)
      else {
        const target = { strokes: base ? cloneValue(base.strokes) : [] } as DesignNode
        materializePaintStyleStrokes(target, style)
        fields.strokes = target.strokes
      }
    }
  } else if (field === 'effects' && style.kind === 'effect' && Array.isArray(style.value)) {
    put('effects', cloneValue(style.value))
  } else if (field === 'textStyle' && style.kind === 'text' && style.value && typeof style.value === 'object') {
    const { fontSize, includeAlignment, ...rest } = cloneValue(style.value) as Record<string, unknown>
    if (includeAlignment === false) {
      delete rest.align
      delete rest.verticalAlign
    }
    if (!Object.hasOwn(fields, 'textStyle')) {
      fields.textStyle = { ...(base?.textStyle ? cloneValue(base.textStyle) : {}), ...rest }
    }
    if (typeof fontSize === 'number') put('fontSize', fontSize)
  } else if (field === 'layoutGrids' && style.kind === 'grid' && Array.isArray(style.value)) {
    put('layoutGrids', cloneValue(style.value))
  }
  const styleBindings = sharedStyleBindingsForField(field, style)
  if (Object.keys(styleBindings).length) {
    const existing = fields.bindings && typeof fields.bindings === 'object' && !Array.isArray(fields.bindings)
      ? fields.bindings as Record<string, string> : {}
    fields.bindings = { ...styleBindings, ...existing }
  }
}

/** Delete one shared style atomically, materialising every direct and
 * instance-override reference before removing the style definition.
 * Unmodified component instances inherit the detached master values rather
 * than receiving frozen literal overrides. */
export function deleteSharedStyleInDraft(doc: DesignDocument, styleId: string): boolean {
  const system = doc.designSystem
  const style = system?.styles[styleId]
  if (!system || !style) return false
  const fields: SharedStyleField[] = ['fills', 'strokes', 'textStyle', 'effects', 'layoutGrids']
  for (const candidate of Object.values(doc.nodes)) {
    if (candidate.instanceOrigin || candidate.instance || !candidate.styleRefs) continue
    for (const field of fields) {
      if (candidate.styleRefs?.[field] === styleId) detachSharedStyleFieldInDraft(candidate, field, doc)
    }
  }
  for (const candidate of Object.values(doc.nodes)) {
    if ((candidate.instanceOrigin || candidate.instance) && candidate.styleRefs) {
      for (const field of fields) {
        if (candidate.styleRefs?.[field] === styleId) {
          delete candidate.styleRefs[field]
          if (field === 'fills') delete candidate.sketchLayerStyleOverridden
          if (field === 'textStyle') delete candidate.sketchTextStyleOverridden
        }
      }
      if (!Object.keys(candidate.styleRefs).length) delete candidate.styleRefs
    }
    const overrides = candidate.instance?.overrides
    if (!overrides) continue
    for (const [key, fieldsValue] of Object.entries(overrides)) {
      if (!fieldsValue || typeof fieldsValue !== 'object') continue
      const overrideFields = fieldsValue as Record<string, unknown>
      const refs = overrideFields.styleRefs
      if (!refs || typeof refs !== 'object' || Array.isArray(refs)) continue
      let removed = false
      for (const field of fields) {
        if ((refs as Record<string, string>)[field] === styleId) {
          materializeStyleOverrideField(doc, candidate, key, overrideFields, field, style)
          delete (refs as Record<string, string>)[field]
          if (field === 'fills') delete overrideFields.sketchLayerStyleOverridden
          if (field === 'textStyle') delete overrideFields.sketchTextStyleOverridden
          removed = true
        }
      }
      if (removed && !Object.keys(refs).length) {
        const master = resolveComponentSource(doc, candidate, key)
        if (!master?.styleRefs || !Object.keys(master.styleRefs).length) delete overrideFields.styleRefs
      }
      if (!Object.keys(overrideFields).length) delete overrides[key]
    }
  }
  delete system.styles[styleId]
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
  if (field === 'layoutGrids') return path.startsWith('layoutGrids.')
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
  if (field === 'layoutGrids' && !supportsLayoutGridStyle(target)) return false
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
  if (field === 'textStyle') delete target.sketchTextStyleOverridden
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
