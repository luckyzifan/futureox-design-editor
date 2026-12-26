import { effectiveVariableModesForNode } from '../../design-system'
import type { DesignDocument } from '../../model'
import { hexToFigmaColor, type FigmaColorSpace } from './colors'
import { PluginApiError } from './errors'
import { resourceLimits } from '../../resource-budget'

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
const INDEXED_PATH = /^(?:fills|strokes)\.(?:[0-9]|1[0-5])\.(?:color|opacity|paint\.color|paint\.opacity|width)$/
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
  if (!SCALAR_PATHS.has(path) && !INDEXED_PATH.test(path))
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
  const bounded = paints.length > 16 ? paints.slice(0, 16) : paints
  bounded.forEach((paint, index) => {
    if (!paint || typeof paint !== 'object' || Array.isArray(paint)) return
    const paintObj = paint as { type?: unknown; boundVariables?: unknown; gradientStops?: unknown }
    const bound = paintObj.boundVariables
    if (bound && typeof bound === 'object' && !Array.isArray(bound)) {
      const entries = bound as Record<string, unknown>
      for (const field of ['color', 'opacity'] as const) {
        if (entries[field] === undefined) continue
        const id = parsePaintVariableAliasId(entries[field], `${kind}[${index}].boundVariables.${field}`)
        const path = pathFor(index, field)
        kept.add(path)
        binds.push({ path, variableId: id })
      }
    }
    if (typeof paintObj.type === 'string' && GRADIENT_PAINT_TYPES.has(paintObj.type) && Array.isArray(paintObj.gradientStops)) {
      const boundedStops = paintObj.gradientStops.length > maxStops
        ? paintObj.gradientStops.slice(0, maxStops)
        : paintObj.gradientStops
      boundedStops.forEach((stop, stopIndex) => {
        const stopBound = stop && typeof stop === 'object' && !Array.isArray(stop)
          ? (stop as { boundVariables?: unknown }).boundVariables
          : undefined
        if (!stopBound || typeof stopBound !== 'object' || Array.isArray(stopBound)) return
        const entries = stopBound as Record<string, unknown>
        if (entries.color === undefined) return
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

export function effectBindingWrites(effects: unknown[], currentBindings: Record<string, string> | undefined): FillBindingWrite[] {
  const writes: FillBindingWrite[] = []
  const kept = new Set<string>()
  const fields = ['color', 'radius', 'spread', 'x', 'y'] as const
  const bounded = effects.length > 16 ? effects.slice(0, 16) : effects
  bounded.forEach((effect, index) => {
    const bound = effect && typeof effect === 'object' && !Array.isArray(effect)
      ? (effect as { boundVariables?: unknown }).boundVariables
      : undefined
    if (!bound || typeof bound !== 'object' || Array.isArray(bound)) return
    const entries = bound as Record<string, unknown>
    for (const field of fields) {
      if (entries[field] === undefined) continue
      const alias = entries[field]
      const id = alias && typeof alias === 'object' && !Array.isArray(alias)
        && (alias as { type?: unknown }).type === 'VARIABLE_ALIAS' && typeof (alias as { id?: unknown }).id === 'string'
        ? (alias as { id: string }).id
        : null
      if (id === null || id === '' || id.length > 128)
        throw new PluginApiError('invalid_value', `effects[${index}].boundVariables.${field} must be a variable alias with a variable id`)
      const path = `effects.${index}.${field}`
      kept.add(path)
      writes.push({ path, variableId: id })
    }
  })
  for (const path of Object.keys(currentBindings ?? {})) {
    if (EFFECT_BINDING_PATH.test(path) && !kept.has(path)) writes.push({ path, variableId: null })
  }
  return writes
}

export function layoutGridBindingWrites(grids: unknown[], currentBindings: Record<string, string> | undefined): FillBindingWrite[] {
  const writes: FillBindingWrite[] = []
  const kept = new Set<string>()
  const fields = ['color', 'count', 'sectionSize', 'gutterSize', 'offset'] as const
  const bounded = grids.length > 32 ? grids.slice(0, 32) : grids
  bounded.forEach((grid, index) => {
    const bound = grid && typeof grid === 'object' && !Array.isArray(grid)
      ? (grid as { boundVariables?: unknown }).boundVariables
      : undefined
    if (!bound || typeof bound !== 'object' || Array.isArray(bound)) return
    const entries = bound as Record<string, unknown>
    for (const field of fields) {
      if (entries[field] === undefined) continue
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
type OverlayCollection = { modes: string[]; defaultMode: string }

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

function pendingVariable(document: DesignDocument, pending: readonly unknown[] | undefined, variableId: string): OverlayVariable | undefined {
  const authored = document.designSystem?.variables?.[variableId]
  let found: OverlayVariable | undefined = authored
    ? { collectionId: authored.collection, kind: authored.kind, values: { ...authored.values } }
    : undefined
  for (const raw of pending ?? []) {
    const cmd = record(raw)
    if (!cmd) continue
    if (cmd.type === 'variableCreate' && cmd.id === variableId && typeof cmd.collectionId === 'string' && typeof cmd.kind === 'string') {
      found = { collectionId: cmd.collectionId, kind: cmd.kind, values: { ...(record(cmd.values) ?? {}) } }
    } else if (cmd.type === 'collectionRenameMode' && found && cmd.id === found.collectionId && typeof cmd.mode === 'string' && typeof cmd.name === 'string') {
      if (Object.hasOwn(found.values, cmd.mode)) {
        found.values[cmd.name] = found.values[cmd.mode]
        delete found.values[cmd.mode]
      }
    } else if (cmd.type === 'variableSet' && found && cmd.id === variableId && typeof cmd.mode === 'string') {
      found.values[cmd.mode] = cmd.value
    }
  }
  return found
}

function pendingCollection(document: DesignDocument, pending: readonly unknown[] | undefined, collectionId: string): OverlayCollection | undefined {
  const authored = document.designSystem?.collections?.[collectionId]
  let found: OverlayCollection | undefined = authored
    ? { modes: [...authored.modes], defaultMode: authored.defaultMode }
    : undefined
  for (const raw of pending ?? []) {
    const cmd = record(raw)
    if (!cmd || cmd.id !== collectionId) continue
    if (cmd.type === 'collectionCreate') {
      const modes = Array.isArray(cmd.modes) ? cmd.modes.filter((mode): mode is string => typeof mode === 'string') : []
      found = { modes: modes.length ? modes : ['Mode 1'], defaultMode: modes[0] ?? 'Mode 1' }
    } else if (!found) continue
    else if (cmd.type === 'collectionAddMode' && typeof cmd.mode === 'string') {
      if (!found.modes.includes(cmd.mode)) found.modes.push(cmd.mode)
    } else if (cmd.type === 'collectionRenameMode' && typeof cmd.mode === 'string' && typeof cmd.name === 'string') {
      const index = found.modes.indexOf(cmd.mode)
      if (index >= 0) found.modes[index] = cmd.name
      if (found.defaultMode === cmd.mode) found.defaultMode = cmd.name
    } else if (cmd.type === 'collectionRemoveMode' && typeof cmd.mode === 'string') {
      found.modes = found.modes.filter(mode => mode !== cmd.mode)
    }
  }
  return found
}

function colorAlpha(value: unknown, colorSpace: FigmaColorSpace): number | undefined {
  if (typeof value === 'string') {
    const alpha = hexToFigmaColor(value, colorSpace).a ?? 1
    return Math.min(1, Math.max(0, alpha))
  }
  const raw = record(value)
  if (raw && typeof raw.r === 'number' && typeof raw.g === 'number' && typeof raw.b === 'number') {
    const alpha = typeof raw.a === 'number' && Number.isFinite(raw.a) ? raw.a : 1
    return Math.min(1, Math.max(0, alpha))
  }
  return undefined
}

function variableAlpha(
  document: DesignDocument,
  pending: readonly unknown[] | undefined,
  variableId: string,
  modes: Record<string, string>,
  colorSpace: FigmaColorSpace,
  depth = 0,
): number | undefined {
  if (depth >= 16) return undefined
  const variable = pendingVariable(document, pending, variableId)
  if (!variable || variable.kind !== 'color') return undefined
  const collection = pendingCollection(document, pending, variable.collectionId)
  if (!collection) return undefined
  const selected = modes[variable.collectionId]
  const mode = selected && collection.modes.includes(selected) ? selected : collection.defaultMode
  const value = variable.values[mode] ?? variable.values[collection.defaultMode] ?? Object.values(variable.values)[0]
  const alias = aliasId(value)
  if (alias) return variableAlpha(document, pending, alias, modes, colorSpace, depth + 1)
  return colorAlpha(value, colorSpace)
}

/** Resolve a color variable's alpha in its default mode and at the node's effective modes.
 * Pending plugin commands are applied as an overlay so variables created earlier in the
 * same plugin turn serialize with the correct alpha. */
export function colorVariableAlphas(
  document: DesignDocument,
  pending: readonly unknown[] | undefined,
  variableId: string,
  nodeId: string | undefined,
  colorSpace: FigmaColorSpace,
): ColorVariableAlphas | undefined {
  const defaultAlpha = variableAlpha(document, pending, variableId, {}, colorSpace)
  if (defaultAlpha === undefined) return undefined
  const modes = nodeId && document.nodes[nodeId] ? effectiveVariableModesForNode(document, nodeId) : {}
  const effectiveAlpha = variableAlpha(document, pending, variableId, modes, colorSpace)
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
