import type { AutomationExtension } from '../../automation'
import { applySketchTextOverride, effectiveComponentProperties, instanceDescendantSource } from '../../components'
import { allParents } from '../../geometry'
import { isEffectivelyLocked } from '../../layer-lock'
import type { DesignDocument, DesignNode } from '../../model'
import { createProtectedNodeScope, protectedNodeReason } from '../../protected-node'
import { readSketchNodeBinding } from '../../sketch-node-bindings'
import { sketchSourceDisabledFields, sketchSourceOverrideInventory } from '../../sketch-source-overrides'
import { PluginApiError } from './errors'
import { listSketchSourceOverrides, sketchSourceOverrideParams } from './sketch-source-override-plugin'
import { shortText } from './value-guards'

const MAX_INSTANCE_OVERRIDES = 1024
const MAX_OVERRIDE_TEXT_LENGTH = 100_000

export type SketchInstanceOverrideRow = {
  id: string
  path: string
  property: 'stringValue' | 'symbolID' | 'image'
  value: string
  editable: boolean
  isDefault: boolean
  affectedLayerId: string
  affectedLayerName: string
  childNodeId: string
}

/** Resolve the outermost SymbolInstance owning a materialized instance descendant. */
export function resolveOutermostInstanceOwner(document: DesignDocument, nodeId: string): DesignNode | undefined {
  let cursor: DesignNode | undefined = Object.hasOwn(document.nodes, nodeId) ? document.nodes[nodeId] : undefined
  if (!cursor?.instanceOrigin) return undefined
  const visited = new Set<string>([nodeId])
  let guard = 0
  let owner: DesignNode | undefined
  while (cursor?.instanceOrigin) {
    if (guard++ >= 32) return undefined
    const ownerId: string = cursor.instanceOrigin.owner
    if (visited.has(ownerId)) return undefined
    visited.add(ownerId)
    const next: DesignNode | undefined = Object.hasOwn(document.nodes, ownerId) ? document.nodes[ownerId] : undefined
    if (!next?.instance) return owner
    owner = next
    cursor = next
  }
  return owner
}

function sourceAllowsOverrides(document: DesignDocument, source: DesignNode): boolean {
  const raw = readSketchNodeBinding(document, source, 'sketchLayerFlags')
  if (raw === undefined) return true
  try {
    const parsed = JSON.parse(raw) as { allowsOverrides?: unknown }
    return parsed?.allowsOverrides !== false
  } catch {
    return true
  }
}

type SourceInventory = ReturnType<typeof sketchSourceOverrideInventory>
type SourceInventoryRow = NonNullable<SourceInventory>['rows'][number]
type InventoryMatch = { order: number; row: SourceInventoryRow }
type OverrideResolutionContext = {
  allows: boolean
  inventory: SourceInventory
  byKey: Map<string, InventoryMatch>
  byLeaf: Map<string, InventoryMatch>
  disabled: Map<string, Set<string>>
}

function createOverrideResolutionContext(document: DesignDocument, source: DesignNode): OverrideResolutionContext {
  const inventory = sketchSourceOverrideInventory(document, source)
  const byKey = new Map<string, InventoryMatch>()
  const byLeaf = new Map<string, InventoryMatch>()
  if (inventory) inventory.rows.forEach((row, order) => {
    const key = `${row.field}\0${row.targetKey}`
    if (!byKey.has(key)) byKey.set(key, { order, row })
    const slash = row.targetKey.lastIndexOf('/')
    if (slash >= 0) {
      const leaf = `${row.field}\0${row.targetKey.slice(slash + 1)}`
      if (!byLeaf.has(leaf)) byLeaf.set(leaf, { order, row })
    }
  })
  return {
    allows: sourceAllowsOverrides(document, source),
    inventory, byKey, byLeaf, disabled: new Map(),
  }
}

function resolveInventoryEntryForSource(
  document: DesignDocument,
  source: DesignNode,
  context: OverrideResolutionContext,
  sourceNodeId: string,
  field: 'stringValue' | 'symbolID' | 'image',
  keyPath: string,
): { id: string; path: string; editable: boolean } {
  let disabled = context.disabled.get(sourceNodeId)
  if (!disabled) {
    disabled = sketchSourceDisabledFields(document, source, sourceNodeId)
    context.disabled.set(sourceNodeId, disabled)
  }
  if (context.inventory) {
    const first = context.byKey.get(`${field}\0${keyPath}`)
    const second = context.byKey.get(`${field}\0${sourceNodeId}`)
    const byKey = first && second ? (first.order <= second.order ? first : second) : first ?? second
    if (byKey) {
      return {
        id: context.inventory.entries[byKey.row.at].overrideName,
        path: byKey.row.targetKey,
        editable: context.allows && byKey.row.enabled && !disabled.has(field),
      }
    }
    const byLeaf = context.byLeaf.get(`${field}\0${sourceNodeId}`)
    if (byLeaf) {
      return {
        id: context.inventory.entries[byLeaf.row.at].overrideName,
        path: byLeaf.row.targetKey,
        editable: context.allows && byLeaf.row.enabled && !disabled.has(field),
      }
    }
  }
  const path = keyPath || sourceNodeId
  return {
    id: `${path}_${field}`,
    path,
    editable: context.allows && !disabled.has(field),
  }
}

type AncestorSourceFrame = { source: DesignNode; keyPrefix: string }

function templateNestedSources(
  document: DesignDocument,
  rootSource: DesignNode,
  keyPath: string,
): AncestorSourceFrame[] {
  const parts = keyPath.split('/')
  if (parts.length <= 1) return []
  const frames: AncestorSourceFrame[] = []
  let current = rootSource
  const seen = new Set<string>([rootSource.id])
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i].toLowerCase()
    const stack = [...current.children]
    const visited = new Set<string>([current.id])
    let matched: DesignNode | undefined
    while (stack.length) {
      const id = stack.pop()
      if (!id || visited.has(id) || !Object.hasOwn(document.nodes, id)) continue
      visited.add(id)
      const candidate = document.nodes[id]
      if (candidate.id.toLowerCase() === seg || candidate.componentKey?.toLowerCase() === seg) {
        matched = candidate
        break
      }
      if (!candidate.instance) {
        for (const nestedId of candidate.children) stack.push(nestedId)
      }
    }
    if (!matched?.instance) break
    const nestedSource = Object.hasOwn(document.nodes, matched.instance.componentId)
      ? document.nodes[matched.instance.componentId]
      : undefined
    if (!nestedSource?.component || seen.has(nestedSource.id)) break
    seen.add(nestedSource.id)
    frames.push({ source: nestedSource, keyPrefix: parts.slice(0, i + 1).join('/') })
    current = nestedSource
  }
  return frames
}

/** Enumerate live editable/non-editable overrides on one SymbolInstance from the real local document model. */
export function listSketchInstanceOverrides(document: DesignDocument, instanceId: string): SketchInstanceOverrideRow[] {
  const instanceNode = Object.hasOwn(document.nodes, instanceId) ? document.nodes[instanceId] : undefined
  if (!instanceNode?.instance) {
    throw new PluginApiError('invalid_kind', 'Sketch instance overrides require a SymbolInstance')
  }
  const source = Object.hasOwn(document.nodes, instanceNode.instance.componentId)
    ? document.nodes[instanceNode.instance.componentId]
    : undefined
  if (!source?.component) return []
  const effectiveOwner = instanceNode.instanceOrigin
    ? resolveOutermostInstanceOwner(document, instanceNode.id)
    : instanceNode
  if (!effectiveOwner?.instance) return []
  const outerSource = effectiveOwner !== instanceNode && Object.hasOwn(document.nodes, effectiveOwner.instance.componentId)
    ? document.nodes[effectiveOwner.instance.componentId]
    : undefined
  const ownerKeyPrefix = instanceNode.instanceOrigin?.key ? `${instanceNode.instanceOrigin.key}/` : ''
  const props = effectiveComponentProperties(document, source.id)
  const ownerProps = effectiveOwner !== instanceNode
    ? effectiveComponentProperties(document, effectiveOwner.instance.componentId)
    : props
  const contexts = new Map<string, OverrideResolutionContext>()
  const contextFor = (targetSource: DesignNode): OverrideResolutionContext => {
    let ctx = contexts.get(targetSource.id)
    if (!ctx) {
      ctx = createOverrideResolutionContext(document, targetSource)
      contexts.set(targetSource.id, ctx)
    }
    return ctx
  }
  const rootResolution = contextFor(source)
  const rows: SketchInstanceOverrideRow[] = []
  const seenIds = new Set<string>()
  const visitedNodes = new Set<string>([instanceNode.id])

  const visit = (nodeId: string, depth: number, nestedSources: readonly AncestorSourceFrame[]) => {
    if (depth > 24 || rows.length >= MAX_INSTANCE_OVERRIDES || visitedNodes.has(nodeId)) return
    visitedNodes.add(nodeId)
    const child = Object.hasOwn(document.nodes, nodeId) ? document.nodes[nodeId] : undefined
    if (!child) return
    const origin = child.instanceOrigin
    const belongsToInstance = Boolean(
      origin && (origin.owner === instanceNode.id || origin.owner === effectiveOwner.id),
    )
    if (origin && belongsToInstance) {
      const sourceChild = instanceDescendantSource(document, child.id)
      const sourceId = sourceChild?.id ?? origin.source
      const fullKeyPath = origin.key || sourceId
      const keyPath = origin.owner === effectiveOwner.id && ownerKeyPrefix && fullKeyPath.startsWith(ownerKeyPrefix)
        ? fullKeyPath.slice(ownerKeyPrefix.length)
        : fullKeyPath
      const overrideOwner = Object.hasOwn(document.nodes, origin.owner) ? document.nodes[origin.owner] : instanceNode
      const effectiveNested = nestedSources.length > 0
        ? nestedSources
        : templateNestedSources(document, source, keyPath)
      const pushRow = (field: 'stringValue' | 'symbolID' | 'image', value: string, isDefault: boolean) => {
        if (rows.length >= MAX_INSTANCE_OVERRIDES) return
        const resolved = resolveInventoryEntryForSource(document, source, rootResolution, sourceId, field, keyPath)
        if (seenIds.has(resolved.id)) return
        seenIds.add(resolved.id)
        let allowedAcrossChain = resolved.editable
        if (allowedAcrossChain && outerSource?.component) {
          const outerResolved = resolveInventoryEntryForSource(
            document,
            outerSource,
            contextFor(outerSource),
            sourceId,
            field,
            fullKeyPath,
          )
          if (!outerResolved.editable) allowedAcrossChain = false
        }
        if (allowedAcrossChain && effectiveNested.length > 0) {
          for (const frame of effectiveNested) {
            const prefix = frame.keyPrefix ? `${frame.keyPrefix}/` : ''
            const relKey = prefix && keyPath.startsWith(prefix) ? keyPath.slice(prefix.length) : sourceId
            const nestedResolved = resolveInventoryEntryForSource(
              document,
              frame.source,
              contextFor(frame.source),
              sourceId,
              field,
              relKey,
            )
            if (!nestedResolved.editable) {
              allowedAcrossChain = false
              break
            }
          }
        }
        rows.push({
          id: resolved.id,
          path: resolved.path,
          property: field,
          value,
          // Only text overrides are writable in the local host; symbol swaps
          // and image replacements stay visibly read-only instead of throwing.
          editable: field === 'stringValue' ? allowedAcrossChain : false,
          isDefault,
          affectedLayerId: sourceChild?.id ?? child.id,
          affectedLayerName: sourceChild?.name ?? child.name,
          childNodeId: child.id,
        })
      }
      if (child.kind === 'text') {
        const currentText = child.text ?? ''
        const sourceText = sourceChild?.text ?? ''
        const explicitOverride = Object.prototype.hasOwnProperty.call(overrideOwner.instance?.overrides[origin.key] ?? {}, 'text')
        const matchesProp = (
          propMap: ReturnType<typeof effectiveComponentProperties>,
          compId: string,
          targetKey: string,
          propValues: Record<string, unknown> | undefined,
        ) => Object.entries(propMap).some(([propId, prop]) =>
          prop.kind === 'text' &&
          (prop.targetKey === targetKey ||
            prop.alsoTargets?.includes(targetKey) ||
            prop.variantTargets?.[compId]?.includes(targetKey)) &&
          Object.prototype.hasOwnProperty.call(propValues ?? {}, propId),
        )
        const propOverride = matchesProp(props, source.id, keyPath, instanceNode.instance?.propertyValues) ||
          (effectiveOwner !== instanceNode && !!effectiveOwner.instance &&
            matchesProp(ownerProps, effectiveOwner.instance.componentId, origin.key, effectiveOwner.instance.propertyValues))
        const isDefault = !explicitOverride && !propOverride && currentText === sourceText
        pushRow('stringValue', currentText, isDefault)
      } else if (child.instance) {
        const currentSymbol = child.instance.componentId
        const sourceSymbol = sourceChild?.instance?.componentId ?? currentSymbol
        pushRow('symbolID', currentSymbol, currentSymbol === sourceSymbol)
      } else if (child.fills.some(fill => fill.kind === 'image')) {
        const imageFill = child.fills.find(fill => fill.kind === 'image')
        const value = imageFill && 'image' in imageFill && typeof imageFill.image === 'string' ? imageFill.image : ''
        const explicitOverride = Object.prototype.hasOwnProperty.call(overrideOwner.instance?.overrides[origin.key] ?? {}, 'fills')
        pushRow('image', value, !explicitOverride)
      }
    }
    let childNestedSources = nestedSources
    if (child.instance && Object.hasOwn(document.nodes, child.instance.componentId)) {
      const nestedComp = document.nodes[child.instance.componentId]
      if (nestedComp?.component) {
        const rawNestedKey = origin?.key ?? ''
        const nestedPrefix = origin?.owner === effectiveOwner.id && ownerKeyPrefix && rawNestedKey.startsWith(ownerKeyPrefix)
          ? rawNestedKey.slice(ownerKeyPrefix.length)
          : rawNestedKey
        childNestedSources = [...nestedSources, { source: nestedComp, keyPrefix: nestedPrefix }]
      }
    }
    for (const nestedId of child.children) visit(nestedId, depth + 1, childNestedSources)
  }

  for (const childId of instanceNode.children) visit(childId, 0, [])
  return rows
}

/**
 * Read-only Sketch `documentData().selectedOverrides()` backed by the real local
 * document and selection model. Returns `"<instanceId>#<overrideId>"` strings for
 * selected editable instance overrides, or an empty array when plain layers /
 * whole instances / empty selection are active.
 */
export function readSketchSelectedOverrides(document: DesignDocument, selection: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const cache = new Map<string, SketchInstanceOverrideRow[]>()
  for (const selId of selection) {
    if (out.length >= MAX_INSTANCE_OVERRIDES) break
    const node = Object.hasOwn(document.nodes, selId) ? document.nodes[selId] : undefined
    if (!node?.instanceOrigin) continue
    const owner = resolveOutermostInstanceOwner(document, selId)
    if (!owner?.instance) continue
    let rows = cache.get(owner.id)
    if (!rows) {
      rows = listSketchInstanceOverrides(document, owner.id)
      cache.set(owner.id, rows)
    }
    for (const row of rows) {
      if (row.childNodeId !== selId || !row.editable) continue
      const entry = `${owner.id}#${row.id}`
      if (seen.has(entry)) continue
      seen.add(entry)
      out.push(entry)
    }
  }
  return out
}

/**
 * Resolve Sketch `selectedLayers` ids for a page. Plain layers and whole symbol
 * instances stay verbatim; materialized instance override descendants map to
 * their owning top-level SymbolInstance (deduplicated), matching Sketch's
 * invariant where `selectedLayers` holds the instance and `selectedOverrides()`
 * holds `<instanceId>#<overrideId>`.
 */
export function readSketchSelectedLayerIds(
  document: DesignDocument,
  activePageId: string,
  requestedPageId: string,
  selection: readonly string[],
): string[] {
  if (requestedPageId !== activePageId) return []
  if (!document.pages.some(page => page.id === requestedPageId)) return []
  const parents = selection.length > 0 ? allParents(document) : undefined
  const belongsToPage = (nodeId: string): boolean => {
    if (!parents) return false
    const seenAncestors = new Set<string>()
    let cursor: string | undefined = nodeId
    while (cursor && !seenAncestors.has(cursor)) {
      seenAncestors.add(cursor)
      const parentId = parents.get(cursor)
      if (parentId === requestedPageId) return true
      if (!parentId || !Object.hasOwn(document.nodes, parentId)) return false
      cursor = parentId
    }
    return false
  }
  const out: string[] = []
  const seen = new Set<string>()
  for (const selId of selection) {
    const node = Object.hasOwn(document.nodes, selId) ? document.nodes[selId] : undefined
    if (!node) continue
    const resolvedId = node.instanceOrigin ? (resolveOutermostInstanceOwner(document, selId)?.id ?? selId) : selId
    if (!Object.hasOwn(document.nodes, resolvedId) || !belongsToPage(resolvedId)) continue
    if (seen.has(resolvedId)) continue
    seen.add(resolvedId)
    out.push(resolvedId)
  }
  return out
}

export function sketchInstanceOverrideParams(body: Record<string, unknown>) {
  const id = shortText(body.id, 'SymbolInstance id', 80)
  const overrideId = shortText(body.overrideId, 'Sketch override id', 4096)
  if (!id.trim()) {
    throw new PluginApiError('invalid_value', 'SymbolInstance id must be a non-empty string')
  }
  if (!overrideId.trim()) {
    throw new PluginApiError('invalid_value', 'Sketch override id must be a non-empty string')
  }
  if (typeof body.value !== 'string' || body.value.length > MAX_OVERRIDE_TEXT_LENGTH) {
    throw new PluginApiError('invalid_value', 'Sketch override value must be a bounded string')
  }
  return { id, overrideId, value: body.value }
}

function validateSketchInstanceOverrideWrite(
  document: DesignDocument,
  params: { id: string; overrideId: string; value: string },
): { row: SketchInstanceOverrideRow; targetChild: DesignNode } {
  if (!Object.hasOwn(document.nodes, params.id)) {
    throw new PluginApiError('not_found', 'SymbolInstance does not exist')
  }
  const parents = allParents(document)
  const seenOwner = new Set<string>()
  for (let cursor: string | undefined = params.id; cursor && !seenOwner.has(cursor); cursor = parents.get(cursor)) {
    seenOwner.add(cursor)
    if (Object.hasOwn(document.nodes, cursor) && document.nodes[cursor].locked) {
      throw new PluginApiError('locked', 'SymbolInstance or parent is locked')
    }
  }
  const reason = protectedNodeReason(document, params.id, createProtectedNodeScope(document, parents))
  if (reason === 'library' || reason === 'page') {
    throw new PluginApiError('protected_page', 'Cannot override layers on a protected or read-only page')
  }
  if (reason === 'cycle') {
    throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
  }
  const rows = listSketchInstanceOverrides(document, params.id)
  const row = rows.find(item => item.id === params.overrideId)
  if (!row) throw new PluginApiError('not_found', 'Sketch override does not exist on this SymbolInstance')
  if (row.property !== 'stringValue') {
    throw new PluginApiError('unsupported_api', `Sketch override property "${row.property}" is read-only in this host`)
  }
  if (!row.editable) {
    throw new PluginApiError('unsupported_api', 'This text override is disabled')
  }
  const targetChild = Object.hasOwn(document.nodes, row.childNodeId) ? document.nodes[row.childNodeId] : undefined
  if (!targetChild || targetChild.kind !== 'text') {
    throw new PluginApiError('not_found', 'Sketch text override target layer is missing')
  }
  const seenChild = new Set<string>()
  for (let cursor: string | undefined = targetChild.id; cursor && !seenChild.has(cursor); cursor = parents.get(cursor)) {
    seenChild.add(cursor)
    if (Object.hasOwn(document.nodes, cursor) && document.nodes[cursor].locked) {
      throw new PluginApiError('locked', 'Override target layer or ancestor is locked')
    }
    if (cursor === params.id) break
  }
  return { row, targetChild }
}

/** Clear component text property bindings (`componentOverrides.<propId>`) and
 * per-layer `text` bindings so a Sketch text override or reset is not snapped
 * back on the next component resolution pass. */
export function clearSketchTextOverrideBindings(
  document: DesignDocument,
  childId: string,
  options?: { preserveSourceTextBinding?: boolean },
): void {
  const child = Object.hasOwn(document.nodes, childId) ? document.nodes[childId] : undefined
  const origin = child?.instanceOrigin
  if (!child || !origin) return
  const owner = Object.hasOwn(document.nodes, origin.owner) ? document.nodes[origin.owner] : undefined
  if (!owner?.instance) return
  const key = origin.key
  const sourceComponentId = owner.instance.componentId
  const sourceChildForProp = instanceDescendantSource(document, childId)
  const props = effectiveComponentProperties(document, sourceComponentId)
  const matchingPropPaths = Object.entries(props)
    .filter(([, prop]) =>
      prop.kind === 'text' && (
        prop.targetKey === key ||
        prop.alsoTargets?.includes(key) ||
        prop.variantTargets?.[sourceComponentId]?.includes(key) ||
        (sourceChildForProp !== undefined && prop.variantTargets?.[sourceComponentId]?.includes(sourceChildForProp.id))
      ),
    )
    .map(([propId]) => `componentOverrides.${propId}`)

  if (matchingPropPaths.length && owner.bindings) {
    let changed = false
    const nextOwnerBindings = { ...owner.bindings }
    for (const path of matchingPropPaths) {
      if (Object.hasOwn(nextOwnerBindings, path)) {
        delete nextOwnerBindings[path]
        changed = true
      }
    }
    if (changed) {
      if (Object.keys(nextOwnerBindings).length) owner.bindings = nextOwnerBindings
      else delete owner.bindings
    }
  }

  let overrides = owner.instance.overrides
  let overridesChanged = false
  const ensureOverridesCopy = () => {
    if (!overridesChanged) {
      overrides = { ...overrides }
      overridesChanged = true
    }
    return overrides
  }

  if (matchingPropPaths.length && overrides.$root?.bindings && typeof overrides.$root.bindings === 'object' && !Array.isArray(overrides.$root.bindings)) {
    const rootBindings = { ...(overrides.$root.bindings as Record<string, unknown>) }
    let rootChanged = false
    for (const path of matchingPropPaths) {
      if (Object.hasOwn(rootBindings, path)) {
        delete rootBindings[path]
        rootChanged = true
      }
    }
    if (rootChanged) {
      const nextRoot = { ...overrides.$root }
      if (Object.keys(rootBindings).length) nextRoot.bindings = rootBindings
      else delete nextRoot.bindings
      const copy = ensureOverridesCopy()
      if (Object.keys(nextRoot).length) copy.$root = nextRoot
      else delete copy.$root
    }
  }

  const sourceChild = instanceDescendantSource(document, childId)
  const sourceHasTextBinding = !options?.preserveSourceTextBinding &&
    Boolean(sourceChild?.bindings && Object.hasOwn(sourceChild.bindings, 'text'))
  const existingEntry = overrides[key]
  const existingBindings = existingEntry?.bindings && typeof existingEntry.bindings === 'object' && !Array.isArray(existingEntry.bindings)
    ? existingEntry.bindings as Record<string, unknown>
    : undefined

  if (existingBindings && Object.hasOwn(existingBindings, 'text')) {
    const nextBindings = { ...existingBindings }
    delete nextBindings.text
    const nextEntry = { ...existingEntry }
    if (Object.keys(nextBindings).length || sourceHasTextBinding) nextEntry.bindings = nextBindings
    else delete nextEntry.bindings
    const copy = ensureOverridesCopy()
    if (Object.keys(nextEntry).length) copy[key] = nextEntry
    else delete copy[key]
  } else if (sourceHasTextBinding) {
    const nextBindings: Record<string, unknown> = { ...(sourceChild?.bindings ?? {}) }
    delete nextBindings.text
    const copy = ensureOverridesCopy()
    copy[key] = { ...(existingEntry ?? {}), bindings: nextBindings }
  }

  if (overridesChanged) {
    document.nodes[owner.id] = { ...owner, instance: { ...owner.instance, overrides } }
  }

  if (!options?.preserveSourceTextBinding && child.bindings && Object.hasOwn(child.bindings, 'text')) {
    const nextChildBindings = { ...child.bindings }
    delete nextChildBindings.text
    if (Object.keys(nextChildBindings).length) child.bindings = nextChildBindings
    else delete child.bindings
  }
}

export const sketchInstanceOverrideExtension: AutomationExtension = {
  name: 'plugin.sketch.setInstanceOverride',
  description: 'Update one editable text override on a local Sketch SymbolInstance.',
  mutates: true,
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 80 },
      overrideId: { type: 'string', minLength: 1, maxLength: 4096 },
      value: { type: 'string', maxLength: MAX_OVERRIDE_TEXT_LENGTH },
    },
    required: ['id', 'overrideId', 'value'],
    additionalProperties: false,
  },
  execute(document, body) {
    const params = sketchInstanceOverrideParams(body)
    const { row, targetChild } = validateSketchInstanceOverrideWrite(document, params)
    applySketchTextOverride(document, row.childNodeId, params.value, { explicitBlank: params.value === '' })
    clearSketchTextOverrideBindings(document, row.childNodeId)
    targetChild.text = params.value
    return null
  },
}

export function handleSketchOverrideHostOp(
  op: string,
  body: Record<string, unknown>,
  deps: {
    sketchCompatibility: boolean
    stagedView: () => { document: DesignDocument; pageId: string; selection: string[] }
    requireDesignWrite: () => void
    queueSourceOverride: (params: ReturnType<typeof sketchSourceOverrideParams>) => void
    queueInstanceOverride: (params: ReturnType<typeof sketchInstanceOverrideParams>) => void
  },
): { handled: boolean; value?: unknown } {
  if (
    op !== 'listSketchSourceOverrides' &&
    op !== 'writeSketchSourceOverrideEditable' &&
    op !== 'listSketchInstanceOverrides' &&
    op !== 'writeSketchInstanceOverride' &&
    op !== 'readSketchSelectedOverrides' &&
    op !== 'readSketchSelectedLayerIds'
  ) {
    return { handled: false }
  }
  if (!deps.sketchCompatibility) {
    throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
  }
  const view = deps.stagedView()
  if (op === 'readSketchSelectedOverrides') {
    return { handled: true, value: readSketchSelectedOverrides(view.document, view.selection) }
  }
  if (op === 'readSketchSelectedLayerIds') {
    const requestedPageId = typeof body.pageId === 'string' && body.pageId ? body.pageId : view.pageId
    return { handled: true, value: readSketchSelectedLayerIds(view.document, view.pageId, requestedPageId, view.selection) }
  }
  if (op === 'listSketchSourceOverrides') {
    const id = shortText(body.id, 'Symbol Source id', 80)
    if (!id.trim()) throw new PluginApiError('invalid_value', 'Symbol Source id must be a non-empty string')
    return { handled: true, value: listSketchSourceOverrides(view.document, id) }
  }
  if (op === 'listSketchInstanceOverrides') {
    const id = shortText(body.id, 'SymbolInstance id', 80)
    if (!id.trim()) throw new PluginApiError('invalid_value', 'SymbolInstance id must be a non-empty string')
    const rows = listSketchInstanceOverrides(view.document, id)
    return {
      handled: true,
      value: rows.map(({ id, path, property, value, editable, isDefault, affectedLayerId, affectedLayerName }) => ({
        id, path, property, value, editable, isDefault, affectedLayerId, affectedLayerName,
      })),
    }
  }
  deps.requireDesignWrite()
  if (op === 'writeSketchSourceOverrideEditable') {
    const params = sketchSourceOverrideParams(body)
    if (!params.id.trim() || !params.overrideId.trim()) {
      throw new PluginApiError('invalid_value', 'Symbol Source id and overrideId must be non-empty strings')
    }
    const parents = allParents(view.document)
    const reason = protectedNodeReason(view.document, params.id, createProtectedNodeScope(view.document, parents))
    if (reason === 'library' || reason === 'page') {
      throw new PluginApiError('protected_page', 'Cannot modify Symbol Source overrides on a protected or read-only page')
    }
    if (reason === 'cycle') {
      throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
    }
    if (isEffectivelyLocked(view.document, params.id, parents)) {
      throw new PluginApiError('locked', 'Symbol Source or parent is locked')
    }
    const current = listSketchSourceOverrides(view.document, params.id).find(row => row.id === params.overrideId)
    if (!current) {
      throw new PluginApiError('not_found', 'Sketch override does not exist on this Symbol Source')
    }
    if (current.editable === params.editable) return { handled: true, value: null }
    deps.queueSourceOverride(params)
    return { handled: true, value: null }
  }
  const params = sketchInstanceOverrideParams(body)
  validateSketchInstanceOverrideWrite(view.document, params)
  deps.queueInstanceOverride(params)
  return { handled: true, value: null }
}
