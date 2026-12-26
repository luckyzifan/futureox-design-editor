import { cloneValue, isRecordDraft, recordValue } from '../draft'
import { base64ToBytes } from '../shared/encoding'
import * as ComponentSlots from '../component-slots'
/** Local document design-system automation. No network, renderer, or editor state. */
import * as Components from '../components'
import {
  emptySystem, isMotionVariable, isSketchLayoutReceiptBinding, MOTION_VARIABLE_SCHEMA, setEffectiveNodeVariableMode, setVariableMode, variableValue,
  type DesignSystem, type VariableValue,
} from '../design-system'
import {
  container, defaultTextStyle, INDIVIDUAL_STROKE_SCHEMA, node, supportsIndividualStrokes, uid, validateDocument,
  type ComponentProperty, type DesignDocument, type DesignNode,
} from '../model'
import { validColor } from '../color'
import {
  bindingKindsForProperty, prototypeVariableModeReferences, remapVariableModeReferences,
  setVariableCodeSyntax, setVariableDescription, setVariableScopes,
  validVariableCode, validVariableDescription, variableKinds,
} from '../variable-editing'
import { isPrototypeEasing } from '../prototype'
import { allActions } from '../prototype-logic'
import { allParents } from '../geometry'
import { unmatchedSourceFonts } from '../font-matching'
import { applyWholeTextStyle } from '../text'
import { materializePaintStyleStrokes } from '../shared-style-apply'
import {
  componentPropertyVariableError,
  parseComponentPropertyVariableAlias,
  type ComponentPropertyVariableAlias,
} from '../component-property-variables'
import { font_faces_json } from '../generated/design-kernel/design_kernel'
import { AutomationError, type AutomationContext, type AutomationExtension } from './types'
import { utf8ByteLength } from '../shared/encoding'
import { resourceLimits } from '../resource-budget'
import { variableModeLimit } from '../variable-limits'
import { VARIANT_BINDING_PREFIX, variantBindingAxis } from '../variant-binding-paths'
import { formatVariantName, parseVariantName, syncVariantNameFromProperties, validVariantAxisName, validVariantMap, validVariantValue } from '../variant-names'
import { bindVariantAxisVariable, unbindVariantAxisVariable } from '../variant-bindings'
import { isLocalSketchColorVariable, SKETCH_COLORS_COLLECTION, syncSketchSwatchTables } from '../sketch-swatch'
import { assertEditableNode, assertEditablePage } from './edit-guards'

type Params = Record<string, unknown>
type Variable = DesignSystem['variables'][string]
type Style = DesignSystem['styles'][string]
const forbidden = new Set(['__proto__', 'constructor', 'prototype'])
function unwrapDraft(value: unknown, seen = new WeakMap<object, unknown>()): unknown {
  if (!value || typeof value !== 'object') return value
  if (isRecordDraft(value)) return recordValue(value)
  if (seen.has(value)) return seen.get(value)
  if (Array.isArray(value)) {
    const out: unknown[] = []
    seen.set(value, out)
    for (let i = 0; i < value.length; i++) out[i] = unwrapDraft(value[i], seen)
    return out
  }
  const proto = Object.getPrototypeOf(value)
  if (proto === Object.prototype || proto === null) {
    const out: Record<string, unknown> = proto === null ? Object.create(null) : {}
    seen.set(value, out)
    for (const field of Object.keys(value)) out[field] = unwrapDraft((value as Record<string, unknown>)[field], seen)
    return out
  }
  return value
}
const copy = <T>(value: T): T => {
  try { return cloneValue(value) }
  catch { return cloneValue(unwrapDraft(value)) as T }
}
function object(value: unknown, label: string): Params {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`)
  for (const key of Object.keys(value)) if (forbidden.has(key)) throw new Error(`Unsafe key: ${key}`)
  return value as Params
}
function key(value: unknown, label = 'id', max = 4096): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || forbidden.has(value) || /[\u0000-\u001f\u007f]/.test(value))
    throw new Error(`Invalid ${label}`)
  return value
}
function number(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e7) throw new Error(`Invalid ${label}`)
  return value
}
function record(value: unknown, label: string): Record<string, string> {
  return Object.fromEntries(Object.entries(object(value, label)).map(([k, v]) => [key(k, label), key(v, label)]))
}
function strings(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 20000) throw new Error(`Invalid ${label}`)
  const result = value.map(v => key(v, label))
  if (new Set(result).size !== result.length) throw new Error(`${label} contains duplicate IDs`)
  return result
}
function requiredNode(d: DesignDocument, value: unknown): DesignNode {
  const id = key(value, 'nodeId'), n = Object.hasOwn(d.nodes, id) && d.nodes[id]
  if (!n) throw new Error(`Unknown node: ${id}`)
  return n
}
function component(d: DesignDocument, value: unknown): DesignNode {
  const n = requiredNode(d, value)
  if (!n.component) throw new Error(`Node is not a main component: ${n.id}`)
  return n
}
function instance(d: DesignDocument, value: unknown): DesignNode {
  const n = requiredNode(d, value)
  if (!n.instance) throw new Error(`Node is not an instance: ${n.id}`)
  return n
}
/** Structural edits follow core node-edit locks. Explicit property-panel edits
 * (overrides, properties, typography, bindings) retain their existing semantics. */
function assertStructureUnlocked(d: DesignDocument, id: string, allowLockedIds?: ReadonlySet<string>) {
  const parents = allParents(d), seen = new Set<string>()
  let current: string | undefined = id
  while (current && d.nodes[current]) {
    if (seen.has(current)) throw new Error('Cyclic layer ancestry')
    seen.add(current)
    if (d.nodes[current].locked && !allowLockedIds?.has(current))
      throw new AutomationError('locked_node', `Node ${current} is locked`)
    current = parents.get(current)
  }
}
function prototypeUsesVariable(d: DesignDocument, id: string) {
  return Object.values(d.prototype?.interactions || {}).some(events => events.some(event =>
    event.condition?.variable === id || allActions([...event.actions, ...(event.endActions ?? [])]).some(a =>
      [a.targetVariable, a.targetVariableData?.id, a.transitionDurationVar, a.transitionEasingVar, a.kind === 'set-variable' ? a.target : undefined].includes(id)),
  ))
}
function prototypeUsesMode(d: DesignDocument, collectionId: string, mode: string) {
  return prototypeVariableModeReferences(d, collectionId, mode).length > 0
}

function system(d: DesignDocument): DesignSystem {
  d.schemaVersion = Math.max(4, d.schemaVersion) as DesignDocument['schemaVersion']
  return d.designSystem ??= emptySystem()
}
function resource<T>(resources: Record<string, T> | undefined, value: unknown, label: string): T {
  const id = key(value, `${label}Id`)
  if (!resources || !Object.hasOwn(resources, id)) throw new Error(`Unknown ${label}: ${id}`)
  return resources[id]
}
function newId(resources: object, value?: unknown): string {
  const id = value === undefined ? uid() : key(value)
  if (Object.hasOwn(resources, id)) throw new Error(`ID already exists: ${id}`)
  return id
}
function page(d: DesignDocument, p: Params, context: AutomationContext): string {
  const id = key(p.pageId ?? context.pageId, 'pageId')
  if (!d.pages.some(page => page.id === id)) throw new Error(`Unknown page: ${id}`)
  return id
}
function pageOf(d: DesignDocument, id: string): string {
  const parents = allParents(d)
  while (parents.has(id)) id = parents.get(id)!
  if (!d.pages.some(p => p.id === id)) throw new Error('Node does not belong to a page')
  return id
}
function created(context: AutomationContext, id: string) { context.createdIds.push(id); return { id } }
function propertyValue(d: DesignDocument, property: ComponentProperty, value: unknown): string | boolean {
  if (property.kind === 'boolean') {
    if (typeof value !== 'boolean') throw new Error('Boolean component property requires a boolean')
  } else if (property.kind === 'text') {
    if (typeof value !== 'string' || value.length > 100000) throw new Error('Text component property requires a string')
  } else if (property.kind === 'instance-swap') component(d, value)
  else throw new Error('Unknown component property kind')
  return value as string | boolean
}
function bindings(n: DesignNode) {
  return [n, ...Object.values(n.instance?.overrides || {})] as Array<{
    bindings?: Record<string, string>; styleRefs?: Record<string, string>; variableModes?: Record<string, string>
  }>
}
function variableKindForPath(path: string): Variable['kind'] {
  return bindingKindsForProperty(path)[0]
}
function variableMatchesPath(path: string, kind: Variable['kind']) {
  return bindingKindsForProperty(path).includes(kind)
}
const styleKinds = ['paint', 'text', 'effect', 'grid'] as const
const styleFields = { fills: 'paint', strokes: 'paint', textStyle: 'text', effects: 'effect', layoutGrids: 'grid' } as const
const styleFieldSchema = { enum: Object.keys(styleFields) }
const styleKindSchema = { enum: styleKinds }
function styleField(value: unknown): keyof typeof styleFields {
  const field = key(value, 'field')
  if (!Object.hasOwn(styleFields, field)) throw new Error(`Unsupported style field: ${field}`)
  return field as keyof typeof styleFields
}
function styleKind(value: unknown): Style['kind'] {
  const kind = key(value, 'kind')
  if (!(styleKinds as readonly string[]).includes(kind)) throw new Error('Unknown style kind')
  return kind as Style['kind']
}
/** Mirrors kernel `style_binding_allowed`: only paint/text/effect styles may bind variables. */
function styleBindingAllowed(kind: Style['kind'], path: string) {
  if (kind === 'paint') return path.startsWith('fills.') || path.startsWith('strokes.') || path.startsWith('effects.')
  if (kind === 'text') return new Set([
    'fontSize', 'textStyle.fontId', 'textStyle.weight', 'textStyle.lineHeight',
    'textStyle.letterSpacing', 'textStyle.paragraphSpacing', 'textStyle.paragraphIndent',
  ]).has(path)
  if (kind === 'effect') return path.startsWith('effects.')
  return false
}
function checkStyleBinding(d: DesignDocument, kind: Style['kind'], path: string, variableId: string) {
  if (!styleBindingAllowed(kind, path)) throw new Error(`Shared style binding path does not match style kind: ${path}`)
  let kinds: ReturnType<typeof bindingKindsForProperty>
  try { kinds = bindingKindsForProperty(path) } catch { throw new Error(`Unsupported style binding path: ${path}`) }
  const v = resource(d.designSystem?.variables, variableId, 'variable')
  if (!kinds.includes(v.kind as ReturnType<typeof bindingKindsForProperty>[number])) throw new Error(`Variable/property type mismatch on shared style: ${path}`)
  return v
}
function styleBindings(value: unknown) {
  const bindings = record(value, 'bindings')
  if (Object.keys(bindings).length > 64) throw new Error('Shared style binding budget exceeded')
  return bindings
}
function validateStyleBindings(d: DesignDocument, style: Style) {
  if (style.bindings === undefined) return
  if (!style.bindings || typeof style.bindings !== 'object' || Array.isArray(style.bindings)) throw new Error('Invalid shared style bindings')
  const entries = Object.entries(style.bindings)
  if (entries.length > 64) throw new Error('Shared style binding budget exceeded')
  for (const [path, variableId] of entries) checkStyleBinding(d, style.kind, key(path, 'binding path'), key(variableId, 'variableId'))
}
function nodeReferences(d: DesignDocument, n: DesignNode) {
  const refsList = bindings(n)
  for (let index = 0; index < refsList.length; index++) {
    const refs = refsList[index]
    for (const [path, id] of Object.entries(refs.bindings || {})) {
      if (isSketchLayoutReceiptBinding(path)) continue
      const v = resource(d.designSystem?.variables, id, 'variable')
      if (!variableMatchesPath(path, v.kind)) throw new Error(`Variable/property type mismatch: ${path}`)
      if (path.startsWith(VARIANT_BINDING_PREFIX) && index === 0) {
        const axis = variantBindingAxis(path)
        if (!axis || !n.instance) throw new Error('Variant binding requires an instance')
        const source = d.nodes[n.instance.componentId]
        if (!source?.component || !Object.hasOwn(source.component.variants, axis))
          throw new Error('Unknown variant axis')
      }
    }
    for (const [field, id] of Object.entries(refs.styleRefs || {})) {
      const s = resource(d.designSystem?.styles, id, 'style')
      if (styleFields[styleField(field)] !== s.kind) throw new Error(`Style/property type mismatch: ${field}`)
    }
    for (const [id, mode] of Object.entries(refs.variableModes || {})) {
      const c = resource(d.designSystem?.collections, id, 'collection')
      if (!c.modes.includes(mode)) throw new Error(`Unknown variable mode: ${mode}`)
    }
  }
}
function validateVariableValue(d: DesignDocument, v: Variable, value: unknown): asserts value is VariableValue {
  if (value && typeof value === 'object') {
    const alias = object(value, 'alias')
    if (Object.keys(alias).length !== 1 || !Object.hasOwn(alias, 'alias')) throw new Error('Alias must contain only alias')
    const target = resource(d.designSystem?.variables, alias.alias, 'variable')
    if (target.kind !== v.kind) throw new Error('Variable alias type mismatch')
    return
  }
  const valid = v.kind === 'color' ? validColor(value, !!d.colorManagement)
    : v.kind === 'number' ? typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e7
    : v.kind === 'timing' ? typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e7
    : v.kind === 'easing' ? isPrototypeEasing(value)
    : v.kind === 'boolean' ? typeof value === 'boolean'
    : v.kind === 'string' && typeof value === 'string' && value.length <= 100000
  if (!valid) throw new Error(`Invalid ${v.kind} variable value`)
}
function validateStyle(d: DesignDocument, s: Style) {
  key(s.name, 'style name', 512)
  if (!(styleKinds as readonly string[]).includes(s.kind)) throw new Error('Unknown style kind')
  if (s.hiddenFromPublishing !== undefined && typeof s.hiddenFromPublishing !== 'boolean') throw new Error('Invalid style hiddenFromPublishing')
  if (s.kind !== 'paint' && (s.strokes !== undefined || s.effects !== undefined)) throw new Error('Only paint styles carry strokes/effects')
  if (s.kind === 'grid' && d.schemaVersion < 12) throw new Error('Shared grid style requires schema 12')
  if (s.kind === 'grid' && !Array.isArray(s.value)) throw new Error('Invalid shared style layout grids')
  const sample = node(s.kind === 'text' ? 'text' : s.kind === 'grid' ? 'frame' : 'rectangle')
  if (s.kind === 'paint') {
    sample.fills = copy(s.value) as DesignNode['fills']
    sample.strokes = copy(s.strokes || [])
    sample.effects = copy(s.effects || [])
  } else if (s.kind === 'effect') sample.effects = copy(s.value) as DesignNode['effects']
  else if (s.kind === 'grid') sample.layoutGrids = copy(s.value) as DesignNode['layoutGrids']
  else sample.textStyle = { ...defaultTextStyle(), ...object(copy(s.value), 'text style') } as DesignNode['textStyle']
  validateSample(d, sample)
  validateStyleBindings(d, s)
}
function validateSample(d: DesignDocument, sample: DesignNode) {
  // Validate authored values with existing transport admission, without involving rendering.
  const n = { ...sample, children: [] }
  delete n.component; delete n.componentSet; delete n.instance; delete n.instanceOrigin
  delete n.variableModes; delete n.bindings; delete n.styleRefs; delete n.sketchLayerStyleOverridden; delete n.sketchTextStyleOverridden
  validateDocument({
    id: d.id, name: d.name, schemaVersion: Math.max(INDIVIDUAL_STROKE_SCHEMA, d.schemaVersion) as DesignDocument['schemaVersion'], fonts: d.fonts, colorManagement: d.colorManagement,
    rasterProfile: d.rasterProfile,
    // The sample contains no design system and validates only literal style
    // values. Do not carry page-level variable references into this sample;
    // the real document's page modes remain validated by document admission.
    pages: [{ ...d.pages[0], children: [n.id], guides: undefined, variableModes: undefined }], nodes: { [n.id]: n },
  })
}
function template(d: DesignDocument, root: string): Map<string, string> {
  const result = new Map<string, string>(), seen = new Set<string>()
  const walk = (id: string, depth: number) => {
    if (depth > 64 || seen.has(id)) throw new Error('Component template cycle or depth exceeded')
    seen.add(id)
    const n = requiredNode(d, id), k = id === root ? '$root' : key(n.componentKey || id, 'template key')
    if ((id !== root && (n.component || n.componentSet || k === '$root')) || result.has(k)) throw new Error('Nested component or duplicate template key')
    result.set(k, id)
    if (!n.instance) n.children.forEach(child => walk(child, depth + 1))
  }
  walk(root, 0)
  return result
}
/** Includes authored descendants of nested instances, even before kernel materialization. */
function overrideTarget(d: DesignDocument, owner: DesignNode, path: string): DesignNode {
  if (path === '$root') return owner
  // Resolve against authored definitions instead of possibly stale materialized
  // children: a prior operation in this batch may have swapped a nested instance.
  const visit = (componentId: string, prefix: string, values: Params, depth: number): DesignNode | undefined => {
    if (depth > 32) throw new Error('Component dependency depth exceeded')
    const properties = component(d, componentId).component!.properties
    for (const [k, id] of template(d, componentId)) {
      if (k === '$root') continue
      const full = prefix ? `${prefix}/${k}` : k, n = d.nodes[id]
      let target = n.instance?.componentId
      if (target) {
        for (const [propertyId, property] of Object.entries(properties)) if (property.kind === 'instance-swap' && property.targetKey === k)
          target = String(values[propertyId] ?? property.defaultValue)
        const swap = owner.instance!.overrides[full]?.swapComponent
        if (typeof swap === 'string') target = swap
      }
      if (full === path) return target ? { ...n, instance: { ...n.instance!, componentId: target } } : n
      if (target && path.startsWith(full + '/')) {
        const nested = { ...n.instance!.propertyValues, ...owner.instance!.overrides[full]?.propertyValues as Params }
        const found = visit(target, full, nested, depth + 1)
        if (found) return found
      }
    }
  }
  const target = visit(owner.instance!.componentId, '', { ...owner.instance!.propertyValues, ...owner.instance!.overrides.$root?.propertyValues as Params }, 0)
  if (!target) throw new Error(`Unknown override target: ${path}`)
  return target
}
function validateOverride(d: DesignDocument, owner: DesignNode, path: string, values: Params) {
  const target = overrideTarget(d, owner, path)
  if (Object.keys(values).length > 32) throw new Error('Too many override fields')
  for (const field of Object.keys(values)) {
    if (!(Components.overrideFields as readonly string[]).includes(field) && !['swapComponent', 'propertyValues'].includes(field))
      throw new Error(`Structural or unsupported override: ${field}`)
  }
  if (values.swapComponent !== undefined) {
    if (!target.instance || path === '$root') throw new Error('Use component.swap for the root instance')
    component(d, values.swapComponent)
  }
  if (values.propertyValues !== undefined) {
    const props = object(values.propertyValues, 'propertyValues')
    const source = component(d, values.swapComponent ?? target.instance?.componentId)
    for (const [id, value] of Object.entries(props)) propertyValue(d, resource(source.component!.properties, id, 'property'), value)
  }
  const sample = { ...copy(target), ...copy(values) } as DesignNode
  validateSample(d, sample)
  nodeReferences(d, sample)
}
/** Extra admission absent from model.validateDocument: resource integrity and dependency graphs. */
export function validateDesignSystemDocument(d: DesignDocument): void {
  const s = d.designSystem
  if (s) {
    if (Object.keys(s.collections).length > 128 || Object.keys(s.variables).length > 4096 || Object.keys(s.styles).length > 4096) throw new Error('Design-system resource budget exceeded')
    for (const [id, c] of Object.entries(s.collections)) {
      key(id); key(c.name, 'collection name', 512)
      const modes = strings(c.modes, 'modes')
      if (modes.length > variableModeLimit() || !modes.includes(c.defaultMode)) throw new Error('Invalid collection default mode')
      if (c.hiddenFromPublishing !== undefined && typeof c.hiddenFromPublishing !== 'boolean') throw new Error('Invalid collection hiddenFromPublishing')
    }
    const collectionChain = (startId: string): string[] => {
      const chain = [startId]
      let current = startId
      let depth = 0
      while (s.collections[current]?.extendsCollectionId !== undefined) {
        const parentId = s.collections[current].extendsCollectionId
        if (typeof parentId !== 'string' || !parentId) throw new Error('Extended parent collection does not exist')
        depth += 1
        if (depth > 16 || chain.includes(parentId)) throw new Error('Collection inheritance cycle or depth exceeded')
        if (!Object.hasOwn(s.collections, parentId)) throw new Error('Extended parent collection does not exist')
        chain.push(parentId)
        current = parentId
      }
      return chain
    }
    for (const [id, mode] of Object.entries(s.activeModes)) if (!resource(s.collections, id, 'collection').modes.includes(mode)) throw new Error('Unknown active variable mode')
    for (const [id, v] of Object.entries(s.variables)) {
      key(id); key(v.name, 'variable name', 512)
      const c = resource(s.collections, v.collection, 'collection')
      if (!variableKinds.includes(v.kind)) throw new Error('Unknown variable kind')
      if ((v.description !== undefined && !validVariableDescription(v.description)) ||
        (v.codeSyntax && [v.codeSyntax.WEB, v.codeSyntax.ANDROID, v.codeSyntax.iOS].some(code => code !== undefined && !validVariableCode(code))))
        throw new Error('Invalid variable description or code syntax')
      if (isMotionVariable(v.kind) && d.schemaVersion < MOTION_VARIABLE_SCHEMA) throw new Error('Motion variable requires document schema 36')
      if (v.hiddenFromPublishing !== undefined && typeof v.hiddenFromPublishing !== 'boolean') throw new Error('Invalid variable hiddenFromPublishing')
      if (Object.keys(object(v.values, 'values')).length !== c.modes.length || c.modes.some(m => !Object.hasOwn(v.values, m))) throw new Error('Variable requires exactly one value for every collection mode')
      Object.values(v.values).forEach(value => validateVariableValue(d, v, value))
    }
    for (const [id, c] of Object.entries(s.collections)) {
      if (c.extendsCollectionId !== undefined) collectionChain(id)
      const overrides = c.overrides
      if (overrides && Object.keys(overrides).length > 0) {
        if (c.extendsCollectionId === undefined) throw new Error('Collection overrides require extendsCollectionId')
        if (Object.keys(overrides).length > 4096) throw new Error('Design-system resource budget exceeded')
        const ancestors = new Set(collectionChain(id).slice(1))
        for (const [varId, modeMap] of Object.entries(overrides)) {
          const targetVar = resource(s.variables, varId, 'variable')
          if (!ancestors.has(targetVar.collection)) throw new Error('Overridden variable must belong to an ancestor collection')
          for (const [mode, rawVal] of Object.entries(object(modeMap, 'overrides'))) {
            if (!c.modes.includes(mode)) throw new Error('Unknown collection override mode')
            validateVariableValue(d, targetVar, rawVal)
          }
        }
      }
    }
    // Check all possible inherited selections. Reusing a collection fixes its mode:
    // aliases in mutually exclusive modes must not be mistaken for a real cycle.
    const done = new Set<string>()
    let visits = 0
    const visit = (id: string, modes: Map<string, string>, stack: Set<string>) => {
      if (stack.has(id) || stack.size >= 64) throw new Error('Variable alias cycle or depth exceeded')
      const cacheKey = `${id}:${JSON.stringify([...modes].sort(([a], [b]) => a.localeCompare(b)))}`
      if (done.has(cacheKey)) return
      if (++visits > 2_000_000) throw new Error('Variable alias validation complexity exceeded')
      const next = new Set(stack).add(id)
      const v = s.variables[id], c = s.collections[v.collection]
      for (const mode of modes.has(v.collection) ? [modes.get(v.collection)!] : c.modes) {
        const value = v.values[mode]
        if (typeof value === 'object') visit(value.alias, new Map(modes).set(v.collection, mode), next)
      }
      for (const [extId, ext] of Object.entries(s.collections)) {
        const overrideModes = ext.overrides?.[id]
        if (!overrideModes) continue
        for (const mode of modes.has(extId) ? [modes.get(extId)!] : Object.keys(overrideModes)) {
          const value = overrideModes[mode]
          if (typeof value === 'object' && value !== null) visit(value.alias, new Map(modes).set(extId, mode), next)
        }
      }
      done.add(cacheKey)
    }
    Object.keys(s.variables).forEach(id => visit(id, new Map(), new Set()))
    Object.values(s.styles).forEach(style => validateStyle(d, style))
  }
  const parents = allParents(d), dependencies = new Map<string, Set<string>>()
  for (const n of Object.values(d.nodes)) {
    nodeReferences(d, n)
    if (n.component || n.componentSet) {
      let parent = parents.get(n.id)
      while (parent && d.nodes[parent]) {
        if (d.nodes[parent].component || d.nodes[parent].instance) throw new Error('Main components cannot be nested; insert an instance')
        parent = parents.get(parent)
      }
    }
    if (n.component) {
      const keys = template(d, n.id), names = new Set<string>(), targets = new Set<string>(), refs = new Set<string>()
      const variants = record(n.component.variants, 'variants')
      if (Object.keys(variants).length > 16 || Object.keys(n.component.properties).length > 128) throw new Error('Component property budget exceeded')
      if (!validVariantMap(variants)) throw new Error('Invalid variant axis or value')
      for (const [id, property] of Object.entries(n.component.properties)) {
        key(id); key(property.name, 'property name', 128)
        if (names.has(property.name)) throw new Error('Invalid or duplicate component property target')
        names.add(property.name)
        propertyValue(d, property, property.defaultValue)
        if (property.unbound) {
          if (property.alsoTargets?.length || property.targetKey === '$root') throw new Error('Invalid or duplicate component property target')
          continue
        }
        for (const targetKey of [property.targetKey, ...(property.alsoTargets || [])]) {
          const target = d.nodes[keys.get(targetKey) || ''], binding = `${targetKey}:${property.kind}`
          if (!target || targetKey === '$root' || targets.has(binding)) throw new Error('Invalid or duplicate component property target')
          targets.add(binding)
          if ((property.kind === 'text' && target.kind !== 'text') || (property.kind === 'instance-swap' && !target.instance)) throw new Error('Component property does not match target layer')
        }
        if (property.kind === 'instance-swap') refs.add(String(property.defaultValue))
      }
      for (const id of keys.values()) Components.instanceReferences(d, d.nodes[id], parents).forEach(ref => refs.add(ref))
      dependencies.set(n.id, refs)
    }
    if (n.componentSet) {
      let axes: string | undefined
      const combinations = new Set<string>()
      for (const id of Components.variantMembers(d, n)) {
        const variants = component(d, id).component!.variants, keys = Object.keys(variants).sort(), shape = JSON.stringify(keys)
        if (!validVariantMap(variants)) throw new Error('Invalid variant axis or value')
        const combination = JSON.stringify(keys.map(k => [k, variants[k]]))
        if (!keys.length || (axes !== undefined && axes !== shape) || combinations.has(combination)) throw new Error('Variants must have matching axes and unique combinations')
        axes = shape; combinations.add(combination)
      }
    }
    if (n.instance) {
      const source = component(d, n.instance.componentId)
      if (Object.keys(n.instance.overrides).length > 2048 || Object.keys(n.instance.propertyValues).length > 256) throw new Error('Instance override budget exceeded')
      for (const [id, value] of Object.entries(n.instance.propertyValues)) {
        // Kernel retains unmatched properties across swaps for later restoration.
        const property = source.component!.properties[id]
        if (property) propertyValue(d, property, value)
      }
      for (const [path, fields] of Object.entries(n.instance.overrides)) {
        key(path, 'override path')
        object(fields, 'override fields')
        for (const field of Object.keys(fields)) if (!(Components.overrideFields as readonly string[]).includes(field) && !['swapComponent', 'propertyValues'].includes(field)) throw new Error(`Structural or unsupported override: ${field}`)
        if (fields.swapComponent !== undefined) component(d, fields.swapComponent)
      }
    }
  }
  const done = new Set<string>()
  const visit = (id: string, stack: Set<string>) => {
    if (stack.has(id) || stack.size >= 32) throw new Error('Cyclic component dependency or depth exceeded')
    if (done.has(id)) return
    const next = new Set(stack).add(id)
    for (const ref of dependencies.get(id) || []) visit(ref, next)
    done.add(id)
  }
  for (const id of dependencies.keys()) visit(id, new Set())
}

const str = { type: 'string', minLength: 1 }
const nullableStr = { anyOf: [str, { type: 'null' }] }
const obj = { type: 'object' }
const ids = { type: 'array', items: str, minItems: 1, uniqueItems: true }
const schema = (properties: Params, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
function extension(name: string, description: string, properties: Params, required: string[], mutates: boolean, run: AutomationExtension['execute']): AutomationExtension {
  return { name, description, inputSchema: schema(properties, required), mutates, execute(d, p, context) {
    object(p, 'parameters')
    for (const field of Object.keys(p)) if (!Object.hasOwn(properties, field)) throw new Error(`Unknown parameter: ${field}`)
    for (const field of required) if (!Object.hasOwn(p, field)) throw new Error(`Missing parameter: ${field}`)
    const result = run(d, p, context)
    if (mutates) validateDesignSystemDocument(d)
    return copy(result)
  } }
}
const list = <T>(items: Record<string, T> | undefined) => Object.entries(items || {}).map(([id, value]) => ({ id, ...value }))

/** Document resources and authoring usage only; never enumerates OS fonts or exposes bytes. */
export function listDocumentFonts(d: DesignDocument) {
  const usage = new Map<string, { usedWeights: Set<number>; nodeIds: Set<string>; styleIds: Set<string> }>()
  const use = (id: string, weight: number, nodeId?: string, styleId?: string) => {
    const entry = usage.get(id) ?? { usedWeights: new Set<number>(), nodeIds: new Set<string>(), styleIds: new Set<string>() }
    entry.usedWeights.add(weight)
    if (nodeId) entry.nodeIds.add(nodeId)
    if (styleId) entry.styleIds.add(styleId)
    usage.set(id, entry)
  }
  const textUsage = (n: DesignNode, nodeId: string) => {
    const shared = n.styleRefs?.textStyle && d.designSystem?.styles[n.styleRefs.textStyle]
    const style = { ...defaultTextStyle(), ...n.textStyle, ...(shared && shared.kind === 'text' ? shared.value as object : {}) }
    use(style.fontId, style.weight, nodeId)
    for (const id of style.fallbacks || []) use(id, style.weight, nodeId)
    for (const run of n.textRuns || []) use(run.fontId ?? style.fontId, run.weight ?? style.weight, nodeId)
  }
  for (const n of Object.values(d.nodes)) {
    if (n.kind === 'text') textUsage(n, n.id)
    for (const fields of Object.values(n.instance?.overrides || {})) {
      if (fields.textStyle || fields.textRuns || (fields.styleRefs as Params | undefined)?.textStyle)
        textUsage({ ...n, ...fields } as DesignNode, n.id)
    }
  }
  for (const [id, s] of Object.entries(d.designSystem?.styles || {})) if (s.kind === 'text') {
    const style = { ...defaultTextStyle(), ...s.value as object }
    use(style.fontId, style.weight, undefined, id)
    for (const fallback of style.fallbacks || []) use(fallback, style.weight, undefined, id)
  }
  const all = new Set(['default', ...Object.keys(d.fonts || {}), ...usage.keys()])
  const fonts = [...all].sort().map(id => {
    const resource = d.fonts?.[id], used = usage.get(id)
    return {
      id, family: resource?.family ?? (id === 'default' ? 'Built-in default' : null),
      ...(resource?.index === undefined ? {} : { index: resource.index }),
      ...(resource?.postscript === undefined ? {} : { postscript: resource.postscript }),
      source: id === 'default' ? 'built-in' : resource ? 'embedded' : 'missing',
      usedWeights: [...(used?.usedWeights || [])].sort((a, b) => a - b),
      nodeIds: [...(used?.nodeIds || [])], styleIds: [...(used?.styleIds || [])],
    }
  })
  return {
    scope: 'document', fonts,
    limits: { maxInlineBytes: FONT_BYTES, maxFontBytes: FONT_BYTES, maxDocumentFontBytes: DOCUMENT_FONT_BYTES, maxFonts: FONT_LIMIT },
    missingReferences: fonts.filter(f => f.source === 'missing'),
    unresolvedSources: Object.values(d.nodes).filter(n => n.kind === 'text').flatMap(n => {
      const sourceNames = unmatchedSourceFonts(d, n)
      return sourceNames.length ? [{ nodeId: n.id, sourceNames, fallbackFontId: 'default' }] : []
    }),
    notes: ['Used weights are authored requests, not a list of supported font faces.', 'Operating-system fonts and embedding permissions are not inspected.', 'Inline imports use the bounded font-import transport envelope; decoded font bytes follow the host-derived document font budget.'],
  }
}

type FontFace = { index: number; family: string; style: string; postscript: string }
const FONT_BYTES = resourceLimits().maxDocumentFontBytes
const INLINE_FONT_BYTES = FONT_BYTES
const DOCUMENT_FONT_BYTES = resourceLimits().maxDocumentFontTotalBytes
const FONT_LIMIT = resourceLimits().maxDocumentFonts
function decodeFont(data: unknown): Uint8Array {
  if (typeof data !== 'string' || !data.length || data.length > Math.ceil(FONT_BYTES / 3) * 4 || data.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error(`Invalid base64 font or font exceeds ${Math.round(FONT_BYTES / 1024 / 1024)} MiB`)
  // Avoid materializing a JS array with one string per byte for large CJK faces.
  const bytes = base64ToBytes(data)
  if (bytes.byteLength > FONT_BYTES) throw new Error(`Font exceeds ${Math.round(FONT_BYTES / 1024 / 1024)} MiB`)
  return bytes
}
function inspectFont(data: unknown, indexValue: unknown = 0) {
  const bytes = decodeFont(data)
  if (!Number.isSafeInteger(indexValue) || Number(indexValue) < 0 || Number(indexValue) >= 256) throw new Error('Invalid font face index')
  const index = Number(indexValue), faces = JSON.parse(font_faces_json(bytes)) as FontFace[]
  const face = faces.find(f => f.index === index)
  if (!face) throw new Error('Font face index does not exist')
  // OS/2 fsType is at byte 8 of the selected face's OS/2 table. The existing
  // parser verifies the font itself; this bounded read only checks embedding flags.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (at: number) => { if (at < 0 || at + 2 > bytes.length) throw new Error('Truncated font table'); return view.getUint16(at) }
  const u32 = (at: number) => { if (at < 0 || at + 4 > bytes.length) throw new Error('Truncated font table'); return view.getUint32(at) }
  const offset = u32(0) === 0x74746366 ? u32(12 + index * 4) : 0
  const count = u16(offset + 4)
  let embeddingFlags: number | null = null
  if (count > 4096) throw new Error('Font table budget exceeded')
  for (let i = 0; i < count; i++) {
    const at = offset + 12 + i * 16
    if (u32(at) !== 0x4f532f32) continue
    const table = u32(at + 8), length = u32(at + 12)
    if (length < 10 || table + length > bytes.length) throw new Error('Invalid OS/2 embedding table')
    embeddingFlags = u16(table + 8)
  }
  const restricted = embeddingFlags !== null && ((embeddingFlags & 0x0002) !== 0 || (embeddingFlags & 0x0200) !== 0 || ((embeddingFlags & 0x0004) !== 0 && (embeddingFlags & 0x0008) === 0))
  return { face, faces, decodedBytes: bytes.length, embeddingFlags, restricted }
}

/** Validate a font.import payload against a document's existing font table
 * without mutating it. Shared by the automation extension and the plugin
 * transaction queue so deferred imports retain identical admission checks. */
export function planFontImport(fonts: DesignDocument['fonts'], p: Params) {
  if (p.embeddingAllowed !== true) throw new Error('Explicit permission to embed these caller-provided font bytes is required')
  if (typeof p.data !== 'string' || p.data.length > Math.ceil(INLINE_FONT_BYTES / 3) * 4) throw new Error(`Inline font import exceeds ${Math.round(INLINE_FONT_BYTES / 1024 / 1024)} MiB`)
  const id = newId(fonts || {}, p.id)
  if (id === 'default' || utf8ByteLength(id) > 128) throw new Error('Invalid font resource ID')
  if (Object.keys(fonts || {}).length >= FONT_LIMIT) throw new Error(`Document exceeds ${FONT_LIMIT} fonts`)
  const parsed = inspectFont(p.data, p.faceIndex ?? 0)
  if (parsed.decodedBytes > INLINE_FONT_BYTES) throw new Error(`Inline font import exceeds ${Math.round(INLINE_FONT_BYTES / 1024 / 1024)} MiB`)
  if (parsed.restricted) throw new Error('Font embedding flags prohibit editable outline embedding')
  const total = parsed.decodedBytes + Object.values(fonts || {}).reduce((n, f) => n + decodeFont(f.data).length, 0)
  if (total > DOCUMENT_FONT_BYTES) throw new Error(`Document font resources exceed ${Math.round(DOCUMENT_FONT_BYTES / 1024 / 1024)} MiB`)
  const family = `${parsed.face.family} ${parsed.face.style}`.trim().slice(0, 200)
  if (!family) throw new Error('Font is missing a usable family identity')
  const resource: NonNullable<DesignDocument['fonts']>[string] = {
    family, data: p.data, index: parsed.face.index,
    ...(parsed.face.postscript ? { postscript: parsed.face.postscript } : {}),
  }
  const result = { id, family, index: parsed.face.index, postscript: parsed.face.postscript, decodedBytes: parsed.decodedBytes, embeddingFlags: parsed.embeddingFlags }
  return { id, resource, result }
}

export const designSystemExtensions: AutomationExtension[] = [
  extension('font.list', 'List embedded and used document font metadata, requested weights, and unresolved source-font diagnostics without font bytes or OS font access.', {}, [], false, d => listDocumentFonts(d)),
  extension('font.import', `Register caller-provided TTF/OTF/TTC bytes within the host-derived ${Math.round(INLINE_FONT_BYTES / 1024 / 1024)} MiB per-font and ${Math.round(DOCUMENT_FONT_BYTES / 1024 / 1024)} MiB document budgets after exact-face parsing and embedding checks. Requires explicit embedding rights; never reads system fonts or fetches URLs.`, {
    id: str, data: { type: 'string', minLength: 1, maxLength: Math.ceil(INLINE_FONT_BYTES / 3) * 4 }, faceIndex: { type: 'integer', minimum: 0, maximum: 255 }, embeddingAllowed: { type: 'boolean', enum: [true] },
  }, ['data', 'embeddingAllowed'], true, (d, p) => {
    const plan = planFontImport(d.fonts, p)
    d.fonts = { ...d.fonts, [plan.id]: plan.resource }
    return plan.result
  }),
  extension('font.validate', 'Validate document font bytes, selected faces, and references without returning binary data. Unknown source names are reported separately from broken references.', { fontId: str }, [], false, (d, p) => {
    const selected = p.fontId === undefined ? Object.entries(d.fonts || {}) : [[key(p.fontId), resource(d.fonts, p.fontId, 'font')]] as Array<[string, NonNullable<DesignDocument['fonts']>[string]]>
    let total = 0
    const fonts = selected.map(([id, font]) => {
      try { const parsed = inspectFont(font.data, font.index ?? 0); total += parsed.decodedBytes; return { id, valid: true, ...parsed } }
      catch (error) { return { id, valid: false, error: error instanceof Error ? error.message : String(error) } }
    })
    const usage = listDocumentFonts(d)
    return { valid: fonts.every(f => f.valid) && !usage.missingReferences.length && total <= DOCUMENT_FONT_BYTES, fonts,
      decodedBytes: total, exceedsDocumentBudget: total > DOCUMENT_FONT_BYTES,
      missingReferences: usage.missingReferences, unresolvedSources: usage.unresolvedSources }
  }),
  extension('font.apply', 'Apply a document font and optional weight/spacing/direction to text layers. Mixed-run overrides are retained unless preserveRuns is false.', {
    nodeIds: ids, fontId: str, weight: { type: 'number', minimum: 1, maximum: 1000 }, letterSpacing: { type: 'number', minimum: -1000, maximum: 1000 },
    lineHeight: { type: 'number', minimum: 0.1, maximum: 10 }, direction: { enum: ['auto', 'ltr', 'rtl'] }, preserveRuns: { type: 'boolean' },
  }, ['nodeIds', 'fontId'], true, (d, p, c) => {
    const id = key(p.fontId, 'fontId'), selected = strings(p.nodeIds, 'nodeIds')
    if (id !== 'default') resource(d.fonts, id, 'font')
    if (p.preserveRuns !== undefined && typeof p.preserveRuns !== 'boolean') throw new Error('preserveRuns must be boolean')
    const patch: NonNullable<DesignNode['textStyle']> = { ...defaultTextStyle(), fontId: id }
    const fields: Partial<NonNullable<DesignNode['textStyle']>> = { fontId: id }
    for (const field of ['weight', 'letterSpacing', 'lineHeight'] as const) if (p[field] !== undefined) fields[field] = number(p[field], field)
    if (p.direction !== undefined) {
      if (!['auto', 'ltr', 'rtl'].includes(String(p.direction))) throw new Error('Invalid text direction')
      fields.direction = p.direction as 'auto' | 'ltr' | 'rtl'
    }
    for (const nodeId of selected) {
      const n = requiredNode(d, nodeId)
      assertEditableNode(d, n.id)
      assertStructureUnlocked(d, n.id, c.allowLockedIds)
      if (n.kind !== 'text') throw new Error('Font application requires text layers')
      if (p.preserveRuns === false) applyWholeTextStyle(n, fields)
      else n.textStyle = { ...patch, ...n.textStyle, ...fields }
      // An explicit edit replaces a shared typography reference, as the inspector does.
      delete n.styleRefs?.textStyle
      validateSample(d, n)
    }
    return { nodeIds: selected, fontId: id }
  }),
  extension('component.declareSlot', 'Declare a named free-content slot on a main component container; its current children remain fallback.', { nodeId: str, name: str, slotId: str }, ['nodeId', 'name'], true, (d, p) => {
    const nodeId = key(p.nodeId)
    requiredNode(d, nodeId)
    assertEditableNode(d, nodeId)
    return ComponentSlots.declareSlot(d, nodeId, key(p.name, 'name', 128), p.slotId === undefined ? undefined : key(p.slotId))
  }),
  extension('component.removeSlot', 'Remove a slot declaration only after assigned instances are reset or detached.', { componentId: str, slotId: str }, ['componentId', 'slotId'], true, (d, p) => {
    const componentId = key(p.componentId)
    requiredNode(d, componentId)
    assertEditableNode(d, componentId)
    return ComponentSlots.removeSlot(d, componentId, key(p.slotId))
  }),
  extension('component.assignSlot', 'Move authored subtree roots into an instance slot; [] empties it, null restores fallback. Replaced content is retained on its page.', { nodeId: str, slotId: str, nodeIds: { anyOf: [{ type: 'array', items: str }, { type: 'null' }] } }, ['nodeId', 'slotId', 'nodeIds'], true, (d, p) => {
    if (p.nodeIds !== null && !Array.isArray(p.nodeIds)) throw new Error('nodeIds must be an array or null')
    const nodeId = key(p.nodeId)
    requiredNode(d, nodeId)
    assertEditableNode(d, nodeId)
    const slotNodeIds = p.nodeIds === null ? null : (p.nodeIds as unknown[]).map(id => key(id))
    for (const id of slotNodeIds ?? []) {
      requiredNode(d, id)
      assertEditableNode(d, id)
    }
    return ComponentSlots.assignSlot(d, nodeId, key(p.slotId), slotNodeIds)
  }),
  extension('component.list', 'List local main components and component sets.', {}, [], false, d => Object.values(d.nodes).filter(n => n.component || n.componentSet).map(n => ({ id: n.id, name: n.name, componentSet: !!n.componentSet, variants: n.component?.variants, properties: n.component?.properties, slots: n.component?.slots }))),
  extension('component.get', 'Read a main component, its template keys, and instance IDs.', { componentId: str }, ['componentId'], false, (d, p) => {
    const n = component(d, p.componentId)
    return { ...n, template: Object.fromEntries(template(d, n.id)), instanceIds: Object.values(d.nodes).filter(i => i.instance?.componentId === n.id).map(i => i.id) }
  }),
  extension('component.create', 'Convert sibling layers into a main component.', { nodeIds: ids, pageId: str, name: str }, ['nodeIds'], true, (d, p, c) => {
    const selected = strings(p.nodeIds, 'nodeIds'), pageId = page(d, p, c)
    assertEditablePage(d, pageId)
    for (const id of selected) { requiredNode(d, id); assertEditableNode(d, id); assertStructureUnlocked(d, id, c.allowLockedIds); if (pageOf(d, id) !== pageId) throw new Error('Selected node is on another page') }
    const id = Components.createMain(d, selected, pageId)
    if (p.name !== undefined) d.nodes[id].name = key(p.name, 'name', 200)
    return created(c, id)
  }),
  extension('component.instantiate', 'Insert a local component instance at a document-space position.', { componentId: str, pageId: str, parentId: str, x: { type: 'number' }, y: { type: 'number' } }, ['componentId'], true, (d, p, c) => {
    const source = component(d, p.componentId), pageId = page(d, p, c)
    assertEditablePage(d, pageId)
    const parent = p.parentId === undefined ? undefined : requiredNode(d, p.parentId)
    if (parent && (!container(parent) || parent.componentSet || Components.instanceOwner(d, parent.id) || pageOf(d, parent.id) !== pageId)) throw new Error('Invalid instance parent')
    if (parent) { assertEditableNode(d, parent.id); assertStructureUnlocked(d, parent.id, c.allowLockedIds) }
    return created(c, Components.insertInstance(d, source.id, pageId, { x: number(p.x ?? 0, 'x'), y: number(p.y ?? 0, 'y') }, parent?.id))
  }),
  extension('component.detach', 'Detach a resolved outer instance while preserving its appearance.', { nodeId: str }, ['nodeId'], true, (d, p, c) => {
    const n = instance(d, p.nodeId), source = component(d, n.instance!.componentId)
    assertEditableNode(d, n.id)
    assertStructureUnlocked(d, n.id, c.allowLockedIds)
    if (source.children.length && !n.children.length) throw new Error('Instance must be resolved before detach; commit its creation first')
    Components.detach(d, n.id)
    return { id: n.id }
  }),
  extension('component.swap', 'Swap an instance using existing semantic override/property remapping.', { nodeId: str, componentId: str }, ['nodeId', 'componentId'], true, (d, p, c) => {
    const n = instance(d, p.nodeId), target = component(d, p.componentId)
    assertEditableNode(d, n.id)
    assertStructureUnlocked(d, n.id, c.allowLockedIds)
    Components.swapInstance(d, n.id, target.id); return { id: n.id, componentId: target.id }
  }),
  extension('component.reset', 'Reset an instance or generated descendant to its component defaults.', { nodeId: str }, ['nodeId'], true, (d, p) => {
    const n = requiredNode(d, p.nodeId)
    assertEditableNode(d, n.id)
    if (!Components.instanceOwner(d, n.id)) throw new Error('Node does not belong to an instance')
    Components.resetInstance(d, n.id); return { id: n.id }
  }),
  extension('component.setOverride', 'Set validated nonstructural fields for an instance template key.', { nodeId: str, targetKey: str, values: obj }, ['nodeId', 'targetKey', 'values'], true, (d, p) => {
    const n = instance(d, p.nodeId), path = key(p.targetKey, 'targetKey'), values = object(p.values, 'values')
    assertEditableNode(d, n.id)
    if (n.instanceOrigin) throw new Error('Set overrides on the outer owning instance')
    validateOverride(d, n, path, values)
    if (Object.hasOwn(values, 'strokeWeights') && d.schemaVersion < INDIVIDUAL_STROKE_SCHEMA) d.schemaVersion = INDIVIDUAL_STROKE_SCHEMA
    Components.setOverride(d, n.id, path, values); return { id: n.id, targetKey: path }
  }),
  extension('component.clearOverride', 'Remove selected fields or all overrides for a template key.', { nodeId: str, targetKey: str, fields: ids }, ['nodeId', 'targetKey'], true, (d, p) => {
    const n = instance(d, p.nodeId), path = key(p.targetKey, 'targetKey')
    assertEditableNode(d, n.id)
    if (n.instanceOrigin) throw new Error('Clear overrides on the outer owning instance')
    overrideTarget(d, n, path)
    if (p.fields === undefined) delete n.instance!.overrides[path]
    else for (const field of strings(p.fields, 'fields')) {
      if (!(Components.overrideFields as readonly string[]).includes(field) && !['swapComponent', 'propertyValues'].includes(field)) throw new Error('Unsupported override field')
      delete n.instance!.overrides[path]?.[field]
    }
    return { id: n.id, targetKey: path }
  }),
  extension('component.defineProperty', 'Expose a text, boolean, or instance-swap property on a main component child.', { nodeId: str, kind: { enum: ['text', 'boolean', 'instance-swap'] }, name: str }, ['nodeId', 'kind', 'name'], true, (d, p, c) => {
    const n = requiredNode(d, p.nodeId), owner = Components.definitionOwner(d, n.id)
    assertEditableNode(d, n.id)
    if (!owner || !['text', 'boolean', 'instance-swap'].includes(String(p.kind))) throw new Error('Invalid component property target or kind')
    assertEditableNode(d, owner)
    assertStructureUnlocked(d, n.id, c.allowLockedIds)
    if (p.kind === 'text' && n.kind !== 'text') throw new Error('Text properties require a text layer')
    const before = new Set(Object.keys(d.nodes[owner].component!.properties))
    Components.defineProperty(d, n.id, p.kind as ComponentProperty['kind'], key(p.name, 'name', 128))
    return { componentId: owner, propertyId: Object.keys(d.nodes[owner].component!.properties).find(id => !before.has(id)) }
  }),
  extension('component.updateProperty', 'Rename a property or change its validated default value.', { componentId: str, propertyId: str, name: str, defaultValue: {} }, ['componentId', 'propertyId'], true, (d, p, c) => {
    const n = component(d, p.componentId), property = resource(n.component!.properties, p.propertyId, 'property')
    assertEditableNode(d, n.id)
    assertStructureUnlocked(d, n.id, c.allowLockedIds)
    if (p.name !== undefined) property.name = key(p.name, 'name', 128)
    if (Object.hasOwn(p, 'defaultValue')) property.defaultValue = propertyValue(d, property, p.defaultValue)
    return { componentId: n.id, propertyId: p.propertyId }
  }),
  extension('component.setProperty', 'Set a typed literal, variable alias, or unbind for an instance property, including nested-instance property overrides.', { nodeId: str, propertyId: str, value: {} }, ['nodeId', 'propertyId', 'value'], true, (d, p) => {
    const n = instance(d, p.nodeId), source = component(d, n.instance!.componentId), id = key(p.propertyId, 'propertyId')
    assertEditableNode(d, n.id)
    const property = resource(source.component!.properties, id, 'property')
    let value: string | boolean | null | ComponentPropertyVariableAlias
    if (p.value === null) {
      if (property.kind !== 'text' && property.kind !== 'boolean')
        throw new Error('Only TEXT and BOOLEAN component properties can unbind a variable')
      value = null
    } else {
      const alias = parseComponentPropertyVariableAlias(p.value)
      if (alias) {
        const error = componentPropertyVariableError(d, property, alias.id)
        if (error) throw new Error(error.message)
        value = alias
      } else value = propertyValue(d, property, p.value)
    }
    Components.setProperty(d, n.id, id, value); return { id: n.id, propertyId: id }
  }),
  extension('component.combineVariants', 'Combine main components into a variant set, optionally inside a parent container.', { componentIds: ids, pageId: str, parentId: str, index: { type: 'integer', minimum: 0 }, name: str }, ['componentIds'], true, (d, p, c) => {
    const selected = strings(p.componentIds, 'componentIds')
    let pageId: string
    let parentId: string | undefined
    if (p.parentId !== undefined) {
      parentId = key(p.parentId, 'parentId')
      const parentNode = Object.hasOwn(d.nodes, parentId) ? d.nodes[parentId] : undefined
      const parentPage = d.pages.find(pg => pg.id === parentId)
      if (!parentNode && !parentPage) throw new Error('Unknown component set parent')
      if (parentNode) {
        if (parentNode.componentSet) throw new Error('Component set cannot contain another component set')
        if (!container(parentNode) || parentNode.instance || parentNode.instanceOrigin) throw new Error('Invalid component set parent')
        assertEditableNode(d, parentId)
        assertStructureUnlocked(d, parentId, c.allowLockedIds)
        pageId = pageOf(d, parentId)
      } else {
        assertEditablePage(d, parentId)
        pageId = parentId
      }
    } else {
      pageId = page(d, p, c)
      assertEditablePage(d, pageId)
    }
    for (const id of selected) { component(d, id); assertEditableNode(d, id); assertStructureUnlocked(d, id, c.allowLockedIds); if (pageOf(d, id) !== pageId) throw new Error('Component is on another page') }
    if (p.index !== undefined && (typeof p.index !== 'number' || !Number.isInteger(p.index) || p.index < 0)) throw new Error('Invalid component set index')
    const destination = parentId !== undefined || p.index !== undefined ? { parentId, index: p.index as number | undefined } : undefined
    const id = Components.variantSet(d, selected, pageId, undefined, destination)
    if (p.name !== undefined) d.nodes[id].name = key(p.name, 'name', 200)
    return created(c, id)
  }),
  extension('component.addVariant', 'Clone a main component into a new unique variant.', { componentId: str }, ['componentId'], true, (d, p, c) => {
    const n = component(d, p.componentId)
    assertEditableNode(d, n.id)
    assertStructureUnlocked(d, n.id, c.allowLockedIds)
    return created(c, Components.addVariant(d, n.id, pageOf(d, n.id)))
  }),
  extension('component.setVariants', 'Set variant axis values; component-set combinations must remain unique.', { componentId: str, variants: obj }, ['componentId', 'variants'], true, (d, p, c) => {
    const n = component(d, p.componentId), variants = record(p.variants, 'variants')
    assertEditableNode(d, n.id)
    assertStructureUnlocked(d, n.id, c.allowLockedIds)
    if (!validVariantMap(variants)) throw new Error('Invalid variant axis or value')
    if (n.component) {
      n.component.variants = variants
      if (!syncVariantNameFromProperties(d, n.id) && Object.keys(variants).length && parseVariantName(n.name)) {
        const formatted = formatVariantName(variants)
        if (formatted) n.name = formatted
      }
    }
    return { id: n.id }
  }),
  extension('component.addVariantAxis', 'Add a variant axis to every member of a component set.', { setId: str, name: str, defaultValue: str }, ['setId', 'name'], true, (d, p, c) => {
    const set = requiredNode(d, p.setId), name = key(p.name, 'axis name', 128), value = key(p.defaultValue ?? 'Default', 'axis value', 128)
    if (!set.componentSet) throw new Error('Node is not a component set')
    if (!validVariantAxisName(name) || !validVariantValue(value)) throw new Error('Invalid variant axis or value')
    assertEditableNode(d, set.id)
    assertStructureUnlocked(d, set.id, c.allowLockedIds)
    const members = Components.variantMembers(d, set)
    for (const id of members) { assertEditableNode(d, id); assertStructureUnlocked(d, id, c.allowLockedIds) }
    for (const id of members) {
      const variants = component(d, id).component!.variants
      if (Object.hasOwn(variants, name)) throw new Error('Variant axis already exists')
      variants[name] = value
      syncVariantNameFromProperties(d, id)
    }
    return { id: set.id, axis: name }
  }),
  extension('component.switchVariant', 'Choose an instance variant while preserving matching other axes and overrides.', { nodeId: str, axis: str, value: str }, ['nodeId', 'axis', 'value'], true, (d, p, c) => {
    const n = instance(d, p.nodeId)
    assertEditableNode(d, n.id)
    assertStructureUnlocked(d, n.id, c.allowLockedIds)
    Components.switchVariant(d, n.id, key(p.axis, 'axis', 128), key(p.value, 'value', 128)); return { id: n.id }
  }),
  extension('collection.list', 'List local variable collections and active modes.', {}, [], false, d => list(d.designSystem?.collections).map(c => ({ ...c, activeMode: d.designSystem?.activeModes[c.id] ?? c.defaultMode }))),
  extension('collection.create', 'Create a variable collection with unique named modes.', { id: str, name: str, modes: ids, defaultMode: str }, ['name'], true, (d, p) => {
    const s = system(d), id = newId(s.collections, p.id), modes = strings(p.modes ?? ['Default'], 'modes'), defaultMode = key(p.defaultMode ?? modes[0], 'defaultMode')
    s.collections[id] = { name: key(p.name, 'name', 512), modes, defaultMode }; s.activeModes[id] = defaultMode
    return { id }
  }),
  extension('collection.update', 'Rename a variable collection, change its default mode, or toggle hiddenFromPublishing.', { collectionId: str, name: str, defaultMode: str, hiddenFromPublishing: { type: 'boolean' } }, ['collectionId'], true, (d, p) => {
    const c = resource(d.designSystem?.collections, p.collectionId, 'collection')
    if (p.name !== undefined) c.name = key(p.name, 'name', 512)
    if (p.defaultMode !== undefined) c.defaultMode = key(p.defaultMode, 'defaultMode')
    if (p.hiddenFromPublishing !== undefined) {
      if (typeof p.hiddenFromPublishing !== 'boolean') throw new Error('hiddenFromPublishing must be a boolean')
      if (p.hiddenFromPublishing) c.hiddenFromPublishing = true
      else delete c.hiddenFromPublishing
    }
    return { id: p.collectionId }
  }),
  extension('collection.delete', 'Delete an empty, unreferenced variable collection.', { collectionId: str }, ['collectionId'], true, (d, p) => {
    const id = key(p.collectionId, 'collectionId'), s = d.designSystem
    resource(s?.collections, id, 'collection')
    if (!s) throw new Error('Unknown collection')
    if (Object.entries(s.collections).some(([childId, col]) => childId !== id && col.extendsCollectionId === id)) {
      throw new AutomationError('invalid_operation', 'Collection is extended by another variable collection; delete or detach the extended collection first')
    }
    if (
      Object.values(s.variables).some(v => v.collection === id) ||
      d.pages.some(page => Object.hasOwn(page.variableModes || {}, id)) ||
      Object.values(d.nodes).some(n => bindings(n).some(r => Object.hasOwn(r.variableModes || {}, id)))
    ) {
      throw new AutomationError('invalid_operation', 'Collection is still referenced')
    }
    delete s.collections[id]; delete s.activeModes[id]; return { id }
  }),
  extension('collection.addMode', 'Add a mode, copying each variable value from an existing mode.', { collectionId: str, mode: str, copyFrom: str }, ['collectionId', 'mode'], true, (d, p) => {
    const id = key(p.collectionId), c = resource(d.designSystem?.collections, id, 'collection'), mode = key(p.mode, 'mode'), from = key(p.copyFrom ?? c.defaultMode, 'copyFrom')
    if (c.modes.includes(mode) || !c.modes.includes(from)) throw new Error('Duplicate mode or unknown source mode')
    if (c.modes.length >= resourceLimits().maxVariableModes) throw new Error('Collection mode limit reached')
    c.modes.push(mode)
    for (const v of Object.values(d.designSystem!.variables)) if (v.collection === id) v.values[mode] = copy(v.values[from])
    return { collectionId: id, mode }
  }),
  extension('collection.renameMode', 'Rename a mode and all variable, active, instance-local, and prototype-action references.', { collectionId: str, mode: str, name: str }, ['collectionId', 'mode', 'name'], true, (d, p) => {
    const id = key(p.collectionId), c = resource(d.designSystem?.collections, id, 'collection'), mode = key(p.mode, 'mode'), name = key(p.name, 'name')
    if (!c.modes.includes(mode) || c.modes.includes(name)) throw new Error('Unknown source mode or duplicate destination mode')
    c.modes = c.modes.map(m => m === mode ? name : m)
    if (c.defaultMode === mode) c.defaultMode = name
    if (d.designSystem!.activeModes[id] === mode) d.designSystem!.activeModes[id] = name
    for (const v of Object.values(d.designSystem!.variables)) if (v.collection === id) { v.values[name] = v.values[mode]; delete v.values[mode] }
    if (c.overrides) {
      for (const modes of Object.values(c.overrides)) {
        if (modes && typeof modes === 'object' && Object.hasOwn(modes, mode)) {
          modes[name] = modes[mode]
          delete modes[mode]
        }
      }
    }
    remapVariableModeReferences(d, id, mode, name)
    if (d.designSystem?.sketchContainers) syncSketchSwatchTables(d)
    return { collectionId: id, mode: name }
  }),
  extension('collection.deleteMode', 'Delete a nondefault mode; active and local references must first be changed.', { collectionId: str, mode: str }, ['collectionId', 'mode'], true, (d, p) => {
    const id = key(p.collectionId), c = resource(d.designSystem?.collections, id, 'collection'), mode = key(p.mode, 'mode')
    if (!c.modes.includes(mode)) throw new Error('Unknown mode')
    if (prototypeUsesMode(d, id, mode)) throw new Error('Mode is referenced by a prototype action; update or remove that action first')
    if (Object.values(c.overrides || {}).some(modes => modes && Object.hasOwn(modes, mode))) {
      throw new AutomationError('invalid_operation', 'Mode is still referenced by extended collection overrides')
    }
    if (c.defaultMode === mode || d.designSystem!.activeModes[id] === mode || Object.values(d.nodes).some(n => bindings(n).some(r => r.variableModes?.[id] === mode))) throw new Error('Mode is still referenced or is the default')
    c.modes = c.modes.filter(m => m !== mode)
    for (const v of Object.values(d.designSystem!.variables)) if (v.collection === id) delete v.values[mode]
    return { collectionId: id, mode }
  }),
  extension('collection.setActiveMode', 'Set the document-wide active variable mode.', { collectionId: str, mode: str }, ['collectionId', 'mode'], true, (d, p) => {
    const id = key(p.collectionId), mode = key(p.mode, 'mode'); setVariableMode(d, id, mode); return { collectionId: id, mode }
  }),
  extension('collection.setNodeMode', 'Set an effective local mode, or null to inherit, including replacing root overrides.', { nodeId: str, collectionId: str, mode: nullableStr }, ['nodeId', 'collectionId', 'mode'], true, (d, p, c) => {
    const n = requiredNode(d, p.nodeId), id = key(p.collectionId); resource(d.designSystem?.collections, id, 'collection')
    assertEditableNode(d, n.id)
    assertStructureUnlocked(d, n.id, c.allowLockedIds)
    setEffectiveNodeVariableMode(d, n.id, id, p.mode === null ? undefined : key(p.mode, 'mode')); return { id: n.id }
  }),
  extension('variable.list', 'List local variables, optionally within one collection.', { collectionId: str }, [], false, (d, p) => {
    if (p.collectionId !== undefined) resource(d.designSystem?.collections, p.collectionId, 'collection')
    return list(d.designSystem?.variables).filter(v => p.collectionId === undefined || v.collection === p.collectionId)
  }),
  extension('variable.get', 'Read a local variable and its mode values.', { variableId: str }, ['variableId'], false, (d, p) => ({ id: p.variableId, ...resource(d.designSystem?.variables, p.variableId, 'variable') })),
  extension('variable.create', 'Create a typed variable with a value for every collection mode.', { id: str, name: str, collectionId: str, kind: { enum: variableKinds }, values: obj }, ['name', 'collectionId', 'kind', 'values'], true, (d, p) => {
    const s = system(d), collectionId = key(p.collectionId); resource(s.collections, collectionId, 'collection')
    const sketchColor = p.kind === 'color' && collectionId === SKETCH_COLORS_COLLECTION
    const rawId = p.id === undefined ? (sketchColor ? uid().toUpperCase() : uid()) : key(p.id)
    const id = newId(s.variables, sketchColor && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawId) ? rawId.toUpperCase() : rawId)
    if (isMotionVariable(p.kind) && d.schemaVersion < MOTION_VARIABLE_SCHEMA) d.schemaVersion = MOTION_VARIABLE_SCHEMA
    s.variables[id] = { name: key(p.name, 'name', 512), collection: collectionId, kind: p.kind as Variable['kind'], values: copy(object(p.values, 'values')) as Variable['values'] }
    if (sketchColor) syncSketchSwatchTables(d)
    return { id }
  }),
  extension('variable.update', 'Update a local variable name, description, scopes, codeSyntax, or hiddenFromPublishing without changing its identity or kind.', {
    variableId: str,
    name: str,
    description: str,
    scopes: { type: 'array', items: str },
    codeSyntax: { type: 'object', additionalProperties: { oneOf: [str, { type: 'null' }] } },
    hiddenFromPublishing: { type: 'boolean' },
  }, ['variableId'], true, (d, p) => {
    const id = key(p.variableId, 'variableId')
    const v = resource(d.designSystem?.variables, id, 'variable')
    const hasField = p.name !== undefined || p.description !== undefined || p.scopes !== undefined || p.codeSyntax !== undefined || p.hiddenFromPublishing !== undefined
    if (!hasField) throw new Error('variable.update requires at least one field to update')
    if (p.name !== undefined) v.name = key(p.name, 'name', 512)
    if (p.hiddenFromPublishing !== undefined) {
      if (typeof p.hiddenFromPublishing !== 'boolean') throw new Error('hiddenFromPublishing must be a boolean')
      if (p.hiddenFromPublishing) v.hiddenFromPublishing = true
      else delete v.hiddenFromPublishing
    }
    if (p.description !== undefined) {
      if (typeof p.description !== 'string') throw new Error('Invalid description')
      setVariableDescription(d, id, p.description)
    }
    if (p.scopes !== undefined) {
      if (!Array.isArray(p.scopes) || p.scopes.some(item => typeof item !== 'string')) throw new Error('Invalid variable scopes')
      setVariableScopes(d, id, p.scopes)
    }
    if (p.codeSyntax !== undefined) {
      const entries = object(p.codeSyntax, 'codeSyntax')
      for (const [platform, code] of Object.entries(entries)) {
        if (platform !== 'WEB' && platform !== 'ANDROID' && platform !== 'iOS') {
          throw new Error(`Unsupported codeSyntax platform: ${platform}`)
        }
        if (code === null) setVariableCodeSyntax(d, id, platform, '')
        else if (typeof code === 'string') setVariableCodeSyntax(d, id, platform, code)
        else throw new Error(`Invalid codeSyntax value for ${platform}`)
      }
    }
    if (v.kind === 'color' && (v.collection === SKETCH_COLORS_COLLECTION || (d.designSystem?.sketchContainers && isLocalSketchColorVariable(id, v)))) syncSketchSwatchTables(d)
    return { id }
  }),
  extension('variable.setValue', 'Set one typed mode value or a compatible alias; cycles are rejected.', { variableId: str, mode: str, value: {} }, ['variableId', 'mode', 'value'], true, (d, p) => {
    const id = key(p.variableId, 'variableId')
    const v = resource(d.designSystem?.variables, id, 'variable'), mode = key(p.mode, 'mode'), c = resource(d.designSystem?.collections, v.collection, 'collection')
    if (!c.modes.includes(mode)) throw new Error('Unknown variable mode')
    validateVariableValue(d, v, p.value); v.values[mode] = copy(p.value)
    if (v.kind === 'color' && (v.collection === SKETCH_COLORS_COLLECTION || (d.designSystem?.sketchContainers && isLocalSketchColorVariable(id, v)))) syncSketchSwatchTables(d)
    return { id: p.variableId, mode }
  }),
  extension('variable.delete', 'Delete an unbound variable with no alias references.', { variableId: str }, ['variableId'], true, (d, p) => {
    const id = key(p.variableId); const v = resource(d.designSystem?.variables, id, 'variable')
    if (prototypeUsesVariable(d, id)) throw new Error('Variable is referenced by a prototype action or condition; update or remove it first')
    const s = d.designSystem
    if (!s) throw new Error('Unknown variable')
    const referencedInExtendedOverrides = Object.values(s.collections).some(col =>
      Object.entries(col.overrides || {}).some(([varId, modes]) =>
        varId === id || Object.values(modes || {}).some(value => typeof value === 'object' && value !== null && value.alias === id),
      ),
    )
    if (
      referencedInExtendedOverrides ||
      Object.values(s.variables).some(item => Object.values(item.values).some(value => typeof value === 'object' && value.alias === id)) ||
      Object.values(s.styles).some(style => Object.values(style.bindings || {}).includes(id)) ||
      Object.values(d.nodes).some(n => bindings(n).some(r => Object.values(r.bindings || {}).includes(id)))
    ) {
      throw new AutomationError('invalid_operation', 'Variable is still referenced')
    }
    delete s.variables[id]
    if (v.kind === 'color' && (v.collection === SKETCH_COLORS_COLLECTION || (s.sketchContainers && isLocalSketchColorVariable(id, v)))) syncSketchSwatchTables(d)
    return { id }
  }),
  extension('variable.bind', 'Bind a supported node property to a compatible local variable, including an instance variant axis.', { nodeId: str, path: str, variableId: str }, ['nodeId', 'path', 'variableId'], true, (d, p, c) => {
    const n = requiredNode(d, p.nodeId), path = key(p.path, 'path'), id = key(p.variableId), v = resource(d.designSystem?.variables, id, 'variable')
    assertEditableNode(d, n.id)
    assertStructureUnlocked(d, n.id, c.allowLockedIds)
    if (!variableMatchesPath(path, v.kind)) throw new Error('Variable/property type mismatch')
    if (path.startsWith(VARIANT_BINDING_PREFIX)) {
      const axis = variantBindingAxis(path)
      if (!axis) throw new Error('Unsupported variable binding path: ' + path)
      bindVariantAxisVariable(d, n.id, axis, id)
      return { id: n.id, path, variableId: id }
    }
    if (path.startsWith('layout.') && !n.layout) throw new Error('Binding requires an existing layout')
    if (path.startsWith('sizing.') && !n.sizing) throw new Error('Binding requires sizing')
    if (/^strokes\.(?:[0-9]|1[0-5])\.(?:width|paint\.color)$/.test(path) && !n.strokes[Number(path.split('.')[1])]) throw new Error('Binding stroke index does not exist')
    if (/^strokeWeights\.[0-3]$/.test(path)) {
      if (!supportsIndividualStrokes(n)) throw new Error('Individual stroke weights require a rectangle, frame, or section without a vector network')
      if (d.schemaVersion < INDIVIDUAL_STROKE_SCHEMA) d.schemaVersion = INDIVIDUAL_STROKE_SCHEMA
    }
    if (path === 'text' && n.kind !== 'text') throw new Error('Text binding requires a text node')
    if (path.startsWith('textStyle.') && n.kind !== 'text') throw new Error('Text-style binding requires a text node')
    if (path.startsWith('textStyle.') && !n.textStyle) n.textStyle = defaultTextStyle()
    if (path.startsWith('fills.')) {
      const segments = path.split('.')
      const index = Number(segments[1]), style = n.styleRefs?.fills ? resource(d.designSystem?.styles, n.styleRefs.fills, 'style') : undefined
      const fills = style?.kind === 'paint' ? style.value : n.fills
      if (!Array.isArray(fills) || !fills[index]) throw new Error('Binding fill index does not exist')
      if (segments[2] === 'stops') {
        const paint = fills[index] as { kind?: string; stops?: unknown[] }
        const stopIndex = Number(segments[3])
        if (!Number.isInteger(stopIndex) || !paint.stops || !paint.stops[stopIndex]) {
          throw new Error('Binding stop index does not exist')
        }
      }
    }
    if (path.startsWith('layoutGrids.')) {
      const index = Number(path.split('.')[1])
      if (!Array.isArray(n.layoutGrids) || !Number.isInteger(index) || !n.layoutGrids[index]) throw new Error('Binding layout grid index does not exist')
    }
    if (path.startsWith('effects.')) {
      const segments = path.split('.')
      const index = Number(segments[1])
      const effect = Number.isInteger(index) ? n.effects[index] : undefined
      if (!effect) throw new Error('Binding effect index does not exist')
      if (segments[2] === 'glass' && !effect.glass) throw new Error('Binding effect glass does not exist')
      if (segments[2] === 'noise' && !effect.noise) throw new Error('Binding effect noise does not exist')
      if (segments[2] === 'texture' && !effect.texture) throw new Error('Binding effect texture does not exist')
    }
    if (path.startsWith('strokes.') && path.split('.')[2] === 'paint' && path.split('.')[3] === 'stops') {
      const segments = path.split('.')
      const stroke = n.strokes[Number(segments[1])]
      const stopIndex = Number(segments[4])
      if (!stroke || !Number.isInteger(stopIndex) || !stroke.paint.stops?.[stopIndex]) {
        throw new Error('Binding stop index does not exist')
      }
    }
    n.bindings = { ...n.bindings, [path]: id }; return { id: n.id, path, variableId: id }
  }),
  extension('variable.unbind', 'Remove one supported node variable binding, including an instance variant axis.', { nodeId: str, path: str }, ['nodeId', 'path'], true, (d, p, c) => {
    const n = requiredNode(d, p.nodeId), path = key(p.path, 'path'); variableKindForPath(path)
    assertEditableNode(d, n.id)
    assertStructureUnlocked(d, n.id, c.allowLockedIds)
    if (path.startsWith(VARIANT_BINDING_PREFIX)) {
      const axis = variantBindingAxis(path)
      if (axis) unbindVariantAxisVariable(d, n.id, axis)
      return { id: n.id, path }
    }
    delete n.bindings?.[path]; return { id: n.id, path }
  }),
  extension('variable.resolve', 'Resolve a variable using document modes, inherited node modes, or explicit modes.', { variableId: str, nodeId: str, modes: obj }, ['variableId'], false, (d, p) => {
    const id = key(p.variableId); resource(d.designSystem?.variables, id, 'variable')
    const modes = { ...d.designSystem!.activeModes }
    if (p.nodeId !== undefined) {
      const n = requiredNode(d, p.nodeId), parents = allParents(d), chain: DesignNode[] = [n]
      let at = parents.get(n.id)
      while (at && d.nodes[at]) { chain.unshift(d.nodes[at]); at = parents.get(at) }
      for (const n of chain) {
        const replacing = n.instance && !n.instanceOrigin && Object.hasOwn(n.instance.overrides.$root || {}, 'variableModes')
        if (replacing) Object.assign(modes, n.instance!.overrides.$root.variableModes)
        else {
          if (n.instance && !n.instanceOrigin) Object.assign(modes, d.nodes[n.instance.componentId]?.variableModes)
          Object.assign(modes, n.variableModes)
        }
      }
    }
    if (p.modes !== undefined) Object.assign(modes, record(p.modes, 'modes'))
    for (const [collectionId, mode] of Object.entries(modes)) if (!resource(d.designSystem?.collections, collectionId, 'collection').modes.includes(mode)) throw new Error('Unknown resolution mode')
    return { id, value: variableValue(d.designSystem!, id, modes), modes }
  }),
  extension('style.list', 'List local shared paint, text, effect, and layout-grid styles.', { kind: styleKindSchema }, [], false, (d, p) => {
    if (p.kind !== undefined) styleKind(p.kind)
    return list(d.designSystem?.styles).filter(s => p.kind === undefined || s.kind === p.kind)
  }),
  extension('style.get', 'Read a local shared style.', { styleId: str }, ['styleId'], false, (d, p) => ({ id: p.styleId, ...resource(d.designSystem?.styles, p.styleId, 'style') })),
  extension('style.create', 'Create a local paint, text, effect, or layout-grid style with optional style-level variable bindings and hiddenFromPublishing; this does not publish a cloud library.', { id: str, name: str, kind: styleKindSchema, value: {}, strokes: { type: 'array' }, effects: { type: 'array' }, bindings: obj, hiddenFromPublishing: { type: 'boolean' } }, ['name', 'kind', 'value'], true, (d, p) => {
    const s = system(d), id = newId(s.styles, p.id), kind = styleKind(p.kind), style = { name: key(p.name, 'name', 512), kind, value: copy(p.value) } as Style
    if (p.strokes !== undefined) style.strokes = copy(p.strokes) as Style['strokes']
    if (p.effects !== undefined) style.effects = copy(p.effects) as Style['effects']
    if (p.hiddenFromPublishing !== undefined) {
      if (typeof p.hiddenFromPublishing !== 'boolean') throw new Error('hiddenFromPublishing must be a boolean')
      if (p.hiddenFromPublishing) style.hiddenFromPublishing = true
    }
    if (p.bindings !== undefined) {
      const bindings = styleBindings(p.bindings)
      if (Object.keys(bindings).length) style.bindings = bindings
    }
    if (kind === 'grid') d.schemaVersion = Math.max(d.schemaVersion, 12) as DesignDocument['schemaVersion']
    validateStyle(d, style)
    if (style.strokes?.length || style.effects?.length) d.schemaVersion = Math.max(d.schemaVersion, 12) as DesignDocument['schemaVersion']
    s.styles[id] = style; return { id }
  }),
  extension('style.update', 'Update a local shared style while preserving its kind and references; empty bindings clear style-level variable bindings.', { styleId: str, name: str, value: {}, strokes: { type: 'array' }, effects: { type: 'array' }, bindings: obj, hiddenFromPublishing: { type: 'boolean' } }, ['styleId'], true, (d, p) => {
    const s = resource(d.designSystem?.styles, p.styleId, 'style')
    if (p.name !== undefined) s.name = key(p.name, 'name', 512)
    if (p.hiddenFromPublishing !== undefined) {
      if (typeof p.hiddenFromPublishing !== 'boolean') throw new Error('hiddenFromPublishing must be a boolean')
      if (p.hiddenFromPublishing) s.hiddenFromPublishing = true
      else delete s.hiddenFromPublishing
    }
    if (Object.hasOwn(p, 'value')) s.value = copy(p.value)
    if (p.strokes !== undefined) s.strokes = copy(p.strokes) as Style['strokes']
    if (p.effects !== undefined) s.effects = copy(p.effects) as Style['effects']
    if (p.bindings !== undefined) {
      const bindings = styleBindings(p.bindings)
      if (Object.keys(bindings).length) s.bindings = bindings
      else delete s.bindings
    }
    if (s.kind === 'grid') d.schemaVersion = Math.max(d.schemaVersion, 12) as DesignDocument['schemaVersion']
    validateStyle(d, s)
    if (s.strokes?.length || s.effects?.length) d.schemaVersion = Math.max(d.schemaVersion, 12) as DesignDocument['schemaVersion']
    return { id: p.styleId }
  }),
  extension('style.bindVariable', 'Bind a supported property inside a local paint, text, or effect style to a compatible local variable.', { styleId: str, path: str, variableId: str }, ['styleId', 'path', 'variableId'], true, (d, p) => {
    const id = key(p.styleId), path = key(p.path, 'path'), variableId = key(p.variableId, 'variableId')
    const s = resource(d.designSystem?.styles, id, 'style')
    checkStyleBinding(d, s.kind, path, variableId)
    if (Object.keys(s.bindings ?? {}).length >= 64) throw new Error('Shared style binding budget exceeded')
    s.bindings = { ...(s.bindings ?? {}), [path]: variableId }
    return { id, path, variableId }
  }),
  extension('style.unbindVariable', 'Remove one style-level variable binding while keeping the authored value fallback.', { styleId: str, path: str }, ['styleId', 'path'], true, (d, p) => {
    const id = key(p.styleId), path = key(p.path, 'path')
    const s = resource(d.designSystem?.styles, id, 'style')
    if (!styleBindingAllowed(s.kind, path)) throw new Error(`Shared style binding path does not match style kind: ${path}`)
    if (s.bindings) {
      delete s.bindings[path]
      if (!Object.keys(s.bindings).length) delete s.bindings
    }
    return { id, path }
  }),
  extension('style.delete', 'Delete a style only after every node and override reference has been removed.', { styleId: str }, ['styleId'], true, (d, p) => {
    const id = key(p.styleId); resource(d.designSystem?.styles, id, 'style')
    if (Object.values(d.nodes).some(n => bindings(n).some(r => Object.values(r.styleRefs || {}).includes(id)))) throw new Error('Style is still referenced')
    delete d.designSystem!.styles[id]; return { id }
  }),
  extension('style.apply', 'Apply a compatible shared style to a node. Layout-grid styles bind to frames and replace a single layoutGrid.', { nodeId: str, field: styleFieldSchema, styleId: str }, ['nodeId', 'field', 'styleId'], true, (d, p, c) => {
    const n = requiredNode(d, p.nodeId), field = styleField(p.field), id = key(p.styleId), s = resource(d.designSystem?.styles, id, 'style')
    assertEditableNode(d, n.id)
    assertStructureUnlocked(d, n.id, c.allowLockedIds)
    if (s.kind !== styleFields[field] || (field === 'textStyle' && n.kind !== 'text') || (field === 'layoutGrids' && n.kind !== 'frame'))
      throw new Error('Style/property type mismatch')
    n.styleRefs = { ...n.styleRefs, [field]: id }
    if (field === 'fills') delete n.sketchLayerStyleOverridden
    if (field === 'textStyle') delete n.sketchTextStyleOverridden
    if (field === 'layoutGrids') delete n.layoutGrid
    return { id: n.id, field, styleId: id }
  }),
  extension('style.unapply', 'Remove a shared style reference while retaining currently resolved node values.', { nodeId: str, field: styleFieldSchema }, ['nodeId', 'field'], true, (d, p, c) => {
    const n = requiredNode(d, p.nodeId), field = styleField(p.field)
    assertEditableNode(d, n.id)
    assertStructureUnlocked(d, n.id, c.allowLockedIds)
    const styleId = n.styleRefs?.[field]
    const shared = styleId ? d.designSystem?.styles[styleId] : undefined
    if (field === 'strokes' && shared?.kind === 'paint') materializePaintStyleStrokes(n, shared)
    delete n.styleRefs?.[field]
    if (field === 'fills') delete n.sketchLayerStyleOverridden
    if (field === 'textStyle') delete n.sketchTextStyleOverridden
    return { id: n.id, field }
  }),
]

/** Execute the shared operation on a transaction-owned draft. */
export function executeDesignSystemOperation(draft: DesignDocument, operation: string, params: Params, context?: Partial<AutomationContext>) {
  const extension = designSystemExtensions.find(e => e.name === operation)
  if (!extension) throw new Error(`Unknown design-system operation: ${operation}`)
  const c: AutomationContext = { pageId: context?.pageId ?? draft.pages[0].id, selection: [...(context?.selection || [])], createdIds: [] }
  return { result: extension.execute(draft, params, c), createdIds: c.createdIds, mutates: extension.mutates }
}

/** Standalone immutable helper. Shared API uses the same extension on its atomic draft. */
export function applyDesignSystemOperation(document: DesignDocument, operation: string, params: Params, context?: Partial<AutomationContext>) {
  const next = copy(document)
  const { result, createdIds, mutates } = executeDesignSystemOperation(next, operation, copy(params), context)
  if (mutates) {
    validateDocument(next)
    validateDesignSystemDocument(next)
  }
  return { document: next, result, createdIds }
}
