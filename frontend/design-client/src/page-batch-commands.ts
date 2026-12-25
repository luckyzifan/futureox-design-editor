import { cloneValue } from './draft'
import { duplicateGraph } from './duplicate-graph'
import type { Editor } from './engine'
import { interfacePreference, type UiMode } from './interface-preference'
import { copyName, duplicateName, uid, type DesignDocument, type DesignNode } from './model'
import { canDeletePage, firstRealPageId, pageDivider, userPages } from './fig-document'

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

/** Duplicate multiple selected pages in a single atomic undoable edit (#4982). */
export function duplicatePagesAtomic(editor: Editor, ids: readonly string[], layout: UiMode = 'sketch'): boolean {
  const unique = [...new Set(ids)].filter(id => editor.state.doc.pages.some(page => page.id === id))
  if (unique.length <= 1) return unique.length === 1 ? editor.duplicatePage(unique[0], layout) : false
  if (editor.state.busy || editor.interactionActive) return false
  const source = editor.state.doc, locale = interfacePreference.getSnapshot().locale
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
  if (unique.length <= 1) return unique.length === 1 ? editor.removePage(unique[0]) : false
  if (editor.state.busy || editor.interactionActive) return false
  const doc = editor.state.doc
  const realRemaining = userPages(doc).filter(p => !pageDivider(p) && !unique.includes(p.id))
  const toDelete = unique.filter(id => {
    const p = doc.pages.find(page => page.id === id)
    return !!p && (pageDivider(p) || realRemaining.length > 0)
  })
  if (!toDelete.length) return false
  const deletingActive = toDelete.includes(editor.state.page)
  const deleteSet = new Set(toDelete)
  const result = editor.change('删除页面', d => {
    const del = (id: string) => { d.nodes[id]?.children.forEach(del); delete d.nodes[id] }
    for (const p of d.pages) if (deleteSet.has(p.id)) p.children.forEach(del)
    d.pages = d.pages.filter(p => !deleteSet.has(p.id))
  }, deletingActive ? [] : editor.state.selection)
  if (result?.status !== 'committed') return false
  if (deletingActive) {
    const nextPage = firstRealPageId(editor.state.doc)
    editor.set({ page: nextPage })
  }
  editor.recordLastEditAfterPage(editor.state.page)
  return true
}

export function canRemovePageIds(doc: DesignDocument, ids: readonly string[]): boolean {
  return ids.some(id => canDeletePage(doc, id))
}
