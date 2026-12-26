import { cloneValue } from './draft'
import { duplicateGraph } from './duplicate-graph'
import type { Editor } from './engine'
import { interfacePreference, type UiMode } from './interface-preference'
import { copyName, duplicateName, uid, type DesignDocument, type DesignNode } from './model'
import { canDeletePage, firstRealPageId, isProtectedPage, pageDivider, userPages } from './fig-document'
import { readSliceIncludedLayerIds, setSliceIncludedLayerIds } from './slice-export-layers'

function copyPageSubgraph(doc: DesignDocument, roots: readonly string[]) {
  const nodes: Record<string, DesignNode> = {}
  const stack = [...roots]
  while (stack.length) {
    const id = stack.pop()!
    const n = doc.nodes[id]
    if (!n || nodes[id]) continue
    nodes[id] = cloneValue(n)
    for (const child of n.children) stack.push(child)
  }
  return { nodes, roots: [...roots], document: doc }
}

const SLICE_ALIAS_BINDING_KEYS = [
  'sketchObjectId',
  'sketchLayerFromLibraryObjectID',
  'sketchInstalledWireID',
] as const

function collectRemovedSliceTokens(doc: DesignDocument, removedIds: ReadonlySet<string>): Set<string> {
  const tokens = new Set<string>()
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
    | Record<string, { bindings?: Record<string, unknown> }>
    | undefined
  for (const id of removedIds) {
    tokens.add(id.toUpperCase())
    const node = doc.nodes[id]
    const metaBindings = metadata?.[id]?.bindings
    for (const key of SLICE_ALIAS_BINDING_KEYS) {
      const bound = node?.bindings?.[key] ?? metaBindings?.[key]
      if (typeof bound === 'string' && bound.trim()) tokens.add(bound.trim().toUpperCase())
    }
  }
  return tokens
}

function pageSubtreeNodeIds(doc: DesignDocument, pageIds: ReadonlySet<string>): Set<string> {
  const ids = new Set<string>()
  const visit = (id: string) => {
    if (ids.has(id)) return
    ids.add(id)
    const node = doc.nodes[id]
    if (node) for (const child of node.children) visit(child)
  }
  for (const page of doc.pages) {
    if (pageIds.has(page.id)) page.children.forEach(visit)
  }
  return ids
}

function pruneDeletedIdsFromRemainingSlices(doc: DesignDocument, removedTokens: ReadonlySet<string>): void {
  if (!removedTokens.size) return
  for (const node of Object.values(doc.nodes)) {
    if (node.kind !== 'slice') continue
    const included = readSliceIncludedLayerIds(doc, node)
    if (!included.length) continue
    const kept = included.filter(layerId => !removedTokens.has(layerId.toUpperCase()))
    if (kept.length !== included.length) setSliceIncludedLayerIds(doc, node, kept)
  }
}

/** Duplicate multiple selected pages in a single atomic undoable edit (#4982). */
export function duplicatePagesAtomic(editor: Editor, ids: readonly string[], layout: UiMode = 'sketch'): boolean {
  const source = editor.state.doc
  const unique = [...new Set(ids)].filter(id => source.pages.some(page => page.id === id))
  if (!unique.length) return false
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  // Reject the whole batch atomically if any requested page is protected (#7485).
  if (unique.some(id => isProtectedPage(source, id))) return false
  if (unique.length === 1) return editor.duplicatePage(unique[0], layout)
  const locale = interfacePreference.getSnapshot().locale
  const usedNames = new Set(userPages(source).map(page => page.name))
  const copies = unique.map(id => {
    const page = source.pages.find(value => value.id === id)!
    const divider = pageDivider(page)
    let name = divider ? '---' : duplicateName(page.name, locale)
    if (!divider && layout === 'figma') {
      const numbered = /^(.*\S) (\d+)$/.exec(page.name)
      const suffix = Number(numbered?.[2])
      const useNumber = !!numbered && Number.isSafeInteger(suffix) && suffix < Number.MAX_SAFE_INTEGER - usedNames.size - 1
      const base = useNumber ? numbered[1] : page.name
      let next = useNumber ? Math.max(2, suffix + 1) : 2
      name = copyName(base, ` ${next}`)
      while (usedNames.has(name)) name = copyName(base, ` ${++next}`)
    }
    if (!divider) usedNames.add(name)
    return {
      sourceId: id,
      content: copyPageSubgraph(source, page.children),
      copied: { ...cloneValue(page), id: uid(), name, children: [] as string[] },
      divider,
    }
  })
  const activePage = editor.state.page
  const lastReal = [...copies].reverse().find(item => !item.divider)
  const target = layout === 'figma' || !lastReal ? activePage : lastReal.copied.id
  const nextSelection = target === activePage ? editor.state.selection : []
  const result = editor.change('复制页面', d => {
    for (const item of copies) {
      const at = d.pages.findIndex(value => value.id === item.sourceId)
      if (at < 0) continue
      d.pages.splice(at + 1, 0, item.copied)
      duplicateGraph(d, item.content, { page: item.copied.id, sourcePageId: item.sourceId })
    }
  }, nextSelection)
  if (result?.status !== 'committed') return false
  if (editor.state.page !== target && editor.state.doc.pages.some(page => page.id === target)) {
    editor.set({ page: target })
  }
  if (editor.state.page === target) editor.recordLastEditAfterPage(target)
  return true
}

/** Delete multiple selected pages in a single atomic undoable edit (#4982). */
export function removePagesAtomic(editor: Editor, ids: readonly string[]): boolean {
  const unique = [...new Set(ids)]
  if (!unique.length) return false
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const doc = editor.state.doc
  // Reject the whole batch atomically if any target is missing, protected, or undeletable (#7296).
  if (unique.some(id => !doc.pages.some(page => page.id === id) || isProtectedPage(doc, id) || !canDeletePage(doc, id))) {
    return false
  }
  const deleteSet = new Set(unique)
  const realRemaining = userPages(doc).filter(p => !pageDivider(p) && !deleteSet.has(p.id))
  if (!realRemaining.length) return false
  const removedIds = pageSubtreeNodeIds(doc, deleteSet)
  const removedTokens = collectRemovedSliceTokens(doc, removedIds)
  if (unique.length === 1) {
    const hasDanglingSliceRef = Object.values(doc.nodes).some(node =>
      !removedIds.has(node.id) &&
      node.kind === 'slice' &&
      readSliceIncludedLayerIds(doc, node).some(layerId => removedTokens.has(layerId.toUpperCase())),
    )
    if (!hasDanglingSliceRef) return editor.removePage(unique[0])
  }
  const deletingActive = deleteSet.has(editor.state.page)
  const result = editor.change('删除页面', d => {
    const del = (id: string) => { d.nodes[id]?.children.forEach(del); delete d.nodes[id] }
    for (const p of d.pages) if (deleteSet.has(p.id)) p.children.forEach(del)
    d.pages = d.pages.filter(p => !deleteSet.has(p.id))
    pruneDeletedIdsFromRemainingSlices(d, removedTokens)
  }, deletingActive ? [] : editor.state.selection)
  if (result?.status !== 'committed') return false
  if (deletingActive) {
    const nextPage = firstRealPageId(editor.state.doc)
    editor.set({ page: nextPage })
  }
  editor.recordLastEditAfterPage(editor.state.page)
  return true
}
