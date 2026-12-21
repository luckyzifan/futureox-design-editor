import { PluginApiError } from './errors'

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
const INDEXED_PATH = /^(?:fills|strokes)\.(?:[0-9]|1[0-5])\.(?:color|opacity|paint\.color|width)$/
const FILL_BINDING_PATH = /^fills\.(?:[0-9]|1[0-5])\.(?:color|opacity)$/

/** Resolves a figma.setBoundVariable field to its kernel binding path. */
export function variableBindPath(field: string): string {
  const path = BIND_FIELD_PATHS[field] ?? field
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
export function fillBindingWrites(fills: unknown[], currentBindings: Record<string, string> | undefined): FillBindingWrite[] {
  const writes: FillBindingWrite[] = []
  const kept = new Set<string>()
  const bounded = fills.length > 16 ? fills.slice(0, 16) : fills
  bounded.forEach((paint, index) => {
    const bound = paint && typeof paint === 'object' && !Array.isArray(paint)
      ? (paint as { boundVariables?: unknown }).boundVariables
      : undefined
    if (!bound || typeof bound !== 'object' || Array.isArray(bound)) return
    const entries = bound as Record<string, unknown>
    for (const field of ['color', 'opacity'] as const) {
      if (entries[field] === undefined) continue
      const alias = entries[field]
      const id = alias && typeof alias === 'object' && !Array.isArray(alias)
        && (alias as { type?: unknown }).type === 'VARIABLE_ALIAS' && typeof (alias as { id?: unknown }).id === 'string'
        ? (alias as { id: string }).id
        : null
      if (id === null || id === '' || id.length > 128)
        throw new PluginApiError('invalid_value', `fills[${index}].boundVariables.${field} must be a variable alias with a variable id`)
      const path = `fills.${index}.${field}`
      kept.add(path)
      writes.push({ path, variableId: id })
    }
  })
  for (const path of Object.keys(currentBindings ?? {})) {
    if (FILL_BINDING_PATH.test(path) && !kept.has(path)) writes.push({ path, variableId: null })
  }
  return writes
}

/** Exposes official paint-level `boundVariables` on mapped fills so a plugin
 * round-trip (`node.fills = node.fills`) preserves the document bindings. */
export function attachFillBindings(paints: unknown[], bindings: Record<string, string> | undefined): unknown[] {
  if (!bindings || !paints.length) return paints
  return paints.map((paint, index) => {
    const color = bindings[`fills.${index}.color`]
    const opacity = bindings[`fills.${index}.opacity`]
    if ((!color && !opacity) || !paint || typeof paint !== 'object') return paint
    const fill = paint as { type?: unknown; opacity?: unknown; __futureoxPaintOrigin?: unknown }
    return {
      ...paint,
      ...(color && fill.type === 'SOLID' && typeof fill.opacity === 'number' && typeof fill.__futureoxPaintOrigin === 'string'
        ? { __futureoxBoundColorOpacity: { kind: 'view', id: color, value: fill.opacity, origin: fill.__futureoxPaintOrigin } }
        : {}),
      boundVariables: {
        ...(color ? { color: { type: 'VARIABLE_ALIAS', id: color } } : {}),
        ...(opacity ? { opacity: { type: 'VARIABLE_ALIAS', id: opacity } } : {}),
      },
    }
  })
}
