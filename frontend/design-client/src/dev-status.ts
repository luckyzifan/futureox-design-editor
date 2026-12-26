import type { Editor } from './engine'
import { allParents, type ParentMap } from './geometry'
import type { DesignDocument, DesignNode } from './model'
import { changeDevStatus } from './editor-mutation-policy'
import { createProtectedNodeScope, protectedNodeReason, protectedPageIds } from './protected-node'

export type DevStatus = 'ready' | 'completed'

function devStatusProtectedPages(document: DesignDocument): Set<string> {
  const pages = protectedPageIds(document)
  for (const page of document.pages) {
    // Figma's internal style canvas is not part of the handoff surface.
    if (page.name === 'Internal Only Canvas') pages.add(page.id)
  }
  return pages
}

/** True when a node belongs to a read-only external library or protected canvas. */
export function devStatusProtected(document: DesignDocument, id: string, parents: ParentMap = allParents(document)): boolean {
  const scope = { ...createProtectedNodeScope(document, parents), protectedPages: devStatusProtectedPages(document) }
  return protectedNodeReason(document, id, scope) !== null
}

/** Frames and sections can be handed off. Generated instance children cannot. */
export function devStatusApplies(node: DesignNode | undefined): node is DesignNode {
  return !!node && (node.kind === 'frame' || node.kind === 'section') && !node.instanceOrigin
}

export function devStatusLocked(document: DesignDocument, id: string, parents: ParentMap = allParents(document)): boolean {
  // Malformed documents can cycle the parent map; revisiting a node is treated
  // as locked, matching lockedInHierarchy, so the walk always terminates.
  const visited = new Set<string>()
  let current: string | undefined = id
  while (current && document.nodes[current]) {
    if (document.nodes[current].locked || visited.has(current)) return true
    visited.add(current)
    current = parents.get(current)
  }
  return false
}

/** Document order: pages, then a depth-first walk of each page. */
export function readyForDevelopment(document: DesignDocument): DesignNode[] {
  const protectedPages = devStatusProtectedPages(document)
  const order = new Map<string, number>()
  let index = 0
  const visit = (id: string) => {
    const node = document.nodes[id]
    if (!node || order.has(id)) return
    order.set(id, index++)
    for (const child of node.children) visit(child)
  }
  for (const page of document.pages) {
    if (protectedPages.has(page.id)) continue
    for (const id of page.children) visit(id)
  }
  const parents = allParents(document)
  const protectedScope = { ...createProtectedNodeScope(document, parents), protectedPages }
  const hiddenAncestor = (id: string) => {
    for (let at = parents.get(id); at && document.nodes[at]; at = parents.get(at))
      if (!document.nodes[at].visible) return true
    return false
  }
  return Object.values(document.nodes)
    .filter(node => order.has(node.id) && protectedNodeReason(document, node.id, protectedScope) === null &&
      devStatusApplies(node) && node.visible && !hiddenAncestor(node.id) &&
      (node.devStatus === 'ready' || node.devStatus === 'completed'))
    .sort((a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id))
}

export function pageOfNode(document: DesignDocument, id: string, parents: ParentMap = allParents(document)): string | undefined {
  // Same cycle guard as devStatusLocked: a cyclic parent map stops the walk
  // at the last unvisited node, which is not a page, so the result is undefined.
  const visited = new Set<string>()
  let current = id
  while (parents.has(current) && !visited.has(current)) {
    visited.add(current)
    current = parents.get(current)!
  }
  return document.pages.some(page => page.id === current) ? current : undefined
}

/** One undo step. Schema 37 is admitted by the editor when a status is set. */
export function setDevStatus(editor: Editor, ids: readonly string[], status: DevStatus | null) {
  const unique = [...new Set(ids)]
  return changeDevStatus(editor, status ? '标记待开发' : '清除交付状态', document => {
    if (!unique.length) throw new Error('交付状态需要画板或分区')
    const parents = allParents(document)
    const protectedScope = { ...createProtectedNodeScope(document, parents), protectedPages: devStatusProtectedPages(document) }
    for (const id of unique) {
      const node = document.nodes[id]
      if (!devStatusApplies(node)) throw new Error('交付状态只能设置在画板或分区上')
      if (protectedNodeReason(document, id, protectedScope) !== null) throw new Error('受保护页面或外部组件库图层不可修改')
      if (devStatusLocked(document, id, parents)) throw new Error('图层已锁定')
      if (status) node.devStatus = status
      else delete node.devStatus
    }
  })
}
