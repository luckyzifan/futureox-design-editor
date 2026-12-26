import { CpuStage, measureCpuStage } from '../cpu-stage-diagnostics'
import { equalValue, type DocumentPatch } from '../document-patch'
import { hasProjectedNode, immutableDocument, projectedNode } from '../immutable-document'
import type { DesignDocument } from '../model'
import { Graph, type EditScope } from './graph'
import type { EditingGraph } from './graph-history-state'
import { PAGES_ROOT_ID } from './op-sync'

const pageAppends = new WeakMap<DesignDocument, { source: WeakRef<DesignDocument>; growth: number }>()

/** Only an exact committed addition may be undone by a fresh remove command. */
export function committedPageSource(document: DesignDocument) {
  return pageAppends.get(document)?.source.deref()
}

export function committedPageGrowth(before: DesignDocument, after: DesignDocument) {
  const receipt = pageAppends.get(after)
  return receipt?.source.deref() === before ? receipt.growth : undefined
}

// A root leaf changes both the node map and page metadata. Only the complete
// publication diff may prove an append or its inverse.
function pageLeafAppend(before: DesignDocument, after: DesignDocument, patch: DocumentPatch) {
  if (patch.fields.pages !== after.pages || Object.keys(patch.fields).length !== 1 ||
      before.pages.length !== after.pages.length) return
  const ids = Object.keys(patch.nodes)
  if (ids.length !== 1) return
  const id = ids[0], node = patch.nodes[id]
  if (!node || node.id !== id || node !== projectedNode(after, id) || node.children.length ||
      hasProjectedNode(before, id) || id === PAGES_ROOT_ID || hasProjectedNode(before, PAGES_ROOT_ID)) return
  let appended
  for (let i = 0; i < before.pages.length; i++) {
    const prev = before.pages[i], next = after.pages[i]
    if (prev.id === id || hasProjectedNode(before, prev.id)) return
    if (prev === next) continue
    if (appended || next.children.length !== prev.children.length + 1 ||
        next.children.at(-1) !== id || !prev.children.every((child, j) => next.children[j] === child) ||
        !equalValue(prev, { ...next, children: prev.children })) return
    appended = { pageId: prev.id, index: prev.children.length, node }
  }
  return appended
}

export function commitPageLeaf(graph: EditingGraph, before: DesignDocument, after: DesignDocument,
  patch: DocumentPatch, scope: EditScope): boolean {
  const remove = graph.removePageLeaf
  if (remove && patch.fields.pages === after.pages && Object.keys(patch.fields).length === 1) {
    const ids = Object.keys(patch.nodes)
    const id = ids[0]
    if (ids.length === 1 && patch.nodes[id] === null) {
      const node = projectedNode(before, id)
      if (!node) return false
      const inverse = pageLeafAppend(after, before, { fields: { pages: before.pages }, nodes: { [id]: node } })
      if (!inverse) return false
      measureCpuStage(CpuStage.historyApply, () => remove.call(graph, inverse.pageId, inverse.index, id, scope))
      return true
    }
  }
  const append = graph.appendPageLeaf
  if (!append) return false
  const leaf = pageLeafAppend(before, after, patch)
  if (!leaf) return false
  const json = measureCpuStage(CpuStage.serialize, () => JSON.stringify(leaf.node))
  // Charge a conservative UTF-8 bound for the record, map key and page child.
  const growth = 3 * json.length + 6 * JSON.stringify(leaf.node.id).length + 256
  measureCpuStage(CpuStage.historyApply, () => append.call(graph, leaf.pageId, leaf.index, json, scope))
  if (graph instanceof Graph && immutableDocument(before) && immutableDocument(after))
    pageAppends.set(after, { source: new WeakRef(before), growth })
  return true
}
