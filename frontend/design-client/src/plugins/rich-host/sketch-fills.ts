import type { DesignDocument, DesignNode, Paint } from '../../model'
import { resourceLimits } from '../../resource-budget'
import { PluginApiError } from './errors'
import { boolean, record, shortText } from './value-guards'

/** Internal staged assignment that flips only Paint.visible on one existing fill. */
export const SKETCH_FILL_ENABLED_KEY = '__sketchFillEnabled'

const MAX_SKETCH_FILLS = resourceLimits().maxFillsPerLayer

function parseFillIndex(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= MAX_SKETCH_FILLS)
    throw new PluginApiError('invalid_value', `Sketch fill index must be an integer from 0 to ${MAX_SKETCH_FILLS - 1}`)
  return value
}

/** Update only visibility of the existing paint; never rebuild or normalize it. */
export function applySketchFillEnabledAssignment(
  working: { fills: Paint[] },
  value: unknown,
  patch: Record<string, unknown>,
) {
  const spec = record(value, 'Sketch fill update')
  const index = parseFillIndex(spec.index)
  const enabled = boolean(spec.enabled, 'Sketch fill enabled')
  if (index >= working.fills.length) throw new PluginApiError('invalid_value', 'Sketch fill index does not exist')
  working.fills = working.fills.map((paint, current) =>
    current === index ? { ...paint, visible: enabled } : paint)
  patch.fills = working.fills
}

/** Host RPC for Sketch `style.fills[i].enabled` writes. */
export function handleSketchFillHostOp(
  op: string,
  body: Record<string, unknown>,
  ctx: {
    sketchCompatibility: boolean
    stagedDocument: () => DesignDocument
    requireDesignWrite: () => void
    write: (id: string, key: string, value: unknown) => void
  },
): { handled: boolean; value?: unknown } {
  if (op !== 'setSketchFillEnabled') return { handled: false }
  if (!ctx.sketchCompatibility)
    throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
  ctx.requireDesignWrite()
  const id = shortText(body.id, 'id', 80)
  const index = parseFillIndex(body.index)
  const enabled = boolean(body.enabled, 'Sketch fill enabled')
  const node: DesignNode | undefined = ctx.stagedDocument().nodes[id]
  if (!node) throw new PluginApiError('not_found', 'Node does not exist')
  if (index >= node.fills.length) throw new PluginApiError('invalid_value', 'Sketch fill index does not exist')
  if ((node.fills[index].visible !== false) === enabled) return { handled: true, value: enabled }
  ctx.write(id, SKETCH_FILL_ENABLED_KEY, { index, enabled })
  return { handled: true, value: enabled }
}
