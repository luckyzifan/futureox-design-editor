import type { Editor } from './engine'
import { allParents, apply, bounds, worldMatrix } from './geometry'
import type { DesignDocument, DesignNode } from './model'
import { assignFixedToViewport, type PrototypeAction } from './prototype'
import { authorSketchHotspot, isSketchHotspot } from './sketch-hotspot'

/** Native Sketch Prototype menu edits. Each one goes through the same
 * document transaction as the inspector, so undo, save and reopen keep them. */

const startable = (node: DesignNode | undefined): node is DesignNode =>
  !!node && node.kind === 'frame' && !node.locked

export function prototypeStartCandidate(editor: Editor): DesignNode | undefined {
  const { doc, selection } = editor.state
  if (selection.length !== 1) return
  const node = doc.nodes[selection[0]]
  return startable(node) ? node : undefined
}

export function canSetPrototypeStart(editor: Editor) {
  return !!prototypeStartCandidate(editor)
}

export function setPrototypeStart(editor: Editor) {
  const node = prototypeStartCandidate(editor)
  if (!node) return false
  const result = editor.change('将画框设为起点', draft => {
    const target = draft.nodes[node.id]
    if (!target || !startable(target)) return
    ;(draft.prototype ??= { interactions: {} }).startNode = target.id
  })
  return result.status === 'committed'
}

const hotspotSource = (doc: DesignDocument, node: DesignNode | undefined): node is DesignNode =>
  !!node && !['frame', 'section', 'slice'].includes(node.kind) && !node.locked && !isSketchHotspot(doc, node)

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
      if (!node || node.locked || ['frame', 'section', 'slice'].includes(node.kind) || isSketchHotspot(draft, node)) continue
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
    for (const id of ids) delete prototype.interactions[id]
    if (!Object.keys(prototype.interactions).length && !prototype.startNode && !prototype.flows?.length)
      delete draft.prototype
  })
  return result.status === 'committed'
}

function unlockedTops(editor: Editor): DesignNode[] {
  const { doc } = editor.state
  const parents = editor.parentMap()
  return editor.topSelection().flatMap(id => {
    const node = doc.nodes[id]
    if (!node || node.locked) return []
    for (let parent = parents.get(id); parent; parent = parents.get(parent)) if (doc.nodes[parent]?.locked) return []
    return [node]
  })
}

export function canFixLayerPosition(editor: Editor) {
  return unlockedTops(editor).length > 0
}

/** Prototype > Fix Layer Position when Scrolling. Mixed selections pin every
 * unlocked layer; a selection that is already pinned clears the flag. */
export function toggleFixedLayerPosition(editor: Editor) {
  const ids = unlockedTops(editor).map(node => node.id)
  if (!ids.length || editor.state.busy || editor.interactionActive) return false
  const pin = ids.some(id => editor.state.doc.nodes[id]?.fixedToViewport !== true)
  const result = editor.change(pin ? '设置滚动固定' : '取消滚动固定', draft => {
    for (const id of ids) {
      const node = draft.nodes[id]
      if (!node || node.locked) continue
      assignFixedToViewport(node, pin)
    }
  })
  return result.status === 'committed'
}

function worldCenter(doc: DesignDocument, id: string) {
  const node = doc.nodes[id]
  const matrix = worldMatrix(doc, id)
  const box = bounds([{ x: 0, y: 0 }, { x: node.width, y: 0 }, { x: 0, y: node.height }, { x: node.width, y: node.height }]
    .map(point => apply(matrix, point)))
  return { cx: box.x + box.width / 2, cy: box.y + box.height / 2 }
}

/** Frames that share the selected frame's parent. Sketch auto-link walks
 * those neighbors, not frames on another page. */
function siblingFrames(doc: DesignDocument, frameId: string) {
  const parents = allParents(doc)
  const parent = parents.get(frameId)
  const siblings = (parent && doc.nodes[parent]?.children) || doc.pages.find(page => page.id === parent)?.children || []
  return siblings.filter(id => id !== frameId && doc.nodes[id]?.kind === 'frame' && doc.nodes[id].visible && !doc.nodes[id].locked)
}

function nearestFrame(doc: DesignDocument, frameId: string, axis: 'x' | 'y', direction: 1 | -1) {
  const source = worldCenter(doc, frameId)
  const origin = axis === 'x' ? source.cx : source.cy
  const ranked = siblingFrames(doc, frameId).flatMap(id => {
    const center = worldCenter(doc, id)
    const value = axis === 'x' ? center.cx : center.cy
    const delta = direction * (value - origin)
    if (!(delta > 0.5)) return []
    const cross = Math.abs((axis === 'x' ? center.cy : center.cx) - (axis === 'x' ? source.cy : source.cx))
    return [{ id, delta, cross }]
  }).sort((a, b) => a.delta - b.delta || a.cross - b.cross)
  return ranked[0]?.id
}

/** Right neighbor, or the frame below when nothing sits to the right.
 * Link to Previous Frame uses the left neighbor with the same fallback.
 * https://www.sketch.com/docs/prototyping/adding-links/ */
export function autoLinkTarget(doc: DesignDocument, frameId: string, direction: 'right' | 'left') {
  const node = doc.nodes[frameId]
  if (!node || node.kind !== 'frame' || node.locked || !node.visible) return
  return nearestFrame(doc, frameId, 'x', direction === 'right' ? 1 : -1) ?? nearestFrame(doc, frameId, 'y', 1)
}

function selectedFrames(editor: Editor) {
  return unlockedTops(editor).filter(node => node.kind === 'frame' && node.visible)
}

export function canAutoLinkFrames(editor: Editor, direction: 'right' | 'left') {
  const { doc } = editor.state
  return selectedFrames(editor).some(frame => !!autoLinkTarget(doc, frame.id, direction))
}

function writeNavigate(draft: DesignDocument, layerId: string, targetId: string) {
  const interactions = (draft.prototype ??= { interactions: {} }).interactions
  const list = interactions[layerId] ??= []
  let event = list.find(item => !item.condition && item.trigger === 'click')
  if (!event) {
    event = { trigger: 'click', actions: [] }
    list.push(event)
  }
  const index = event.actions.findIndex(action => action.kind === 'navigate' || action.kind === 'back' || action.kind === 'overlay')
  const previous = event.actions[index]
  const next: PrototypeAction = previous?.kind === 'navigate'
    ? { ...previous, target: targetId }
    : { kind: 'navigate', target: targetId, transitionStyle: 'none' }
  if (index >= 0) event.actions[index] = next
  else event.actions.push(next)
}

export function autoLinkFrames(editor: Editor, direction: 'right' | 'left') {
  if (editor.state.busy || editor.interactionActive) return false
  const { doc } = editor.state
  const pairs = selectedFrames(editor).flatMap(frame => {
    const target = autoLinkTarget(doc, frame.id, direction)
    return target ? [[frame.id, target] as const] : []
  })
  if (!pairs.length) return false
  const result = editor.change(direction === 'right' ? '自动链接到右侧画框' : '链接到左侧画框', draft => {
    for (const [id, target] of pairs) {
      const node = draft.nodes[id]
      if (!node || node.locked || node.kind !== 'frame' || draft.nodes[target]?.kind !== 'frame') continue
      writeNavigate(draft, id, target)
    }
  })
  return result.status === 'committed'
}