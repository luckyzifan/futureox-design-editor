import type { DesignDocument, DesignNode } from '../../model'
import { hexToFigmaColor, type FigmaColorSpace } from './colors'
import { PluginApiError } from './errors'
import { resourceLimits } from '../../resource-budget'

function componentSetOwner(
  doc: DesignDocument,
  componentId: string,
  parents: ReadonlyMap<string, string>,
): DesignNode | undefined {
  let current = parents.get(componentId)
  for (let depth = 0; current && depth < 128; depth++) {
    const parent = doc.nodes[current]
    if (!parent) return undefined
    if (parent.componentSet) return parent
    if (parent.kind !== 'section' || parent.component || parent.instance) return undefined
    current = parents.get(parent.id)
  }
  return undefined
}

/** Reject invalid guest mode insertion before any queued mutation. */
export function validateNewCollectionMode(modes: readonly string[], name: string): void {
  if (modes.includes(name)) throw new PluginApiError('invalid_value', 'Mode name already exists')
  if (modes.length >= resourceLimits().maxVariableModes) throw new PluginApiError('invalid_value', 'Collection mode limit reached')
}

/** Guest figma field names map onto these kernel binding paths. */
const BIND_FIELD_PATHS: Record<string, string> = {
  characters: 'text',
  itemSpacing: 'layout.gap',
  counterAxisSpacing: 'layout.lineGap',
  paddingTop: 'layout.padding.0',
  paddingRight: 'layout.padding.1',
  paddingBottom: 'layout.padding.2',
  paddingLeft: 'layout.padding.3',
  topLeftRadius: 'radii.0',
  topRightRadius: 'radii.1',
  bottomRightRadius: 'radii.2',
  bottomLeftRadius: 'radii.3',
  fills: 'fills.0.color',
  strokes: 'strokes.0.paint.color',
}
const SCALAR_PATHS = new Set([
  'width', 'height', 'opacity', 'fontSize', 'text', 'visible',
  'layout.gap', 'layout.lineGap',
  'layout.padding.0', 'layout.padding.1', 'layout.padding.2', 'layout.padding.3',
  'radii.0', 'radii.1', 'radii.2', 'radii.3', 'cornerRadius',
])
const FILL_INDEXED_PATH = /^fills\.(?:[0-9]|1[0-5])\.(?:color|opacity)$/
const STROKE_INDEXED_PATH = /^strokes\.(?:[0-9]|1[0-5])\.(?:paint\.color|paint\.opacity|width)$/
const FILL_BINDING_PATH = /^fills\.(?:[0-9]|1[0-5])\.(?:color|opacity)$/
const FILL_STOP_BINDING_PATH = /^fills\.(?:[0-9]|1[0-5])\.stops\.(0|[1-9]\d*)\.color$/
const STROKE_BINDING_PATH = /^strokes\.(?:[0-9]|1[0-5])\.paint\.(?:color|opacity)$/
const STROKE_STOP_BINDING_PATH = /^strokes\.(?:[0-9]|1[0-5])\.paint\.stops\.(0|[1-9]\d*)\.color$/
const EFFECT_BINDING_PATH = /^effects\.(?:[0-9]|1[0-5])\.(?:color|radius|spread|x|y)$/
export const LAYOUT_GRID_BINDING_PATH = /^layoutGrids\.(?:[0-9]|[12][0-9]|3[01])\.(?:color|count|sectionSize|gutterSize|offset)$/

const GRADIENT_PAINT_TYPES = new Set(['GRADIENT_LINEAR', 'GRADIENT_RADIAL', 'GRADIENT_ANGULAR', 'GRADIENT_DIAMOND'])

function isManagedPaintBindingPath(kind: 'fills' | 'strokes', path: string): boolean {
  if (kind === 'fills') {
    if (FILL_BINDING_PATH.test(path)) return true
    const match = FILL_STOP_BINDING_PATH.exec(path)
    return !!match && Number(match[1]) < resourceLimits().maxGradientStops
  }
  if (STROKE_BINDING_PATH.test(path)) return true
  const match = STROKE_STOP_BINDING_PATH.exec(path)
  return !!match && Number(match[1]) < resourceLimits().maxGradientStops
}

function parsePaintVariableAliasId(alias: unknown, label: string): string {
  const id = alias && typeof alias === 'object' && !Array.isArray(alias)
    && (alias as { type?: unknown }).type === 'VARIABLE_ALIAS'
    && typeof (alias as { id?: unknown }).id === 'string'
    ? (alias as { id: string }).id
    : null
  if (id === null || id === '' || id.length > 128)
    throw new PluginApiError('invalid_value', `${label} must be a variable alias with a variable id`)
  return id
}

/** Resolves a figma.setBoundVariable field to its kernel binding path. */
export function variableBindPath(field: string): string {
  const path = Object.hasOwn(BIND_FIELD_PATHS, field) ? BIND_FIELD_PATHS[field] : field
  if (!SCALAR_PATHS.has(path) && !FILL_INDEXED_PATH.test(path) && !STROKE_INDEXED_PATH.test(path))
    throw new PluginApiError('unsupported_api', `setBoundVariable(${field}) is not available`)
  return path
}

export type FillBindingWrite = { path: string; variableId: string | null }

/**
 * Derives the document binding writes for one guest fills write (#4723). A paint
 * that carries `boundVariables` binds its alias; indices whose binding
 * disappears (or that the shorter list no longer covers) unbind, so the stored
 * bindings always match the paints the plugin just wrote.
 */
function paintBindingWritesFor(
  kind: 'fills' | 'strokes',
  paints: unknown[],
  currentBindings: Record<string, string> | undefined,
): FillBindingWrite[] {
  const binds: FillBindingWrite[] = []
  const kept = new Set<string>()
  const pathFor = (index: number, field: 'color' | 'opacity') => kind === 'fills'
    ? `fills.${index}.${field}`
    : `strokes.${index}.paint.${field}`
  const stopPathFor = (index: number, stopIndex: number) => kind === 'fills'
    ? `fills.${index}.stops.${stopIndex}.color`
    : `strokes.${index}.paint.stops.${stopIndex}.color`
  const maxStops = resourceLimits().maxGradientStops
  if (paints.length > 16) {
    throw new PluginApiError('invalid_value', `${kind} must be an array of at most 16 paints`)
  }
  paints.forEach((paint, index) => {
    if (!paint || typeof paint !== 'object' || Array.isArray(paint)) return
    const paintObj = paint as { type?: unknown; boundVariables?: unknown; gradientStops?: unknown }
    const bound = paintObj.boundVariables
    if (bound && typeof bound === 'object' && !Array.isArray(bound)) {
      const entries = bound as Record<string, unknown>
      for (const field of ['color', 'opacity'] as const) {
        if (entries[field] == null) continue
        const id = parsePaintVariableAliasId(entries[field], `${kind}[${index}].boundVariables.${field}`)
        const path = pathFor(index, field)
        kept.add(path)
        binds.push({ path, variableId: id })
      }
    }
    if (typeof paintObj.type === 'string' && GRADIENT_PAINT_TYPES.has(paintObj.type) && Array.isArray(paintObj.gradientStops)) {
      if (paintObj.gradientStops.length > maxStops) {
        throw new PluginApiError('invalid_value', `${kind}[${index}].gradientStops exceeds the maximum stop count (${maxStops})`)
      }
      paintObj.gradientStops.forEach((stop, stopIndex) => {
        const stopBound = stop && typeof stop === 'object' && !Array.isArray(stop)
          ? (stop as { boundVariables?: unknown }).boundVariables
          : undefined
        if (!stopBound || typeof stopBound !== 'object' || Array.isArray(stopBound)) return
        const entries = stopBound as Record<string, unknown>
        if (entries.color == null) return
        const id = parsePaintVariableAliasId(
          entries.color,
          `${kind}[${index}].gradientStops[${stopIndex}].boundVariables.color`,
        )
        const path = stopPathFor(index, stopIndex)
        kept.add(path)
        binds.push({ path, variableId: id })
      })
    }
  })
  const unbinds: FillBindingWrite[] = []
  for (const path of Object.keys(currentBindings ?? {})) {
    if (isManagedPaintBindingPath(kind, path) && !kept.has(path)) unbinds.push({ path, variableId: null })
  }
  return [...unbinds, ...binds]
}

export function fillBindingWrites(fills: unknown[], currentBindings: Record<string, string> | undefined): FillBindingWrite[] {
  return paintBindingWritesFor('fills', fills, currentBindings)
}

export function strokeBindingWrites(strokes: unknown[], currentBindings: Record<string, string> | undefined): FillBindingWrite[] {
  return paintBindingWritesFor('strokes', strokes, currentBindings)
}

const EFFECT_WRITE_FIELDS: ReadonlyArray<readonly [figmaField: string, kernelField: string]> = [
  ['color', 'color'],
  ['radius', 'radius'],
  ['spread', 'spread'],
  ['offsetX', 'x'],
  ['offsetY', 'y'],
  ['x', 'x'],
  ['y', 'y'],
]

const EFFECT_READ_FIELDS: ReadonlyArray<readonly [kernelField: string, figmaField: string]> = [
  ['color', 'color'],
  ['radius', 'radius'],
  ['spread', 'spread'],
  ['x', 'offsetX'],
  ['y', 'offsetY'],
]

export function effectBindingWrites(effects: unknown[], currentBindings: Record<string, string> | undefined): FillBindingWrite[] {
  const writes: FillBindingWrite[] = []
  const kept = new Set<string>()
  if (effects.length > 16) {
    throw new PluginApiError('invalid_value', 'effects must be an array of at most 16 effects')
  }
  effects.forEach((effect, index) => {
    const bound = effect && typeof effect === 'object' && !Array.isArray(effect)
      ? (effect as { boundVariables?: unknown }).boundVariables
      : undefined
    if (!bound || typeof bound !== 'object' || Array.isArray(bound)) return
    const entries = bound as Record<string, unknown>
    for (const [field, kernelField] of EFFECT_WRITE_FIELDS) {
      if (entries[field] == null) continue
      const id = parsePaintVariableAliasId(entries[field], `effects[${index}].boundVariables.${field}`)
      const path = `effects.${index}.${kernelField}`
      if (kept.has(path)) {
        const existing = writes.find(write => write.path === path)
        if (existing && existing.variableId !== id) {
          throw new PluginApiError('invalid_value', `effects[${index}].boundVariables.${field} conflicts with offset alias`)
        }
        continue
      }
      kept.add(path)
      writes.push({ path, variableId: id })
    }
  })
  for (const path of Object.keys(currentBindings ?? {})) {
    if (EFFECT_BINDING_PATH.test(path) && !kept.has(path)) writes.push({ path, variableId: null })
  }
  return writes
}

/** Exposes official Figma effect-level `boundVariables` (`color`, `radius`,
 * `spread`, `offsetX`, `offsetY`) from stored kernel `effects.<i>.*` bindings. */
export function attachEffectBindings(effects: Record<string, unknown>[], bindings: Record<string, string> | undefined): Record<string, unknown>[] {
  if (!bindings || !effects.length) return effects
  return effects.map((mapped, index) => {
    const fields: Record<string, unknown> = {}
    for (const [kernelField, figmaField] of EFFECT_READ_FIELDS) {
      const id = bindings[`effects.${index}.${kernelField}`]
      if (id) fields[figmaField] = { type: 'VARIABLE_ALIAS', id }
    }
    return Object.keys(fields).length ? { ...mapped, boundVariables: fields } : mapped
  })
}

export function layoutGridBindingWrites(grids: unknown[], currentBindings: Record<string, string> | undefined): FillBindingWrite[] {
  const writes: FillBindingWrite[] = []
  const kept = new Set<string>()
  const fields = ['color', 'count', 'sectionSize', 'gutterSize', 'offset'] as const
  if (grids.length > 32) {
    throw new PluginApiError('invalid_value', 'layoutGrids must be an array of at most 32 layout grids')
  }
  grids.forEach((grid, index) => {
    const bound = grid && typeof grid === 'object' && !Array.isArray(grid)
      ? (grid as { boundVariables?: unknown }).boundVariables
      : undefined
    if (!bound || typeof bound !== 'object' || Array.isArray(bound)) return
    const entries = bound as Record<string, unknown>
    for (const field of fields) {
      if (entries[field] == null) continue
      const alias = entries[field]
      const id = alias && typeof alias === 'object' && !Array.isArray(alias)
        && (alias as { type?: unknown }).type === 'VARIABLE_ALIAS' && typeof (alias as { id?: unknown }).id === 'string'
        ? (alias as { id: string }).id
        : null
      if (id === null || id === '' || id.length > 128)
        throw new PluginApiError('invalid_value', `layoutGrids[${index}].boundVariables.${field} must be a variable alias with a variable id`)
      const path = `layoutGrids.${index}.${field}`
      kept.add(path)
      writes.push({ path, variableId: id })
    }
  })
  for (const path of Object.keys(currentBindings ?? {})) {
    if (LAYOUT_GRID_BINDING_PATH.test(path) && !kept.has(path)) writes.push({ path, variableId: null })
  }
  return writes
}

export type ColorVariableAlphas = { defaultAlpha: number; effectiveAlpha: number }

type OverlayVariable = { collectionId: string; kind: string; values: Record<string, unknown> }
type OverlayCollection = {
  modes: string[]
  defaultMode: string
  extendsCollectionId?: string
  overrides?: Record<string, Record<string, unknown>>
}
type OverlaySystem = {
  collections: Record<string, OverlayCollection>
  variables: Record<string, OverlayVariable>
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function aliasId(value: unknown): string | undefined {
  const alias = record(value)
  if (!alias) return undefined
  if (alias.type === 'VARIABLE_ALIAS' && typeof alias.id === 'string') return alias.id
  if (typeof alias.alias === 'string') return alias.alias
  return undefined
}

function overlaySubtreeIds(collections: Record<string, OverlayCollection>, rootId: string): string[] {
  if (!Object.hasOwn(collections, rootId)) return []
  const targets = [rootId]
  const visited = new Set<string>([rootId])
  for (let i = 0; i < targets.length; i++) {
    const parentId = targets[i]
    for (const [childId, col] of Object.entries(collections)) {
      if (col.extendsCollectionId === parentId && !visited.has(childId)) {
        visited.add(childId)
        targets.push(childId)
      }
    }
  }
  return targets
}

function buildOverlaySystem(document: DesignDocument, pending: readonly unknown[] | undefined): OverlaySystem {
  const collections: Record<string, OverlayCollection> = {}
  for (const [id, col] of Object.entries(document.designSystem?.collections ?? {})) {
    const overrides: Record<string, Record<string, unknown>> | undefined = col.overrides
      ? Object.fromEntries(Object.entries(col.overrides).map(([varId, modeMap]) => [varId, { ...modeMap }]))
      : undefined
    collections[id] = {
      modes: [...col.modes],
      defaultMode: col.defaultMode,
      ...(col.extendsCollectionId ? { extendsCollectionId: col.extendsCollectionId } : {}),
      ...(overrides ? { overrides } : {}),
    }
  }
  const variables: Record<string, OverlayVariable> = {}
  for (const [id, variable] of Object.entries(document.designSystem?.variables ?? {})) {
    variables[id] = { collectionId: variable.collection, kind: variable.kind, values: { ...variable.values } }
  }
  for (const raw of pending ?? []) {
    const cmd = record(raw)
    if (!cmd) continue
    if (cmd.type === 'collectionCreate' && typeof cmd.id === 'string') {
      const modes = Array.isArray(cmd.modes) ? cmd.modes.filter((mode): mode is string => typeof mode === 'string') : []
      collections[cmd.id] = { modes: modes.length ? modes : ['Mode 1'], defaultMode: modes[0] ?? 'Mode 1' }
    } else if (cmd.type === 'collectionAddMode' && typeof cmd.id === 'string' && typeof cmd.mode === 'string') {
      for (const targetId of overlaySubtreeIds(collections, cmd.id)) {
        const col = collections[targetId]
        if (col && !col.modes.includes(cmd.mode)) col.modes.push(cmd.mode)
      }
    } else if (cmd.type === 'collectionRenameMode' && typeof cmd.id === 'string' && typeof cmd.mode === 'string' && typeof cmd.name === 'string') {
      const affected = new Set(overlaySubtreeIds(collections, cmd.id))
      for (const targetId of affected) {
        const col = collections[targetId]
        if (!col) continue
        const index = col.modes.indexOf(cmd.mode)
        if (index >= 0) {
          if (!col.modes.includes(cmd.name)) col.modes[index] = cmd.name
          else col.modes.splice(index, 1)
        }
        if (col.defaultMode === cmd.mode) col.defaultMode = cmd.name
        if (col.overrides) {
          for (const modeMap of Object.values(col.overrides)) {
            if (Object.hasOwn(modeMap, cmd.mode)) {
              modeMap[cmd.name] = modeMap[cmd.mode]
              delete modeMap[cmd.mode]
            }
          }
        }
      }
      for (const variable of Object.values(variables)) {
        if (affected.has(variable.collectionId) && Object.hasOwn(variable.values, cmd.mode)) {
          variable.values[cmd.name] = variable.values[cmd.mode]
          delete variable.values[cmd.mode]
        }
      }
    } else if (cmd.type === 'collectionRemoveMode' && typeof cmd.id === 'string' && typeof cmd.mode === 'string') {
      const affected = new Set(overlaySubtreeIds(collections, cmd.id))
      for (const targetId of affected) {
        const col = collections[targetId]
        if (!col) continue
        col.modes = col.modes.filter(mode => mode !== cmd.mode)
        if (col.defaultMode === cmd.mode && col.modes.length > 0) {
          col.defaultMode = col.modes[0]
        }
        if (col.overrides) {
          for (const modeMap of Object.values(col.overrides)) delete modeMap[cmd.mode]
        }
      }
      for (const variable of Object.values(variables)) {
        if (affected.has(variable.collectionId)) delete variable.values[cmd.mode]
      }
    } else if (cmd.type === 'variableCreate' && typeof cmd.id === 'string' && typeof cmd.collectionId === 'string' && typeof cmd.kind === 'string') {
      variables[cmd.id] = { collectionId: cmd.collectionId, kind: cmd.kind, values: { ...(record(cmd.values) ?? {}) } }
    } else if (cmd.type === 'variableSet' && typeof cmd.id === 'string' && typeof cmd.mode === 'string') {
      const variable = Object.hasOwn(variables, cmd.id) ? variables[cmd.id] : undefined
      if (variable) variable.values[cmd.mode] = cmd.value
    }
  }
  return { collections, variables }
}

function overlayInheritanceChain(overlay: OverlaySystem, collectionId: string): string[] | undefined {
  if (!Object.hasOwn(overlay.collections, collectionId)) return undefined
  const chain: string[] = [collectionId]
  const seen = new Set<string>([collectionId])
  let current = collectionId
  for (let depth = 0; depth < 16; depth++) {
    const parentId = overlay.collections[current]?.extendsCollectionId
    if (!parentId) return chain
    if (seen.has(parentId) || !Object.hasOwn(overlay.collections, parentId)) return undefined
    seen.add(parentId)
    chain.push(parentId)
    current = parentId
  }
  return undefined
}

function uniqueExtendingInScope(
  overlay: OverlaySystem,
  baseCollectionId: string,
  scope: Record<string, string>,
): string | undefined {
  const baseSelected = Object.hasOwn(scope, baseCollectionId)
  const candidates: Array<{ id: string; chain: string[] }> = []
  for (const cid of Object.keys(scope)) {
    if (cid === baseCollectionId || !Object.hasOwn(overlay.collections, cid)) continue
    const col = overlay.collections[cid]
    if (!col.extendsCollectionId) continue
    if (baseSelected && scope[cid] === col.defaultMode) continue
    const chain = overlayInheritanceChain(overlay, cid)
    if (chain && chain.includes(baseCollectionId)) candidates.push({ id: cid, chain })
  }
  if (candidates.length === 0) return undefined
  if (candidates.length === 1) return candidates[0].id
  candidates.sort((a, b) => b.chain.length - a.chain.length)
  const deepest = candidates[0]
  const deepestSet = new Set(deepest.chain)
  return candidates.slice(1).every(other => deepestSet.has(other.id)) ? deepest.id : undefined
}

function extendingCollectionForScopes(
  overlay: OverlaySystem,
  baseCollectionId: string,
  scopes: readonly Record<string, string>[],
): string | undefined {
  for (const scope of scopes) {
    const child = uniqueExtendingInScope(overlay, baseCollectionId, scope)
    if (child) return child
    if (Object.hasOwn(scope, baseCollectionId)) return undefined
  }
  return undefined
}

function modeForScopes(
  scopes: readonly Record<string, string>[],
  collectionId: string,
  col: OverlayCollection,
): string {
  for (const scope of scopes) {
    if (Object.hasOwn(scope, collectionId)) {
      const selected = scope[collectionId]
      return col.modes.includes(selected) ? selected : col.defaultMode
    }
  }
  return col.defaultMode
}

/** Ordered innermost-to-outermost mode scopes mirroring Rust `Modes`. */
function nodeModeScopes(
  document: DesignDocument,
  nodeId: string,
  parentIndex?: ReadonlyMap<string, string>,
): Record<string, string>[] {
  const scopes: Record<string, string>[] = []
  const parents = parentIndex ?? (() => {
    const index = new Map<string, string>()
    for (const node of Object.values(document.nodes)) {
      for (const child of node.children) index.set(child, node.id)
    }
    return index
  })()
  const chain: DesignNode[] = []
  const seen = new Set<string>()
  let current: string | undefined = nodeId
  while (current && !seen.has(current)) {
    seen.add(current)
    const node = document.nodes[current]
    if (!node) break
    chain.push(node)
    current = parents.get(current)
  }
  for (const node of chain) {
    const replaces = node.instance && !node.instanceOrigin &&
      Object.hasOwn(node.instance.overrides.$root || {}, 'variableModes')
    if (replaces && node.instance) {
      const rootModes = node.instance.overrides.$root.variableModes as Record<string, string> | undefined
      if (!rootModes || !Object.keys(rootModes).length) continue
      scopes.push(rootModes)
    } else if (node.variableModes && Object.keys(node.variableModes).length) {
      scopes.push(node.variableModes)
    }
    if (node.instance && !node.instanceOrigin) {
      const template = document.nodes[node.instance.componentId]
      if (template?.variableModes && Object.keys(template.variableModes).length) scopes.push(template.variableModes)
      if (template) {
        const set = componentSetOwner(document, template.id, parents)
        if (set?.variableModes && Object.keys(set.variableModes).length) scopes.push(set.variableModes)
      }
    }
  }
  const rootId = chain[chain.length - 1]?.id
  const page = rootId
    ? document.pages.find(candidate => candidate.id === rootId || candidate.children.includes(rootId))
    : undefined
  if (page?.variableModes && Object.keys(page.variableModes).length) scopes.push(page.variableModes)
  if (document.designSystem?.activeModes && Object.keys(document.designSystem.activeModes).length) {
    scopes.push(document.designSystem.activeModes)
  }
  return scopes
}

function colorAlpha(value: unknown, colorSpace: FigmaColorSpace): number | undefined {
  if (typeof value === 'string') {
    const alpha = hexToFigmaColor(value, colorSpace).a ?? 1
    return Math.min(1, Math.max(0, alpha))
  }
  const raw = record(value)
  if (
    raw &&
    typeof raw.r === 'number' && Number.isFinite(raw.r) &&
    typeof raw.g === 'number' && Number.isFinite(raw.g) &&
    typeof raw.b === 'number' && Number.isFinite(raw.b)
  ) {
    if (raw.a !== undefined && (typeof raw.a !== 'number' || !Number.isFinite(raw.a))) return undefined
    const alpha = raw.a === undefined ? 1 : raw.a
    return Math.min(1, Math.max(0, alpha))
  }
  return undefined
}

function variableAlpha(
  overlay: OverlaySystem,
  variableId: string,
  scopes: readonly Record<string, string>[],
  colorSpace: FigmaColorSpace,
  depth = 0,
  collectionHint?: string,
): number | undefined {
  if (depth >= 16) return undefined
  const variable = overlay.variables[variableId]
  if (!variable || variable.kind !== 'color') return undefined
  if (!Object.hasOwn(overlay.collections, variable.collectionId)) return undefined
  let resolveCol = variable.collectionId
  if (collectionHint !== undefined) {
    const hintChain = overlayInheritanceChain(overlay, collectionHint)
    if (hintChain && hintChain.includes(variable.collectionId)) resolveCol = collectionHint
    else resolveCol = extendingCollectionForScopes(overlay, variable.collectionId, scopes) ?? variable.collectionId
  } else {
    resolveCol = extendingCollectionForScopes(overlay, variable.collectionId, scopes) ?? variable.collectionId
  }
  const startCol = overlay.collections[resolveCol]
  if (!startCol) return undefined
  const requestedMode = modeForScopes(scopes, resolveCol, startCol)
  const chain = overlayInheritanceChain(overlay, resolveCol)
  if (!chain) return undefined
  let value: unknown
  for (let step = 0; step < chain.length; step++) {
    const cid = chain[step]
    const col = overlay.collections[cid]
    const mode = step === 0
      ? requestedMode
      : col.modes.includes(requestedMode) ? requestedMode : modeForScopes(scopes, cid, col)
    const overrideVal = col.overrides?.[variableId]?.[mode]
    if (overrideVal !== undefined) {
      value = overrideVal
      break
    }
    if (variable.collectionId === cid) {
      value = variable.values[mode] ?? variable.values[col.defaultMode] ?? Object.values(variable.values)[0]
      break
    }
  }
  const alias = aliasId(value)
  if (alias) return variableAlpha(overlay, alias, scopes, colorSpace, depth + 1, resolveCol)
  return colorAlpha(value, colorSpace)
}

/** Resolve the active collection (extended or base) owning `variableId` at `nodeId`
 * using layered node/page/document mode scopes matching Rust `Modes`. */
export function resolveConsumerVariableCollection(
  document: DesignDocument,
  variableId: string,
  nodeId: string,
  parents?: ReadonlyMap<string, string>,
): string | undefined {
  const variable = document.designSystem?.variables?.[variableId]
  if (!variable || !document.nodes[nodeId]) return undefined
  const overlay = buildOverlaySystem(document, undefined)
  const scopes = nodeModeScopes(document, nodeId, parents)
  return extendingCollectionForScopes(overlay, variable.collection, scopes) ?? variable.collection
}

/** Resolve a color variable's alpha in its default mode and at the node's effective modes.
 * Pending plugin commands are applied as an overlay so variables created earlier in the
 * same plugin turn serialize with the correct alpha, including extended collection overrides. */
export function colorVariableAlphas(
  document: DesignDocument,
  pending: readonly unknown[] | undefined,
  variableId: string,
  nodeId: string | undefined,
  colorSpace: FigmaColorSpace,
): ColorVariableAlphas | undefined {
  const overlay = buildOverlaySystem(document, pending)
  const defaultAlpha = variableAlpha(overlay, variableId, [], colorSpace)
  if (defaultAlpha === undefined) return undefined
  const scopes = nodeId && document.nodes[nodeId] ? nodeModeScopes(document, nodeId) : []
  const effectiveAlpha = variableAlpha(overlay, variableId, scopes, colorSpace)
  return effectiveAlpha === undefined ? undefined : { defaultAlpha, effectiveAlpha }
}

function attachPaintBindings(
  kind: 'fills' | 'strokes',
  paints: unknown[],
  bindings: Record<string, string> | undefined,
): unknown[] {
  if (!bindings || !paints.length) return paints
  const baseFor = (index: number) => kind === 'fills' ? `fills.${index}` : `strokes.${index}.paint`
  return paints.map((paint, index) => {
    const base = baseFor(index)
    const color = bindings[`${base}.color`]
    const opacity = bindings[`${base}.opacity`]
    if (!paint || typeof paint !== 'object') return paint
    const gradientStops = (paint as { gradientStops?: unknown[] }).gradientStops
    let stopsChanged = false
    const stops = Array.isArray(gradientStops) ? gradientStops.map((stop, stopIndex) => {
      const id = bindings[`${base}.stops.${stopIndex}.color`]
      if (!id || !stop || typeof stop !== 'object') return stop
      stopsChanged = true
      return { ...stop, boundVariables: { color: { type: 'VARIABLE_ALIAS', id } } }
    }) : undefined
    if (!color && !opacity && !stopsChanged) return paint
    return {
      ...paint,
      ...(stopsChanged ? { gradientStops: stops } : {}),
      ...((color || opacity) ? { boundVariables: {
        ...(color ? { color: { type: 'VARIABLE_ALIAS', id: color } } : {}),
        ...(opacity ? { opacity: { type: 'VARIABLE_ALIAS', id: opacity } } : {}),
      } } : {}),
    }
  })
}

/** Exposes official paint-level `boundVariables` on mapped fills so a plugin
 * round-trip (`node.fills = node.fills`) preserves the document bindings. */
export function attachFillBindings(paints: unknown[], bindings: Record<string, string> | undefined): unknown[] {
  return attachPaintBindings('fills', paints, bindings)
}

/** Exposes official paint-level and gradient-stop `boundVariables` on mapped
 * strokes so `node.strokes` reads and round-trips match `node.fills`. */
export function attachStrokeBindings(paints: unknown[], bindings: Record<string, string> | undefined): unknown[] {
  return attachPaintBindings('strokes', paints, bindings)
}
