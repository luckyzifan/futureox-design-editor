import type { DesignDocument, DesignNode } from './model'
import { cloneValue } from './draft'
import { parseColorInput, parseHex, parsePickerColor } from './color-field'
import { effectiveVariableModesForNode, variableValue } from './design-system'
import { detachSharedStyleFieldInDraft, type SharedStyleField } from './shared-style-apply'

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
): { styleField: SharedStyleField; styleId: string } | undefined {
  const styleField = selectionColorStyleField(field)
  if (!styleField) return undefined
  const direct = node.styleRefs?.[styleField]
  if (direct) return { styleField, styleId: direct }
  // Sketch shared text styles may supply a base solid fill, never authored
  // local rich-text run colors. A variable or explicit style override remains local.
  if (styleField === 'fills' && node.kind === 'text' && path === 'fills.0.color' &&
      !node.sketchTextStyleOverridden && !node.bindings?.[path] &&
      node.fills.length === 1 && node.fills[0].kind === 'solid') {
    const textStyleId = node.styleRefs?.textStyle
    const textStyle = textStyleId ? document?.designSystem?.styles[textStyleId] : undefined
    const value = textStyle?.kind === 'text' ? (textStyle.value as { color?: string; includeColor?: boolean } | undefined) : undefined
    if (textStyleId && value?.includeColor !== false && typeof value?.color === 'string' &&
        canonicalSelectionColor(value.color) === canonicalSelectionColor(node.fills[0].color)) {
      return { styleField: 'textStyle', styleId: textStyleId }
    }
  }
  if (styleField === 'strokes' || styleField === 'effects') {
    const layerStyleId = node.styleRefs?.fills
    if (!layerStyleId) return undefined
    const layerStyle = document?.designSystem?.styles[layerStyleId]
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

const CANONICAL_UNIT = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`
const CANONICAL_COLOR_FN = new RegExp(
  `^color\\(\\s*([a-z][a-z0-9-]*)\\s+(${CANONICAL_UNIT})\\s+(${CANONICAL_UNIT})\\s+(${CANONICAL_UNIT})(?:\\s*\\/\\s*(${CANONICAL_UNIT}))?\\s*\\)$`,
  'i',
)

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
    const channels = [fn[2], fn[3], fn[4]].map(Number)
    const alpha = fn[5] === undefined ? 1 : Number(fn[5])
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
      const variable = separateVariables && binding && document.designSystem?.variables[binding]?.kind === 'color' ? binding : undefined
      const rawStyleId = !variable && separateStyles ? resolvedStyle?.styleId : undefined
      const styleId = rawStyleId && document.designSystem?.styles[rawStyleId] ? rawStyleId : undefined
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
      if (['linear', 'radial', 'angular', 'diamond'].includes(p.kind)) p.stops.forEach((stop, i) => add(stop.color, `${path}.stops.${i}.color`, field, p.opacity))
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
  const detachedFields = new Set<string>()
  let detachedBinding = false
  let detachedStyleRefs = false
  for (const use of uses.filter(use => use.id === node.id)) {
    if (use.linked && !detach) throw new Error('请先将引用颜色转为本地颜色')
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
      const resolvedStyle = resolvedSelectionStyleRef(doc, node, use.field, use.path) ??
        (!doc && use.textColorStyleId && use.path === 'fills.0.color' &&
          node.styleRefs?.textStyle === use.textColorStyleId && !node.sketchTextStyleOverridden && !node.bindings?.[use.path]
          ? { styleField: 'textStyle' as const, styleId: use.textColorStyleId } : undefined) ??
        (!doc && (styleField === 'strokes' || styleField === 'effects') && node.styleRefs?.fills
          ? { styleField: 'fills' as const, styleId: node.styleRefs.fills }
          : undefined)
      // A color variable binding on a text run/fill overrides color independently
      // of the layer's typography textStyle; detaching that variable keeps
      // styleRefs.textStyle intact (#6778).
      if (resolvedStyle && node.styleRefs?.[resolvedStyle.styleField] &&
          !(hasPathBinding && resolvedStyle.styleField === 'textStyle')) {
        const layerStyle = doc?.designSystem?.styles[resolvedStyle.styleId]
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
    const path = use.path.split('.'), last = path.pop()
    if (!last) throw new Error('选区颜色位置已变化')
    let at: any = node
    for (const key of path) at = at?.[key]
    if (!at || typeof at[last] !== 'string') throw new Error('选区颜色位置已变化')
    at[last] = color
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
  const parts = use.path.split('.')
  const last = parts.pop()!
  let at: any = node
  for (const key of parts) at = at?.[key]
  return typeof at?.[last] === 'string' && canonicalSelectionColor(at[last]) === canonicalSelectionColor(groupColor)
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
  const updated = new Set<object>()
  const allowLinkedVariable = !!group.variable
  for (const use of group.uses) {
    if (use.id !== node.id) continue
    const target = opacityTarget(node, use, includeGradients, allowLinkedVariable)
    if (!target || !useMatchesGroupColor(node, use, group.color)) throw new Error('选区颜色位置已变化')
    if (updated.has(target)) continue
    updated.add(target)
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
  const updated = new Set<object>()
  const allowLinkedVariable = !!group.variable
  for (const use of group.uses) {
    if (use.id !== node.id) continue
    const target = opacityTarget(node, use, includeGradients, allowLinkedVariable)
    if (!target || !useMatchesGroupColor(node, use, group.color)) throw new Error('选区颜色位置已变化')
    if (updated.has(target)) continue
    updated.add(target)
    const base = baseline?.get(`${use.id}\0${use.path}`) ?? target.opacity
    target.opacity = Math.max(0, Math.min(1, Number((base + delta).toFixed(4))))
  }
}


/** Gradient paint rows for Selection Colors: Sketch shows one row with the
 * gradient kind and a stop preview instead of splitting each stop into a solid
 * color swatch. */
export type SelectionGradient = {
  key: string
  kind: 'linear' | 'radial' | 'angular' | 'diamond'
  angle: number
  stops: { offset: number; color: string }[]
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
      const signature = `${kind}|${angle}|${stops.map(stop => `${stop.offset}:${canonicalSelectionColor(stop.color)}`).join(',')}|${paint.opacity ?? 1}`
      let row = rows.get(signature)
      if (!row) {
        row = {
          key: `gradient:${kind}:${rows.size}:${signature.slice(0, 64)}`,
          kind, angle, stops, color: stops[0]?.color ?? paint.color,
          uses: [],
        }
        rows.set(signature, row)
      }
      const stopBound = paint.stops.some((_, stopIndex) => !!n.bindings?.[`${path}.stops.${stopIndex}.color`])
      const resolvedStyle = resolvedSelectionStyleRef(document, n, field, path)
      row.uses.push({ id, path, field, linked: !!n.bindings?.[`${path}.color`] || stopBound || !!resolvedStyle })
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
    if (use.id !== node.id || !use.linked) continue
    const path = use.path
    const at = (() => {
      const parts = path.split('.')
      const last = parts.pop()
      if (!last) return undefined
      let cursor: any = node
      for (const part of parts) cursor = cursor?.[part]
      return cursor ? { cursor, last } : undefined
    })()
    if (!at) continue
    let color: string | undefined
    const binding = node.bindings?.[path] ?? node.bindings?.[path.replace(/\.color$/, '')]
    const variable = binding ? document.designSystem?.variables[binding] : undefined
    const system = document.designSystem
    if (binding && system && variable?.kind === 'color') {
      try {
        const resolved = variableValue(system, binding,
          effectiveVariableModesForNode(document, node.id), new Set(), variable.collection)
        if (typeof resolved === 'string' && resolved) color = resolved
      } catch (error) { void error; color = undefined }
    }
    if (!color) {
      const resolvedStyle = resolvedSelectionStyleRef(document, node, use.field, use.path) ??
        (use.textColorStyleId && use.path === 'fills.0.color' &&
          node.styleRefs?.textStyle === use.textColorStyleId && !node.bindings?.[use.path] &&
          !node.sketchTextStyleOverridden
          ? { styleField: 'textStyle' as const, styleId: use.textColorStyleId } : undefined)
      const style = resolvedStyle ? document.designSystem?.styles[resolvedStyle.styleId] : undefined
      if (style) {
        const parts = path.split('.')
        if (resolvedStyle?.styleField === 'textStyle' && style.kind === 'text') {
          color = (style.value as { color?: string } | undefined)?.color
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
      at.cursor[at.last] = color
      if (path.endsWith('.glass.tintColor')) {
        const effect = node.effects[Number(path.split('.')[1])]
        if (effect) effect.color = color
      }
    }
  }
}
