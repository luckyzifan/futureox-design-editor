import {
  applyShapeBuilder,
  MAX_SHAPE_BUILDER_INPUTS,
  previewShapeBuilder,
} from '../shape-builder'
import type { AutomationExtension } from './types'

const ids = {
  type: 'array',
  minItems: 1,
  maxItems: MAX_SHAPE_BUILDER_INPUTS,
  uniqueItems: true,
  items: { type: 'string', minLength: 1, maxLength: 128 },
}

export const shapeBuilderExtensions: AutomationExtension[] = [
  {
    name: 'vector.shapeBuilder.preview',
    description:
      'Find connected cubic regions across 1–64 selected shapes, visible strokes, and open divider lines. Read-only; region IDs refer to this exact geometry.',
    mutates: false,
    inputSchema: {
      type: 'object',
      properties: { ids },
      required: ['ids'],
      additionalProperties: false,
    },
    execute(doc, params) {
      const p = previewShapeBuilder(doc, params.ids as string[])
      return { regions: p.regions, warnings: p.warnings, fingerprint: p.fingerprint }
    },
  },
  {
    name: 'vector.shapeBuilder.apply',
    description:
      'Atomically merge or erase selected connected regions, preserving all other regions and remapping solid/gradient/image paints. Supports typed batch/undo/FD.',
    mutates: true,
    inputSchema: {
      type: 'object',
      properties: {
        ids,
        regionIds: { ...ids, maxItems: 512 },
        mode: { enum: ['merge', 'erase'] },
        fingerprint: { type: 'string', minLength: 1, maxLength: 4000000 },
      },
      required: ['ids', 'regionIds', 'mode', 'fingerprint'],
      additionalProperties: false,
    },
    execute(doc, params, context) {
      const p = previewShapeBuilder(doc, params.ids as string[])
      if (p.fingerprint !== params.fingerprint) throw new Error('Shape Builder preview is stale')
      const created = applyShapeBuilder(
        doc,
        p,
        params.regionIds as string[],
        params.mode as 'merge' | 'erase',
      )
      context.selection = created
      context.createdIds.push(...created)
      return { ids: created, warnings: p.warnings }
    },
  },
]
