import type { AutomationExtension } from '../../automation'
import { allParents } from '../../geometry'
import type { DesignDocument } from '../../model'
import { sketchSourceOverrideInventory, writeSketchSourceOverrides } from '../../sketch-source-overrides'
import { PluginApiError } from './errors'
import { boolean, shortText } from './value-guards'

function sourceOverrides(document: DesignDocument, id: string) {
  const source = document.nodes[id]
  if (!source?.component || source.instance || source.instanceOrigin)
    throw new PluginApiError('invalid_kind', 'Sketch overrides require an authored Symbol Source')
  const inventory = sketchSourceOverrideInventory(document, source)
  if (!inventory) throw new PluginApiError('invalid_value', 'Invalid Sketch override inventory')
  return { source, inventory }
}

export function listSketchSourceOverrides(document: DesignDocument, id: string) {
  const { inventory } = sourceOverrides(document, id)
  if (inventory.rows.length > 1024)
    throw new PluginApiError('plugin_limit', 'Sketch Symbol Source has too many overrides')
  return inventory.rows.map(row => ({
    id: inventory.entries[row.at].overrideName, path: row.targetKey, property: row.field, editable: row.enabled,
  }))
}

export function sketchSourceOverrideParams(body: Record<string, unknown>) {
  return {
    id: shortText(body.id, 'Symbol Source id', 80),
    overrideId: shortText(body.overrideId, 'Sketch override id', 4096),
    editable: boolean(body.editable, 'editable'),
  }
}

export const sketchSourceOverrideExtension: AutomationExtension = {
  name: 'plugin.sketch.setSourceOverrideEditable',
  description: 'Change editability of one resolved authored Sketch Symbol Source override.',
  mutates: true,
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 80 },
      overrideId: { type: 'string', minLength: 1, maxLength: 4096 },
      editable: { type: 'boolean' },
    },
    required: ['id', 'overrideId', 'editable'],
    additionalProperties: false,
  },
  execute(document, body) {
    const { id, overrideId, editable } = sketchSourceOverrideParams(body)
    const { source, inventory } = sourceOverrides(document, id)
    const parents = allParents(document)
    for (let cursor: string | undefined = id; cursor; cursor = parents.get(cursor)) {
      if (document.nodes[cursor]?.locked) throw new PluginApiError('locked', 'Symbol Source or parent is locked')
      if (document.nodes[cursor]?.instance) throw new PluginApiError('unsupported_api', 'Cannot edit an instance projection')
    }
    const matching = inventory.entries.flatMap((entry, at) => entry.overrideName === overrideId ? [at] : [])
    if (matching.length !== 1 || !inventory.rows.some(row => row.at === matching[0]))
      throw new PluginApiError('invalid_value', 'Sketch override is unresolved or ambiguous')
    const at = matching[0]
    if (inventory.entries[at].canOverride !== editable) {
      const entries = inventory.entries.map((entry, i) => i === at ? { ...entry, canOverride: editable } : entry)
      writeSketchSourceOverrides(document, source, entries)
      if (sketchSourceOverrideInventory(document, source)?.entries[at].canOverride !== editable)
        throw new PluginApiError('unsupported_api', 'Editability is disabled for this Symbol Source')
    }
    return null
  },
}
