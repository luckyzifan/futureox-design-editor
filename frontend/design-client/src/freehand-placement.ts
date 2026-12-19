import { canvasDropFrame, createCanvasDropIndex } from './canvas-drop'
import { cloneValue } from './draft'
import { apply, inverse, multiply, worldMatrix, type ParentMap } from './geometry'
import type { DesignDocument, DesignNode } from './model'
import { breakOpenPageMaskChain } from './shape-creation'

export function freehandRecipe(
  node: DesignNode, pageId: string, source: DesignDocument | undefined, parents: (doc: DesignDocument) => ParentMap,
) {
  const { id, transform, width, height } = node
  const center = apply(transform, { x: width / 2, y: height / 2 })
  // A new leaf cannot alter the preceding mask chain or create a drop target.
  const original = source && !Object.hasOwn(source.nodes, id) && !node.children.length &&
    (node.kind === 'vector' || node.kind === 'ellipse') ? source.pages.find(page => page.id === pageId) : undefined
  const index = source && original ? createCanvasDropIndex(source, pageId, parents(source)) : undefined
  const target = source && index ? canvasDropFrame(source, pageId, [id], center, false, index, { detachedRoot: node }) : undefined
  const local = source && index && target ? multiply(inverse(worldMatrix(source, target, index.parents)), transform) : undefined

  return (draft: DesignDocument) => {
    const page = draft.pages.find(entry => entry.id === pageId)
    if (!page) throw new Error('Freehand placement requires an active page')
    const stroke = draft.nodes[id] = cloneValue(node)
    if (stroke.vectorBrush && draft.schemaVersion < 15) draft.schemaVersion = 15
    if (original && source) {
      if (target && local) {
        draft.nodes[target].children.push(id)
        stroke.transform = local
      } else {
        page.children.push(id)
        breakOpenPageMaskChain(draft, original.children, stroke, source)
      }
      return
    }
    page.children.push(id)
    const parent = canvasDropFrame(draft, page.id, [id], center, false)
    if (!parent) {
      breakOpenPageMaskChain(draft, page.children, stroke, draft)
      return
    }
    page.children.splice(page.children.indexOf(id), 1)
    draft.nodes[parent].children.push(id)
    stroke.transform = multiply(inverse(worldMatrix(draft, parent)), transform)
  }
}
