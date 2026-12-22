import type { Effect, Stroke } from '../../model'
import { PluginApiError } from './errors'
import { boolean, finite, record, shortText } from './value-guards'

export const SKETCH_STYLE_VALUE_KEY = '__sketchStyleValue'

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
    if (spec.field !== 'thickness') throw new PluginApiError('invalid_value', 'Unknown Sketch border field')
    const width = finite(spec.value, 'Sketch border thickness', 0, 10000)
    working.strokes = working.strokes.slice()
    working.strokes[index] = { ...border, width }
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
