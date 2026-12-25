import { allParents } from '../../geometry'
import type { DesignDocument } from '../../model'
import { PluginApiError } from './errors'
import { PLUGIN_LIMITS } from './limits'
import type { AutomationOp, Command } from './session-compiler'
import { finite, shortText } from './value-guards'

type SketchSessionOpContext = {
  sketchCompatibility: boolean
  getTheme?: () => 'light' | 'dark'
  requireDesignWrite: () => void
  currentDoc: () => DesignDocument
  stagedDocument: () => DesignDocument
  syncQueued: () => void
  compile: (commands: Command[], pageId: string) => AutomationOp[]
  commands: Command[]
  previewDraftOps: (ops: AutomationOp[]) => void
  currentPageId: () => string
  markCommandsDirty: () => void
  write: (id: string, key: string, value: unknown) => void
}

/** Host operations for Sketch live theme and whole-page layer ordering. */
export function handleSketchSessionOp(op: string, body: Record<string, unknown>, ctx: SketchSessionOpContext) {
  if (!ctx.sketchCompatibility)
    throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
  if (op === 'sketchTheme') return ctx.getTheme?.() === 'dark' ? 'dark' : 'light'
  ctx.requireDesignWrite()
  const id = shortText(body.id, 'id', 80)
  if (op === 'setSketchUnrotatedFramePosition') {
    if (body.axis !== 'x' && body.axis !== 'y') throw new PluginApiError('invalid_value', 'Frame position axis must be x or y')
    const value = finite(body.value, body.axis, -1e7, 1e7)
    ctx.syncQueued()
    const doc = ctx.currentDoc(), node = doc.nodes[id]
    if (!node) throw new PluginApiError('not_found', 'Layer does not exist')
    // Resolve generated/variable/ancestor-controlled transforms the old way.
    if (node.instance || node.instanceOrigin || node.component || node.componentSet ||
        Object.keys(node.bindings ?? {}).length || !doc.pages.some(page => page.children.includes(id))) return false
    const [a, b, c, d] = node.transform
    // For an identity linear part, the unrotated frame origin is exactly the
    // translation regardless of text width or height. Do not force a layout
    // read just to assign it; rotated/scaled layers retain the full live path.
    if (a !== 1 || b !== 0 || c !== 0 || d !== 1) return false
    ctx.write(id, body.axis, value)
    return true
  }
  if (!ctx.currentDoc().pages.some(page => page.id === id)) throw new PluginApiError('not_found', 'Page does not exist')
  if (!Array.isArray(body.ids) || body.ids.length > PLUGIN_LIMITS.batchOps)
    throw new PluginApiError('invalid_value', 'Page layers must be a bounded layer list')
  const layerIds = body.ids.map(item => shortText(item, 'layer id', 80))
  if (new Set(layerIds).size !== layerIds.length || layerIds.includes(id) || layerIds.length > PLUGIN_LIMITS.batchOps)
    throw new PluginApiError('invalid_value', 'Page layers must contain distinct layers')
  ctx.syncQueued()
  const doc = ctx.stagedDocument()
  for (const layerId of layerIds) {
    if (!doc.nodes[layerId]) throw new PluginApiError('not_found', 'Layer does not exist')
  }
  for (let index = 0; index < layerIds.length; index++) {
    const layerId = layerIds[index]
    const parents = allParents(doc)
    if (parents.get(layerId) === id && doc.pages.find(page => page.id === id)?.children[index] === layerId) continue
    const command: Command = { type: 'move', id: layerId, parentId: id, index, indexMode: 'final' }
    ctx.previewDraftOps(ctx.compile([...ctx.commands, command], ctx.currentPageId()))
    ctx.commands.push(command)
  }
  ctx.markCommandsDirty()
  return null
}
