import { sketchOverlay, setSketchFlowOverlay, setSketchOverlay } from './sketch-overlay'
import { isSketchVisibility } from './sketch-visibility'
import { SKETCH_AUTO_LINK } from './sketch-auto-link'
import { realPages } from './fig-document'
import { interactivePath } from './selection-hierarchy'
import type { Interaction, PrototypeAction } from './prototype'
import { addPrototypeFlow, prototypeFlowsOnPage, removePrototypeFlow, outerPrototypeFrame } from './prototype-flows'
import type { Editor } from './engine'
import type { DesignDocument, DesignNode } from './model'
import { authorSketchHotspot, isSketchHotspot, subtreeHasComponentSource } from './sketch-hotspot'

/** Native Sketch Prototype menu edits. All three go through the same
 * document transaction as the inspector, so undo, save and reopen keep them. */

const startable = (node: DesignNode | undefined): node is DesignNode =>
  !!node && node.kind === 'frame' && !node.locked

export function prototypeStartCandidate(editor: Editor): DesignNode | undefined {
  const { doc, selection } = editor.state
  if (selection.length !== 1) return
  const node = doc.nodes[selection[0]]
  return startable(node) && !sketchOverlay(doc, node) && interactivePath(doc, editor.state.page, node.id, false, editor.parentMap()).length &&
    outerPrototypeFrame(doc, node.id, editor.parentMap()) === node.id ? node : undefined
}

export function canSetPrototypeStart(editor: Editor) {
  return !!prototypeStartCandidate(editor)
}

export function setSketchStart(doc: DesignDocument, page: string, id: string, enabled: boolean) {
  if (enabled) {
    if (sketchOverlay(doc, doc.nodes[id])) return
    const prototype = doc.prototype ??= { interactions: {} }
    if (!prototype.startNode && !prototype.flows?.length) prototype.startNode = id
    else addPrototypeFlow(doc, page, id)
  } else {
    for (const flow of prototypeFlowsOnPage(doc, page))
      if (flow.startNode === id) removePrototypeFlow(doc, page, flow.id)
    if (doc.prototype?.startNode === id) delete doc.prototype.startNode
  }
}

export function setPrototypeStart(editor: Editor) {
  const node = prototypeStartCandidate(editor)
  if (!node) return false
  const result = editor.change('将画框设为起点', draft => {
    const target = draft.nodes[node.id]
    if (!target || !startable(target)) return
    setSketchStart(draft, editor.state.page, target.id, true)
  })
  return result.status === 'committed'
}

/** Native Sketch refuses to turn instance layers or component sources into
 * hotspots; converting would strip visible paint or delete referenced
 * descendants (#5835). Like sketchWireSources below, authored layers only. */
const hotspotSource = (doc: DesignDocument, node: DesignNode | undefined): node is DesignNode =>
  !!node && !['frame', 'section', 'slice'].includes(node.kind) && !node.locked &&
  !node.instanceOrigin && !node.component && !node.componentSet &&
  !subtreeHasComponentSource(doc, node) && !isSketchHotspot(doc, node)

export function hotspotCandidates(editor: Editor): DesignNode[] {
  const { doc } = editor.state
  const parents = editor.parentMap()
  return editor.topSelection().flatMap(id => {
    const node = doc.nodes[id]
    if (!node || !hotspotSource(doc, node)) return []
    // A locked ancestor keeps the whole subtree out of the edit.
    for (let parent = parents.get(id); parent; parent = parents.get(parent)) if (doc.nodes[parent]?.locked) return []
    return [node]
  })
}

export function canConvertToHotspot(editor: Editor) {
  return hotspotCandidates(editor).length > 0
}

export function convertSelectionToHotspot(editor: Editor) {
  const ids = hotspotCandidates(editor).map(node => node.id)
  if (!ids.length) return false
  const result = editor.change('转换为热区', draft => {
    for (const id of ids) {
      const node = draft.nodes[id]
      if (!node || node.locked || ['frame', 'section', 'slice'].includes(node.kind) ||
          node.instanceOrigin || node.component || node.componentSet ||
          subtreeHasComponentSource(draft, node) || isSketchHotspot(draft, node)) continue
      authorSketchHotspot(draft, node)
    }
  })
  return result.status === 'committed'
}

export function linkedSelection(editor: Editor) {
  const { doc, selection } = editor.state
  return selection.filter(id => !!doc.prototype?.interactions[id]?.length)
}

export function canRemovePrototypeLinks(editor: Editor) {
  return linkedSelection(editor).length > 0
}

export function removePrototypeLinks(editor: Editor) {
  const ids = linkedSelection(editor)
  if (!ids.length) return false
  const result = editor.change('移除链接', draft => {
    const prototype = draft.prototype
    if (!prototype) return
    for (const id of ids) {
      delete prototype.interactions[id]
      setSketchFlowOverlay(draft, draft.nodes[id])
    }
    if (!Object.keys(prototype.interactions).length && !prototype.startNode && !prototype.flows?.length)
      delete draft.prototype
  })
  return result.status === 'committed'
}
/** Only authored, editable layers can begin a Sketch wire. */
export function sketchWireSources(editor: Editor) {
  const { doc, page, selection } = editor.state, parents = editor.parentMap()
  if (!selection.every(id => interactivePath(doc, page, id, false, parents).length &&
      !doc.nodes[id].instanceOrigin && !['section', 'slice'].includes(doc.nodes[id].kind))) return []
  return editor.topSelection()
}

export function ensureSketchOverlayTarget(doc: DesignDocument, action: PrototypeAction | undefined) {
  if (action?.kind !== 'overlay' || !action.target) return
  const target = doc.nodes[action.target]
  if (target?.kind === 'frame' && !sketchOverlay(doc, target)) {
    // A frame cannot simultaneously be a Start Point and an Overlay (#5152).
    if (doc.prototype?.startNode === target.id) delete doc.prototype.startNode
    if (doc.prototype?.flows?.length) {
      doc.prototype.flows = doc.prototype.flows.filter(flow => flow.startNode !== target.id)
      if (!doc.prototype.flows.length) delete doc.prototype.flows
    }
    setSketchOverlay(doc, target.id, 0)
  }
}

export const sketchNavigationIndex = (event: Interaction | undefined) =>
  event?.actions.findIndex(action => action.kind === 'navigate' || action.kind === 'overlay' || action.kind === 'back') ?? -1

export function sketchPrimaryInteraction(all: Interaction[] | undefined, id: string) {
  const events = all?.filter(event => !isSketchVisibility(id, event))
  return events?.find(event => !event.condition && sketchNavigationIndex(event) >= 0) ??
    events?.find(event => !event.condition && event.trigger === 'click') ??
    events?.find(event => !event.condition)
}

export function sketchFrameTargets(doc: DesignDocument) {
  return realPages(doc).map(page => {
    const frames: DesignNode[] = []
    const visit = (ids: string[]) => {
      for (const id of ids) {
        const node = doc.nodes[id]
        if (node.instanceOrigin || !node.visible) continue
        if (node.kind === 'frame') frames.push(node)
        else if (node.kind === 'section') visit(node.children)
      }
    }
    visit(page.children)
    return { page, frames }
  }).filter(group => group.frames.length)
}

/** 238420 lists start points and screens in Layer List order. The active
 * page in this menu belongs to the editor, even after a cross-page link. */
export function sketchPreviewFrames(doc: DesignDocument, page: string) {
  const groups = sketchFrameTargets(doc)
  const marked = new Set(doc.prototype?.flows?.map(flow => flow.startNode))
  if (doc.prototype?.startNode) marked.add(doc.prototype.startNode)
  const isStart = (frame: DesignNode) => marked.has(frame.id) && !sketchOverlay(doc, frame)
  for (const group of groups) group.frames.reverse()
  const local = groups.find(group => group.page.id === page)
  const starts = [...groups].reverse().flatMap(group => group.frames.filter(isStart))
  const current = local?.frames ?? []
  return { starts, current, currentStarts: current.filter(isStart),
    pages: local ? [local, ...groups.filter(group => group !== local)] : groups }
}

export function sketchPreviewStart(doc: DesignDocument, page: string, selected?: string, follow = true) {
  const { starts, current, currentStarts, pages } = sketchPreviewFrames(doc, page)
  const id = selected && outerPrototypeFrame(doc, selected)
  const frame = current.find(n => n.id === id)
  if (frame && (follow || currentStarts.includes(frame))) return frame.id
  return currentStarts[0]?.id ?? frame?.id ?? current[0]?.id ?? starts[0]?.id ?? pages[0]?.frames[0]?.id
}

/** Empty target disables navigation. Null links back to the previous frame. */
export function setSketchNavigation(doc: DesignDocument, ids: readonly string[], target: string | null, automatic = false) {
  const prototype = doc.prototype ??= { interactions: {} }
  if (target && doc.nodes[target]?.kind !== 'frame') throw new Error('无效的目标画框')
  for (const id of ids) {
    const events = prototype.interactions[id] ??= []
    let event = sketchPrimaryInteraction(events, id)
    if (!event) {
      event = { trigger: 'click', actions: [] }
      events.push(event)
    }
    const index = sketchNavigationIndex(event)
    if (event.actions[index]?.target !== (automatic ? id : target)) setSketchFlowOverlay(doc, doc.nodes[id])
    if (!automatic && target === '') {
      if (index >= 0) event.actions.splice(index, 1)
      continue
    }
    const old = event.actions[index]
    const targetIsOverlay = !!target && !!sketchOverlay(doc, doc.nodes[target])
    const kind = automatic
      ? 'navigate'
      : target === null
        ? 'back'
        : targetIsOverlay
          ? 'overlay'
          : 'navigate'
    const next: PrototypeAction = old?.kind === kind
      ? { ...old }
      : { kind, ...(kind === 'navigate' ? { transitionStyle: 'none' } : {}) }
    if (kind !== 'overlay') delete next.overlayPosition
    if (automatic) {
      next.target = id
      next.value = SKETCH_AUTO_LINK
    } else {
      if (next.value === SKETCH_AUTO_LINK) delete next.value
      if (target) next.target = target
      else delete next.target
    }
    if (index < 0) event.actions.push(next)
    else event.actions[index] = next
    if (!prototype.startNode && !prototype.flows?.length) {
      const frame = outerPrototypeFrame(doc, id)
      if (frame && !sketchOverlay(doc, doc.nodes[frame])) prototype.startNode = frame
    }
  }
}
