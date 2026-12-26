import type { DesignDocument } from '../../model'
import type { AutomationOp } from './session-compiler'
import { figmaDocumentColorSpace } from './document-color-profile'
import { PluginApiError } from './errors'
import { LAYOUT_GRID_BINDING_PATH, layoutGridBindingWrites } from './figma-variable-bind'
import { figmaLayoutGridsToDocument, validateLayoutGrids } from './layout-grids'
import { nodeGridStyleGet, nodeGridStyleSet, readPluginData, type PluginDataStore } from './plugin-data'

export function realLayoutGridBindings(bindings: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!bindings) return out
  for (const [path, varId] of Object.entries(bindings)) {
    if (LAYOUT_GRID_BINDING_PATH.test(path)) out[path] = varId
  }
  return out
}

export function applyNodeLayoutGridsPatch(
  id: string,
  value: unknown,
  ctx: {
    doc: DesignDocument
    currentViewGrids: ReturnType<typeof validateLayoutGrids>
    getPluginStore(): PluginDataStore
    pluginStoreDirty: boolean
    loadPluginStore(): void
    markPluginStoreDirty(): void
    previewDraftOps(ops: AutomationOp[]): unknown
    batch(ops: AutomationOp[]): unknown
    markCommandsDirty(): void
  },
): void {
  const { doc } = ctx
  const node = doc.nodes[id]
  if (!node || node.kind !== 'frame') {
    throw new PluginApiError('invalid_kind', 'layoutGrids is only available on frames and components')
  }
  const colorSpace = figmaDocumentColorSpace(doc)
  const currentRealBindings = realLayoutGridBindings(node.bindings)
  const storedPluginData = ctx.pluginStoreDirty ? ctx.getPluginStore() : readPluginData(doc)
  const hasLegacyGridBindings = Boolean(
    storedPluginData.layoutGridBindings && Object.hasOwn(storedPluginData.layoutGridBindings, id),
  )
  const bindingWrites = Array.isArray(value) ? layoutGridBindingWrites(value, currentRealBindings) : []
  const unbinds: Array<{ path: string; variableId: null }> = []
  const binds: Array<{ path: string; variableId: string }> = []
  for (const write of bindingWrites) {
    if (write.variableId === null) {
      unbinds.push({ path: write.path, variableId: null })
      continue
    }
    const variable = doc.designSystem?.variables?.[write.variableId]
    const expected = write.path.endsWith('.color') ? 'color' : 'number'
    if (!variable || variable.kind !== expected) {
      throw new PluginApiError('invalid_value', `layoutGrids binding ${write.path} requires a ${expected} variable`)
    }
    if (currentRealBindings[write.path] !== write.variableId) {
      binds.push({ path: write.path, variableId: write.variableId })
    }
  }
  const grids = figmaLayoutGridsToDocument(validateLayoutGrids(value), colorSpace)
  const gridsUnchanged = JSON.stringify(grids) === JSON.stringify(figmaLayoutGridsToDocument(ctx.currentViewGrids, colorSpace))
  // An identical re-assignment (including copying after gridStyleId)
  // must not detach the shared grid style.
  if (gridsUnchanged && !unbinds.length && !binds.length && !hasLegacyGridBindings) return

  const ops: AutomationOp[] = []
  if (node.styleRefs?.layoutGrids) {
    ops.push({ method: 'style.unapply', params: { nodeId: id, field: 'layoutGrids' } })
  }
  // Unbind removed or out-of-range indices before shrinking node.layoutGrids
  // so document validation never rejects with "Binding property does not exist".
  for (const write of unbinds) {
    ops.push({ method: 'variable.unbind', params: { nodeId: id, path: write.path } })
  }
  ops.push({ method: 'node.update', params: { ids: [id], patch: { layoutGrid: null, layoutGrids: grids } } })
  // Bind variables after node.update so new grid indices already exist.
  for (const write of binds) {
    ops.push({ method: 'variable.bind', params: { nodeId: id, path: write.path, variableId: write.variableId } })
  }
  ctx.previewDraftOps(ops)
  ctx.batch(ops)
  ctx.loadPluginStore()
  const liveStore = ctx.getPluginStore()
  if (liveStore.layoutGridBindings && Object.hasOwn(liveStore.layoutGridBindings, id)) {
    const allBindings = { ...liveStore.layoutGridBindings }
    delete allBindings[id]
    liveStore.layoutGridBindings = Object.keys(allBindings).length ? allBindings : undefined
    ctx.markPluginStoreDirty()
  }
  if (nodeGridStyleGet(liveStore, id)) {
    nodeGridStyleSet(liveStore, id, null)
    ctx.markPluginStoreDirty()
  }
  ctx.markCommandsDirty()
}
