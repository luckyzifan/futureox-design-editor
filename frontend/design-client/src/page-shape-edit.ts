import { assertDocumentStructure } from './document-capacity'
import { documentTransitionNodeIds } from './document-patch'
import { immutableDocument, projectedNode, projectedNodeCount } from './immutable-document'
import { committedPageSource } from './kernel/page-leaf-commit'
import type { DesignDocument, DesignNode } from './model'
import { independentPageRemoval } from './page-edit-scope'

const ordinaryShapeKeys = new Set([
  'id', 'kind', 'name', 'transform', 'width', 'height', 'children', 'visible', 'locked',
  'opacity', 'blend', 'fills', 'strokes', 'effects', 'radii', 'smoothing', 'clip', 'mask',
  'points', 'innerRadius', 'text', 'fontSize',
])
const solidKeys = new Set(['id', 'kind', 'color', 'opacity', 'visible', 'angle', 'stops', 'fit', 'blend'])

export function ordinaryShape(node: DesignNode | undefined): node is DesignNode {
  return !!node && (node.kind === 'rectangle' || node.kind === 'ellipse') && !node.locked && !node.mask &&
    node.children?.length === 0 && node.strokes?.length === 0 && node.effects?.length === 0 &&
    Array.isArray(node.fills) && node.fills.every(p => !!p && p.kind === 'solid' &&
      Object.keys(p).every(key => solidKeys.has(key))) &&
    Object.keys(node).every(key => ordinaryShapeKeys.has(key))
}

/** Called only on an admitted immutable base. Preserve the full count check
 * even though validateDocument will inspect just the single incoming body.
 * The immutable identity walk in independentPageRemoval verifies every
 * survivor, root field, page, and child order independently of the witness. */
export function pageShapeEdit(before: DesignDocument, candidate: DesignDocument) {
  if (before.pages === candidate.pages || before.schemaVersion < 21 || !before.rasterProfile ||
      !immutableDocument(before) || !immutableDocument(candidate) || before.animations?.length ||
      before.reviews?.length || before.prototype || before.schemaVersion === 24 || before.schemaVersion === 25) return
  const ids = documentTransitionNodeIds(before, candidate)
  if (ids?.size !== 1) return
  const [id] = ids
  const adding = !projectedNode(before, id)
  const long = adding ? candidate : before, short = adding ? before : candidate
  const node = projectedNode(long, id)
  if (!ordinaryShape(node)) return
  const page = long.pages.find(p => p.children.at(-1) === id)
  if (!page || long.pages.some(p => p.id === id) || !independentPageRemoval(long, short)) return
  let document = candidate
  if (!adding) {
    // Only return a previously published object. A later edit (even one to
    // a different layer) loses this receipt and must run reference cleanup.
    const original = committedPageSource(before)
    if (!original || !independentPageRemoval(before, original)) return
    document = original
  }
  assertDocumentStructure(projectedNodeCount(document), document.pages.length)
  return { document, pageId: page.id, ids: adding ? [id] : [], layout: false, translation: false }
}
