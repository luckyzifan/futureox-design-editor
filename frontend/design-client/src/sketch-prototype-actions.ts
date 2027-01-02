import { sketchFlowOverlay, sketchOverlay, setSketchFlowOverlay, setSketchOverlay } from './sketch-overlay'
import { clearAllPrototypeExtendedKeys, directInteractionsOwnKeys, shiftPrototypeExtendedKeysAfterRemove } from './prototype-key-bindings'
import { isSketchVisibility } from './sketch-visibility'
import { SKETCH_AUTO_LINK } from './sketch-auto-link'
import { isProtectedPage, realPages } from './fig-document'
import { interactivePath } from './selection-hierarchy'
import type { Interaction, PrototypeAction } from './prototype'
import { addPrototypeFlow, hasComponentSetAncestor, prototypeFlowsOnPage, removePrototypeFlow, outerPrototypeFrame } from './prototype-flows'
import { isEffectivelyLocked } from './layer-lock'
import type { Editor } from './engine'
import { node, type DesignDocument, type DesignNode } from './model'
import { allParents } from './geometry'
import { applySelectionWrap, configureSelectionWrapper, prepareSelectionWrap } from './commands/selection-command'
import { presentChrome } from './english-chrome'
import { interfacePreference } from './interface-preference'
import { isNodeOnProtectedPage } from './protected-page-guard'
import { authorSketchHotspot, isSketchHotspot, subtreeHasComponentSource, subtreeHasLockedChild } from './sketch-hotspot'

/** Native Sketch Prototype menu edits. All three go through the same
 * document transaction as the inspector, so undo, save and reopen keep them. */

const startable = (doc: DesignDocument, node: DesignNode | undefined): node is DesignNode =>
  !!node && node.kind === 'frame' && !node.locked && !node.instance && !node.instanceOrigin && !node.componentSet && !isSketchHotspot(doc, node)

export function prototypeStartCandidate(editor: Editor): DesignNode | undefined {
  if (editor.readOnly) return
  const { doc, page, selection } = editor.state
  if (isProtectedPage(doc, page) || selection.length !== 1) return
  const node = doc.nodes[selection[0]]
  const parents = editor.parentMap()
  return startable(doc, node) && !isNodeOnProtectedPage(doc, node.id, parents) && !node.componentSet && !sketchOverlay(doc, node) && interactivePath(doc, page, node.id, false, parents).length &&
    outerPrototypeFrame(doc, node.id, parents) === node.id && !hasComponentSetAncestor(doc, node.id, parents) ? node : undefined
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
    if (!target || !startable(draft, target)) return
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
  !subtreeHasComponentSource(doc, node) && !subtreeHasLockedChild(doc, node) && !isSketchHotspot(doc, node)

export function hotspotCandidates(editor: Editor): DesignNode[] {
  if (editor.readOnly) return []
  const { doc, page, selection } = editor.state
  if (isProtectedPage(doc, page) || !selection.length) return []
  const parents = editor.parentMap()
  // Atomic rejection: a selection containing any effectively locked node (or
  // locked descendant) or protected-page node must not partially convert siblings.
  if (selection.some(id => {
    const selected = doc.nodes[id]
    return !!selected && (
      isEffectivelyLocked(doc, id, parents) ||
      subtreeHasLockedChild(doc, selected) ||
      isNodeOnProtectedPage(doc, id, parents)
    )
  })) return []
  return editor.topSelection().flatMap(id => {
    const node = doc.nodes[id]
    if (!node || !hotspotSource(doc, node) || isNodeOnProtectedPage(doc, id, parents)) return []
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
  const label = presentChrome('转换为热区', interfacePreference.getSnapshot().locale)
  const result = editor.change(label, draft => {
    for (const id of ids) {
      const node = draft.nodes[id]
      if (!node || node.locked || ['frame', 'section', 'slice'].includes(node.kind) ||
          node.instanceOrigin || node.component || node.componentSet ||
          subtreeHasComponentSource(draft, node) || subtreeHasLockedChild(draft, node) || isSketchHotspot(draft, node)) continue
      authorSketchHotspot(draft, node)
    }
  })
  return result.status === 'committed'
}

function editableSelectionSubtree(doc: DesignDocument, roots: readonly string[], parents: ReadonlyMap<string, string>) {
  const seen = new Set<string>(), stack = [...roots]
  while (stack.length) {
    const id = stack.pop()
    if (!id || seen.has(id)) continue
    if (isEffectivelyLocked(doc, id, parents)) continue
    seen.add(id)
    const layer = doc.nodes[id]
    if (layer) for (const child of layer.children) stack.push(child)
  }
  return [...seen]
}

/** Remove All Interactions covers the selected unlocked layers and unlocked descendants. */
export function linkedSelection(editor: Editor) {
  if (editor.readOnly) return []
  const { doc, page, selection } = editor.state
  if (isProtectedPage(doc, page) || !selection.length) return []
  const parents = editor.parentMap()
  if (selection.some(id => {
    const selected = doc.nodes[id]
    return !!selected && (
      isEffectivelyLocked(doc, id, parents) ||
      subtreeHasLockedChild(doc, selected) ||
      isNodeOnProtectedPage(doc, id, parents)
    )
  })) return []
  return editableSelectionSubtree(doc, selection, parents).filter(id =>
    !!doc.prototype?.interactions[id]?.length || !!sketchFlowOverlay(doc, doc.nodes[id]))
}

export function canRemovePrototypeLinks(editor: Editor) {
  return linkedSelection(editor).length > 0
}

export function removePrototypeLinks(editor: Editor) {
  const ids = linkedSelection(editor)
  if (!ids.length) return false
  const result = editor.change('移除所有交互', draft => {
    const draftParents = allParents(draft)
    const prototype = draft.prototype
    for (const id of ids) {
      if (isEffectivelyLocked(draft, id, draftParents)) continue
      if (prototype?.interactions[id]) {
        if (directInteractionsOwnKeys(draft, id)) clearAllPrototypeExtendedKeys(draft, id)
        delete prototype.interactions[id]
      }
      const layer = draft.nodes[id]
      if (layer && sketchFlowOverlay(draft, layer)) setSketchFlowOverlay(draft, layer)
    }
    if (prototype && !Object.keys(prototype.interactions).length && !prototype.startNode && !prototype.flows?.length)
      delete draft.prototype
  })
  return result.status === 'committed'
}

export function isSketchStartFrame(doc: DesignDocument, id: string) {
  const layer = doc.nodes[id]
  if (!layer || layer.kind !== 'frame' || layer.componentSet || layer.instance || layer.instanceOrigin || isSketchHotspot(doc, layer) || sketchOverlay(doc, layer)) return false
  return doc.prototype?.startNode === id || !!doc.prototype?.flows?.some(flow => flow.startNode === id)
}

// Extended key metadata uses the original position in the unfiltered
// list, including visibility events hidden from the interaction picker.
export function removeSketchInteraction(doc: DesignDocument, id: string, event: Interaction) {
  const interactions = doc.prototype?.interactions
  const events = interactions?.[id]
  if (!interactions || !events) return
  const index = events.indexOf(event)
  if (index < 0) return
  if (directInteractionsOwnKeys(doc, id)) shiftPrototypeExtendedKeysAfterRemove(doc, id, index)
  events.splice(index, 1)
  if (!events.length) delete interactions[id]
}

/** Disconnect the primary navigation action without touching visibility or
 * other reactions on the same layer. */
export function removeSketchNavigation(doc: DesignDocument, ids: readonly string[]) {
  const prototype = doc.prototype
  if (!prototype) return false
  let changed = false
  for (const id of ids) {
    const events = prototype.interactions[id]
    if (!events?.length) continue
    const event = sketchPrimaryInteraction(events, id)
    if (!event) continue
    const index = sketchNavigationIndex(event)
    if (index < 0) continue
    event.actions.splice(index, 1)
    changed = true
    if (!event.actions.length && !event.endActions?.length) removeSketchInteraction(doc, id, event)
    const layer = doc.nodes[id]
    if (layer) setSketchFlowOverlay(doc, layer)
  }
  if (changed && !Object.keys(prototype.interactions).length && !prototype.startNode && !prototype.flows?.length)
    delete doc.prototype
  return changed
}

/** Wrap a loose page layer/group/component into an Overlay frame in place,
 * preserving its world geometry and the surrounding document structure. */
export function wrapSketchOverlayTarget(doc: DesignDocument, id: string) {
  const target = doc.nodes[id]
  if (!target || target.locked || target.instanceOrigin || target.componentSet ||
      target.kind === 'slice' || target.kind === 'section') return
  if (outerPrototypeFrame(doc, id, allParents(doc))) return
  let plan
  try { plan = prepareSelectionWrap(doc, [id], { fresh: true }) }
  catch { return }
  const wrapper = node('frame', 0, 0, plan.width, plan.height)
  configureSelectionWrapper(wrapper, plan)
  wrapper.name = target.name
  applySelectionWrap(doc, plan, wrapper)
  setSketchOverlay(doc, wrapper.id, 0)
  return wrapper.id
}
/** Only authored, editable layers can begin a Sketch wire. */
export function sketchWireSources(editor: Editor) {
  if (editor.readOnly) return []
  const { doc, page, selection } = editor.state, parents = editor.parentMap()
  if (isProtectedPage(doc, page)) return []
  if (!selection.every(id => interactivePath(doc, page, id, false, parents).length &&
      !isNodeOnProtectedPage(doc, id, parents) &&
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
  event?.actions.findIndex(action =>
    action.kind === 'navigate' || action.kind === 'overlay' || action.kind === 'back' ||
    action.kind === 'swap-with' || action.kind === 'swap-overlay' || action.kind === 'close-overlay') ?? -1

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
export function setSketchNavigation(doc: DesignDocument, ids: readonly string[], target: string | null, automatic = false, eventOverride?: Interaction) {
  const prototype = doc.prototype ??= { interactions: {} }
  let targetId = target
  if (target && doc.nodes[target]?.kind !== 'frame') {
    const wrapped = wrapSketchOverlayTarget(doc, target)
    if (!wrapped) throw new Error('无效的目标画框')
    targetId = wrapped
  }
  for (const id of ids) {
    const events = prototype.interactions[id] ??= []
    let event = eventOverride && events.includes(eventOverride) ? eventOverride : sketchPrimaryInteraction(events, id)
    if (!event) {
      event = { trigger: 'click', actions: [] }
      events.push(event)
    }
    const index = sketchNavigationIndex(event)
    if (event.actions[index]?.target !== (automatic ? id : targetId)) setSketchFlowOverlay(doc, doc.nodes[id])
    if (!automatic && targetId === '') {
      if (index >= 0) event.actions.splice(index, 1)
      continue
    }
    const old = event.actions[index]
    const targetIsOverlay = !!targetId && !!sketchOverlay(doc, doc.nodes[targetId])
    const kind = automatic
      ? 'navigate'
      : targetId === null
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
      if (targetId) next.target = targetId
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
