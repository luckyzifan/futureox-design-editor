import type { Editor } from './engine'
import { allParents, tryInverse, worldMatrix } from './geometry'
import { kernelTextCaretOffset } from './kernel/picking'
import type { Point } from './model'

/** Resolve the text layer under a canvas click and the UTF-16 caret offset
 * nearest to the pointer. Used while another text layer is being edited so a
 * single click moves the caret into the clicked text layer. */
export function trySwitchTextEdit(
  editor: Editor,
  currentId: string,
  point: Point,
  hit: (point: Point) => string | null,
): { id: string; caret?: number } | null {
  const id = hit(point)
  if (!id || id === currentId) return null
  const doc = editor.state.doc, node = doc.nodes[id]
  if (!node || node.kind !== 'text' || node.locked || node.instance || node.instanceOrigin) return null
  const parents = allParents(doc)
  for (let at = parents.get(id); at && doc.nodes[at]; at = parents.get(at)) {
    if (doc.nodes[at].locked || doc.nodes[at].instance || doc.nodes[at].instanceOrigin) return null
  }
  const matrix = worldMatrix(doc, id, parents), inv = tryInverse(matrix)
  if (!inv) return { id }
  const local = {
    x: inv[0] * point.x + inv[2] * point.y + inv[4],
    y: inv[1] * point.x + inv[3] * point.y + inv[5],
  }
  const caret = kernelTextCaretOffset(node, local)
  return caret === null ? { id } : { id, caret }
}
