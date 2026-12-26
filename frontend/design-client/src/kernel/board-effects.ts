import type { DesignDocument } from '../model'
import { immutableDocument, projectedChanges, projectedNode } from '../immutable-document'
import { documentTransition } from '../document-patch'
import { pageHasFilteredContent, pageHasSketchBackdrop } from './canvas-effect-sampling'

type PageEffects = Readonly<{ page: string; filteredContent: boolean; sketchBackdropContent: boolean }>
const cached = new WeakMap<DesignDocument, PageEffects>()

/** Moving, rotating or changing the size of a fixed board leaves both
 * reachability and filter classification intact. Reuse only the exact
 * previous classification, not a pixel result or a damage certificate. */
export function boardEffects(doc: DesignDocument, page: string): PageEffects {
  const frozen = immutableDocument(doc)
  if (frozen) {
    const known = cached.get(doc)
    if (known?.page === page) return known
    const before = documentTransition(doc)?.before
    const prior = before && cached.get(before)
    if (before && prior?.page === page && before.pages === doc.pages &&
        before.designSystem === doc.designSystem) {
      const ids = projectedChanges(before, doc)
      if (ids && ids.length <= 4096 && ids.every(id => {
        const old = projectedNode(before, id), next = projectedNode(doc, id)
        return old && next && old.children === next.children && old.visible === next.visible &&
          old.effects === next.effects && old.instance === next.instance && old.styleRefs === next.styleRefs
      })) {
        cached.set(doc, prior)
        return prior
      }
    }
  }
  const facts = Object.freeze({ page, filteredContent: pageHasFilteredContent(doc, page),
    sketchBackdropContent: pageHasSketchBackdrop(doc, page) })
  if (frozen) cached.set(doc, facts)
  return facts
}
