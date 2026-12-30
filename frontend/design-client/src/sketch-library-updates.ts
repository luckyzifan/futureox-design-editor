import { sketchLibraryDisabledForDocument } from './sketch-library-external'
import { cloneValue } from './draft'
import { installLibrary, publishLibrary, variableValue, type DesignSystem, type LibraryPackage } from './design-system'
import { equalValue } from './document-patch'
import type { Editor } from './engine'
import type { InterfaceLocale } from './interface-preference'
import type { DesignDocument, DesignNode } from './model'
import { commitPendingEdits } from './pending-edits'
import { copyReferencedRasterAssets } from './raster-assets'
import { deleteSharedStyleContext, readSharedStyleContext, writeSharedStyleContext } from './sketch-shared-context'
import { deleteSharedStyleFade, readSharedStyleFade, writeSharedStyleFade } from './sketch-shared-fade'
import { registerLibrarySource } from './sketch-library-links'
import { markSketchDocumentLibraryEnabled } from './sketch-library-operations'
import {
  registerSketchLibrary,
  sketchLibraryPackage,
  sketchLibraryRecord,
} from './sketch-library-registry'
import { importFonts } from './text'
import type { SketchComponentCategory } from './SketchComponentsView'

export type SketchLibraryChangeStatus = 'changed' | 'added' | 'removed'
export type SketchLibraryChange = {
  key: string
  kind: 'component' | 'template' | 'style' | 'variable' | 'collection'
  id: string
  name: string
  status: SketchLibraryChangeStatus
  category: SketchComponentCategory
  beforeNodeId?: string
  afterNodeId?: string
  styleId?: string
  variableKind?: DesignSystem['variables'][string]['kind']
  color?: string
  beforeColor?: string
  afterColor?: string
}

type NodeGraph = Record<string, DesignNode>

function nodeGraph(doc: DesignDocument, rootId: string): NodeGraph {
  const graph: NodeGraph = {}
  const stack = [rootId]
  while (stack.length) {
    const id = stack.pop()
    if (!id || graph[id] || !doc.nodes[id]) continue
    const node = doc.nodes[id]
    graph[id] = node
    stack.push(...node.children)
  }
  return graph
}

function nodeRoots(doc: DesignDocument): DesignNode[] {
  const metadata = (doc.designSystem?.sketchContainers?.nodeMetadata ?? {}) as Record<string, { bindings?: Record<string, string> }>
  const isCandidateRoot = (node: DesignNode) =>
    !!(
      node.component ||
      node.componentSet ||
      node.sketchTemplate ||
      (node.kind === 'section' && metadata[node.id]?.bindings?.sketchInactiveVariantSpecs)
    )
  const componentDescendants = new Set<string>()
  for (const node of Object.values(doc.nodes)) {
    if (!isCandidateRoot(node)) continue
    const stack = [...node.children]
    while (stack.length) {
      const childId = stack.pop()
      if (!childId || childId === node.id || componentDescendants.has(childId)) continue
      componentDescendants.add(childId)
      const child = Object.hasOwn(doc.nodes, childId) ? doc.nodes[childId] : undefined
      if (child?.children.length) stack.push(...child.children)
    }
  }
  return Object.values(doc.nodes).filter(node =>
    isCandidateRoot(node) && !node.instanceOrigin && !componentDescendants.has(node.id))
}

function nodeStableKey(node: DesignNode) {
  const key = node.component || node.componentSet ? node.componentKey : undefined
  return key && key !== '$root' ? key : node.id
}

function categoryForRoot(node: DesignNode): SketchComponentCategory {
  if (node.sketchTemplate && !node.component && !node.componentSet) return node.graphic ? 'graphics' : 'frames'
  return 'symbols'
}

function collectStyleIds(doc: DesignDocument) {
  return Object.entries(doc.designSystem?.styles ?? {}).filter(([, style]) =>
    style.kind === 'paint' || style.kind === 'text' || style.kind === 'effect' || style.kind === 'grid')
}

function resolveColor(doc: DesignDocument, id: string): string | undefined {
  const system = doc.designSystem
  if (!system) return
  try {
    const value = variableValue(system, id)
    return typeof value === 'string' ? value : undefined
  } catch {
    return undefined
  }
}

function nodeGraphMetadata(doc: DesignDocument, ids: readonly string[]) {
  const system = doc.designSystem
  const containers = system?.sketchContainers
  const nodeMetadataTable = containers?.nodeMetadata as Record<string, unknown> | undefined
  const textSourceLayoutsTable = containers?.textSourceLayouts as Record<string, unknown> | undefined
  const fontSourcesTable = system?.fontSources as Record<string, unknown> | undefined
  const nodeMetadata: Record<string, unknown> = {}
  const textSourceLayouts: Record<string, unknown> = {}
  const fontSources: Record<string, unknown> = {}
  for (const id of ids) {
    if (nodeMetadataTable && Object.hasOwn(nodeMetadataTable, id)) nodeMetadata[id] = nodeMetadataTable[id]
    if (textSourceLayoutsTable && Object.hasOwn(textSourceLayoutsTable, id)) textSourceLayouts[id] = textSourceLayoutsTable[id]
    if (fontSourcesTable && Object.hasOwn(fontSourcesTable, id)) fontSources[id] = fontSourcesTable[id]
  }
  return { nodeMetadata, textSourceLayouts, fontSources }
}

/** Compare the resources published by a library document. Stable component
 * keys and authored IDs identify each component, template, style and color. */
export function sketchLibraryChanges(previous: DesignDocument | undefined, next: DesignDocument): SketchLibraryChange[] {
  const changes: SketchLibraryChange[] = []
  const oldRoots = new Map<string, DesignNode>()
  if (previous) for (const node of nodeRoots(previous)) oldRoots.set(nodeStableKey(node), node)
  const newRoots = new Map<string, DesignNode>()
  for (const node of nodeRoots(next)) newRoots.set(nodeStableKey(node), node)

  for (const [key, oldNode] of oldRoots) {
    const newNode = newRoots.get(key)
    if (previous && newNode) {
      const before = nodeGraph(previous, oldNode.id)
      const after = nodeGraph(next, newNode.id)
      if (
        equalValue(before, after) &&
        equalValue(nodeGraphMetadata(previous, Object.keys(before)), nodeGraphMetadata(next, Object.keys(after)))
      ) continue
    }
    const template = oldNode.sketchTemplate && !oldNode.component && !oldNode.componentSet
    changes.push({
      key: `node:${key}`,
      kind: template ? 'template' : 'component',
      id: oldNode.id,
      name: oldNode.name,
      status: newNode ? 'changed' : 'removed',
      category: categoryForRoot(oldNode),
      beforeNodeId: oldNode.id,
      ...(newNode ? { afterNodeId: newNode.id } : {}),
    })
  }
  for (const [key, newNode] of newRoots) {
    if (oldRoots.has(key)) continue
    const template = newNode.sketchTemplate && !newNode.component && !newNode.componentSet
    changes.push({
      key: `node:${key}`,
      kind: template ? 'template' : 'component',
      id: newNode.id,
      name: newNode.name,
      status: 'added',
      category: categoryForRoot(newNode),
      afterNodeId: newNode.id,
    })
  }

  const oldStyles = new Map(previous ? collectStyleIds(previous) : [])
  const newStyles = new Map(collectStyleIds(next))
  for (const [id, oldStyle] of oldStyles) {
    const newStyle = newStyles.get(id)
    if (
      newStyle &&
      equalValue(oldStyle, newStyle) &&
      equalValue(previous ? readSharedStyleFade(previous, id) : undefined, readSharedStyleFade(next, id)) &&
      equalValue(previous ? readSharedStyleContext(previous, id) : undefined, readSharedStyleContext(next, id))
    ) continue
    changes.push({
      key: `style:${id}`,
      kind: 'style',
      id,
      name: oldStyle.name,
      status: newStyle ? 'changed' : 'removed',
      category: oldStyle.kind === 'text' ? 'text' : 'layer',
      styleId: id,
    })
  }
  for (const [id, newStyle] of newStyles) {
    if (oldStyles.has(id)) continue
    changes.push({
      key: `style:${id}`,
      kind: 'style',
      id,
      name: newStyle.name,
      status: 'added',
      category: newStyle.kind === 'text' ? 'text' : 'layer',
      styleId: id,
    })
  }

  const oldVariables = new Map(Object.entries(previous?.designSystem?.variables ?? {}))
  const newVariables = new Map(Object.entries(next.designSystem?.variables ?? {}))
  if (previous) {
    for (const [id, oldVariable] of oldVariables) {
      const newVariable = newVariables.get(id)
      if (newVariable && equalValue(oldVariable, newVariable)) continue
      const beforeColor = oldVariable.kind === 'color' ? resolveColor(previous, id) : undefined
      const afterColor = newVariable?.kind === 'color' ? resolveColor(next, id) : undefined
      const color = afterColor ?? beforeColor
      changes.push({
        key: `variable:${id}`,
        kind: 'variable',
        id,
        name: newVariable?.name ?? oldVariable.name,
        status: newVariable ? 'changed' : 'removed',
        category: 'color',
        variableKind: (newVariable ?? oldVariable).kind,
        ...(color ? { color } : {}),
        ...(beforeColor ? { beforeColor } : {}),
        ...(afterColor ? { afterColor } : {}),
      })
    }
  }
  for (const [id, newVariable] of newVariables) {
    if (oldVariables.has(id)) continue
    const afterColor = newVariable.kind === 'color' ? resolveColor(next, id) : undefined
    changes.push({
      key: `variable:${id}`,
      kind: 'variable',
      id,
      name: newVariable.name,
      status: 'added',
      category: 'color',
      variableKind: newVariable.kind,
      ...(afterColor ? { color: afterColor, afterColor } : {}),
    })
  }

  const oldCollections = new Map(Object.entries(previous?.designSystem?.collections ?? {}))
  const newCollections = new Map(Object.entries(next.designSystem?.collections ?? {}))
  if (previous) {
    for (const [id, oldCol] of oldCollections) {
      const newCol = newCollections.get(id)
      if (
        newCol &&
        oldCol.name === newCol.name &&
        equalValue(oldCol.modes, newCol.modes) &&
        oldCol.defaultMode === newCol.defaultMode &&
        oldCol.extendsCollectionId === newCol.extendsCollectionId &&
        equalValue(oldCol.overrides ?? {}, newCol.overrides ?? {})
      ) continue
      changes.push({
        key: `collection:${id}`,
        kind: 'collection',
        id,
        name: newCol?.name ?? oldCol.name,
        status: newCol ? 'changed' : 'removed',
        category: 'color',
      })
    }
  }
  for (const [id, newCol] of newCollections) {
    if (oldCollections.has(id)) continue
    if (!previous && !newCol.extendsCollectionId && !Object.keys(newCol.overrides ?? {}).length) continue
    changes.push({
      key: `collection:${id}`,
      kind: 'collection',
      id,
      name: newCol.name,
      status: 'added',
      category: 'color',
    })
  }
  return changes.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key))
}

function deleteNodeMetadataEntries(doc: DesignDocument, ids: Iterable<string>) {
  const system = doc.designSystem
  if (!system) return
  const containers = system.sketchContainers
  if (containers) {
    for (const tableKey of ['nodeMetadata', 'textSourceLayouts'] as const) {
      const table = containers[tableKey] as Record<string, unknown> | undefined
      if (!table || typeof table !== 'object' || Array.isArray(table)) continue
      for (const id of ids) {
        if (Object.hasOwn(table, id)) delete table[id]
      }
      if (!Object.keys(table).length) delete containers[tableKey]
    }
  }
  const fontSources = system.fontSources
  if (fontSources && typeof fontSources === 'object' && !Array.isArray(fontSources)) {
    for (const id of ids) {
      if (Object.hasOwn(fontSources, id)) delete fontSources[id]
    }
    if (!Object.keys(fontSources).length) delete system.fontSources
  }
}

function removeNodeGraph(doc: DesignDocument, rootId: string) {
  const graph = nodeGraph(doc, rootId)
  const removedIds = Object.keys(graph)
  for (const id of removedIds) delete doc.nodes[id]
  for (const page of doc.pages) page.children = page.children.filter(id => !(id in graph))
  for (const node of Object.values(doc.nodes)) {
    if (node.children.some(id => id in graph)) node.children = node.children.filter(id => !(id in graph))
  }
  deleteNodeMetadataEntries(doc, removedIds)
}

function copyNodeMetadataEntries(
  target: DesignDocument,
  source: DesignDocument,
  ids: Iterable<string>,
) {
  const sourceSystem = source.designSystem
  if (!sourceSystem) return
  const targetSystem = (target.designSystem ??= {
    collections: {}, variables: {}, activeModes: {}, styles: {}, libraries: {},
  })
  const sourceContainers = sourceSystem.sketchContainers
  if (sourceContainers) {
    for (const tableKey of ['nodeMetadata', 'textSourceLayouts'] as const) {
      const sourceTable = sourceContainers[tableKey] as Record<string, unknown> | undefined
      if (!sourceTable) continue
      let targetTable: Record<string, unknown> | undefined
      for (const id of ids) {
        if (!Object.hasOwn(sourceTable, id)) continue
        const containers = (targetSystem.sketchContainers ??= {})
        targetTable ??= (containers[tableKey] ??= {}) as Record<string, unknown>
        targetTable[id] = cloneValue(sourceTable[id])
      }
    }
  }
  const sourceFontSources = sourceSystem.fontSources
  if (sourceFontSources) {
    for (const id of ids) {
      if (!Object.hasOwn(sourceFontSources, id)) continue
      const targetFontSources = (targetSystem.fontSources ??= {})
      targetFontSources[id] = cloneValue(sourceFontSources[id])
    }
  }
}

function deleteSharedStyleFidelityEntry(target: DesignDocument, styleId: string): void {
  const containers = target.designSystem?.sketchContainers
  const fidelity = containers?.sharedStyleFidelity as Record<string, unknown> | undefined
  if (containers && fidelity && Object.hasOwn(fidelity, styleId)) {
    delete fidelity[styleId]
    if (!Object.keys(fidelity).length) delete containers.sharedStyleFidelity
  }
}

function restoreStyleSidecars(target: DesignDocument, previous: DesignDocument | undefined, styleId: string) {
  const oldStyle = previous?.designSystem?.styles[styleId]
  if (!previous || !oldStyle) {
    deleteSharedStyleFade(target, styleId)
    deleteSharedStyleContext(target, styleId)
    deleteSharedStyleFidelityEntry(target, styleId)
    return
  }
  copyReferencedRasterAssets(target, previous, [], [styleId], [])
  const oldFade = readSharedStyleFade(previous, styleId)
  if (oldFade) writeSharedStyleFade(target, styleId, oldFade)
  else deleteSharedStyleFade(target, styleId)
  const oldContext = readSharedStyleContext(previous, styleId)
  if (oldContext) writeSharedStyleContext(target, styleId, oldContext)
  else deleteSharedStyleContext(target, styleId)
  const sourceFidelity = previous.designSystem?.sketchContainers?.sharedStyleFidelity as Record<string, unknown> | undefined
  if (sourceFidelity && Object.hasOwn(sourceFidelity, styleId)) {
    const targetSystem = (target.designSystem ??= {
      collections: {}, variables: {}, activeModes: {}, styles: {}, libraries: {},
    })
    const containers = (targetSystem.sketchContainers ??= {})
    const targetFidelity = (containers.sharedStyleFidelity ??= {}) as Record<string, unknown>
    targetFidelity[styleId] = cloneValue(sourceFidelity[styleId])
  } else {
    deleteSharedStyleFidelityEntry(target, styleId)
  }
  if (oldStyle.kind === 'text' && previous.fonts) {
    const textValue = oldStyle.value as { fontId?: unknown; fallbacks?: unknown } | undefined
    const fontIds: string[] = []
    if (typeof textValue?.fontId === 'string') fontIds.push(textValue.fontId)
    if (Array.isArray(textValue?.fallbacks)) {
      for (const fallback of textValue.fallbacks) {
        if (typeof fallback === 'string') fontIds.push(fallback)
      }
    }
    for (const fontId of fontIds) {
      if (Object.hasOwn(previous.fonts, fontId)) {
        const fonts = (target.fonts ??= {})
        fonts[fontId] = cloneValue(previous.fonts[fontId])
      }
    }
  }
  if (previous.schemaVersion > target.schemaVersion) {
    target.schemaVersion = previous.schemaVersion
  }
}

function restoreNodeGraph(doc: DesignDocument, previous: DesignDocument, rootId: string) {
  if (!previous.nodes[rootId]) return
  if (doc.nodes[rootId]) removeNodeGraph(doc, rootId)
  const restored: NodeGraph = {}
  const pending = [rootId]
  while (pending.length) {
    const id = pending.pop()
    if (!id || restored[id] || !previous.nodes[id]) continue
    const previousNode = previous.nodes[id]
    restored[id] = previousNode
    for (const childId of previousNode.children) pending.push(childId)
    const depId = previousNode.instance?.componentId
    if (depId && !doc.nodes[depId] && previous.nodes[depId]) pending.push(depId)
  }
  const restoredNodes: DesignNode[] = []
  for (const [id, restoredNode] of Object.entries(restored)) {
    const copy = cloneValue(restoredNode)
    doc.nodes[id] = copy
    restoredNodes.push(copy)
  }
  copyReferencedRasterAssets(doc, previous, restoredNodes, [], [])
  importFonts(doc, previous, restoredNodes)
  copyNodeMetadataEntries(doc, previous, Object.keys(restored))
  if (previous.schemaVersion > doc.schemaVersion) {
    doc.schemaVersion = previous.schemaVersion
  }
}

/** Build a release containing only the checked resource changes. Unchecked
 * changes keep their previous (or absent) definition before the package is
 * validated and its digest recomputed. */
export async function buildSketchLibraryUpdatePackage(
  previous: DesignDocument | undefined,
  next: LibraryPackage,
  selected: ReadonlySet<string>,
): Promise<LibraryPackage> {
  const changes = sketchLibraryChanges(previous, next.document)
  if (!changes.length || changes.every(change => selected.has(change.key))) return next
  const merged = cloneValue(next.document)
  merged.designSystem ??= {
    collections: {}, variables: {}, activeModes: {}, styles: {}, libraries: {},
  }
  const selectedVariableCollections = new Set<string>()
  const markCollectionChain = (colId: string | undefined) => {
    let cursor = colId
    const seen = new Set<string>()
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor)
      selectedVariableCollections.add(cursor)
      cursor = merged.designSystem?.collections[cursor]?.extendsCollectionId
    }
  }
  for (const change of changes) {
    if (change.kind === 'variable' && selected.has(change.key)) {
      const nextVar = next.document.designSystem?.variables[change.id]
      if (nextVar?.collection) markCollectionChain(nextVar.collection)
    }
  }
  const uncheckedCollections: SketchLibraryChange[] = []
  for (const change of changes) {
    if (selected.has(change.key)) continue
    if (change.kind === 'collection') {
      uncheckedCollections.push(change)
      continue
    }
    if (change.kind === 'component' || change.kind === 'template') {
      if (change.afterNodeId) removeNodeGraph(merged, change.afterNodeId)
      if (previous && change.beforeNodeId) restoreNodeGraph(merged, previous, change.beforeNodeId)
    } else if (change.kind === 'style') {
      const oldStyle = previous?.designSystem?.styles[change.id]
      if (oldStyle) merged.designSystem.styles[change.id] = cloneValue(oldStyle)
      else delete merged.designSystem.styles[change.id]
      restoreStyleSidecars(merged, previous, change.id)
    } else {
      const oldVariable = previous?.designSystem?.variables[change.id]
      if (oldVariable) {
        const restored = cloneValue(oldVariable)
        const collectionId = restored.collection
        if (collectionId && !merged.designSystem.collections[collectionId] && previous?.designSystem?.collections[collectionId]) {
          merged.designSystem.collections[collectionId] = cloneValue(previous.designSystem.collections[collectionId])
        }
        const targetCollection = merged.designSystem.collections[collectionId]
        if (targetCollection) {
          const previousCollection = previous?.designSystem?.collections[collectionId]
          const fallbackMode =
            (previousCollection?.defaultMode && Object.hasOwn(restored.values, previousCollection.defaultMode)
              ? previousCollection.defaultMode
              : undefined) ??
            (Object.hasOwn(restored.values, targetCollection.defaultMode)
              ? targetCollection.defaultMode
              : undefined) ??
            Object.keys(restored.values)[0]
          const fallbackValue = fallbackMode !== undefined ? restored.values[fallbackMode] : undefined
          const aligned: typeof restored.values = {}
          for (const mode of targetCollection.modes) {
            if (Object.hasOwn(restored.values, mode)) aligned[mode] = cloneValue(restored.values[mode])
            else if (fallbackValue !== undefined) aligned[mode] = cloneValue(fallbackValue)
          }
          restored.values = aligned
          const prevActive = previous?.designSystem?.activeModes?.[collectionId]
          if (prevActive !== undefined && targetCollection.modes.includes(prevActive)) {
            merged.designSystem.activeModes[collectionId] = prevActive
          } else if (!targetCollection.modes.includes(merged.designSystem.activeModes[collectionId])) {
            merged.designSystem.activeModes[collectionId] = targetCollection.defaultMode
          }
        }
        merged.designSystem.variables[change.id] = restored
      } else {
        delete merged.designSystem.variables[change.id]
      }
    }
  }
  const mergedSystem = merged.designSystem
  const alignOverridesToModes = (
    overrides: DesignSystem['collections'][string]['overrides'],
    modes: readonly string[],
    fallbackDefault?: string,
  ): DesignSystem['collections'][string]['overrides'] => {
    if (!overrides) return undefined
    const nextOverrides: NonNullable<DesignSystem['collections'][string]['overrides']> = {}
    for (const [varId, modeMap] of Object.entries(overrides)) {
      if (!modeMap || typeof modeMap !== 'object' || !Object.hasOwn(mergedSystem.variables, varId)) continue
      const fallbackMode =
        (fallbackDefault && Object.hasOwn(modeMap, fallbackDefault) ? fallbackDefault : undefined) ??
        Object.keys(modeMap)[0]
      const fallbackVal = fallbackMode !== undefined ? modeMap[fallbackMode] : undefined
      const aligned: Record<string, DesignSystem['variables'][string]['values'][string]> = {}
      for (const mode of modes) {
        if (Object.hasOwn(modeMap, mode)) aligned[mode] = cloneValue(modeMap[mode])
        else if (fallbackVal !== undefined) aligned[mode] = cloneValue(fallbackVal)
      }
      if (Object.keys(aligned).length) nextOverrides[varId] = aligned
    }
    return Object.keys(nextOverrides).length ? nextOverrides : undefined
  }
  for (const change of uncheckedCollections) {
    const oldCol = previous?.designSystem?.collections[change.id]
    if (!oldCol) {
      const stillReferenced =
        selectedVariableCollections.has(change.id) ||
        Object.values(mergedSystem.variables).some(v => v.collection === change.id) ||
        Object.values(mergedSystem.collections).some(c => c.extendsCollectionId === change.id)
      if (!stillReferenced) {
        delete mergedSystem.collections[change.id]
        delete mergedSystem.activeModes[change.id]
      }
      continue
    }
    const currentCol = mergedSystem.collections[change.id]
    if (!currentCol) {
      if (!oldCol.extendsCollectionId || mergedSystem.collections[oldCol.extendsCollectionId]) {
        mergedSystem.collections[change.id] = cloneValue(oldCol)
        const prevActive = previous?.designSystem?.activeModes?.[change.id]
        mergedSystem.activeModes[change.id] =
          prevActive !== undefined && oldCol.modes.includes(prevActive) ? prevActive : oldCol.defaultMode
      }
      continue
    }
    if (selectedVariableCollections.has(change.id)) {
      currentCol.name = oldCol.name
      const restoredOverrides = alignOverridesToModes(oldCol.overrides, currentCol.modes, oldCol.defaultMode)
      if (restoredOverrides) currentCol.overrides = restoredOverrides
      else delete currentCol.overrides
    } else {
      mergedSystem.collections[change.id] = cloneValue(oldCol)
      const prevActive = previous?.designSystem?.activeModes?.[change.id]
      mergedSystem.activeModes[change.id] =
        prevActive !== undefined && oldCol.modes.includes(prevActive) ? prevActive : oldCol.defaultMode
    }
  }
  for (const [colId, col] of Object.entries(mergedSystem.collections)) {
    if (col.extendsCollectionId && mergedSystem.collections[col.extendsCollectionId]) {
      const parentCol = mergedSystem.collections[col.extendsCollectionId]
      if (!equalValue(col.modes, parentCol.modes)) {
        col.modes = [...parentCol.modes]
        if (!col.modes.includes(col.defaultMode)) col.defaultMode = parentCol.defaultMode
      }
    }
    if (!col.modes.includes(mergedSystem.activeModes[colId])) {
      mergedSystem.activeModes[colId] = col.defaultMode
    }
    if (col.overrides) {
      const aligned = alignOverridesToModes(col.overrides, col.modes, col.defaultMode)
      if (aligned) col.overrides = aligned
      else delete col.overrides
    }
  }
  for (const variable of Object.values(mergedSystem.variables)) {
    const col = mergedSystem.collections[variable.collection]
    if (!col) continue
    const missingOrExtra =
      col.modes.some(mode => !Object.hasOwn(variable.values, mode)) ||
      Object.keys(variable.values).some(mode => !col.modes.includes(mode))
    if (!missingOrExtra) continue
    const fallbackMode =
      (Object.hasOwn(variable.values, col.defaultMode) ? col.defaultMode : undefined) ??
      Object.keys(variable.values)[0]
    const fallbackVal = fallbackMode !== undefined ? variable.values[fallbackMode] : undefined
    const aligned: typeof variable.values = {}
    for (const mode of col.modes) {
      if (Object.hasOwn(variable.values, mode)) aligned[mode] = cloneValue(variable.values[mode])
      else if (fallbackVal !== undefined) aligned[mode] = cloneValue(fallbackVal)
    }
    variable.values = aligned
  }
  const previousSystem = previous?.designSystem
  const nextSystem = next.document.designSystem
  const tryResolveFallback = (alias: string, collection: string, mode: string, collectionHint?: string) => {
    for (const sourceSystem of [previousSystem, nextSystem]) {
      if (!sourceSystem || !Object.hasOwn(sourceSystem.variables, alias)) continue
      const aliasCol = sourceSystem.variables[alias].collection
      const modes = {
        ...sourceSystem.activeModes,
        [collection]: mode,
        ...(aliasCol ? { [aliasCol]: mode } : {}),
      }
      try {
        return variableValue(sourceSystem, alias, modes, new Set(), collectionHint)
      } catch {
        continue
      }
    }
    return undefined
  }
  for (const variable of Object.values(mergedSystem.variables)) {
    for (const [mode, val] of Object.entries(variable.values)) {
      if (!val || typeof val !== 'object' || !('alias' in val)) continue
      if (Object.hasOwn(mergedSystem.variables, val.alias)) continue
      const resolved = tryResolveFallback(val.alias, variable.collection, mode)
      if (resolved !== undefined) variable.values[mode] = resolved
    }
  }
  for (const [colId, col] of Object.entries(mergedSystem.collections)) {
    if (!col.overrides) continue
    for (const [varId, modeMap] of Object.entries(col.overrides)) {
      if (!modeMap || typeof modeMap !== 'object' || !Object.hasOwn(mergedSystem.variables, varId)) {
        delete col.overrides[varId]
        continue
      }
      for (const [mode, val] of Object.entries(modeMap)) {
        if (!val || typeof val !== 'object' || !('alias' in val)) continue
        if (Object.hasOwn(mergedSystem.variables, val.alias)) continue
        const resolved = tryResolveFallback(val.alias, colId, mode, colId)
        if (resolved !== undefined) modeMap[mode] = resolved
        else delete modeMap[mode]
      }
      if (!Object.keys(modeMap).length) delete col.overrides[varId]
    }
    if (!Object.keys(col.overrides).length) delete col.overrides
  }
  const built = await publishLibrary(merged, next.version, true)
  return {
    ...built,
    id: next.id,
    name: next.name,
    version: next.version,
  }
}

export type ApplySketchLibraryUpdateOptions = {
  file?: File
  workingId?: string
  locale?: InterfaceLocale | (string & {})
  designSnapshot?: boolean
}

export function applySketchLibraryUpdatePackage(
  editor: Editor,
  base: DesignDocument,
  pkg: LibraryPackage,
  options?: ApplySketchLibraryUpdateOptions,
): boolean {
  if (editor.readOnly || editor.authoredDocument !== base || editor.state.busy || editor.interactionActive) return false
  if (!commitPendingEdits(editor) || editor.authoredDocument !== base) return false
  const locale = options?.locale ?? 'zh-CN'
  const en = typeof locale === 'string' && locale.toLowerCase().startsWith('en')
  const result = editor.change(en ? 'Update Library' : '更新组件库', draft => {
    markSketchDocumentLibraryEnabled(draft, pkg.id)
    installLibrary(draft, pkg, options?.designSnapshot)
  })
  if (result.status === 'rejected') {
    const message = result.message || (en ? 'Could not update the library.' : '无法更新组件库。')
    editor.notify(message, { key: 'sketchLibraryImportFailed', error: message })
    return false
  }
  const previous = sketchLibraryRecord(pkg.id)
  registerSketchLibrary({
    id: pkg.id,
    name: pkg.name,
    version: pkg.version,
    digest: pkg.digest,
    ...(options?.file ? { file: options.file } : {}),
    package: pkg,
    enabled: previous?.enabled ?? true,
  })
  if (options?.file || options?.workingId)
    registerLibrarySource(editor, pkg.id, options.file, options.workingId, pkg)
  return true
}

export type SketchLibraryUpdateCandidate = {
  id: string
  name: string
  installedVersion: number
  latestVersion: number
  installedDigest: string
  latestDigest: string
  previous?: DesignDocument
  next: LibraryPackage
}

/** Installed libraries whose registered release is newer than the copy in the
 * current document. Used by the toolbar update notice. */
export function availableSketchLibraryUpdates(doc: DesignDocument): SketchLibraryUpdateCandidate[] {
  const updates: SketchLibraryUpdateCandidate[] = []
  for (const [id, library] of Object.entries(doc.designSystem?.libraries ?? {})) {
    const record = sketchLibraryRecord(id)
    if (!record || sketchLibraryDisabledForDocument(doc,id) || record.digest === library.digest) continue
    if (!Number.isFinite(library.version) || !Number.isFinite(record.version) || record.version < library.version) continue
    const next = sketchLibraryPackage(record.id, record.digest)
    if (!next || !Number.isFinite(next.version) || next.version <= library.version || next.digest === library.digest) continue
    const previous = sketchLibraryPackage(id, library.digest)?.document
    updates.push({
      id: record.id,
      name: library.name || record.name || record.id,
      installedVersion: library.version,
      latestVersion: Math.max(record.version, next.version),
      installedDigest: library.digest,
      latestDigest: next.digest,
      ...(previous ? { previous } : {}),
      next,
    })
  }
  return updates.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}
