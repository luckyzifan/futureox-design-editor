import { allParents } from '../../geometry'
import type { DesignDocument, LayoutGrid } from '../../model'
import { createProtectedNodeScope, protectedNodeReason } from '../../protected-node'
import type { FigmaColorSpace } from './colors'
import { PluginApiError } from './errors'
import { documentLayoutGridsToFigma, figmaLayoutGridsToDocument } from './layout-grids'
import {
  gridStyleDelete, gridStyleGet, gridStyleList, gridStyleUpdate,
  styleDescriptionDelete, styleDescriptionGet, styleDescriptionSet,
  type PluginDataStore, type StoredFigmaLayoutGrid,
} from './plugin-data'
import { shortText } from './value-guards'

export type GridStyleView = {
  id: string
  type: 'GRID'
  name: string
  description: string
  hiddenFromPublishing: boolean
  layoutGrids: StoredFigmaLayoutGrid[]
}

export function gridStyleView(id: string, style: { name: string; value: unknown; hiddenFromPublishing?: boolean }, description = '', colorSpace: FigmaColorSpace = 'srgb'): GridStyleView {
  return {
    id, type: 'GRID', name: style.name, description,
    hiddenFromPublishing: style.hiddenFromPublishing === true,
    layoutGrids: Array.isArray(style.value) ? documentLayoutGridsToFigma(style.value as LayoutGrid[], colorSpace) : [],
  }
}

export function legacyGridView(
  grid: { id: string; name: string; description?: string; hiddenFromPublishing?: boolean; layoutGrids: StoredFigmaLayoutGrid[] },
  description = grid.description ?? '',
): GridStyleView {
  return { id: grid.id, type: 'GRID', name: grid.name, description, hiddenFromPublishing: grid.hiddenFromPublishing === true, layoutGrids: grid.layoutGrids }
}

type StyleRecord = { id: string; name: string; kind: string; value: unknown; hiddenFromPublishing?: boolean }

type GridStyleCommand =
  | { type: 'styleCreate'; id: string; kind: 'grid'; name: string; value: unknown[] }
  | { type: 'styleApply'; nodeId: string; field: 'layoutGrids'; styleId: string | null }
  | { type: 'styleDelete'; id: string }

export type GridStyleHost = {
  body: Record<string, unknown>
  stagedDocument(): DesignDocument
  styleRecord(id: string): StyleRecord | null
  writeStyle(id: string, patch: { name?: string; value?: unknown; hiddenFromPublishing?: boolean }): void
  pushCommand(command: GridStyleCommand): void
  newId(): string
  requireDesignWrite(): void
  ensureRoom(): void
  markCommandsDirty(): void
  loadStore(): PluginDataStore
  currentStore(): PluginDataStore
  setStoreDirty(): void
  validateLayoutGrids(value: unknown): StoredFigmaLayoutGrid[]
  allowLockedIds?: () => ReadonlySet<string> | undefined
  colorSpace?: () => FigmaColorSpace
}

const assertGrid = (style: StyleRecord) => {
  if (style.kind !== 'grid') throw new PluginApiError('invalid_value', 'Style is not a grid style')
}

function assertGridStyleTargetsMutable(
  doc: DesignDocument,
  referencingNodeIds: Iterable<string>,
  allowLockedIds?: ReadonlySet<string>,
  action: 'modify' | 'delete' = 'delete',
) {
  const parents = allParents(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  for (const nodeId of referencingNodeIds) {
    if (!Object.hasOwn(doc.nodes, nodeId)) continue
    let current: string | undefined = nodeId
    const seen = new Set<string>()
    while (current && Object.hasOwn(doc.nodes, current)) {
      if (seen.has(current)) throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
      seen.add(current)
      if (doc.nodes[current].locked && !allowLockedIds?.has(current)) {
        throw new PluginApiError('locked_node', `Cannot ${action} grid style referenced by locked node ${current}`)
      }
      current = parents.get(current)
    }
    const reason = protectedNodeReason(doc, nodeId, protectedScope)
    if (reason === 'library' || reason === 'page') {
      throw new PluginApiError('protected_page', `Cannot ${action} grid style referenced by a protected or read-only library layer`)
    }
  }
}

function collectGridStyleReferences(
  doc: DesignDocument,
  stored: PluginDataStore,
  id: string,
  includeDocumentNodes: boolean,
): { directNodes: string[]; referencingNodes: Set<string> } {
  const directNodes: string[] = []
  const referencingNodes = new Set<string>()
  if (includeDocumentNodes) {
    for (const node of Object.values(doc.nodes)) {
      if (node.styleRefs?.layoutGrids === id) {
        directNodes.push(node.id)
        referencingNodes.add(node.id)
      }
      if (node.instance) {
        for (const fields of Object.values(node.instance.overrides)) {
          const refs = fields.styleRefs as Record<string, unknown> | undefined
          if (refs?.layoutGrids === id) referencingNodes.add(node.id)
        }
      }
    }
  }
  for (const [nodeId, styleId] of Object.entries(stored.nodeGridStyles ?? {})) {
    if (styleId === id) referencingNodes.add(nodeId)
  }
  return { directNodes, referencingNodes }
}

export function handleGridStyleHostOp(op: string, host: GridStyleHost): { handled: boolean; value?: unknown } {
  const { body } = host
  const descriptionFor = (stored: PluginDataStore, id: string, fallback = '') =>
    styleDescriptionGet(stored, id) || fallback
  if (op === 'gridStyleList') {
    const stored = host.currentStore()
    const seen = new Set<string>()
    const items: GridStyleView[] = []
    for (const [id, style] of Object.entries(host.stagedDocument().designSystem?.styles ?? {})) {
      if (style.kind !== 'grid') continue
      seen.add(id)
      items.push(gridStyleView(id, style, descriptionFor(stored, id), host.colorSpace?.()))
    }
    for (const legacy of gridStyleList(stored)) {
      if (!seen.has(legacy.id)) items.push(legacyGridView(legacy, descriptionFor(stored, legacy.id, legacy.description)))
    }
    return { handled: true, value: items }
  }
  if (op === 'gridStyleRead') {
    const id = shortText(body.id, 'id', 128)
    const style = host.styleRecord(id)
    if (style) {
      if (style.kind !== 'grid') return { handled: true, value: null }
      return { handled: true, value: gridStyleView(id, style, descriptionFor(host.currentStore(), id), host.colorSpace?.()) }
    }
    const stored = host.currentStore()
    const item = gridStyleGet(stored, id)
    return { handled: true, value: item ? legacyGridView(item, descriptionFor(stored, id, item.description)) : null }
  }
  if (op === 'gridStyleCreate') {
    host.requireDesignWrite()
    host.ensureRoom()
    const id = host.newId()
    host.pushCommand({ type: 'styleCreate', id, kind: 'grid', name: 'Grid', value: [] })
    host.markCommandsDirty()
    return { handled: true, value: { id } }
  }
  if (op === 'gridStylePatch') {
    host.requireDesignWrite()
    host.ensureRoom()
    const id = shortText(body.id, 'id', 128)
    const style = host.styleRecord(id)
    const doc = host.stagedDocument()
    const allowLocked = host.allowLockedIds?.()
    if (style) {
      assertGrid(style)
      const { referencingNodes } = collectGridStyleReferences(doc, host.currentStore(), id, true)
      assertGridStyleTargetsMutable(doc, referencingNodes, allowLocked, 'modify')
      const nextName = body.name !== undefined ? shortText(body.name, 'name', 200) : undefined
      const nextDescription = body.description !== undefined ? shortText(body.description, 'description', 1000) : undefined
      const nextLayoutGrids = body.layoutGrids !== undefined
        ? figmaLayoutGridsToDocument(host.validateLayoutGrids(body.layoutGrids), host.colorSpace?.())
        : undefined
      if (body.hiddenFromPublishing !== undefined && typeof body.hiddenFromPublishing !== 'boolean') {
        throw new PluginApiError('invalid_value', 'hiddenFromPublishing must be a boolean')
      }
      if (nextName !== undefined) host.writeStyle(id, { name: nextName })
      if (nextDescription !== undefined) {
        styleDescriptionSet(host.loadStore(), id, nextDescription)
        host.setStoreDirty()
        host.markCommandsDirty()
      }
      if (nextLayoutGrids !== undefined) host.writeStyle(id, { value: nextLayoutGrids })
      if (body.hiddenFromPublishing !== undefined) {
        host.writeStyle(id, { hiddenFromPublishing: body.hiddenFromPublishing })
      }
      return { handled: true, value: null }
    }
    const stored = host.currentStore()
    if (!gridStyleGet(stored, id)) throw new PluginApiError('not_found', 'Grid style does not exist')
    const { referencingNodes } = collectGridStyleReferences(doc, stored, id, false)
    assertGridStyleTargetsMutable(doc, referencingNodes, allowLocked, 'modify')
    const store = host.loadStore()
    const patch: { name?: string; description?: string; hiddenFromPublishing?: boolean; layoutGrids?: StoredFigmaLayoutGrid[] } = {}
    if (body.name !== undefined) patch.name = shortText(body.name, 'name', 200)
    if (body.description !== undefined) patch.description = shortText(body.description, 'description', 1000)
    if (body.hiddenFromPublishing !== undefined) {
      if (typeof body.hiddenFromPublishing !== 'boolean') throw new PluginApiError('invalid_value', 'hiddenFromPublishing must be a boolean')
      patch.hiddenFromPublishing = body.hiddenFromPublishing
    }
    if (body.layoutGrids !== undefined) patch.layoutGrids = host.validateLayoutGrids(body.layoutGrids)
    gridStyleUpdate(store, id, patch)
    host.setStoreDirty()
    host.markCommandsDirty()
    return { handled: true, value: null }
  }
  if (op === 'gridStyleDelete') {
    host.requireDesignWrite()
    host.ensureRoom()
    const id = shortText(body.id, 'id', 128)
    const style = host.styleRecord(id)
    const doc = host.stagedDocument()
    const allowLocked = host.allowLockedIds?.()
    if (style) {
      assertGrid(style)
      const { directNodes, referencingNodes } = collectGridStyleReferences(doc, host.currentStore(), id, true)
      assertGridStyleTargetsMutable(doc, referencingNodes, allowLocked, 'delete')
      for (const nodeId of directNodes) {
        host.pushCommand({ type: 'styleApply', nodeId, field: 'layoutGrids', styleId: null })
      }
      host.pushCommand({ type: 'styleDelete', id })
      const store = host.loadStore()
      let storeChanged = false
      if (styleDescriptionGet(store, id)) {
        styleDescriptionDelete(store, id)
        storeChanged = true
      }
      if (store.nodeGridStyles) {
        const entries = Object.entries(store.nodeGridStyles)
        const kept = entries.filter(([, styleId]) => styleId !== id)
        if (kept.length !== entries.length) {
          store.nodeGridStyles = kept.length ? Object.fromEntries(kept) : undefined
          storeChanged = true
        }
      }
      if (storeChanged) host.setStoreDirty()
      host.markCommandsDirty()
      return { handled: true, value: null }
    }
    const stored = host.currentStore()
    if (!gridStyleGet(stored, id)) throw new PluginApiError('not_found', 'Grid style does not exist')
    const { referencingNodes } = collectGridStyleReferences(doc, stored, id, false)
    assertGridStyleTargetsMutable(doc, referencingNodes, allowLocked, 'delete')
    const store = host.loadStore()
    gridStyleDelete(store, id)
    host.setStoreDirty()
    host.markCommandsDirty()
    return { handled: true, value: null }
  }
  return { handled: false }
}
