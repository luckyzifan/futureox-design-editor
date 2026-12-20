import type { DesignDocument } from '../../model'

export function findParentInDoc(doc: DesignDocument, id: string): { parentId?: string; pageId: string } {
  for (const page of doc.pages) {
    if (page.children.includes(id)) return { parentId: page.id, pageId: page.id }
  }
  for (const [candidateId, candidate] of Object.entries(doc.nodes)) {
    if (candidate.children.includes(id)) {
      // Walk up to find owning page
      let cur = candidateId
      for (let guard = 0; guard < 256; guard++) {
        const owningPage = doc.pages.find(p => p.children.includes(cur))
        if (owningPage) return { parentId: candidateId, pageId: owningPage.id }
        const nextParent = Object.entries(doc.nodes).find(([, n]) => n.children.includes(cur))?.[0]
        if (!nextParent) break
        cur = nextParent
      }
      return { parentId: candidateId, pageId: doc.pages[0]?.id ?? '' }
    }
  }
  return { parentId: undefined, pageId: doc.pages[0]?.id ?? '' }
}
