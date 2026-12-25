import type { Editor } from './engine'
import { apply, worldMatrix } from './geometry'
import type { LocalReview, Point } from './model'

export function reviewPoint(editor: Editor, review: LocalReview): Point {
  return review.nodeId && editor.state.doc.nodes[review.nodeId]
    ? apply(worldMatrix(editor.state.doc, review.nodeId), review.position)
    : review.position
}
