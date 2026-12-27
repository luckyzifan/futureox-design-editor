import { cloneValue } from './draft'
import { validColor } from './color'
import type { DesignSystem } from './design-system'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { defaultTextStyle, paint, stroke, type DesignDocument, type DesignNode } from './model'
import { clearNodeBindingsMatching } from './node-binding-cleanup'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'

export type SharedStyleField = 'fills' | 'strokes' | 'textStyle' | 'effects' | 'layoutGrids'
export type SharedStyleRecord = DesignSystem['styles'][string]

/** Legal authored TextStyle keys that a shared text style may materialize.
 * `wrap` is intentionally excluded (box wrapping is layer-owned, matching
 * Rust `design_system.rs`), and Sketch wrapper metadata (`fontSize`, `color`,
 * `includeColor`, `includeAlignment`, `underline`, `strikethrough`) is never
 * copied into `node.textStyle`. */
const SHARED_TEXT_STYLE_FIELDS: ReadonlySet<string> = new Set([
  'verticalAlign',
  'textCase',
  'paragraphSpacing',
  'paragraphIndent',
  'list',
  'listLevel',
  'listStartOffset',
  'isFirstLineOfList',
  'checklistChecked',
  'listSpacing',
  'listStart',
  'listPrefix',
  'listSuffix',
  'listBullet',
  'listNumberStyle',
  'fontId',
  'fallbacks',
  'weight',
  'italic',
  'lineHeight',
  'lineHeightPixels',
  'lineBoxBaseline',
  'lineHeightAuto',
  'letterSpacing',
  'wrapStyle',
  'truncation',
  'maxLines',
  'align',
  'direction',
  'features',
  'variations',
  'writingMode',
  'leadingTrim',
  'hangingPunctuation',
  'hangingList',
])

const SKETCH_LOCAL_BASELINES: ReadonlySet<string> = new Set([
  'nearest-point',
  'sketch-font-leading',
  'sketch-fixed-advance',
])

function extractSharedTextStylePatch(
  styleValue: Record<string, unknown>,
  existingStyle: Partial<NonNullable<DesignNode['textStyle']>> | undefined,
  styleId?: string,
  doc?: DesignDocument,
): {
  textStyle: Record<string, unknown>
  fontSize?: number
  color?: string
  clearLineHeightPixels: boolean
} {
  const raw = cloneValue(styleValue)
  const includeAlignment = raw.includeAlignment !== false
  const includeColor = raw.includeColor !== false
  const fontSize =
    typeof raw.fontSize === 'number' && Number.isFinite(raw.fontSize) && raw.fontSize > 0 && raw.fontSize <= 1e7
      ? raw.fontSize
      : undefined
  const color = includeColor && typeof raw.color === 'string' && raw.color && validColor(raw.color, true)
    ? raw.color
    : undefined
  const hasSketchFidelity = Boolean(
    styleId &&
    (doc?.designSystem?.sketchContainers?.sharedStyleFidelity as Record<string, unknown> | undefined)?.[styleId],
  )
  const sketchLocalBaseline =
    typeof existingStyle?.lineBoxBaseline === 'string' &&
    SKETCH_LOCAL_BASELINES.has(existingStyle.lineBoxBaseline)
  const textStyle: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || !SHARED_TEXT_STYLE_FIELDS.has(key)) continue
    if (!includeAlignment && (key === 'align' || key === 'verticalAlign')) continue
    if ((key === 'wrapStyle' || key === 'truncation' || key === 'lineBoxBaseline') && value === '') continue
    if (key === 'lineBoxBaseline' && (hasSketchFidelity || sketchLocalBaseline)) continue
    if (
      key === 'lineHeightAuto' &&
      (hasSketchFidelity || sketchLocalBaseline) &&
      value !== false &&
      raw.lineHeightPixels === undefined
    ) continue
    textStyle[key] = value
  }
  const clearLineHeightPixels = raw.lineHeightPixels === undefined && raw.lineHeight !== undefined
  return { textStyle, fontSize, color, clearLineHeightPixels }
}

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
    return style.kind === 'paint' && Array.isArray(style.value) && (style.value.length > 0 || !style.strokes?.length)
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
  const locallyOverridden =
    (field === 'fills' && target.sketchLayerStyleOverridden === true) ||
    (field === 'textStyle' && target.sketchTextStyleOverridden === true)
  const materialized: Record<string, unknown> = {}
  let appliedStyleBindings: Record<string, string> = {}
  let bindingsCleared = false
  if (style && !locallyOverridden) {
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
      const existingStyle = target.textStyle ? cloneValue(target.textStyle) : defaultTextStyle()
      const patch = extractSharedTextStylePatch(style.value as Record<string, unknown>, existingStyle, styleId, doc)
      if (patch.fontSize !== undefined) target.fontSize = patch.fontSize
      const merged = {
        ...existingStyle,
        ...(patch.textStyle as Partial<NonNullable<DesignNode['textStyle']>>),
      } as NonNullable<DesignNode['textStyle']>
      if (patch.clearLineHeightPixels) delete merged.lineHeightPixels
      target.textStyle = merged
      if (patch.color && !target.styleRefs?.fills) {
        target.fills = [paint(patch.color), ...target.fills.slice(1)]
        materialized.fills = cloneValue(target.fills)
        if (clearNodeBindingsMatching(target, path => path === 'fills.0' || path.startsWith('fills.0.'))) {
          bindingsCleared = true
        }
      }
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
    } else if (bindingsCleared) {
      materialized.bindings = target.bindings ? cloneValue(target.bindings) : {}
    }
  } else if (doc && locallyOverridden) {
    // Sketch overridden layers already hold their effective visual state
    // locally; never overwrite them with the shared style definition, and
    // preserve them as literal instance overrides when detaching an instance.
    const ownerId = target.instanceOrigin?.owner ?? (target.instance && !target.instanceOrigin ? target.id : undefined)
    if (ownerId && doc.nodes[ownerId]?.instance) {
      if (field === 'fills') {
        materialized.fills = target.fills.map(item => cloneValue(item))
        if (style?.strokes?.length) materialized.strokes = target.strokes.map(item => cloneValue(item))
        if (style?.effects?.length) materialized.effects = target.effects.map(item => cloneValue(item))
      } else if (field === 'textStyle') {
        if (target.textStyle) {
          materialized.textStyle = Object.fromEntries(
            Object.entries(target.textStyle).map(([k, v]) => [k, cloneValue(v)]),
          )
        }
        if (typeof target.fontSize === 'number') materialized.fontSize = target.fontSize
        if (!target.styleRefs?.fills) materialized.fills = target.fills.map(item => cloneValue(item))
      }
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
      if (field === 'fills') delete nextFields.sketchLayerStyleOverridden
      if (field === 'textStyle') delete nextFields.sketchTextStyleOverridden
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
  styleId?: string,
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
    const baseStyle = base?.textStyle ? cloneValue(base.textStyle) : undefined
    const patch = extractSharedTextStylePatch(style.value as Record<string, unknown>, baseStyle, styleId, doc)
    if (!Object.hasOwn(fields, 'textStyle')) {
      const merged: Record<string, unknown> = { ...(baseStyle ?? {}), ...patch.textStyle }
      if (patch.clearLineHeightPixels) delete merged.lineHeightPixels
      fields.textStyle = merged
    }
    if (patch.fontSize !== undefined) put('fontSize', patch.fontSize)
    const overrideRefs = fields.styleRefs && typeof fields.styleRefs === 'object' && !Array.isArray(fields.styleRefs)
      ? fields.styleRefs as Record<string, string>
      : undefined
    if (patch.color && !overrideRefs?.fills && !base?.styleRefs?.fills && !Object.hasOwn(fields, 'fills')) {
      fields.fills = [paint(patch.color), ...(base?.fills.length ? cloneValue(base.fills.slice(1)) : [])]
      if (fields.bindings && typeof fields.bindings === 'object' && !Array.isArray(fields.bindings)) {
        const existingBindings = fields.bindings as Record<string, string>
        const nextBindings: Record<string, string> = {}
        let stripped = false
        for (const [path, id] of Object.entries(existingBindings)) {
          if (path === 'fills.0' || path.startsWith('fills.0.')) stripped = true
          else nextBindings[path] = id
        }
        if (stripped) {
          if (Object.keys(nextBindings).length) fields.bindings = nextBindings
          else delete fields.bindings
        }
      }
    }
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
  const metadata = system.sketchContainers?.nodeMetadata as
    Record<string, { styleRefs?: Record<string, string> }> | undefined
  const parents = allParents(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const isBlocked = (nodeId: string) =>
    isEffectivelyLocked(doc, nodeId, parents) || protectedNodeReason(doc, nodeId, protectedScope) !== null
  for (const candidate of Object.values(doc.nodes)) {
    if (!isBlocked(candidate.id)) continue
    if (candidate.styleRefs && fields.some(field => candidate.styleRefs?.[field] === styleId)) return false
    const overrides = candidate.instance?.overrides
    if (!overrides) continue
    for (const fieldsValue of Object.values(overrides)) {
      if (!fieldsValue || typeof fieldsValue !== 'object') continue
      const refs = (fieldsValue as Record<string, unknown>).styleRefs
      if (refs && typeof refs === 'object' && !Array.isArray(refs) &&
          fields.some(field => (refs as Record<string, string>)[field] === styleId)) {
        return false
      }
    }
  }
  const masterHadStyle = new Map<string, Set<SharedStyleField>>()
  for (const candidate of Object.values(doc.nodes)) {
    if (!candidate.component || !candidate.styleRefs) continue
    for (const field of fields) {
      if (candidate.styleRefs[field] !== styleId) continue
      let set = masterHadStyle.get(candidate.id)
      if (!set) {
        set = new Set()
        masterHadStyle.set(candidate.id, set)
      }
      set.add(field)
    }
  }
  for (const candidate of Object.values(doc.nodes)) {
    if (candidate.instanceOrigin || candidate.instance || !candidate.styleRefs) continue
    if (isBlocked(candidate.id)) continue
    for (const field of fields) {
      if (candidate.styleRefs?.[field] !== styleId) continue
      // An override owns its literals. Only migrate links still referenced
      // by the matching Sketch receipt before asset deletion clears it.
      const local = (field === 'fills' && candidate.sketchLayerStyleOverridden) ||
        (field === 'textStyle' && candidate.sketchTextStyleOverridden)
      if (local && metadata?.[candidate.id]?.styleRefs?.[field] === styleId) {
        for (const [path, variable] of Object.entries(sharedStyleBindingsForField(field, style))) {
          if (candidate.bindings?.[path] || !system.variables[variable]) continue
          let value: unknown = candidate
          for (const key of path.split('.')) {
            if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) { value = undefined; break }
            value = (value as Record<string, unknown>)[key]
          }
          if (value !== undefined) (candidate.bindings ??= {})[path] = variable
        }
      }
      detachSharedStyleFieldInDraft(candidate, field, doc)
    }
  }
  for (const candidate of Object.values(doc.nodes)) {
    if (isBlocked(candidate.id)) continue
    if ((candidate.instanceOrigin || candidate.instance) && candidate.styleRefs) {
      const rootOverride = !candidate.instanceOrigin && candidate.instance
        ? candidate.instance.overrides.$root as Record<string, unknown> | undefined
        : undefined
      const rootOverrideRefs = rootOverride?.styleRefs && typeof rootOverride.styleRefs === 'object' && !Array.isArray(rootOverride.styleRefs)
        ? rootOverride.styleRefs as Record<string, string>
        : undefined
      for (const field of fields) {
        if (candidate.styleRefs?.[field] !== styleId) continue
        const inheritedFromMaster = !candidate.instanceOrigin &&
          !!candidate.instance &&
          !!masterHadStyle.get(candidate.instance.componentId)?.has(field)
        if (!candidate.instanceOrigin && candidate.instance && rootOverrideRefs?.[field] !== styleId && !inheritedFromMaster) {
          detachSharedStyleFieldInDraft(candidate, field, doc)
          const updatedRoot = candidate.instance.overrides.$root as Record<string, unknown> | undefined
          const updatedRefs = updatedRoot?.styleRefs && typeof updatedRoot.styleRefs === 'object' && !Array.isArray(updatedRoot.styleRefs)
            ? updatedRoot.styleRefs as Record<string, string>
            : undefined
          if (updatedRoot && updatedRefs && !Object.keys(updatedRefs).length) {
            const master = resolveComponentSource(doc, candidate, '$root')
            if (!master?.styleRefs || !Object.keys(master.styleRefs).length) delete updatedRoot.styleRefs
          }
          continue
        }
        delete candidate.styleRefs[field]
        if (field === 'fills') delete candidate.sketchLayerStyleOverridden
        if (field === 'textStyle') delete candidate.sketchTextStyleOverridden
      }
      if (candidate.styleRefs && !Object.keys(candidate.styleRefs).length) delete candidate.styleRefs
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
          const overrideLocallyOverridden =
            (field === 'fills' && overrideFields.sketchLayerStyleOverridden === true) ||
            (field === 'textStyle' && overrideFields.sketchTextStyleOverridden === true)
          if (!overrideLocallyOverridden) {
            materializeStyleOverrideField(doc, candidate, key, overrideFields, field, style, styleId)
          }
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

function textStyleIncludesColor(style: SharedStyleRecord): boolean {
  if (style.kind !== 'text' || !style.value || typeof style.value !== 'object') return false
  const raw = style.value as Record<string, unknown>
  return raw.includeColor !== false && typeof raw.color === 'string' && raw.color.length > 0 && validColor(raw.color, true)
}

function sharedStyleTargetsField(
  field: SharedStyleField,
  style: SharedStyleRecord,
  path: string,
  targetHasFillStyle = false,
) {
  if (field === 'fills') {
    return path.startsWith('fills.') ||
      (!!style.strokes?.length && path.startsWith('strokes.')) ||
      (!!style.effects?.length && path.startsWith('effects.'))
  }
  if (field === 'strokes') return path.startsWith('strokes.')
  if (field === 'textStyle') {
    return path === 'opacity' || path === 'fontSize' || path.startsWith('textStyle.') ||
      (!targetHasFillStyle && textStyleIncludesColor(style) && path.startsWith('fills.'))
  }
  if (field === 'effects') return path.startsWith('effects.')
  if (field === 'layoutGrids') return path.startsWith('layoutGrids.')
  return false
}

function sharedStyleClearedFields(field: SharedStyleField, style: SharedStyleRecord, targetHasFillStyle = false) {
  const fields: string[] = [field]
  if (field === 'textStyle') {
    fields.push('fontSize')
    if (!targetHasFillStyle && textStyleIncludesColor(style)) fields.push('fills')
  }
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
  const parents = allParents(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (isEffectivelyLocked(doc, nodeId, parents) || protectedNodeReason(doc, nodeId, protectedScope) !== null) {
    return false
  }
  const ownerId = target.instanceOrigin?.owner ?? (target.instance && !target.instanceOrigin ? target.id : undefined)
  const key = target.instanceOrigin?.key ?? '$root'
  const owner = ownerId ? doc.nodes[ownerId] : undefined
  const existing = owner?.instance?.overrides[key]
  const existingRefs = existing && typeof existing === 'object' && existing.styleRefs &&
    typeof existing.styleRefs === 'object' && !Array.isArray(existing.styleRefs)
    ? existing.styleRefs as Record<string, string>
    : undefined
  const targetHasFillStyle = Boolean(target.styleRefs?.fills || existingRefs?.fills)
  const matches = (path: string) => sharedStyleTargetsField(field, style, path, targetHasFillStyle)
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

  if (!ownerId || !owner?.instance) return true
  const overrides = { ...owner.instance.overrides }
  const nextFields: Record<string, unknown> = existing ? { ...existing } : {}
  let changed = false
  for (const name of sharedStyleClearedFields(field, style, targetHasFillStyle)) {
    if (Object.hasOwn(nextFields, name)) {
      delete nextFields[name]
      changed = true
    }
  }
  if (field === 'fills' && Object.hasOwn(nextFields, 'sketchLayerStyleOverridden')) {
    delete nextFields.sketchLayerStyleOverridden
    changed = true
  }
  if (field === 'textStyle' && Object.hasOwn(nextFields, 'sketchTextStyleOverridden')) {
    delete nextFields.sketchTextStyleOverridden
    changed = true
  }
  let preservedOverrideBindings: Record<string, string> | undefined
  if (nextFields.bindings && typeof nextFields.bindings === 'object' && !Array.isArray(nextFields.bindings)) {
    const existingBindings = nextFields.bindings as Record<string, string>
    const nextBindings: Record<string, string> = {}
    let bindingChanged = false
    for (const [path, id] of Object.entries(existingBindings)) {
      if (matches(path)) bindingChanged = true
      else nextBindings[path] = id
    }
    preservedOverrideBindings = nextBindings
    if (bindingChanged) {
      nextFields.bindings = nextBindings
      changed = true
    }
  }
  if (clearedBindings) {
    // Suppress the master component's matching binding while preserving any
    // unrelated override bindings kept from `existing.bindings`.
    nextFields.bindings = { ...(target.bindings || {}), ...(preservedOverrideBindings || {}) }
    changed = true
  }
  // Keep the instance override style map in sync so transient hover previews
  // and direct drafts show the newly linked style before captureOverrides.
  nextFields.styleRefs = { ...(target.styleRefs || {}) }
  changed = true
  if (changed) {
    if (Object.keys(nextFields).length) overrides[key] = nextFields as (typeof overrides)[string]
    else delete overrides[key]
    doc.nodes[ownerId] = { ...owner, instance: { ...owner.instance, overrides } }
  }
  return true
}
