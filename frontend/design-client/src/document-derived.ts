import { documentTransition, documentTransitionNodeIds } from './document-patch'
import { immutableDocument } from './immutable-document'
import type { DesignDocument, DesignNode } from './model'

/** Node-map facts derived for an immutable/published document snapshot. */
export type DerivedDocumentNodes = {
  nodes: DesignDocument['nodes']
  spatialCount: number
  /** Free connector nodes (at least one endpoint has no target nodeId). */
  freeConnectorIds: readonly string[]
  /** Containers whose `board.kind` is `code-block`. */
  codeBlockIds: readonly string[]
}

const derivedByNodes = new WeakMap<DesignDocument['nodes'], DerivedDocumentNodes>()
const MAX_INHERIT_HOPS = 32

export function isFreeConnectorNode(node: DesignNode | undefined): boolean {
  return !!node?.connector && (!node.connector.from.nodeId || !node.connector.to.nodeId)
}

export function isCodeBlockNode(node: DesignNode | undefined): boolean {
  return node?.board?.kind === 'code-block'
}

function buildDerived(nodes: DesignDocument['nodes']): DerivedDocumentNodes {
  let spatialCount = 0
  const freeConnectorIds: string[] = []
  const codeBlockIds: string[] = []
  for (const id in nodes) {
    const node = nodes[id]
    if (node.spatial !== undefined) spatialCount++
    if (isFreeConnectorNode(node)) freeConnectorIds.push(id)
    if (isCodeBlockNode(node)) codeBlockIds.push(id)
  }
  return { nodes, spatialCount, freeConnectorIds, codeBlockIds }
}

function deriveFrom(
  before: DesignDocument,
  inherited: DerivedDocumentNodes,
  document: DesignDocument,
  changedIds: ReadonlySet<string>,
): DerivedDocumentNodes {
  const beforeNodes = before.nodes
  const nodes = document.nodes
  let spatialCount = inherited.spatialCount
  let freeConnectorsChanged = false
  let codeBlocksChanged = false
  for (const id of changedIds) {
    const oldNode = beforeNodes[id]
    const nextNode = nodes[id]
    const oldSpatial = oldNode?.spatial !== undefined
    const nextSpatial = nextNode?.spatial !== undefined
    if (oldSpatial !== nextSpatial) spatialCount += nextSpatial ? 1 : -1
    if (isFreeConnectorNode(oldNode) !== isFreeConnectorNode(nextNode)) freeConnectorsChanged = true
    if (isCodeBlockNode(oldNode) !== isCodeBlockNode(nextNode)) codeBlocksChanged = true
  }
  let freeConnectorIds = inherited.freeConnectorIds
  if (freeConnectorsChanged) {
    const next: string[] = []
    for (const id of inherited.freeConnectorIds) if (isFreeConnectorNode(nodes[id])) next.push(id)
    for (const id of changedIds) if (isFreeConnectorNode(nodes[id]) && !isFreeConnectorNode(beforeNodes[id])) next.push(id)
    freeConnectorIds = next
  }
  let codeBlockIds = inherited.codeBlockIds
  if (codeBlocksChanged) {
    const next: string[] = []
    for (const id of inherited.codeBlockIds) if (isCodeBlockNode(nodes[id])) next.push(id)
    for (const id of changedIds) if (isCodeBlockNode(nodes[id]) && !isCodeBlockNode(beforeNodes[id])) next.push(id)
    codeBlockIds = next
  }
  return { nodes, spatialCount, freeConnectorIds, codeBlockIds }
}

/** Derived node facts for an immutable snapshot. A complete producer transition
 * witness updates a cached ancestor in O(changed nodes); any missing or expired
 * proof keeps the full O(nodes) scan fallback. */
export function documentDerivedNodes(document: DesignDocument): DerivedDocumentNodes {
  const nodes = document.nodes
  // Preview paths can still own a mutable draft. Only the project's deep
  // freeze proves that identity is a safe key for all nested node facts.
  if (!immutableDocument(nodes)) return buildDerived(nodes)
  const cached = derivedByNodes.get(nodes)
  if (cached) return cached
  let cursor = document
  for (let hop = 0; hop < MAX_INHERIT_HOPS; hop++) {
    const link = documentTransition(cursor)
    const previous = link?.before
    if (!link || !previous) break
    const inherited = derivedByNodes.get(previous.nodes)
    if (inherited) {
      const changed = documentTransitionNodeIds(previous, document)
      if (changed) {
        const derived = deriveFrom(previous, inherited, document, changed)
        derivedByNodes.set(nodes, derived)
        return derived
      }
      break
    }
    cursor = previous
  }
  const built = buildDerived(nodes)
  derivedByNodes.set(nodes, built)
  return built
}

export function documentHasSpatial(document: DesignDocument): boolean {
  return documentDerivedNodes(document).spatialCount > 0
}

export function documentFreeConnectorIds(document: DesignDocument): readonly string[] {
  return documentDerivedNodes(document).freeConnectorIds
}

export function documentCodeBlockIds(document: DesignDocument): readonly string[] {
  return documentDerivedNodes(document).codeBlockIds
}
