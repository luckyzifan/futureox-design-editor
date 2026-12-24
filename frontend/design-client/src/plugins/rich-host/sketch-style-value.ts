import type { AutomationExtension } from '../../automation'
import type { DesignDocument, Effect, Stroke } from '../../model'
import { setSketchNodeBinding } from '../../sketch-node-bindings'
import { PluginApiError } from './errors'
import { boolean, finite, record, shortText } from './value-guards'

export const SKETCH_STYLE_VALUE_KEY = '__sketchStyleValue'
export const SKETCH_STYLE_FONT_FAMILY_KEY = '__sketchStyleFontFamily'
export const SKETCH_FONT_FAMILY_EXTENSION = 'plugin.sketch.fontFamily'

function parseSketchStyleColor(raw: unknown): { color: string; alpha: number } {
  const clamp = (value: number) => Math.max(0, Math.min(1, value))
  const hex2 = (value: number) => Math.round(clamp(value) * 255).toString(16).padStart(2, '0')
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const color = record(raw, 'Sketch style color')
    const r = finite(color.r, 'Sketch color.r', 0, 1)
    const g = finite(color.g, 'Sketch color.g', 0, 1)
    const b = finite(color.b, 'Sketch color.b', 0, 1)
    const a = color.a === undefined ? 1 : finite(color.a, 'Sketch color.a', 0, 1)
    return { color: `#${hex2(r)}${hex2(g)}${hex2(b)}`, alpha: a }
  }
  if (typeof raw !== 'string') throw new PluginApiError('invalid_value', 'Sketch style color must be a color string')
  let hex = raw.trim().replace(/^#/, '')
  if (/^[0-9a-f]{3}$/i.test(hex)) hex = hex.split('').map(ch => ch + ch).join('') + 'ff'
  else if (/^[0-9a-f]{4}$/i.test(hex)) hex = hex.split('').map(ch => ch + ch).join('')
  else if (/^[0-9a-f]{6}$/i.test(hex)) hex += 'ff'
  else if (!/^[0-9a-f]{8}$/i.test(hex)) throw new PluginApiError('invalid_value', 'Sketch style color must be #rgb, #rgba, #rrggbb, or #rrggbbaa')
  const alpha = parseInt(hex.slice(6, 8), 16) / 255
  return { color: `#${hex.slice(0, 6).toLowerCase()}`, alpha }
}

/** Edit one field without round-tripping unrelated paints, effects or IDs through Figma DTOs. */
export function applySketchStyleValueAssignment(
  working: { strokes: Stroke[]; effects: Effect[] },
  value: unknown,
  patch: Record<string, unknown>,
) {
  const spec = record(value, 'Sketch style update')
  const index = finite(spec.index, 'Sketch style index', 0, Number.MAX_SAFE_INTEGER)
  if (!Number.isInteger(index)) throw new PluginApiError('invalid_value', 'Sketch style index must be an integer')
  if (spec.group === 'border') {
    const border = working.strokes[index]
    if (!border) throw new PluginApiError('invalid_value', 'Sketch border no longer exists')
    let changed: Stroke
    switch (spec.field) {
      case 'thickness':
        changed = { ...border, width: finite(spec.value, 'Sketch border thickness', 0, 10000) }
        break
      case 'enabled': {
        const visible = boolean(spec.value, 'Sketch border enabled')
        changed = { ...border, visible, paint: { ...border.paint, visible } }
        break
      }
      case 'color': {
        const parsed = parseSketchStyleColor(spec.value)
        changed = {
          ...border,
          paint: {
            ...border.paint,
            kind: 'solid',
            color: parsed.color,
            opacity: parsed.alpha,
            visible: true,
          },
        }
        break
      }
      default: throw new PluginApiError('invalid_value', 'Unknown Sketch border field')
    }
    working.strokes = working.strokes.slice()
    working.strokes[index] = changed
    patch.strokes = working.strokes
    return
  }
  if (spec.group === 'blur') {
    const effect = working.effects[index]
    if (!effect || (effect.kind !== 'blur' && effect.kind !== 'gaussian-blur' && effect.kind !== 'background-blur'))
      throw new PluginApiError('invalid_value', 'Sketch blur no longer exists')
    let changed: Effect
    switch (spec.field) {
      case 'enabled': changed = { ...effect, visible: boolean(spec.value, 'Sketch blur enabled') }; break
      case 'radius': changed = { ...effect, radius: finite(spec.value, 'Sketch blur radius', 0, 1000) }; break
      case 'blurType': {
        const type = shortText(spec.value, 'Sketch blur type', 32).toLowerCase()
        if (type !== 'background' && type !== 'gaussian')
          throw new PluginApiError('invalid_value', 'Sketch blur type must be Gaussian or Background')
        changed = { ...effect, kind: type === 'background' ? 'background-blur' : 'blur' }
        break
      }
      default: throw new PluginApiError('invalid_value', 'Unknown Sketch blur field')
    }
    working.effects = working.effects.slice()
    working.effects[index] = changed
    patch.effects = working.effects
    return
  }
  if (spec.group !== 'shadow' && spec.group !== 'inner-shadow')
    throw new PluginApiError('invalid_value', 'Unknown Sketch style group')
  const effect = working.effects[index]
  if (!effect || effect.kind !== spec.group)
    throw new PluginApiError('invalid_value', 'Sketch shadow no longer exists')
  let changed: Effect
  switch (spec.field) {
    case 'enabled': changed = { ...effect, visible: boolean(spec.value, 'Sketch shadow enabled') }; break
    case 'blur': changed = { ...effect, radius: finite(spec.value, 'Sketch shadow blur', 0, 1000) }; break
    case 'color': {
      const parsed = parseSketchStyleColor(spec.value)
      changed = { ...effect, color: parsed.color, opacity: parsed.alpha }
      break
    }
    case 'x':
    case 'y':
    case 'spread':
      changed = { ...effect, [spec.field]: finite(spec.value, 'Sketch shadow offset or spread', -1e7, 1e7) }
      break
    default: throw new PluginApiError('invalid_value', 'Unknown Sketch shadow field')
  }
  working.effects = working.effects.slice()
  working.effects[index] = changed
  patch.effects = working.effects
}

export function handleSketchStyleValueHostOp(
  body: Record<string, unknown>,
  ctx: { sketchCompatibility: boolean; write: (id: string, key: string, value: unknown) => void },
) {
  if (!ctx.sketchCompatibility)
    throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
  ctx.write(shortText(body.id, 'id', 80), SKETCH_STYLE_VALUE_KEY, body)
}

/** Sketch allows text styles to reference a font family that is not installed
 * locally. Record the requested family as local Sketch metadata while keeping
 * the renderable document font identity intact; this avoids inventing fake
 * font bytes or failing document validation. */
export const sketchFontFamilyExtension: AutomationExtension = {
  name: SKETCH_FONT_FAMILY_EXTENSION,
  description: 'Record a Sketch text family reference for a text layer.',
  mutates: true,
  inputSchema: { type: 'object', additionalProperties: true },
  execute(document: DesignDocument, params: Record<string, unknown>) {
    const nodeId = shortText(params.nodeId, 'nodeId', 80)
    const family = shortText(params.family, 'font family', 200)
    const node = document.nodes[nodeId]
    if (!node) throw new PluginApiError('not_found', 'Node does not exist')
    if (node.kind !== 'text') throw new PluginApiError('invalid_kind', 'fontFamily is only available on text')
    setSketchNodeBinding(document, node, 'sketchFontFamily', family)
    return { nodeId, family }
  },
}

export function handleSketchStyleFontFamilyHostOp(
  body: Record<string, unknown>,
  ctx: { sketchCompatibility: boolean; stagedDocument: () => { nodes: Record<string, { kind?: string }> }; requireDesignWrite: () => void; write: (id: string, key: string, value: unknown) => void },
) {
  if (!ctx.sketchCompatibility)
    throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
  ctx.requireDesignWrite()
  const id = shortText(body.id, 'id', 80)
  const family = shortText(body.family, 'fontFamily', 200)
  const node = ctx.stagedDocument().nodes[id]
  if (!node) throw new PluginApiError('not_found', 'Node does not exist')
  if (node.kind !== 'text') throw new PluginApiError('invalid_kind', 'fontFamily is only available on text')
  ctx.write(id, SKETCH_STYLE_FONT_FAMILY_KEY, family)
}
