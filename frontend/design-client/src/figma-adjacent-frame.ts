import { rebaseNodeAnimations, rebaseNodeLocalGeometryAnimations } from './animation-rebase'
import { FIGMA_TOP_LEVEL_FRAME_DUPLICATE_GAP as gap, applyDuplication, prepareDuplication } from './commands/duplication-command'
import type { Editor } from './engine'
import { isProtectedPage, pageDivider } from './fig-document'
import { allParents, apply, bounds, boxPoints, multiply, translate, worldMatrix, type ParentMap } from './geometry'
import { interfacePreference } from './interface-preference'
import { unbindNodeProperties } from './node-bindings'
import { createProtectedNodeScope, protectedNodeReason, type ProtectedNodeScope } from './protected-node'
import { repeatAfterLocalTransform } from './repeat-transforms'
import { interactivePath } from './selection-hierarchy'
import { commitPendingEdits } from './pending-edits'
import { node, type DesignDocument, type DesignNode, type Matrix } from './model'
import { rememberFigmaFrameSize } from './figma-frame-size'

export type FrameSide = -1 | 1

function editablePage(doc: DesignDocument, page: string) {
  const target = doc.pages.find(item => item.id === page)
  if (!target || isProtectedPage(doc, page) || pageDivider(target)) return undefined
  return target
}

function availableFrame(
  doc: DesignDocument,
  page: string,
  id: string,
  parents: ParentMap,
  protectedScope: ProtectedNodeScope = createProtectedNodeScope(doc, parents),
) {
  const currentPage = editablePage(doc, page)
  if (!currentPage || protectedNodeReason(doc, id, protectedScope)) return undefined
  const frame = doc.nodes[id], ownerId = parents.get(id)
  const section = ownerId === page ? undefined : doc.nodes[ownerId ?? '']
  if (!frame || frame.kind !== 'frame' || frame.graphic || frame.instance || frame.instanceOrigin ||
      ownerId !== page && section?.kind !== 'section') return undefined
  const path = interactivePath(doc, page, id, false, parents)
  if (!path.length || path.some(id => {
    const node = doc.nodes[id]
    return node.locked || node.instance || node.instanceOrigin
  })) return undefined
  const owner = section ?? currentPage
  if (!owner || section?.layout && section.layout.mode !== 'none') return undefined
  return { frame, owner, section }
}

export function hoveredAdjacentFrame(doc: DesignDocument, page: string, hit: string | null, parents: ParentMap) {
  if (!hit || !editablePage(doc, page)) return null
  const protectedScope = createProtectedNodeScope(doc, parents)
  for (let id: string | undefined = hit; id && id !== page; id = parents.get(id))
    if (availableFrame(doc, page, id, parents, protectedScope)) return id
  return null
}

function localBox(node: DesignNode) {
  return bounds(boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map(point => apply(node.transform, point)))
}

export function addAdjacentFigmaFrame(editor: Editor, source: string, side: FrameSide, empty: boolean): boolean {
  if (editor.readOnly || interfacePreference.getSnapshot().uiMode !== 'figma' || editor.state.tool !== 'frame' ||
      editor.state.busy || editor.interactionActive || !editor.settleOwnedPropertyPreview('edit') || !commitPendingEdits(editor)) return false
  const { doc, page } = editor.state
  const parents = allParents(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const scope = availableFrame(doc, page, source, parents, protectedScope)
  if (!scope) return false
  const { frame, owner, section } = scope
  const box = localBox(frame), offset = side * (box.width + gap)
  const front = (box: ReturnType<typeof localBox>) => side > 0 ? box.x : -(box.x + box.width)
  const copyFront = front(box) + Math.abs(offset)
  // Only frames in the same row and on the requested side participate.
  const neighbours = owner.children.flatMap(id => {
    const other = doc.nodes[id]
    if (id === source || other?.kind !== 'frame' || !other.visible) return []
    const boxOther = localBox(other)
    if (boxOther.y >= box.y + box.height || box.y >= boxOther.y + boxOther.height ||
        side * (boxOther.x + boxOther.width / 2 - box.x - box.width / 2) <= 0) return []
    return [{ id, box: boxOther }]
  }).sort((a, b) => front(a.box) - front(b.box))
  let reach = copyFront + box.width + gap
  const moves = new Map<string, number>()
  for (const other of neighbours) {
    const current = front(other.box)
    if (current >= reach) break
    if (doc.nodes[other.id].locked || doc.nodes[other.id].instanceOrigin || protectedNodeReason(doc, other.id, protectedScope)) {
      editor.notify('相邻画板已锁定，无法让出空位')
      return false
    }
    moves.set(other.id, side * (reach - current))
    reach += other.box.width + gap
  }

  const matrix = section && worldMatrix(doc, section.id, parents)
  const blankFrame = empty ? node('frame', 0, 0, frame.width, frame.height) : undefined
  const selected: string[] = []
  try {
    const plan = blankFrame ? undefined : prepareDuplication(doc, [source], {
      kind: 'world-offset', x: matrix ? matrix[0] * offset : offset, y: matrix ? matrix[1] * offset : 0,
    }, { fresh: true, singleStep: true, mutable: false })
    const result = editor.change(empty ? '添加相邻空白画板' : '复制相邻画板', draft => {
      if (blankFrame) {
        blankFrame.transform = [...frame.transform]
        blankFrame.transform[4] += offset
        draft.nodes[blankFrame.id] = blankFrame
        const siblings = section ? draft.nodes[section.id].children : draft.pages.find(item => item.id === page)!.children
        siblings.splice(siblings.indexOf(source) + (side > 0 ? 1 : 0), 0, blankFrame.id)
        selected.push(blankFrame.id)
      } else selected.push(...applyDuplication(draft, plan!, side < 0).roots)
      for (const [id, delta] of moves) {
        const target = draft.nodes[id]
        const beforeTransform: Matrix = [...target.transform]
        target.transform[4] += delta
        if (target.repeat) target.repeat = repeatAfterLocalTransform(beforeTransform, target.transform, target.repeat)
        rebaseNodeAnimations(draft, [id], translate(delta, 0))
      }
      if (section) {
        const next = draft.nodes[section.id]
        let left = 0, right = section.width
        for (const id of [...selected, ...moves.keys()]) {
          const box = localBox(draft.nodes[id])
          left = Math.min(left, box.x)
          right = Math.max(right, box.x + box.width)
        }
        const nextWidth = right - left
        if (left !== 0 || right !== section.width || next.width !== nextWidth) {
          const previousSection: DesignNode = {
            ...next,
            transform: [...next.transform],
            width: section.width,
            height: section.height,
          }
          if (left !== 0) {
            next.transform = multiply(next.transform, translate(left, 0))
            if (next.repeat) next.repeat = repeatAfterLocalTransform(previousSection.transform, next.transform, next.repeat)
            if (next.guides) {
              next.guides = next.guides.map(guide =>
                guide.axis === 'x' ? { ...guide, position: guide.position - left } : guide,
              )
            }
          }
          const widthChanged = nextWidth !== section.width || nextWidth !== next.width
          next.width = nextWidth
          if (widthChanged) unbindNodeProperties(next, ['width'])
          rebaseNodeLocalGeometryAnimations(draft, previousSection, next)
          for (const id of next.children) {
            const child = draft.nodes[id]
            if (!child) continue
            if (left !== 0) {
              const beforeChildTransform: Matrix = [...child.transform]
              child.transform[4] -= left
              if (child.repeat) child.repeat = repeatAfterLocalTransform(beforeChildTransform, child.transform, child.repeat)
            }
            if (child.constraints?.referenceWidth != null) child.constraints.referenceWidth = next.width
          }
          if (left !== 0) rebaseNodeAnimations(draft, next.children, translate(-left, 0))
        }
      }
    }, selected)
    if (result.status !== 'committed') return false
    rememberFigmaFrameSize(editor, selected[0])
    return true
  } catch (error) {
    editor.notify(String(error instanceof Error ? error.message : error))
    return false
  }
}
