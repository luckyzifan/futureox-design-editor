import type { AutomationExtension } from '../../automation'
import { allParents, apply, unionBounds } from '../../geometry'
import { selectionParentBounds } from '../../canvas-view'
import { frameCropPatches } from '../../selection-properties'
import type { DesignDocument } from '../../model'
import { setSketchNodeBinding, sketchOrdinaryGroupBinding } from '../../sketch-node-bindings'
import { PluginApiError } from './errors'

export const sketchOrdinaryGroupExtension: AutomationExtension = {
  name: 'plugin.sketch.markOrdinaryGroup',
  description: 'Persist a Sketch adapter container tag without changing the underlying frame paint model.',
  mutates: true,
  inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1, maxLength: 80 } }, required: ['id'], additionalProperties: false },
  execute(document, params) {
    const target = document.nodes[String(params.id)]
    if (!target || target.kind !== 'frame')
      throw new PluginApiError('invalid_value', 'Sketch ordinary-group tagging requires a frame')
    setSketchNodeBinding(document, target, sketchOrdinaryGroupBinding, 'true')
    return { id: target.id }
  },
}


export function sketchGroupFitPatches(doc: DesignDocument, id: string, allowLockedIds?: ReadonlySet<string>, compatibility?: { pluginId: string; command?: string }) {
  const node = doc.nodes[id]
  if (!node) throw new PluginApiError('not_found', 'Group does not exist')
  if ((node.kind !== 'frame' && node.kind !== 'group') || (node.layout && node.layout.mode !== 'none'))
    throw new PluginApiError('unsupported_api', 'Adjust to Fit requires an ordinary Sketch group')
  if (!node.children.length) return []
  const parents = allParents(doc)
  for (let cursor: string | undefined = id; cursor !== undefined; cursor = parents.get(cursor)) {
    if (doc.nodes[cursor]?.locked && !allowLockedIds?.has(cursor)) throw new PluginApiError('locked', 'Group or its parent is locked')
    if (cursor === id) {
      const parent = doc.nodes[parents.get(cursor) ?? '']
      if (parent?.layout && parent.layout.mode !== 'none' && !node.sizing?.absolute)
        throw new PluginApiError('unsupported_api', 'Adjust to Fit cannot rebase a group positioned by its parent layout')
    }
  }
  // The author's v1.2.2 normal commands fit visible children, while its
  // include-invisible commands use separate frame math. Other APIs are unchanged.
  const visibleOnly = compatibility?.pluginId === 'com.andyault.adjusttofit' &&
    (compatibility.command === 'adjust-selected' || compatibility.command === 'adjust-nested')
  const children = visibleOnly ? node.children.filter(child => doc.nodes[child]?.visible) : node.children
  if (!children.length) return []
  const box = unionBounds(children.map(child => selectionParentBounds(doc, child)))
  if (![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.width <= 0 || box.height <= 0)
    throw new PluginApiError('invalid_value', 'Group children do not have a finite non-empty bounds')
  const near = (a: number, b: number) => Math.abs(a - b) <= 1e-10 * Math.max(1, Math.abs(b))
  if (near(box.x, 0) && near(box.y, 0) && near(box.width, node.width) && near(box.height, node.height)) return []
  const origin = apply(node.transform, { x: box.x, y: box.y })
  const patches = Object.entries(frameCropPatches(doc, id, {
    transform: [node.transform[0], node.transform[1], node.transform[2], node.transform[3], origin.x, origin.y],
    width: box.width,
    height: box.height,
  }))
  if (patches.some(([target]) => doc.nodes[target]?.locked && !allowLockedIds?.has(target)))
    throw new PluginApiError('locked', 'A group child is locked')
  return patches
}
