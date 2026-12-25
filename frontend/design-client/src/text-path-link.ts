import { produceDocumentDraft } from './document-patch'
import { editableNetwork } from './editable-network'
import { allParents, multiply, tryInverse, worldMatrix } from './geometry'
import { validNodeTransform, type DesignDocument, type DesignNode, type Matrix, type Network } from './model'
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

function pathShapeSource(node: DesignNode | undefined): node is DesignNode {
  return !!node && !['text', 'frame', 'section', 'group', 'slice'].includes(node.kind)
}

function sourceNetwork(source: DesignNode): Network | undefined {
  try {
    const network = editableNetwork(source)
    return isSingleContinuousTextPath(network) ? network : undefined
  } catch {
    return undefined
  }
}

function ownerParent(doc: DesignDocument, id: string, parents: Map<string, string>): string | undefined {
  const parent = parents.get(id)
  return parent && doc.nodes[parent] ? parent : undefined
}

function isProtectedLinkedTarget(doc: DesignDocument, node: DesignNode, parents: Map<string, string>): boolean {
  if (node.locked || node.instance || node.instanceOrigin) return true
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

function sourcePose(
  doc: DesignDocument,
  source: DesignNode,
  parents: Map<string, string>,
  textParent: string | undefined,
): {
  transform: DesignNode['transform']
  width: number
  height: number
} | undefined {
  const sourceParent = ownerParent(doc, source.id, parents)
  let transform: Matrix
  if (textParent && textParent === sourceParent) {
    transform = source.transform
  } else {
    const world = worldMatrix(doc, source.id, parents)
    if (!world.every(Number.isFinite)) return undefined
    if (textParent) {
      const parentInv = tryInverse(worldMatrix(doc, textParent, parents))
      if (!parentInv) return undefined
      transform = multiply(parentInv, world)
    } else {
      transform = world
    }
  }
  if (!validNodeTransform(transform)) return undefined
  return { transform, width: source.width, height: Math.max(source.height, 40) }
}

function matrixDiffers(a: readonly number[] | undefined, b: readonly number[]): boolean {
  return !a || a.length !== b.length || a.some((value, index) => Math.abs(value - b[index]) > 1e-9)
}

function sourceChanged(before: DesignDocument, draft: DesignDocument, sourceId: string, beforeParents: Map<string, string>, draftParents: Map<string, string>): boolean {
  const old = before.nodes[sourceId], next = draft.nodes[sourceId]
  if (!old || !next) return !!old !== !!next
  if (old.kind !== next.kind || old.width !== next.width || old.height !== next.height ||
      old.cornerRadius !== next.cornerRadius || old.points !== next.points ||
      old.innerRadius !== next.innerRadius || old.booleanOperation !== next.booleanOperation) return true
  if (JSON.stringify(old.network) !== JSON.stringify(next.network)) return true
  if (JSON.stringify(old.vectorGeometry) !== JSON.stringify(next.vectorGeometry)) return true
  if (JSON.stringify(old.arc) !== JSON.stringify(next.arc)) return true
  if (JSON.stringify(old.radii) !== JSON.stringify(next.radii)) return true
  if (JSON.stringify(old.children) !== JSON.stringify(next.children)) return true
  if (matrixDiffers(old.transform, next.transform)) return true
  const oldWorld = worldMatrix(before, sourceId, beforeParents)
  const nextWorld = worldMatrix(draft, sourceId, draftParents)
  return matrixDiffers(oldWorld, nextWorld)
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

/** Keep linked text-on-path layers in sync with their source shape in the same
 * editor transaction. The stored network remains the last valid snapshot when
 * the source is removed, so detaching never loses the displayed path. */
export function syncLinkedTextPaths(before: DesignDocument, draft: DesignDocument) {
  const texts: { id: string; node: DesignNode; sourceId: string }[] = []
  for (const [id, node] of Object.entries(draft.nodes)) {
    if (node.kind !== 'text' || !node.textPath || node.locked || node.instance || node.instanceOrigin) continue
    const sourceId = linkedTextPathSourceId(node)
    if (sourceId) texts.push({ id, node, sourceId })
  }
  if (!texts.length) return
  const beforeParents = allParents(before)
  const draftParents = allParents(draft)
  for (const { node, sourceId } of texts) {
    if (!node.textPath || isProtectedLinkedTarget(draft, node, draftParents)) continue
    const source = draft.nodes[sourceId]
    if (!source || !pathShapeSource(source)) {
      // Missing or incompatible source: keep the last valid snapshot and stop
      // following rather than leaving a dangling reference.
      clearTextPathSource(node)
      continue
    }
    const textPage = nodePageId(draft, node.id, draftParents)
    const sourcePage = nodePageId(draft, sourceId, draftParents)
    if (!textPage || !sourcePage || textPage !== sourcePage) continue
    if (!sourceChanged(before, draft, sourceId, beforeParents, draftParents)) continue
    const network = sourceNetwork(source)
    if (!network) continue
    const textParent = ownerParent(draft, node.id, draftParents)
    const pose = sourcePose(draft, source, draftParents, textParent)
    if (!pose) continue
    if (JSON.stringify(node.textPath.network) !== JSON.stringify(network)) node.textPath.network = network
    if (matrixDiffers(node.transform, pose.transform)) node.transform = pose.transform
    if (Math.abs(node.width - pose.width) > 1e-9) node.width = pose.width
    if (Math.abs(node.height - pose.height) > 1e-9) node.height = pose.height
  }
}

/** Wrap an engine draft recipe so linked path text follows source geometry in
 * the same atomic history entry as the source edit. */
export function produceTextPathSyncedDraft(before: DesignDocument, recipe: (draft: DesignDocument) => void): DesignDocument {
  return produceDocumentDraft(before, draft => {
    recipe(draft)
    syncLinkedTextPaths(before, draft)
  })
}
