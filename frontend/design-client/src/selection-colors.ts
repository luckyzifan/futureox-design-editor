import type { DesignDocument, DesignNode, Matrix, Paint } from './model'
import { validColor } from './color'
import { cloneValue } from './draft'
import { parseColorInput, parseHex, parsePickerColor } from './color-field'
import { effectiveVariableModesForNode, variableValue, type DesignSystem } from './design-system'
import { bumpPaintSchemaVersion } from './schema-features'
import { detachSharedStyleFieldInDraft, type SharedStyleField } from './shared-style-apply'
import { sanitizePaintValueForUnmanaged } from './unmanaged-colors'

const ALLOWED_SELECTION_COLOR_PATH = /^(?:fills\.\d+\.(?:color|stops\.\d+\.color|mesh\.points\.\d+\.color)|strokes\.\d+\.paint\.(?:color|stops\.\d+\.color|mesh\.points\.\d+\.color)|effects\.\d+\.(?:color|noise\.secondaryColor|glass\.tintColor)|textRuns\.\d+\.color)$/
const ALLOWED_SELECTION_GRADIENT_PATH = /^(?:fills\.\d+|strokes\.\d+\.paint)$/

function lookupStyle(document: DesignDocument | undefined, styleId: string | undefined) {
  const styles = document?.designSystem?.styles
  return styleId && styles && Object.hasOwn(styles, styleId) ? styles[styleId] : undefined
}

function resolveColorSlot(node: DesignNode, path: string): { owner: Record<string, unknown>; key: string } | null {
  if (!ALLOWED_SELECTION_COLOR_PATH.test(path)) return null
  const segments = path.split('.')
  const last = segments.pop()
  if (!last) return null
  let cursor: unknown = node
  for (const segment of segments) {
    if (cursor === null || cursor === undefined || typeof cursor !== 'object') return null
    if (Array.isArray(cursor)) {
      if (!/^\d+$/.test(segment)) return null
      cursor = cursor[Number(segment)]
    } else {
      const record = cursor as Record<string, unknown>
      if (!Object.hasOwn(record, segment)) return null
      cursor = record[segment]
    }
  }
  if (cursor === null || cursor === undefined || typeof cursor !== 'object' || Array.isArray(cursor)) return null
  const owner = cursor as Record<string, unknown>
  if (!Object.hasOwn(owner, last) || typeof owner[last] !== 'string') return null
  return { owner, key: last }
}

function resolveGradientPaint(node: DesignNode, path: string): Paint | undefined {
  if (!ALLOWED_SELECTION_GRADIENT_PATH.test(path)) return undefined
  const parts = path.split('.')
  if (parts[0] === 'fills') return node.fills[Number(parts[1])]
  if (parts[0] === 'strokes' && parts[2] === 'paint') return node.strokes[Number(parts[1])]?.paint
  return undefined
}

const DETACHABLE_STYLE_FIELDS: ReadonlySet<string> = new Set(['fills', 'strokes', 'effects', 'textStyle'])
function selectionColorStyleField(field: string): SharedStyleField | undefined {
  return DETACHABLE_STYLE_FIELDS.has(field) ? (field as SharedStyleField) : undefined
}

/** Resolve the style ref governing a color field, including shared text styles
 * governing text fills/runs and Sketch shared layer styles stored under
 * `styleRefs.fills` that also define `strokes`/`effects`. */
function resolvedSelectionStyleRef(
  document: DesignDocument | undefined,
  node: DesignNode,
  field: string,
  path?: string,
  options: { includeOverriddenTextStyle?: boolean } = {},
): { styleField: SharedStyleField; styleId: string } | undefined {
  const styleField = selectionColorStyleField(field)
  if (!styleField) return undefined
  const direct = node.styleRefs?.[styleField]
  if (direct) return { styleField, styleId: direct }
  // Sketch shared text styles may supply a base solid fill, never authored
  // local rich-text run colors. A variable or explicit style override remains local.
  if (styleField === 'fills' && node.kind === 'text' && path === 'fills.0.color' &&
      !node.bindings?.[path] &&
      node.fills[0]?.kind === 'solid' &&
      (options.includeOverriddenTextStyle || node.fills.length === 1)) {
    const textStyleId = node.styleRefs?.textStyle
    const textStyle = lookupStyle(document, textStyleId)
    const value = textStyle?.kind === 'text' ? (textStyle.value as { color?: string; includeColor?: boolean } | undefined) : undefined
    if (textStyleId && value?.includeColor !== false && typeof value?.color === 'string') {
      if (options.includeOverriddenTextStyle && node.sketchTextStyleOverridden) {
        return { styleField: 'textStyle', styleId: textStyleId }
      }
      if (!node.sketchTextStyleOverridden &&
          canonicalSelectionColor(value.color) === canonicalSelectionColor(node.fills[0].color)) {
        return { styleField: 'textStyle', styleId: textStyleId }
      }
    }
  }
  if (styleField === 'strokes' || styleField === 'effects') {
    const layerStyleId = node.styleRefs?.fills
    if (!layerStyleId) return undefined
    const layerStyle = lookupStyle(document, layerStyleId)
    if (
      layerStyle?.kind === 'paint' &&
      ((styleField === 'strokes' && (layerStyle.strokes?.length ?? 0) > 0) ||
        (styleField === 'effects' && (layerStyle.effects?.length ?? 0) > 0))
    ) {
      return { styleField: 'fills', styleId: layerStyleId }
    }
  }
  return undefined
}

const CANONICAL_UNIT = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?`
const CANONICAL_COLOR_FN = new RegExp(
  `^color\\(\\s*([a-z][a-z0-9-]*)\\s+(${CANONICAL_UNIT})\\s+(${CANONICAL_UNIT})\\s+(${CANONICAL_UNIT})(?:\\s*\\/\\s*(${CANONICAL_UNIT}))?\\s*\\)$`,
  'i',
)

function parseCanonicalUnit(token: string): number {
  if (token.endsWith('%')) return Number(token.slice(0, -1)) / 100
  return Number(token)
}

function canonicalChannel(value: number): string {
  return Object.is(value, -0) ? '0' : String(value)
}

function hexAlphaByte(input: string): number | undefined {
  const trimmed = input.trim()
  const digits = (trimmed.startsWith('#') ? trimmed.slice(1) : trimmed).toLowerCase()
  if (!/^[0-9a-f]+$/.test(digits)) return undefined
  if (digits.length === 4) return Number.parseInt(digits[3] + digits[3], 16) / 255
  if (digits.length === 8) return Number.parseInt(digits.slice(6), 16) / 255
  return undefined
}

/** Canonical grouping key: keep the full color space and exact numeric channels
 * (not an 8-bit hex rounding) so close wide-gamut/sRGB floats never collapse into
 * one Selection Colors row. Equivalent notations (`#ff0000` and
 * `color(srgb 1 0 0)`) share the same key. */
export function canonicalSelectionColor(color: string): string {
  const picker = parsePickerColor(color)
  if (picker) {
    const alpha = picker.alpha ?? 1
    return `${picker.space}|${picker.rgb.map(canonicalChannel).join('|')}|${canonicalChannel(alpha)}`
  }
  const input = parseColorInput(color)
  if (input) {
    const bytes = parseHex(input.color)
    if (bytes) {
      const alpha = hexAlphaByte(color) ?? (input.opacity !== undefined ? Number(input.opacity) / 100 : 1)
      return `srgb|${bytes.map(byte => canonicalChannel(byte / 255)).join('|')}|${canonicalChannel(alpha)}`
    }
  }
  const trimmed = color.trim()
  const fn = CANONICAL_COLOR_FN.exec(trimmed)
  if (fn) {
    const channels = [fn[2], fn[3], fn[4]].map(parseCanonicalUnit)
    const alpha = fn[5] === undefined ? 1 : parseCanonicalUnit(fn[5])
    if (channels.every(Number.isFinite) && Number.isFinite(alpha)) {
      return `${fn[1].toLowerCase()}|${channels.map(canonicalChannel).join('|')}|${canonicalChannel(alpha)}`
    }
  }
  return `raw|${trimmed.toLowerCase()}`
}

export type ColorUse = { id: string; path: string; field: string; linked: boolean; paintOpacity?: number; textColorStyleId?: string }
export type SelectionColor = { color: string; uses: ColorUse[]; variable?: string; styleId?: string; opacityKey?: string }
export type SelectionColorsOptions = {
  separateVariables?: boolean
  /** Keep shared Paint Style rows separate from local colors of the same hex. */
  separateStyles?: boolean
  /** Split non-variable solid/gradient/effect rows by paint-level opacity (Sketch default). */
  splitOpacity?: boolean
  /** Keep Color Variable rows split by paint-level opacity even when Combine Opacity is enabled
   * (Sketch rule: Combine Opacity works with solid colors and gradients, not Color Variables). */
  splitVariableOpacity?: boolean
  /** Exclude hidden layers and their descendants (Figma Selection Colors only counts visible layers). */
  visibleOnly?: boolean
  /** Exclude gradient stop colors (owned by `selectionGradients` rows instead of solid swatches). */
  excludeGradientStops?: boolean
}

/** Layers that contribute to one existing color entry, first reference first.
 * The entry is the authored color string already shown in the row. Hidden
 * and locked layers stay included. This does not read or write document state. */
export function selectionColorLayerIds(group: Pick<SelectionColor, 'uses'>, document?: DesignDocument): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const use of group.uses) {
    let id = use.id
    if (document) {
      // Materialized instance descendants are internal implementation nodes.
      // Selecting/hovering a color resolves them to the owning SymbolInstance(s)
      // instead of leaking generated descendants into the selection.
      const node = document.nodes[id]
      let cursor = node
      for (let guard = 0; cursor?.instanceOrigin && guard < 32; guard++) {
        const owner = document.nodes[cursor.instanceOrigin.owner]
        if (!owner) break
        id = owner.id
        cursor = owner
      }
    }
    if (seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

export function selectionColors(
  document: DesignDocument,
  selection: readonly string[],
  separateVariablesOrOptions: boolean | SelectionColorsOptions = false,
): SelectionColor[] {
  const opts: SelectionColorsOptions = typeof separateVariablesOrOptions === 'boolean'
    ? { separateVariables: separateVariablesOrOptions }
    : separateVariablesOrOptions
  const separateVariables = !!opts.separateVariables
  const separateStyles = !!opts.separateStyles
  const splitOpacity = !!opts.splitOpacity
  const splitVariableOpacity = !!opts.splitVariableOpacity
  const visibleOnly = !!opts.visibleOnly
  const excludeGradientStops = !!opts.excludeGradientStops
  const seen = new Set<string>(), colors = new Map<string, SelectionColor>()
  // Parsing authored colors is the dominant cost when a selection repeats a
  // palette across many layers; cache the canonical form once per call.
  const normalized = new Map<string, string>()
  const canonicalColor = (color: string) => {
    let value = normalized.get(color)
    if (value !== undefined) return value
    value = canonicalSelectionColor(color)
    normalized.set(color, value)
    return value
  }
  const visit = (id: string) => {
    const n = document.nodes[id]
    if (!n || seen.has(id) || (visibleOnly && !n.visible)) return
    seen.add(id)
    const add = (color: string | undefined, path: string, field: string, paintOpacity?: number) => {
      if (!color) return
      // `#ff0000` and opaque `color(srgb 1 0 0)` are the same authored color,
      // but alpha, gamut space and distinct authored values stay separate.
      const canonical = canonicalColor(color)
      const binding = n.bindings?.[path]
      const resolvedStyle = resolvedSelectionStyleRef(document, n, field, path)
      const variables = document.designSystem?.variables
      const variable = separateVariables && binding && variables && Object.hasOwn(variables, binding) && variables[binding]?.kind === 'color' ? binding : undefined
      const rawStyleId = !variable && separateStyles ? resolvedStyle?.styleId : undefined
      const styleId = rawStyleId && lookupStyle(document, rawStyleId) ? rawStyleId : undefined
      const finiteOpacity = paintOpacity !== undefined && Number.isFinite(paintOpacity)
      const normOpacity = finiteOpacity ? Number((paintOpacity ?? 1).toFixed(4)) : 1
      const useOpacityBucket = variable ? splitVariableOpacity : splitOpacity
      const opacityKey = useOpacityBucket ? normOpacity.toFixed(4) : undefined
      const key = variable !== undefined || styleId !== undefined || opacityKey !== undefined
        ? `${canonical.length}:${canonical}|${variable === undefined ? 'v' : `V${variable.length}:${variable}`}|${styleId === undefined ? 's' : `S${styleId.length}:${styleId}`}|${opacityKey === undefined ? 'o' : `O${opacityKey.length}:${opacityKey}`}`
        : canonical
      let group = colors.get(key)
      if (!group) {
        group = {
          color,
          uses: [],
          ...(variable ? { variable } : {}),
          ...(styleId ? { styleId } : {}),
          ...(opacityKey !== undefined ? { opacityKey } : {}),
        }
        colors.set(key, group)
      }
      group.uses.push({
        id,
        path,
        field,
        linked: !!binding || !!resolvedStyle,
        ...(resolvedStyle?.styleField === 'textStyle' ? { textColorStyleId: resolvedStyle.styleId } : {}),
        ...(finiteOpacity ? { paintOpacity: normOpacity } : {}),
      })
    }
    const paint = (p: DesignNode['fills'][number], path: string, field: string) => {
      if (p.visible === false) return
      if (p.kind === 'solid') add(p.color, `${path}.color`, field, p.opacity)
      if (!excludeGradientStops && ['linear', 'radial', 'angular', 'diamond'].includes(p.kind)) p.stops.forEach((stop, i) => add(stop.color, `${path}.stops.${i}.color`, field, p.opacity))
      if (p.kind === 'mesh' && p.mesh) p.mesh.points.forEach((pt, i) => add(pt.color, `${path}.mesh.points.${i}.color`, field, pt.opacity))
    }
    // A text layer's fill is only the fallback paint for characters without an
    // explicit run color. When styled runs cover the whole string, that fill is
    // a ghost swatch, not a visible color in the selection.
    let runsCoverTextWithColors = false
    if (n.kind === 'text' && n.text.length > 0 && n.textRuns?.length) {
      let cursor = 0
      runsCoverTextWithColors = true
      for (const run of [...n.textRuns].sort((a, b) => a.start - b.start)) {
        if (run.end <= cursor) continue
        if (run.start > cursor || !run.color) { runsCoverTextWithColors = false; break }
        cursor = Math.min(n.text.length, run.end)
        if (cursor >= n.text.length) break
      }
      runsCoverTextWithColors &&= cursor >= n.text.length
    }
    if (!runsCoverTextWithColors) n.fills.forEach((p, i) => paint(p, `fills.${i}`, 'fills'))
    n.strokes.forEach((s, i) => { if (s.visible !== false) paint(s.paint, `strokes.${i}.paint`, 'strokes') })
    n.effects.forEach((effect, i) => {
      if (effect.visible === false) return
      // Multitone noise ignores color/secondaryColor (uses opacity only); do not expose dead swatches (#3162).
      if (effect.kind === 'shadow' || effect.kind === 'inner-shadow' || (effect.kind === 'noise' && effect.noise?.mode !== 'multitone')) {
        add(effect.color, `effects.${i}.color`, 'effects', effect.opacity)
      }
      if (effect.kind === 'noise' && effect.noise?.mode === 'duotone' && effect.noise.secondaryColor) {
        add(effect.noise.secondaryColor, `effects.${i}.noise.secondaryColor`, 'effects', effect.opacity)
      }
      if (effect.kind === 'glass' && effect.glass?.material !== 'clear' && effect.glass?.tintColor) {
        add(effect.glass.tintColor, `effects.${i}.glass.tintColor`, 'effects', 1)
      }
    })
    n.textRuns?.forEach((run, i) => add(run.color, `textRuns.${i}.color`, 'textRuns', 1))
    // Boolean compound operands are geometry, not separately painted layers:
    // never leak their internal colors into Selection Colors.
    if (!n.booleanOperation) n.children.forEach(visit)
  }
  selection.forEach(visit)
  return [...colors.values()]
}

export function replaceSelectionColor(node: DesignNode, uses: ColorUse[], color: string, detach = false, doc?: DesignDocument) {
  const nodeUses = uses.filter(use => use.id === node.id)
  if (!nodeUses.length) return
  if (!validColor(color, doc ? !!doc.colorManagement : true)) throw new Error('无效颜色值')
  for (const use of nodeUses) {
    if (use.linked && !detach) throw new Error('请先将引用颜色转为本地颜色')
    if (!resolveColorSlot(node, use.path)) throw new Error('选区颜色位置已变化')
  }
  const detachedFields = new Set<string>()
  let detachedBinding = false
  let detachedStyleRefs = false
  for (const use of nodeUses) {
    if (detach) {
      const bindings = node.bindings
      const hasPathBinding = !!(bindings && Object.hasOwn(bindings, use.path))
      if (hasPathBinding && bindings) {
        delete bindings[use.path]
        if (!Object.keys(bindings).length) delete node.bindings
        detachedBinding = true
        detachedFields.add(use.field)
      }
      const styleField = selectionColorStyleField(use.field)
      const resolvedStyle =
        resolvedSelectionStyleRef(doc, node, use.field, use.path, { includeOverriddenTextStyle: true }) ??
        (!doc && use.textColorStyleId && use.path === 'fills.0.color' &&
          node.styleRefs?.textStyle === use.textColorStyleId && !node.bindings?.[use.path]
          ? { styleField: 'textStyle' as const, styleId: use.textColorStyleId } : undefined) ??
        (!doc && (styleField === 'strokes' || styleField === 'effects') && node.styleRefs?.fills
          ? { styleField: 'fills' as const, styleId: node.styleRefs.fills }
          : undefined)
      // A color variable binding on a text run/fill overrides color independently
      // of the layer's typography textStyle; detaching that variable keeps
      // styleRefs.textStyle intact (#6778).
      if (resolvedStyle && node.styleRefs?.[resolvedStyle.styleField] &&
          !(hasPathBinding && resolvedStyle.styleField === 'textStyle')) {
        const layerStyle = lookupStyle(doc, resolvedStyle.styleId)
        if (resolvedStyle.styleField === 'fills' && node.sketchLayerStyleOverridden) {
          // Local Sketch overrides already live on the node; drop only the style link
          // without clobbering existing local fills/strokes/effects.
          delete node.styleRefs.fills
          delete node.sketchLayerStyleOverridden
          if (!Object.keys(node.styleRefs).length) delete node.styleRefs
          detachedStyleRefs = true
          detachedFields.add('fills')
          if (styleField) detachedFields.add(styleField)
          if (layerStyle?.strokes?.length) detachedFields.add('strokes')
          if (layerStyle?.effects?.length) detachedFields.add('effects')
        } else if (resolvedStyle.styleField === 'textStyle' && node.sketchTextStyleOverridden) {
          delete node.styleRefs.textStyle
          delete node.sketchTextStyleOverridden
          if (!Object.keys(node.styleRefs).length) delete node.styleRefs
          detachedStyleRefs = true
          detachedFields.add('textStyle')
          detachedFields.add(use.field)
        } else {
          if (detachSharedStyleFieldInDraft(node, resolvedStyle.styleField, doc)) {
            detachedStyleRefs = true
          }
          detachedFields.add(resolvedStyle.styleField)
          detachedFields.add(use.field)
          if (styleField) detachedFields.add(styleField)
          if (resolvedStyle.styleField === 'fills') {
            if (layerStyle?.strokes?.length) detachedFields.add('strokes')
            if (layerStyle?.effects?.length) detachedFields.add('effects')
          }
        }
      }
      if (use.field === 'fills') delete node.sketchLayerStyleOverridden
    }
    const slot = resolveColorSlot(node, use.path)
    if (!slot) throw new Error('选区颜色位置已变化')
    slot.owner[slot.key] = color
    if (doc) {
      if (doc.colorManagement && doc.schemaVersion < 3) doc.schemaVersion = 3
      if (use.path.startsWith('textRuns.') && doc.schemaVersion < 4) doc.schemaVersion = 4
    }
    if (use.path.endsWith('.glass.tintColor')) {
      const effect = node.effects[Number(use.path.split('.')[1])]
      if (effect) effect.color = color
    }
  }
  if (detach && doc && detachedFields.size) {
    const ownerId = node.instanceOrigin?.owner ?? (node.instance && !node.instanceOrigin ? node.id : undefined)
    const key = node.instanceOrigin?.key ?? '$root'
    const owner = ownerId ? doc.nodes[ownerId] : undefined
    if (ownerId && owner?.instance) {
      const overrides = { ...owner.instance.overrides }
      const nextFields: Record<string, unknown> = overrides[key] ? { ...overrides[key] } : {}
      for (const field of detachedFields) {
        if (field === 'fills') nextFields.fills = cloneValue(node.fills)
        else if (field === 'strokes') nextFields.strokes = cloneValue(node.strokes)
        else if (field === 'effects') nextFields.effects = cloneValue(node.effects)
        else if (field === 'textRuns' && node.textRuns) nextFields.textRuns = cloneValue(node.textRuns)
        else if (field === 'textStyle') {
          if (node.textStyle) nextFields.textStyle = cloneValue(node.textStyle)
          if (typeof node.fontSize === 'number') nextFields.fontSize = node.fontSize
        }
      }
      if (detachedStyleRefs) {
        nextFields.styleRefs = node.styleRefs && Object.keys(node.styleRefs).length ? { ...node.styleRefs } : {}
        if (detachedFields.has('fills')) delete nextFields.sketchLayerStyleOverridden
        if (detachedFields.has('textStyle')) delete nextFields.sketchTextStyleOverridden
      }
      if (detachedBinding) {
        nextFields.bindings = node.bindings && Object.keys(node.bindings).length ? { ...node.bindings } : {}
      }
      overrides[key] = nextFields as (typeof overrides)[string]
      owner.instance = { ...owner.instance, overrides }
    }
  }
}

// A text run has no independent opacity field. Never change a variable or
// shared style on behalf of one swatch. Gradients opt in via `includeGradients`
// (for Sketch Selection Colors Combine Opacity).
function opacityTarget(
  node: DesignNode,
  use: ColorUse,
  includeGradients = false,
  allowLinkedVariable = false,
): { opacity: number; color?: string } | undefined {
  if ((use.linked && !allowLinkedVariable) || node.bindings?.[use.path.replace(/color$/, 'opacity')]) return
  const parts = use.path.split('.')
  const [channel, index, tail] = parts
  if (channel === 'effects' && (tail === 'color' || (tail === 'noise' && parts[3] === 'secondaryColor'))) {
    if (node.bindings?.[`effects.${index}.opacity`]) return
    return node.effects[Number(index)]
  }
  const paint = channel === 'fills' ? node.fills[Number(index)]
    : channel === 'strokes' ? node.strokes[Number(index)]?.paint : undefined
  if (paint?.kind === 'solid') return paint
  if (includeGradients && paint && ['linear', 'radial', 'angular', 'diamond'].includes(paint.kind)) {
    const opacityPath = channel === 'fills' ? `fills.${index}.opacity` : `strokes.${index}.paint.opacity`
    if (node.bindings?.[opacityPath]) return
    return paint
  }
  if (paint?.kind === 'mesh' && paint.mesh) {
    const pointIndex = channel === 'fills' && parts[2] === 'mesh' && parts[3] === 'points' ? Number(parts[4])
      : channel === 'strokes' && parts[2] === 'paint' && parts[3] === 'mesh' && parts[4] === 'points' ? Number(parts[5]) : NaN
    if (Number.isInteger(pointIndex)) return paint.mesh.points[pointIndex]
  }
}

function useMatchesGroupColor(node: DesignNode, use: ColorUse, groupColor: string): boolean {
  const slot = resolveColorSlot(node, use.path)
  return !!slot && canonicalSelectionColor(String(slot.owner[slot.key])) === canonicalSelectionColor(groupColor)
}

export function selectionColorOpacity(doc: DesignDocument, group: SelectionColor, includeGradients = false): number | 'mixed' | undefined {
  const allowLinkedVariable = !!group.variable
  let value: number | 'mixed' | undefined
  for (const use of group.uses) {
    const node = doc.nodes[use.id]
    if (!node) continue
    const target = opacityTarget(node, use, includeGradients, allowLinkedVariable)
    if (!target) continue
    value = value === undefined || (typeof value === 'number' && Math.abs(value - target.opacity) <= 1e-6) ? target.opacity : 'mixed'
  }
  return value
}

export function selectionColorOpacityAverage(doc: DesignDocument, group: SelectionColor, includeGradients = false): number | undefined {
  const seen = new Set<object>()
  const allowLinkedVariable = !!group.variable
  let sum = 0
  let count = 0
  for (const use of group.uses) {
    const node = doc.nodes[use.id]
    if (!node) continue
    const target = opacityTarget(node, use, includeGradients, allowLinkedVariable)
    if (!target || seen.has(target)) continue
    seen.add(target)
    sum += target.opacity
    count++
  }
  return count > 0 ? sum / count : undefined
}

export function captureSelectionColorOpacities(doc: DesignDocument, group: SelectionColor, includeGradients = false): Map<string, number> {
  const out = new Map<string, number>()
  const allowLinkedVariable = !!group.variable
  for (const use of group.uses) {
    const node = doc.nodes[use.id]
    if (!node) continue
    const target = opacityTarget(node, use, includeGradients, allowLinkedVariable)
    if (target) out.set(`${use.id}\0${use.path}`, target.opacity)
  }
  return out
}

export function updateSelectionColorOpacity(node: DesignNode, group: SelectionColor, value: number, includeGradients = false) {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('Invalid opacity')
  const targets: Array<{ opacity: number; color?: string }> = []
  const seen = new Set<object>()
  const allowLinkedVariable = !!group.variable
  for (const use of group.uses) {
    if (use.id !== node.id) continue
    const target = opacityTarget(node, use, includeGradients, allowLinkedVariable)
    if (!target || !useMatchesGroupColor(node, use, group.color)) throw new Error('选区颜色位置已变化')
    if (seen.has(target)) continue
    seen.add(target)
    targets.push(target)
  }
  for (const target of targets) {
    target.opacity = value
  }
}

/** Relative opacity shift for Sketch Combine Opacity slider drag: shifts each
 * matching paint by the same delta (clamped to [0, 1]), preserving differences. */
export function shiftSelectionColorOpacity(
  node: DesignNode,
  group: SelectionColor,
  delta: number,
  baseline?: ReadonlyMap<string, number>,
  includeGradients = false,
) {
  if (!Number.isFinite(delta)) throw new Error('Invalid opacity delta')
  const updates: Array<{ target: { opacity: number; color?: string }; nextOpacity: number }> = []
  const seen = new Set<object>()
  const allowLinkedVariable = !!group.variable
  for (const use of group.uses) {
    if (use.id !== node.id) continue
    const target = opacityTarget(node, use, includeGradients, allowLinkedVariable)
    if (!target || !useMatchesGroupColor(node, use, group.color)) throw new Error('选区颜色位置已变化')
    if (seen.has(target)) continue
    seen.add(target)
    const base = baseline?.get(`${use.id}\0${use.path}`) ?? target.opacity
    updates.push({ target, nextOpacity: Math.max(0, Math.min(1, Number((base + delta).toFixed(4)))) })
  }
  for (const { target, nextOpacity } of updates) {
    target.opacity = nextOpacity
  }
}


/** Gradient paint rows for Selection Colors: Sketch and Figma show one row
 * with the gradient kind and a stop preview instead of splitting each stop
 * into a solid color swatch. */
export type SelectionGradient = {
  key: string
  kind: 'linear' | 'radial' | 'angular' | 'diamond'
  angle: number
  stops: { offset: number; color: string }[]
  opacity?: number
  transform?: Matrix
  colorInterpolation?: Paint['colorInterpolation']
  spreadMethod?: Paint['spreadMethod']
  uses: ColorUse[]
  color: string
}

export function selectionGradients(
  document: DesignDocument,
  selection: readonly string[],
  options: { visibleOnly?: boolean } = {},
): SelectionGradient[] {
  const visibleOnly = !!options.visibleOnly
  const seen = new Set<string>()
  const rows = new Map<string, SelectionGradient>()
  const visit = (id: string) => {
    const n = document.nodes[id]
    if (!n || seen.has(id) || (visibleOnly && !n.visible)) return
    seen.add(id)
    const addPaint = (paint: DesignNode['fills'][number], path: string, field: string) => {
      if (paint.visible === false) return
      if (!['linear', 'radial', 'angular', 'diamond'].includes(paint.kind) || !paint.stops?.length) return
      const kind = paint.kind as SelectionGradient['kind']
      const angle = Number.isFinite(paint.angle) ? paint.angle : 0
      const stops = paint.stops.map(stop => ({ offset: stop.offset, color: stop.color }))
      const transformKey = paint.transform ? paint.transform.map(canonicalChannel).join(',') : ''
      const interpKey = paint.colorInterpolation ?? ''
      const spreadKey = paint.spreadMethod ?? ''
      const paintBinding = n.bindings?.[`${path}.color`] ?? n.bindings?.[path] ?? ''
      const opacityBinding = n.bindings?.[`${path}.opacity`] ?? ''
      const stopBindings = paint.stops
        .map((_, stopIndex) => {
          const bound = n.bindings?.[`${path}.stops.${stopIndex}.color`]
          return bound ? `${stopIndex}=${bound}` : ''
        })
        .filter(Boolean)
        .join(',')
      const resolvedStyle = resolvedSelectionStyleRef(document, n, field, path)
      const styleKey = resolvedStyle ? `${resolvedStyle.styleField}:${resolvedStyle.styleId}` : ''
      const signature = [
        kind,
        angle,
        stops.map(stop => `${stop.offset}:${canonicalSelectionColor(stop.color)}`).join(','),
        paint.opacity ?? 1,
        transformKey,
        interpKey,
        spreadKey,
        paintBinding,
        opacityBinding,
        stopBindings,
        styleKey,
      ].join('|')
      let row = rows.get(signature)
      if (!row) {
        row = {
          key: `gradient:${kind}:${rows.size}:${signature.slice(0, 64)}`,
          kind,
          angle,
          stops,
          opacity: paint.opacity,
          ...(paint.transform ? { transform: [...paint.transform] as Matrix } : {}),
          ...(paint.colorInterpolation ? { colorInterpolation: paint.colorInterpolation } : {}),
          ...(paint.spreadMethod ? { spreadMethod: paint.spreadMethod } : {}),
          color: stops[0]?.color ?? paint.color,
          uses: [],
        }
        rows.set(signature, row)
      }
      const linked = Boolean(paintBinding || opacityBinding || stopBindings || resolvedStyle)
      row.uses.push({ id, path, field, linked })
    }
    let runsCoverTextWithColors = false
    if (n.kind === 'text' && n.text.length > 0 && n.textRuns?.length) {
      let cursor = 0
      runsCoverTextWithColors = true
      for (const run of [...n.textRuns].sort((a, b) => a.start - b.start)) {
        if (run.end <= cursor) continue
        if (run.start > cursor || !run.color) { runsCoverTextWithColors = false; break }
        cursor = Math.min(n.text.length, run.end)
        if (cursor >= n.text.length) break
      }
      runsCoverTextWithColors &&= cursor >= n.text.length
    }
    if (!runsCoverTextWithColors) n.fills.forEach((paint, i) => addPaint(paint, `fills.${i}`, 'fills'))
    n.strokes.forEach((stroke, i) => { if (stroke.visible !== false) addPaint(stroke.paint, `strokes.${i}.paint`, 'strokes') })
    if (!n.booleanOperation) n.children.forEach(visit)
  }
  selection.forEach(visit)
  return [...rows.values()]
}

export function replaceSelectionGradient(
  node: DesignNode,
  uses: ColorUse[],
  nextPaint: Pick<Paint, 'kind' | 'color' | 'angle' | 'stops' | 'opacity' | 'transform' | 'colorInterpolation' | 'spreadMethod'>,
  detach = false,
  doc?: DesignDocument,
) {
  const nodeUses = uses.filter(entry => entry.id === node.id)
  if (!nodeUses.length) return
  if (!['solid', 'linear', 'radial', 'angular', 'diamond'].includes(nextPaint.kind)) {
    throw new Error('无效渐变类型')
  }
  if (nextPaint.opacity !== undefined && (!Number.isFinite(nextPaint.opacity) || nextPaint.opacity < 0 || nextPaint.opacity > 1)) {
    throw new Error('Invalid opacity')
  }
  if (nextPaint.angle !== undefined && (!Number.isFinite(nextPaint.angle) || Math.abs(nextPaint.angle) > 1e7)) {
    throw new Error('无效渐变角度')
  }
  if (
    nextPaint.transform != null &&
    (
      !Array.isArray(nextPaint.transform) ||
      nextPaint.transform.length !== 6 ||
      !nextPaint.transform.every(v => Number.isFinite(v) && Math.abs(v) <= 1e7) ||
      Math.abs(nextPaint.transform[0] * nextPaint.transform[3] - nextPaint.transform[1] * nextPaint.transform[2]) < 1e-12
    )
  ) {
    throw new Error('无效渐变变换')
  }
  if (nextPaint.kind !== 'solid') {
    if (!Array.isArray(nextPaint.stops) || nextPaint.stops.length < 2) {
      throw new Error('渐变色标无效')
    }
    for (const stop of nextPaint.stops) {
      if (!stop || !Number.isFinite(stop.offset) || stop.offset < 0 || stop.offset > 1 || !validColor(stop.color, true)) {
        throw new Error('渐变色标无效')
      }
    }
  } else if (nextPaint.stops !== undefined) {
    if (!Array.isArray(nextPaint.stops)) {
      throw new Error('渐变色标无效')
    }
    for (const stop of nextPaint.stops) {
      if (!stop || !Number.isFinite(stop.offset) || stop.offset < 0 || stop.offset > 1 || !validColor(stop.color, true)) {
        throw new Error('渐变色标无效')
      }
    }
  }
  if (nextPaint.color !== undefined && !validColor(nextPaint.color, true)) {
    throw new Error('无效颜色值')
  }
  if (nextPaint.kind === 'solid' && !validColor(nextPaint.color, true)) {
    throw new Error('无效颜色值')
  }
  for (const use of nodeUses) {
    if (use.linked && !detach) throw new Error('请先将引用颜色转为本地颜色')
    if (!resolveGradientPaint(node, use.path)) throw new Error('选区颜色位置已变化')
  }
  const detachedFields = new Set<string>()
  let detachedBinding = false
  let detachedStyleRefs = false
  for (const use of nodeUses) {
    if (detach) {
      const bindings = node.bindings
      if (bindings) {
        const prefix = `${use.path}.`
        for (const key of Object.keys(bindings)) {
          if (key === use.path || key.startsWith(prefix)) {
            delete bindings[key]
            detachedBinding = true
            detachedFields.add(use.field)
          }
        }
        if (!Object.keys(bindings).length) delete node.bindings
      }
      const styleField = selectionColorStyleField(use.field)
      const resolvedStyle = resolvedSelectionStyleRef(doc, node, use.field, use.path) ??
        (!doc && (styleField === 'strokes' || styleField === 'effects') && node.styleRefs?.fills
          ? { styleField: 'fills' as const, styleId: node.styleRefs.fills }
          : undefined)
      if (resolvedStyle && node.styleRefs?.[resolvedStyle.styleField]) {
        const layerStyle = lookupStyle(doc, resolvedStyle.styleId)
        if (resolvedStyle.styleField === 'fills' && node.sketchLayerStyleOverridden) {
          delete node.styleRefs.fills
          delete node.sketchLayerStyleOverridden
          if (!Object.keys(node.styleRefs).length) delete node.styleRefs
          detachedStyleRefs = true
          detachedFields.add('fills')
          if (styleField) detachedFields.add(styleField)
          if (layerStyle?.strokes?.length) detachedFields.add('strokes')
          if (layerStyle?.effects?.length) detachedFields.add('effects')
        } else {
          if (detachSharedStyleFieldInDraft(node, resolvedStyle.styleField, doc)) {
            detachedStyleRefs = true
          }
          detachedFields.add(resolvedStyle.styleField)
          detachedFields.add(use.field)
          if (styleField) detachedFields.add(styleField)
          if (resolvedStyle.styleField === 'fills') {
            if (layerStyle?.strokes?.length) detachedFields.add('strokes')
            if (layerStyle?.effects?.length) detachedFields.add('effects')
          }
        }
      }
      if (use.field === 'fills') delete node.sketchLayerStyleOverridden
    }
    const target = resolveGradientPaint(node, use.path)
    if (!target) throw new Error('选区颜色位置已变化')
    target.kind = nextPaint.kind
    if (nextPaint.kind === 'solid') {
      target.color = nextPaint.color
      target.stops = []
      if (nextPaint.opacity !== undefined) target.opacity = nextPaint.opacity
      delete target.transform
      delete target.colorInterpolation
      delete target.spreadMethod
    } else {
      target.stops = cloneValue(nextPaint.stops)
      target.color = nextPaint.stops[0]?.color ?? nextPaint.color ?? target.color
      if (nextPaint.angle !== undefined) target.angle = nextPaint.angle
      if (nextPaint.opacity !== undefined) target.opacity = nextPaint.opacity
      if (nextPaint.transform) {
        target.transform = [...nextPaint.transform] as Matrix
      } else {
        delete target.transform
      }
      if (nextPaint.colorInterpolation) {
        target.colorInterpolation = nextPaint.colorInterpolation
      } else {
        delete target.colorInterpolation
      }
      if (nextPaint.spreadMethod && target.kind === 'linear') {
        target.spreadMethod = nextPaint.spreadMethod
      } else {
        delete target.spreadMethod
      }
    }
    if (doc) {
      if (!doc.colorManagement) sanitizePaintValueForUnmanaged(target, false)
      bumpPaintSchemaVersion(doc, target)
    }
    detachedFields.add(use.field)
  }
  if (detach && doc && detachedFields.size) {
    const ownerId = node.instanceOrigin?.owner ?? (node.instance && !node.instanceOrigin ? node.id : undefined)
    const key = node.instanceOrigin?.key ?? '$root'
    const owner = ownerId ? doc.nodes[ownerId] : undefined
    if (ownerId && owner?.instance) {
      const overrides = { ...owner.instance.overrides }
      const nextFields: Record<string, unknown> = overrides[key] ? { ...overrides[key] } : {}
      for (const field of detachedFields) {
        if (field === 'fills') nextFields.fills = cloneValue(node.fills)
        else if (field === 'strokes') nextFields.strokes = cloneValue(node.strokes)
      }
      if (detachedStyleRefs) {
        nextFields.styleRefs = node.styleRefs && Object.keys(node.styleRefs).length ? { ...node.styleRefs } : {}
        if (detachedFields.has('fills')) delete nextFields.sketchLayerStyleOverridden
      }
      if (detachedBinding) {
        nextFields.bindings = node.bindings && Object.keys(node.bindings).length ? { ...node.bindings } : {}
      }
      overrides[key] = nextFields as (typeof overrides)[string]
      owner.instance = { ...owner.instance, overrides }
    }
  }
}

function collectionChain(system: DesignSystem, startId: string): string[] | undefined {
  const chain: string[] = []
  const seen = new Set<string>()
  let cur: string | undefined = startId
  while (cur) {
    if (seen.has(cur) || seen.size >= 32) return undefined
    const col: DesignSystem['collections'][string] | undefined = system.collections[cur]
    if (!col) return undefined
    seen.add(cur)
    chain.push(cur)
    cur = col.extendsCollectionId
  }
  return chain
}

function uniqueExtendingInScope(
  system: DesignSystem,
  baseCollectionId: string,
  selections: Record<string, string>,
): string | undefined {
  const baseSelected = Object.hasOwn(selections, baseCollectionId)
  const candidates: Array<{ id: string; chain: string[] }> = []
  for (const cid of Object.keys(selections)) {
    if (cid === baseCollectionId || !Object.hasOwn(system.collections, cid)) continue
    const col = system.collections[cid]
    if (!col.extendsCollectionId) continue
    if (baseSelected && selections[cid] === col.defaultMode) continue
    const chain = collectionChain(system, cid)
    if (chain?.includes(baseCollectionId)) candidates.push({ id: cid, chain })
  }
  if (!candidates.length) return undefined
  if (candidates.length === 1) return candidates[0].id
  candidates.sort((a, b) => b.chain.length - a.chain.length)
  const deepest = candidates[0]
  const deepestSet = new Set(deepest.chain)
  return candidates.slice(1).every(other => deepestSet.has(other.id)) ? deepest.id : undefined
}

/** Mirror Rust `Modes::extending_collection_for`: walk mode scopes from
 * innermost node outward to page and document `activeModes`, returning the
 * active extending collection (or `undefined` when a closer scope explicitly
 * selects the base collection). */
function activeExtendingCollectionForNode(
  document: DesignDocument,
  nodeId: string,
  baseCollectionId: string,
): string | undefined {
  const system = document.designSystem
  if (!system) return undefined
  const parents = new Map<string, string>()
  for (const item of Object.values(document.nodes)) {
    for (const childId of item.children) parents.set(childId, item.id)
  }
  const scopes: Record<string, string>[] = []
  const seen = new Set<string>()
  let current: string | undefined = nodeId
  let rootId: string | undefined
  while (current && !seen.has(current)) {
    seen.add(current)
    const item = document.nodes[current]
    if (!item) break
    rootId = item.id
    const replaces = item.instance && !item.instanceOrigin &&
      Object.hasOwn(item.instance.overrides.$root || {}, 'variableModes')
    if (replaces && item.instance) {
      const overridden = item.instance.overrides.$root.variableModes as Record<string, string> | undefined
      if (overridden) scopes.push(overridden)
    } else {
      if (item.variableModes) scopes.push(item.variableModes)
      if (item.instance && !item.instanceOrigin) {
        const template = document.nodes[item.instance.componentId]
        if (template?.variableModes) scopes.push(template.variableModes)
        if (template) {
          let at = parents.get(template.id)
          const setSeen = new Set<string>()
          while (at && document.nodes[at] && !setSeen.has(at)) {
            setSeen.add(at)
            if (document.nodes[at].componentSet) {
              const setModes = document.nodes[at].variableModes
              if (setModes) scopes.push(setModes)
              break
            }
            at = parents.get(at)
          }
        }
      }
    }
    current = parents.get(current)
  }
  if (rootId) {
    const page = document.pages.find(candidate => candidate.id === rootId || candidate.children.includes(rootId))
    if (page?.variableModes) scopes.push(page.variableModes)
  }
  if (system.activeModes) scopes.push(system.activeModes)
  for (const selections of scopes) {
    const extending = uniqueExtendingInScope(system, baseCollectionId, selections)
    if (extending) return extending
    if (Object.hasOwn(selections, baseCollectionId)) return undefined
  }
  return undefined
}

function stylePaintColorAt(paint: any, parts: readonly string[], offset: number): string | undefined {
  if (!paint || typeof paint !== 'object') return undefined
  if (parts[offset] === 'stops') return paint.stops?.[Number(parts[offset + 1])]?.color
  if (parts[offset] === 'mesh' && parts[offset + 1] === 'points') {
    return paint.mesh?.points?.[Number(parts[offset + 2])]?.color
  }
  if (parts[offset] === 'color') return paint.color
  return undefined
}

/** Resolve the authored color supplied by a Color Variable or shared style for
 * one linked use, then restore it as the local value while keeping the link. */
export function resetSelectionColorOverrides(document: DesignDocument, node: DesignNode, uses: ColorUse[]) {
  for (const use of uses) {
    if (use.id !== node.id) continue
    const overriddenTextStyleUse = Boolean(
      node.sketchTextStyleOverridden &&
      node.kind === 'text' &&
      use.path === 'fills.0.color' &&
      node.styleRefs?.textStyle &&
      !node.bindings?.[use.path],
    )
    if (!use.linked && !overriddenTextStyleUse) continue
    const path = use.path
    const slot = resolveColorSlot(node, path)
    if (!slot) continue
    let color: string | undefined
    const binding = node.bindings?.[path] ?? node.bindings?.[path.replace(/\.color$/, '')]
    const variable = binding ? document.designSystem?.variables[binding] : undefined
    const system = document.designSystem
    if (binding && system && variable?.kind === 'color') {
      try {
        const modes = effectiveVariableModesForNode(document, node.id)
        const extending = activeExtendingCollectionForNode(document, node.id, variable.collection)
        const resolved = variableValue(system, binding, modes, new Set(), extending)
        if (typeof resolved === 'string' && resolved) color = resolved
      } catch (error) { void error; color = undefined }
    }
    if (!color) {
      const resolvedStyle =
        resolvedSelectionStyleRef(document, node, use.field, use.path, { includeOverriddenTextStyle: true }) ??
        (use.path === 'fills.0.color' && node.kind === 'text' && !node.bindings?.[use.path] &&
          node.styleRefs?.textStyle &&
          (!use.textColorStyleId || node.styleRefs.textStyle === use.textColorStyleId)
          ? { styleField: 'textStyle' as const, styleId: node.styleRefs.textStyle } : undefined)
      const style = resolvedStyle ? document.designSystem?.styles[resolvedStyle.styleId] : undefined
      if (style) {
        const parts = path.split('.')
        if (resolvedStyle?.styleField === 'textStyle' && style.kind === 'text') {
          const textValue = style.value as { color?: string; includeColor?: boolean } | undefined
          if (textValue?.includeColor !== false && typeof textValue?.color === 'string') {
            color = textValue.color
          }
        } else if (use.field === 'fills') {
          const index = Number(parts[1])
          const value = Array.isArray(style.value) ? (style.value as any[])[index] : style.value as any
          color = stylePaintColorAt(value, parts, 2)
        } else if (use.field === 'strokes') {
          const index = Number(parts[1])
          const paint = style.strokes?.length
            ? (style.strokes[index]?.paint as any)
            : style.kind === 'paint'
              ? (Array.isArray(style.value) ? (style.value as any[])[index] : style.value as any)
              : undefined
          color = stylePaintColorAt(paint, parts, 3)
        } else if (use.field === 'effects') {
          const index = Number(parts[1])
          const effect = style.effects?.length
            ? (style.effects[index] as any)
            : style.kind === 'effect'
              ? (Array.isArray(style.value) ? (style.value as any[])[index] : style.value as any)
              : undefined
          if (parts[2] === 'glass' && parts[3] === 'tintColor') color = effect?.glass?.tintColor
          else if (parts[2] === 'noise' && parts[3] === 'secondaryColor') color = effect?.noise?.secondaryColor
          else if (parts[2] === 'color') color = effect?.color
        }
      }
    }
    if (typeof color === 'string' && color) {
      slot.owner[slot.key] = color
      if (path.endsWith('.glass.tintColor')) {
        const effect = node.effects[Number(path.split('.')[1])]
        if (effect) effect.color = color
      }
    }
  }
}
