import { componentLibraryOwners, emptySystem } from './design-system'
import { protectedPageIds } from './fig-document'
import { displayedLayerChildren } from './layer-order'
import type { DesignDocument, DesignNode } from './model'
import { isSketchHotspot } from './sketch-hotspot'

/** Sketch `exportOptions.layerOptions` modes for slice layers:
 * 0 = all overlapping layers, 1 = group contents only, 2 = specified layers only (`includedLayerIds`). */
export type SketchSliceLayerMode = 0 | 1 | 2

export type SliceCandidateLayer = {
  id: string
  name: string
  kind: DesignNode['kind']
  depth: number
  visible: boolean
}

function readNodeBindings(doc: DesignDocument, nodeId: string): Record<string, unknown> | undefined {
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
    | Record<string, { bindings?: Record<string, unknown> }>
    | undefined
  return metadata?.[nodeId]?.bindings
}

function readBindingString(doc: DesignDocument, node: DesignNode, key: string): string | undefined {
  const value = node.bindings?.[key] ?? readNodeBindings(doc, node.id)?.[key]
  return typeof value === 'string' ? value : undefined
}

function writeBindingString(doc: DesignDocument, node: DesignNode, key: string, value: string | undefined): void {
  if (node.bindings) {
    delete node.bindings[key]
    if (!Object.keys(node.bindings).length) delete node.bindings
  }
  if (value === undefined) {
    const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
      | Record<string, { bindings?: Record<string, unknown> }>
      | undefined
    const entry = metadata?.[node.id]
    if (entry?.bindings) {
      delete entry.bindings[key]
      if (!Object.keys(entry.bindings).length) delete entry.bindings
      if (!Object.keys(entry).length && metadata) delete metadata[node.id]
    }
    return
  }
  const system = (doc.designSystem ??= emptySystem())
  const containers = (system.sketchContainers ??= {})
  const nodeMetadata = (containers.nodeMetadata ??= {}) as Record<string, { bindings?: Record<string, string> }>
  const entry = (nodeMetadata[node.id] ??= {})
  entry.bindings = { ...entry.bindings, [key]: value }
  if (doc.schemaVersion < 4) doc.schemaVersion = 4
}

/** Match Rust `sketch_export.rs` precedence: `exportGroupContentsOnly === "true"` -> 1,
 * else `sketchExportLayerOptions` (`"1"` or `"2"`), else `0`. */
export function readSliceLayerMode(doc: DesignDocument, node: DesignNode): SketchSliceLayerMode {
  if (readBindingString(doc, node, 'exportGroupContentsOnly') === 'true') return 1
  const raw = readBindingString(doc, node, 'sketchExportLayerOptions')
  if (raw === '2') return 2
  if (raw === '1') return 1
  return 0
}

export function readSliceIncludedLayerIds(doc: DesignDocument, node: DesignNode): string[] {
  const raw = readBindingString(doc, node, 'sketchExportIncludedLayerIds')
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: string[] = []
    const selfUpper = node.id.toUpperCase()
    const seen = new Set<string>()
    for (const item of parsed) {
      if (typeof item !== 'string') continue
      const trimmed = item.trim()
      const upper = trimmed.toUpperCase()
      if (!trimmed || upper === selfUpper || seen.has(upper)) continue
      seen.add(upper)
      out.push(trimmed)
    }
    return out
  } catch {
    return []
  }
}

function collectSubtreeNodeIds(doc: DesignDocument, roots: readonly string[], out: Set<string>): void {
  const stack = [...roots]
  while (stack.length > 0) {
    const current = stack.pop()
    if (!current || out.has(current)) continue
    out.add(current)
    const node = doc.nodes[current]
    if (!node) continue
    for (const child of node.children) stack.push(child)
    if (node.instance?.slotContents) {
      for (const slotRoots of Object.values(node.instance.slotContents)) {
        for (const rootId of slotRoots) stack.push(rootId)
      }
    }
  }
}

function pageNodeIdSet(doc: DesignDocument, pageId: string | undefined): Set<string> | undefined {
  if (!pageId) return undefined
  const page = doc.pages.find(candidate => candidate.id === pageId)
  if (!page) return new Set()
  const ids = new Set<string>()
  collectSubtreeNodeIds(doc, page.children, ids)
  return ids
}

function protectedDocumentNodeIds(doc: DesignDocument): Set<string> {
  const excluded = new Set<string>()
  const hiddenPages = protectedPageIds(doc)
  if (hiddenPages.size > 0) {
    for (const page of doc.pages) {
      if (hiddenPages.has(page.id)) collectSubtreeNodeIds(doc, page.children, excluded)
    }
  }
  if (doc.designSystem) {
    const libraryOwned = [...componentLibraryOwners(doc.designSystem).keys()]
    if (libraryOwned.length > 0) collectSubtreeNodeIds(doc, libraryOwned, excluded)
  }
  return excluded
}

/** Resolve stored Sketch `includedLayerIds` (native Futureox node IDs or imported
 * Sketch `do_objectID` UUIDs) to live non-slice node IDs on `pageId`. */
export function resolveSliceIncludedNodeIds(
  doc: DesignDocument,
  pageId: string | undefined,
  rawIds: readonly string[],
): string[] {
  if (!rawIds.length) return []
  const allowedOnPage = pageNodeIdSet(doc, pageId)
  const excluded = protectedDocumentNodeIds(doc)
  const candidatePool = (allowedOnPage ? [...allowedOnPage] : Object.keys(doc.nodes))
    .filter(id => !excluded.has(id))
  const byUpper = new Map<string, string>()
  const bySketchBinding = new Map<string, string>()
  for (const id of candidatePool) {
    const node = doc.nodes[id]
    if (!node || node.kind === 'slice' || isSketchHotspot(doc, node)) continue
    byUpper.set(id.toUpperCase(), id)
    for (const bindingKey of ['sketchObjectId', 'sketchLayerFromLibraryObjectID', 'sketchInstalledWireID'] as const) {
      const bound = readBindingString(doc, node, bindingKey)
      if (bound) bySketchBinding.set(bound.toUpperCase(), id)
    }
  }
  const resolved: string[] = []
  const seen = new Set<string>()
  for (const raw of rawIds) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    let match: string | undefined
    const direct = doc.nodes[trimmed]
    if (
      direct &&
      direct.kind !== 'slice' &&
      !isSketchHotspot(doc, direct) &&
      !excluded.has(trimmed) &&
      (!allowedOnPage || allowedOnPage.has(trimmed))
    ) {
      match = trimmed
    } else {
      const upper = trimmed.toUpperCase()
      match = byUpper.get(upper) ?? bySketchBinding.get(upper)
    }
    if (!match || seen.has(match)) continue
    seen.add(match)
    resolved.push(match)
  }
  return resolved
}

export function setSliceIncludedLayerIds(doc: DesignDocument, node: DesignNode, ids: readonly string[]): void {
  const cleaned: string[] = []
  const selfUpper = node.id.toUpperCase()
  const seen = new Set<string>()
  for (const id of ids) {
    if (typeof id !== 'string') continue
    const trimmed = id.trim()
    const upper = trimmed.toUpperCase()
    if (!trimmed || upper === selfUpper || seen.has(upper)) continue
    seen.add(upper)
    cleaned.push(trimmed)
  }
  writeBindingString(
    doc,
    node,
    'sketchExportIncludedLayerIds',
    cleaned.length > 0 ? JSON.stringify(cleaned) : undefined,
  )
}

export function setSliceLayerMode(
  doc: DesignDocument,
  node: DesignNode,
  mode: SketchSliceLayerMode,
  includedLayerIds?: readonly string[],
): void {
  if (mode === 1) {
    writeBindingString(doc, node, 'exportGroupContentsOnly', 'true')
    writeBindingString(doc, node, 'sketchExportLayerOptions', undefined)
  } else if (mode === 2) {
    writeBindingString(doc, node, 'exportGroupContentsOnly', undefined)
    writeBindingString(doc, node, 'sketchExportLayerOptions', '2')
  } else {
    writeBindingString(doc, node, 'exportGroupContentsOnly', undefined)
    writeBindingString(doc, node, 'sketchExportLayerOptions', undefined)
  }
  if (includedLayerIds !== undefined) {
    setSliceIncludedLayerIds(doc, node, includedLayerIds)
  } else if (mode !== 2) {
    setSliceIncludedLayerIds(doc, node, [])
  }
}

/** Remap `sketchExportIncludedLayerIds` on duplicated slices when their
 * referenced layers were duplicated in the same group, copy/paste, page copy,
 * or multi-selection. Supports native node IDs, case-insensitive UUIDs, and
 * imported Sketch `do_objectID` bindings on source layers. */
export function remapDuplicatedSliceIncludedLayerIds(
  doc: DesignDocument,
  idMap: ReadonlyMap<string, string>,
  sourceDoc: DesignDocument = doc,
): void {
  if (!idMap.size) return
  let aliasMap: Map<string, string> | undefined
  const resolveMapped = (layerId: string): string | undefined => {
    const direct = idMap.get(layerId)
    if (direct) return direct
    if (!aliasMap) {
      aliasMap = new Map()
      for (const [oldId, newId] of idMap) {
        if (oldId === newId) continue
        aliasMap.set(oldId.toUpperCase(), newId)
        const src = sourceDoc.nodes[oldId]
        if (!src || src.kind === 'slice') continue
        for (const bindingKey of ['sketchObjectId', 'sketchLayerFromLibraryObjectID', 'sketchInstalledWireID'] as const) {
          const bound = readBindingString(sourceDoc, src, bindingKey)
          if (bound) aliasMap.set(bound.toUpperCase(), newId)
        }
      }
    }
    return aliasMap.get(layerId.toUpperCase())
  }
  const crossDoc = sourceDoc !== doc
  for (const copiedId of idMap.values()) {
    const node = doc.nodes[copiedId]
    if (!node || node.kind !== 'slice') continue
    const included = readSliceIncludedLayerIds(doc, node)
    if (!included.length) continue
    let changed = false
    const remapped: string[] = []
    for (const layerId of included) {
      const next = resolveMapped(layerId)
      if (next) {
        if (next !== layerId) changed = true
        remapped.push(next)
      } else if (crossDoc) {
        if (doc.nodes[layerId]) {
          remapped.push(layerId)
        } else {
          changed = true
        }
      } else {
        remapped.push(layerId)
      }
    }
    if (changed) setSliceIncludedLayerIds(doc, node, remapped)
  }
}

/** Enumerate selectable non-slice layers on `pageId` in tree display order for
 * Sketch Slice `layerOptions: 2` (`includedLayerIds`) configuration UI. */
export function pageCandidateSliceLayers(
  doc: DesignDocument,
  pageId: string,
  sliceId: string,
): SliceCandidateLayer[] {
  const page = doc.pages.find(candidate => candidate.id === pageId)
  if (!page) return []
  const out: SliceCandidateLayer[] = []
  const visited = new Set<string>()
  const walk = (id: string, depth: number, ancestorVisible: boolean) => {
    if (visited.has(id)) return
    visited.add(id)
    const node = doc.nodes[id]
    if (!node) return
    const effectiveVisible = ancestorVisible && node.visible !== false
    if (node.instanceOrigin) {
      // Materialized slot hosts carry instanceOrigin, while user-authored layers
      // assigned into those slots do not; traverse through to surface slot content
      // without exposing inherited template layers.
      for (const childId of displayedLayerChildren(node, node.children, true)) {
        walk(childId, depth, effectiveVisible)
      }
      return
    }
    if (id !== sliceId && node.kind !== 'slice' && !isSketchHotspot(doc, node)) {
      out.push({
        id: node.id,
        name: node.name || node.kind,
        kind: node.kind,
        depth,
        visible: effectiveVisible,
      })
    }
    for (const childId of displayedLayerChildren(node, node.children, true)) {
      walk(childId, depth + 1, effectiveVisible)
    }
    if (node.instance?.slotContents) {
      for (const slotRoots of Object.values(node.instance.slotContents)) {
        for (const rootId of displayedLayerChildren(node, slotRoots, true)) {
          walk(rootId, depth + 1, effectiveVisible)
        }
      }
    }
  }
  for (const childId of displayedLayerChildren(undefined, page.children, true)) {
    walk(childId, 0, true)
  }
  return out
}
