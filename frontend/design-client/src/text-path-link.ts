import { current, isDraft } from 'immer'
import { setNodeTransformWithRepeat } from './commands/structure-plan'
import { inspectNodeRows, produceDocumentDraft } from './document-patch'
import { documentNodeValues } from './immutable-document'
import { editableNetwork } from './editable-network'
import { allParents, apply, multiply, strokeWalks, tryInverse, worldMatrix } from './geometry'
import { kernelExportLayout, kernelLayoutReady, kernelSvgPaths } from './kernel/picking'
import { validNodeTransform, type DesignDocument, type DesignNode, type Matrix, type Network } from './model'
import { unbindNodeProperties } from './node-bindings'
import { pathNetwork } from './path-network'
import { createProtectedNodeScope, protectedNodeReason, type ProtectedNodeScope } from './protected-node'
import { uprightTextMatrix } from './text-transform'
import { isSingleContinuousTextPath } from './typography-advanced'

/** Node binding key recording the shape whose geometry drives a linked textPath.
 * Kept in the ordinary node binding table so the authored document stays
 * schema-compatible and kernel validation never sees an unknown textPath field. */
export const TEXT_PATH_SOURCE_BINDING = 'sketchTextPathSource'

export function linkedTextPathSourceId(node: DesignNode | undefined): string | undefined {
  const value = node?.bindings?.[TEXT_PATH_SOURCE_BINDING]
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : undefined
}

export function linkTextPathToSource(node: DesignNode, sourceNodeId: string) {
  unbindNodeProperties(node, ['width', 'height'])
  node.bindings = { ...(node.bindings ?? {}), [TEXT_PATH_SOURCE_BINDING]: sourceNodeId }
}

export function clearTextPathSource(node: DesignNode) {
  if (!node.bindings || !Object.hasOwn(node.bindings, TEXT_PATH_SOURCE_BINDING)) return
  const next = { ...node.bindings }
  delete next[TEXT_PATH_SOURCE_BINDING]
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
}

export function detachTextPath(node: DesignNode) {
  clearTextPathSource(node)
  delete node.textPath
}

/** Clear `sketchTextPathSource` bindings pointing at deleted or rasterized
 * source nodes across both top-level nodes and component instance overrides,
 * preserving any existing baked `textPath` geometry snapshot on the text layer. */
export function pruneDeletedTextPathSources(doc: DesignDocument, removed: ReadonlySet<string>): void {
  if (!removed.size) return
  for (const candidate of Object.values(doc.nodes)) {
    const sourceId = linkedTextPathSourceId(candidate)
    if (sourceId && removed.has(sourceId)) {
      clearTextPathSource(candidate)
    }
    const overrides = candidate.instance?.overrides
    if (!overrides) continue
    for (const [key, fields] of Object.entries(overrides)) {
      const bindings = fields?.bindings
      if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) continue
      const record = bindings as Record<string, unknown>
      const overrideSource = Object.hasOwn(record, TEXT_PATH_SOURCE_BINDING) ? record[TEXT_PATH_SOURCE_BINDING] : undefined
      if (typeof overrideSource === 'string' && removed.has(overrideSource)) {
        const nextBindings = { ...record }
        delete nextBindings[TEXT_PATH_SOURCE_BINDING]
        if (Object.keys(nextBindings).length) fields.bindings = nextBindings
        else delete fields.bindings
        if (!Object.keys(fields).length) delete overrides[key]
      }
    }
  }
}

function pathShapeSource(node: DesignNode | undefined): node is DesignNode {
  return !!node && !['text', 'frame', 'section', 'group', 'slice'].includes(node.kind)
}

function weldSeamNetwork(sourceId: string, raw: Network): Network {
  const key = (vertex: { x: number; y: number }) => `${vertex.x.toFixed(6)},${vertex.y.toFixed(6)}`
  const canonical = new Map<string, string>()
  for (const vertex of raw.vertices) if (!canonical.has(key(vertex))) canonical.set(key(vertex), vertex.id)
  const byId = new Map(raw.vertices.map(vertex => [vertex.id, vertex]))
  const remap = (id: string) => {
    const vertex = byId.get(id)
    return vertex ? (canonical.get(key(vertex)) ?? id) : id
  }
  const weldedVertices = raw.vertices.filter(vertex => canonical.get(key(vertex)) === vertex.id)
  const weldedEdges = raw.edges
    .map(edge => ({ ...edge, from: remap(edge.from), to: remap(edge.to) }))
    .filter(edge => edge.from !== edge.to)
  const ids = new Map(weldedVertices.map((vertex, index) => [vertex.id, `${sourceId}:edit:v${index}`]))
  return {
    vertices: weldedVertices.map((vertex, index) => ({
      ...vertex,
      id: `${sourceId}:edit:v${index}`,
    })),
    edges: weldedEdges.map((edge, index) => ({
      ...edge,
      id: `${sourceId}:edit:e${index}`,
      from: ids.get(edge.from) ?? edge.from,
      to: ids.get(edge.to) ?? edge.to,
    })),
    fillRule: raw.fillRule,
  }
}

function sourceNetwork(source: DesignNode): Network | undefined {
  try {
    if (source.pathOffset && Math.abs(source.pathOffset) > 1e-9) {
      const paths = kernelSvgPaths(source)
      const svg = paths?.stroke || paths?.fill
      if (svg) {
        const offsetNet = weldSeamNetwork(source.id, pathNetwork(svg))
        if (isSingleContinuousTextPath(offsetNet)) return offsetNet
      }
    }
    const network = editableNetwork(source)
    return isSingleContinuousTextPath(network) ? network : undefined
  } catch {
    return undefined
  }
}

function transformTextPathNetwork(network: Network, matrix: Matrix, reverseOrder: boolean): Network {
  const vertices = network.vertices.map(v => {
    const p = apply(matrix, v)
    return { ...v, x: p.x, y: p.y }
  })
  const edges = network.edges.map(e => {
    const next: Network['edges'][number] = reverseOrder
      ? { id: e.id, from: e.to, to: e.from }
      : { id: e.id, from: e.from, to: e.to }
    const c1 = reverseOrder ? e.c2 : e.c1
    const c2 = reverseOrder ? e.c1 : e.c2
    if (c1) next.c1 = apply(matrix, c1)
    if (c2) next.c2 = apply(matrix, c2)
    return next
  })
  return {
    ...network,
    vertices: reverseOrder ? vertices.reverse() : vertices,
    edges: reverseOrder ? edges.reverse() : edges,
  }
}

function ownerParent(doc: DesignDocument, id: string, parents: Map<string, string>): string | undefined {
  const parent = parents.get(id)
  return parent && doc.nodes[parent] ? parent : undefined
}

function isProtectedLinkedTarget(
  doc: DesignDocument,
  node: DesignNode,
  parents: Map<string, string>,
  protectedScope?: ProtectedNodeScope,
): boolean {
  if (node.locked || node.instance || node.instanceOrigin) return true
  if (protectedNodeReason(doc, node.id, protectedScope ?? createProtectedNodeScope(doc, parents)) !== null) {
    return true
  }
  let seen: Set<string> | undefined
  let steps = 0
  for (let current = parents.get(node.id); current; current = parents.get(current)) {
    const ancestor = doc.nodes[current]
    if (!ancestor) break
    if (current === node.id) return true
    if (++steps > 8) {
      seen ??= new Set<string>([node.id])
      if (seen.has(current)) return true
      seen.add(current)
    }
    if (ancestor.locked || ancestor.instance || ancestor.instanceOrigin) return true
  }
  return false
}

function matrixDiffers(a: readonly number[] | undefined, b: readonly number[]): boolean {
  return !a || a.length !== b.length || a.some((value, index) => Math.abs(value - b[index]) > 1e-9)
}

/** Resolve upright text transform, bounds, and baked network for a textPath
 * linked to `source`. When `source` has a negative-determinant world transform
 * (horizontal or vertical flip), the reflection is baked into `network` so the
 * text node stays positive-determinant and glyphs are never mirrored backwards. */
export function resolveLinkedTextPath(
  doc: DesignDocument,
  source: DesignNode,
  parents: Map<string, string>,
  textParent: string | undefined,
  baseNetwork?: Network,
): {
  network: Network
  transform: DesignNode['transform']
  width: number
  height: number
} | undefined {
  const rawNetwork = baseNetwork ?? sourceNetwork(source)
  if (!rawNetwork) return undefined
  const rawWorld = worldMatrix(doc, source.id, parents)
  if (!rawWorld.every(Number.isFinite)) return undefined
  const det = rawWorld[0] * rawWorld[3] - rawWorld[1] * rawWorld[2]
  let world = rawWorld
  let bakeFlip: Matrix | null = null
  let flipAxis: 'x' | 'y' | null = null
  if (det < 0) {
    const upright = uprightTextMatrix(rawWorld, source.width, source.height)
    const flipX: Matrix = [
      -rawWorld[0], -rawWorld[1], rawWorld[2], rawWorld[3],
      rawWorld[4] + rawWorld[0] * source.width, rawWorld[5] + rawWorld[1] * source.width,
    ]
    const choseFlipX = !matrixDiffers(upright, flipX)
    world = upright
    bakeFlip = choseFlipX ? [-1, 0, 0, 1, source.width, 0] : [1, 0, 0, -1, 0, source.height]
    flipAxis = choseFlipX ? 'x' : 'y'
  }
  const sourceParent = ownerParent(doc, source.id, parents)
  let transform: Matrix
  if (!bakeFlip && textParent && textParent === sourceParent) {
    transform = source.transform
  } else if (textParent) {
    const parentWorld = worldMatrix(doc, textParent, parents)
    const parentDet = parentWorld[0] * parentWorld[3] - parentWorld[1] * parentWorld[2]
    if (bakeFlip && textParent === sourceParent && parentDet > 0) {
      transform = multiply(source.transform, bakeFlip)
    } else {
      const parentInv = tryInverse(parentWorld)
      if (!parentInv) return undefined
      transform = multiply(parentInv, world)
    }
  } else {
    transform = world
  }
  if (!validNodeTransform(transform)) return undefined
  let network = rawNetwork
  if (bakeFlip) {
    const closed = strokeWalks(rawNetwork)[0]?.closed === true
    network = transformTextPathNetwork(rawNetwork, bakeFlip, closed || flipAxis === 'x')
    if (!isSingleContinuousTextPath(network)) return undefined
  }
  return { network, transform, width: source.width, height: Math.max(source.height, 40) }
}

function nodeGeometryDiffers(old: DesignNode, next: DesignNode): boolean {
  if (old.kind !== next.kind || old.width !== next.width || old.height !== next.height ||
      old.cornerRadius !== next.cornerRadius || old.points !== next.points ||
      old.innerRadius !== next.innerRadius || old.booleanOperation !== next.booleanOperation ||
      old.smoothing !== next.smoothing || old.pathOffset !== next.pathOffset ||
      old.cornerStyle !== next.cornerStyle || old.autoCorners !== next.autoCorners) return true
  if (old.kind === 'text' && (
    old.text !== next.text || old.fontSize !== next.fontSize ||
    JSON.stringify(old.textStyle) !== JSON.stringify(next.textStyle) ||
    JSON.stringify(old.textRuns) !== JSON.stringify(next.textRuns)
  )) return true
  if (JSON.stringify(old.network) !== JSON.stringify(next.network)) return true
  if (JSON.stringify(old.vectorGeometry) !== JSON.stringify(next.vectorGeometry)) return true
  if (JSON.stringify(old.arc) !== JSON.stringify(next.arc)) return true
  if (JSON.stringify(old.radii) !== JSON.stringify(next.radii)) return true
  if (JSON.stringify(old.cornerStyles) !== JSON.stringify(next.cornerStyles)) return true
  if (JSON.stringify(old.children) !== JSON.stringify(next.children)) return true
  return matrixDiffers(old.transform, next.transform)
}

function booleanDescendantChanged(
  before: DesignDocument,
  draft: DesignDocument,
  nodeId: string,
  seen: Set<string>,
  depth: number,
): boolean {
  if (depth > 64 || seen.has(nodeId)) return false
  seen.add(nodeId)
  const old = before.nodes[nodeId]
  const next = draft.nodes[nodeId]
  if (!old || !next) return !!old !== !!next
  if (old.visible !== next.visible || nodeGeometryDiffers(old, next)) return true
  for (const childId of next.children) {
    if (booleanDescendantChanged(before, draft, childId, seen, depth + 1)) return true
  }
  return false
}

function sourceChanged(before: DesignDocument, draft: DesignDocument, sourceId: string, beforeParents: Map<string, string>, draftParents: Map<string, string>): boolean {
  const old = before.nodes[sourceId], next = draft.nodes[sourceId]
  if (!old || !next) return !!old !== !!next
  if (nodeGeometryDiffers(old, next)) return true
  const oldWorld = worldMatrix(before, sourceId, beforeParents)
  const nextWorld = worldMatrix(draft, sourceId, draftParents)
  if (matrixDiffers(oldWorld, nextWorld)) return true
  if (next.booleanOperation && next.children.length > 0) {
    const seen = new Set<string>([sourceId])
    for (const childId of next.children) {
      if (booleanDescendantChanged(before, draft, childId, seen, 0)) return true
    }
  }
  return false
}

function resolveBooleanDraftSnapshot(
  draft: DesignDocument,
  pageId: string,
  cache: Map<string, { doc: DesignDocument; parents: Map<string, string> } | null>,
): { doc: DesignDocument; parents: Map<string, string> } | undefined {
  if (!kernelLayoutReady()) return undefined
  if (cache.has(pageId)) return cache.get(pageId) ?? undefined
  try {
    const plain = isDraft(draft) ? current(draft) : draft
    const probe: DesignDocument = plain.schemaVersion < 4
      ? { ...plain, schemaVersion: 4 }
      : plain
    const resolved = kernelExportLayout(probe, pageId)
    const entry = { doc: resolved, parents: allParents(resolved) }
    cache.set(pageId, entry)
    return entry
  } catch (error) {
    void error
    cache.set(pageId, null)
    return undefined
  }
}

function nodePageId(doc: DesignDocument, id: string, parents: Map<string, string>): string | undefined {
  let at: string | undefined = id
  const seen = new Set<string>()
  while (at) {
    if (seen.has(at)) return undefined
    seen.add(at)
    const parent = parents.get(at)
    if (!parent) return doc.pages.some(p => p.id === at) ? at : undefined
    if (!doc.nodes[parent]) return doc.pages.some(p => p.id === parent) ? parent : undefined
    at = parent
  }
  return undefined
}

function applyResolvedTextPath(
  node: DesignNode,
  resolved: { network: Network; transform: DesignNode['transform']; width: number; height: number },
): boolean {
  if (!node.textPath) return false
  let changed = false
  if (JSON.stringify(node.textPath.network) !== JSON.stringify(resolved.network)) {
    node.textPath.network = resolved.network
    changed = true
  }
  if (matrixDiffers(node.transform, resolved.transform)) {
    setNodeTransformWithRepeat(node, resolved.transform)
    changed = true
  }
  const unbind: string[] = []
  if (Math.abs(node.width - resolved.width) > 1e-9 || node.bindings?.width !== undefined) {
    node.width = resolved.width
    unbind.push('width')
    changed = true
  }
  if (Math.abs(node.height - resolved.height) > 1e-9 || node.bindings?.height !== undefined) {
    node.height = resolved.height
    unbind.push('height')
    changed = true
  }
  if (unbind.length) unbindNodeProperties(node, unbind)
  return changed
}

/** Retarget same-page linked text-on-path layers from `oldId` to `newId` during
 * one-to-one replacement (Paste to Replace) when `newId` is a valid continuous
 * path source, immediately updating path geometry to match the new source. */
export function remapLinkedTextPathSource(doc: DesignDocument, oldId: string, newId: string): void {
  const newSource = doc.nodes[newId]
  if (!pathShapeSource(newSource)) return
  const linked: DesignNode[] = []
  for (const node of Object.values(doc.nodes)) {
    if (node.kind !== 'text' || !node.textPath || node.id === oldId || node.id === newId) continue
    if (linkedTextPathSourceId(node) === oldId) linked.push(node)
  }
  if (!linked.length) return
  const parents = allParents(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const newSourcePage = nodePageId(doc, newId, parents)
  if (!newSourcePage) return
  let resolveDoc = doc
  let resolveSource = newSource
  let resolveParents = parents
  if (newSource.booleanOperation && newSource.children.length > 0) {
    const snapshot = resolveBooleanDraftSnapshot(doc, newSourcePage, new Map())
    const freshSource = snapshot?.doc.nodes[newId]
    if (snapshot && freshSource) {
      resolveDoc = snapshot.doc
      resolveSource = freshSource
      resolveParents = snapshot.parents
    }
  }
  const baseNetwork = sourceNetwork(resolveSource)
  if (!baseNetwork) return
  for (const node of linked) {
    if (isProtectedLinkedTarget(doc, node, parents, protectedScope)) continue
    const textPage = nodePageId(doc, node.id, parents)
    if (!textPage || textPage !== newSourcePage) continue
    const textParent = ownerParent(doc, node.id, parents)
    const resolved = resolveLinkedTextPath(resolveDoc, resolveSource, resolveParents, textParent, baseNetwork)
    if (!resolved) continue
    linkTextPathToSource(node, newId)
    applyResolvedTextPath(node, resolved)
  }
}

/** Keep linked text-on-path layers in sync with their source shape in the same
 * editor transaction. The stored network remains the last valid snapshot when
 * the source is removed, so detaching never loses the displayed path. */
export function syncLinkedTextPaths(
  before: DesignDocument,
  draft: DesignDocument,
  syncedIds?: string[],
  checkTextParentShift = true,
) {
  const texts: { id: string; node: DesignNode; sourceId: string }[] = []
  inspectNodeRows(draft, (node, id) => {
    if (node.kind !== 'text' || !node.textPath || node.locked || node.instance || node.instanceOrigin) return
    const sourceId = linkedTextPathSourceId(node)
    if (sourceId) texts.push({ id, node: draft.nodes[id], sourceId })
  })
  if (!texts.length) return
  const beforeParents = allParents(before)
  const draftParents = allParents(draft)
  const protectedScope = createProtectedNodeScope(draft, draftParents)
  const resolvedBooleanCache = new Map<string, { doc: DesignDocument; parents: Map<string, string> } | null>()
  for (const { node, sourceId } of texts) {
    if (!node.textPath || isProtectedLinkedTarget(draft, node, draftParents, protectedScope)) continue
    const source = draft.nodes[sourceId]
    if (!source || !pathShapeSource(source)) {
      // Missing or incompatible source: keep the last valid snapshot and stop
      // following rather than leaving a dangling reference.
      clearTextPathSource(node)
      continue
    }
    const textPage = nodePageId(draft, node.id, draftParents)
    if (!textPage) continue
    const sourcePage = nodePageId(draft, sourceId, draftParents)
    if (!sourcePage || textPage !== sourcePage) {
      // Source moved to another page or detached from pages: keep the last
      // valid path snapshot and drop the dangling cross-page binding.
      clearTextPathSource(node)
      continue
    }
    const textParent = ownerParent(draft, node.id, draftParents)
    const textParentChanged = checkTextParentShift && !!before.nodes[node.id] && (
      beforeParents.get(node.id) !== draftParents.get(node.id) ||
      (!!textParent && !!before.nodes[textParent] &&
        matrixDiffers(worldMatrix(before, textParent, beforeParents), worldMatrix(draft, textParent, draftParents)))
    )
    if (!textParentChanged && !sourceChanged(before, draft, sourceId, beforeParents, draftParents)) continue
    let resolveDoc = draft
    let resolveSource = source
    let resolveParents = draftParents
    if (source.booleanOperation && source.children.length > 0) {
      const snapshot = resolveBooleanDraftSnapshot(draft, sourcePage, resolvedBooleanCache)
      const freshSource = snapshot?.doc.nodes[sourceId]
      if (snapshot && freshSource) {
        resolveDoc = snapshot.doc
        resolveSource = freshSource
        resolveParents = snapshot.parents
      }
    }
    const resolved = resolveLinkedTextPath(resolveDoc, resolveSource, resolveParents, textParent)
    if (!resolved) continue
    if (applyResolvedTextPath(node, resolved)) syncedIds?.push(node.id)
  }
}

let reconcilingPostLayout = false

/** Re-sync linked text-on-path layers after `kernelLayout` resolves variable
 * modes, variable edits, auto-layout sizing, or constraints on source shapes,
 * running one controlled convergence layout pass so flow siblings, Hug
 * containers, components, and layout receipts stay consistent without looping. */
export function reconcilePostLayoutTextPaths(
  preLayout: DesignDocument,
  laid: DesignDocument,
  runLayout: (doc: DesignDocument) => DesignDocument,
  reapplyPaused?: (doc: DesignDocument) => DesignDocument,
): DesignDocument {
  if (laid === preLayout || reconcilingPostLayout) return laid
  let hasLinked = false
  for (const node of documentNodeValues(laid)) {
    if (node.kind === 'text' && node.textPath && linkedTextPathSourceId(node)) {
      hasLinked = true
      break
    }
  }
  if (!hasLinked) return laid
  const syncedIds: string[] = []
  const synced = produceDocumentDraft(laid, draft => {
    syncLinkedTextPaths(preLayout, draft, syncedIds, true)
  })
  if (!syncedIds.length || synced === laid) return laid
  reconcilingPostLayout = true
  try {
    const converged = runLayout(synced)
    return reapplyPaused ? reapplyPaused(converged) : converged
  } finally {
    reconcilingPostLayout = false
  }
}

/** Wrap an engine draft recipe so linked path text follows source geometry in
 * the same atomic history entry as the source edit. */
export function produceTextPathSyncedDraft(before: DesignDocument, recipe: (draft: DesignDocument) => void): DesignDocument {
  return produceDocumentDraft(before, draft => {
    recipe(draft)
    syncLinkedTextPaths(before, draft, undefined, true)
  })
}
