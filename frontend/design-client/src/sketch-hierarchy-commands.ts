import { rebaseAnimationTracksForReparent } from './animation-rebase'
import { reconcileBooleanReparent } from './boolean-subpath-ops'
import { applyChildListPlan } from './commands/apply-plan'
import { CORE_SELECTION_PROFILE } from './commands/profiles'
import { planChildReparent } from './commands/structure-plan'
import type { Editor } from './engine'
import { multiply } from './geometry'
import { absoluteSizing, clearGridPlacement, clearNonLayoutSizing } from './layout-sizing'
import type { Matrix } from './model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { transformRepeatPivot } from './repeat-transforms'
import { interactivePath } from './selection-hierarchy'
import { stackOrder } from './layer-order'
import { pageMoveRoots } from './layer-drop'

export function promoteSketchLayers(editor: Editor, toPage: boolean) {
  if (editor.readOnly) return
  const { doc, page, selection } = editor.state
  if (isProtectedPage(doc, page)) return
  const parents = editor.parentMap()
  const ids = pageMoveRoots(doc, page, selection, parents, true)
  if (!ids?.length) return
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (ids.some(id => protectedNodeReason(doc, id, protectedScope) !== null)) return
  if (toPage) {
    const nested = ids.filter(id => parents.get(id) !== page)
    if (!nested.length) return
    editor.reparentMany(nested, page)
    return
  }

  // Move each selected sibling block immediately above its old parent.
  // The source ordering comes from the document, independent of click order.
  const byParent = new Map<string, string[]>()
  for (const id of ids) {
    const parent = parents.get(id)
    if (!parent || parent === page) continue
    const siblings = byParent.get(parent) ?? []
    siblings.push(id)
    byParent.set(parent, siblings)
  }
  if (!byParent.size) return
  editor.change('在层级结构中上移', draft => {
    const rebaseByNodeId = new Map<string, Matrix>()
    for (const [parent, children] of byParent) {
      const destination = parents.get(parent)
      const source = draft.nodes[parent]
      const destinationNode = destination ? draft.nodes[destination] : undefined
      const destinationPage = destination ? draft.pages.find(p => p.id === destination) : undefined
      const list = destinationNode?.children ?? destinationPage?.children
      if (!destination || !source || !list) continue
      const plan = planChildReparent(CORE_SELECTION_PROFILE, children.map(id => ({ id, parent })), [
        { parent, children: source.children }, { parent: destination, children: list },
      ], destination, list.indexOf(parent) + 1)
      applyChildListPlan(draft, plan)
      reconcileBooleanReparent(draft, children, destination, parents)
      const rebase = doc.nodes[parent].transform
      const destinationLayoutMode = destinationNode?.layout?.mode
      const destinationAutoLayout = !!destinationLayoutMode && destinationLayoutMode !== 'none'
      for (const id of children) {
        const layer = draft.nodes[id]
        if (!layer) continue
        if (layer.repeat) layer.repeat = transformRepeatPivot(layer.repeat, rebase)
        rebaseByNodeId.set(id, rebase)
        layer.transform = multiply(rebase, doc.nodes[id].transform)
        if (layer.constraints) layer.constraints = { ...layer.constraints, referenceWidth: null, referenceHeight: null }
        if ((!destinationNode || destinationAutoLayout) && layer.mask) {
          layer.mask = false
          delete layer.maskType
          if (layer.maskChain === 'start') delete layer.maskChain
        }
        if (layer.kind === 'slice' && destinationAutoLayout) {
          layer.sizing = absoluteSizing(layer.sizing)
        } else if (!destinationAutoLayout && layer.sizing) {
          const cleaned = clearNonLayoutSizing(layer.sizing)
          if (cleaned || layer.sizing.alignSelf !== null) {
            const nextSizing = cleaned ?? { ...layer.sizing }
            nextSizing.alignSelf = null
            layer.sizing = nextSizing
          }
        } else if (destinationAutoLayout && destinationLayoutMode !== 'grid' && layer.sizing) {
          const nextSizing = { ...layer.sizing }
          if (clearGridPlacement(nextSizing)) layer.sizing = nextSizing
        }
      }
    }
    rebaseAnimationTracksForReparent(draft, rebaseByNodeId)
  }, ids)
}

/** Unlike Move Up or Move to Top, each layer goes to its own outer frame. */
export function sketchFrameMovePlan(editor: Editor, ordered = false) {
  if (editor.readOnly) return
  const { doc, page, selection } = editor.state, parents = editor.parentMap(doc)
  if (isProtectedPage(doc, page)) return
  const roots = pageMoveRoots(doc, page, selection, parents, ordered)
  if (!roots?.length) return
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (roots.some(id => protectedNodeReason(doc, id, protectedScope) !== null)) return
  const destinations = new Map<string, string[]>()
  for (const id of roots) {
    const path = interactivePath(doc, page, id, false, parents)
    const frame = path.slice(0, -1).find(at => doc.nodes[at].kind === 'frame')
    if (!frame || doc.nodes[id].kind === 'section') return
    if (parents.get(id) === frame) continue
    const target = doc.nodes[frame]
    // Ghent inserts participating layers at the beginning of the outer
    // stack. Grid has no Sketch equivalent for a flowing item.
    if (target.layout?.mode === 'grid' && !doc.nodes[id].sizing?.absolute) return
    const siblings = destinations.get(frame) ?? []
    siblings.push(id)
    destinations.set(frame, siblings)
  }
  return destinations.size ? { roots, destinations } : undefined
}

export function moveSketchLayersToFrame(editor: Editor) {
  if (editor.readOnly || editor.interactionActive || editor.state.busy) return
  if (isProtectedPage(editor.state.doc, editor.state.page)) return
  const plan = sketchFrameMovePlan(editor, true)
  if (!plan) return
  editor.begin('移到画框')
  if (!editor.interactionActive) return
  try {
    const liveDoc = editor.state.doc
    if (editor.readOnly || isProtectedPage(liveDoc, editor.state.page)) {
      editor.cancel()
      return
    }
    const protectedScope = createProtectedNodeScope(liveDoc, editor.parentMap(liveDoc))
    for (const [frame, ids] of plan.destinations) {
      if (!liveDoc.nodes[frame] || protectedNodeReason(liveDoc, frame, protectedScope) !== null ||
          ids.some(id => protectedNodeReason(liveDoc, id, protectedScope) !== null)) {
        editor.cancel()
        return
      }
    }
    for (const [frame, ids] of plan.destinations) {
      const target = editor.state.doc.nodes[frame]
      if (!target) {
        editor.cancel()
        return
      }
      const stack = target.layout && (target.layout.mode === 'horizontal' || target.layout.mode === 'vertical')
      const first = stack && stackOrder(target.layout!) === 'last-on-top' ? target.children[0] : undefined
      if (editor.reparentMany(ids, frame, first)?.status !== 'preview') {
        editor.cancel()
        return
      }
    }
    editor.select(plan.roots)
    editor.commit()
  } catch (error) {
    editor.cancel()
    throw error
  }
}
